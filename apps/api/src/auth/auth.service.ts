import {
  BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, UnauthorizedException,
} from '@nestjs/common';
import { createHash, createHmac, randomInt, timingSafeEqual } from 'crypto';
import { PrismaService, type Tx } from '../db/prisma.service';
import { type SessionMeta, type SignInMethod, startSession } from '../common/auth';
import { decrypt, encrypt } from '../common/crypto';
import { newTotpSecret, otpauthUri, verifyTotp } from '../common/totp';
import { env } from '../config/env';
import { PlatformRole, Role, Workspace } from '../../generated/prisma/enums';
import { planOf, subscriptionStatus, trialDays } from '../plans/plans';
import { RateLimitService } from '../security/rate-limit.service';
import { maskContact, SecurityEventsService } from '../security/security-events.service';
import { hashRecovery, newRecoveryCodes } from '../security/mfa';
import { createOtpSender, type OtpSender } from '../sms/otp-sender';
import { createEmailSender, type EmailCodeSender, maskEmail } from '../email/email-sender';
import { verifyPasscode } from './admin-passcode';
import { AccessCodesService } from '../access-codes/access-codes.service';
import { codeTypeFor, type OrgPortal, orgPortal, PORTAL_DENIED } from '../access-codes/codes';

const OTP_TTL_MS = 5 * 60 * 1000;
/** Tries per code. */
const MAX_ATTEMPTS = 5;
const MIN15 = 15 * 60 * 1000;

export type OtpPurpose = 'login' | 'step_up' | 'email_change';
/**
 * Which portal the person chose on the login page. A request, never proof: the server opens only
 * a workspace this account really has. ('doctor' is the old name of the clinic portal.)
 */
export type PortalIntent = 'patient' | 'client' | 'hospital' | 'clinic' | 'admin' | 'doctor';

export type WorkspaceOption =
  | {
      kind: 'CLINIC'; clinicId: string; name: string; role: Role; isDoctor: boolean; suspended: boolean; specialty: string;
      /** Which login portal opens it. Every organisation needs its own access code (hospital, clinic or client). */
      portal: OrgPortal; needsCode: boolean;
    }
  | { kind: 'PATIENT'; clinics: number }
  | { kind: 'ADMIN'; role: PlatformRole; mfaEnrolled: boolean };

const hmac = (purpose: string, mobile: string, code: string) =>
  createHmac('sha256', env.otpPepper).update(`${purpose}:${mobile}:${code}`).digest('hex');
/**
 * What a person signs in with: a mobile number, or an email address for someone who uses only an
 * email. The two can never be confused, because a number has no '@'.
 */
const isEmail = (contact: string) => contact.includes('@');
const byContact = (contact: string) => (isEmail(contact) ? { email: contact } : { mobile: contact });
/** Where an account's own codes are asked for: its number, else its email (one of them is always set). */
const contactOf = (u: { mobile: string | null; email: string | null }) => (u.mobile ?? u.email)!;
/** Rate-limit keys never hold a raw number or email. */
const mobileKey = (mobile: string) => createHash('sha256').update(`m:${mobile}`).digest('hex').slice(0, 32);

/** Hash of a random value, compared when passcode sign-in is off, so timing does not reveal it. */
const DUMMY_HASH = 'argon2id:19456:3:1:AAAAAAAAAAAAAAAAAAAAAA==:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

const WRONG_CODE = 'That code is wrong or has expired. Request a new one.';

/**
 * Log in is only for accounts that exist; Register is what makes one. Said only to someone who has
 * just proved the number or email is theirs (or when there is nowhere to send a code).
 */
const notRegistered = (message = 'This mobile number is not registered yet. Register first, then log in.') =>
  new ForbiddenException({ message, code: 'NOT_REGISTERED' });

/** Organisations and their staff are known by a mobile number, so an email-only account cannot run or join one. */
const mobileNeeded = () => new ForbiddenException({
  message: 'An organisation account needs a mobile number. Register with your mobile number to set up or join one.', code: 'MOBILE_NEEDED',
});

@Injectable()
export class AuthService {
  private readonly log = new Logger(AuthService.name);
  /** SMS sender for sign-in codes (src/sms). Replaceable in tests. */
  sender: OtpSender = createOtpSender();
  /** Sign-in codes by email, used when no SMS provider is set. Replaceable in tests. */
  emailSender: EmailCodeSender = createEmailSender();

  /** Where sign-in codes go: SMS once a provider is set, otherwise email if that is set up. */
  codeChannel(contact?: string): 'sms' | 'email' {
    if (contact && isEmail(contact)) return 'email';
    return this.sender.configured || !this.emailSender.configured ? 'sms' : 'email';
  }

  /**
   * The email a code goes to. An account's own email always wins over anything typed. A typed
   * email is used only to open a brand-new account (or to change one's own email), and never one
   * another account uses. An existing account without an email cannot get codes by email: someone
   * who could prove it is them (their organisation owner, or platform support) must add it first.
   */
  private async emailTarget(mobile: string, purpose: OtpPurpose, typed?: string, register = false): Promise<string> {
    const user = await this.db.system((tx) => tx.user.findUnique({ where: byContact(mobile), select: { id: true, email: true } }));
    const takenByOther = async (email: string) => {
      const other = await this.db.system((tx) => tx.user.findUnique({ where: { email }, select: { id: true } }));
      return !!other && other.id !== user?.id;
    };
    if (purpose === 'email_change') {
      if (!typed) throw new BadRequestException({ message: 'Enter your email address.', code: 'EMAIL_REQUIRED' });
      if (await takenByOther(typed)) throw new BadRequestException({ message: 'That email is used by another account.', code: 'EMAIL_IN_USE' });
      return typed;
    }
    // Signing in with an email: the code goes there and nowhere else, whether or not it has an account.
    if (isEmail(mobile)) return mobile;
    if (user?.email) return user.email;
    if (user) {
      throw new ForbiddenException({
        message: 'No email is saved for this number yet. Ask your organisation owner to add your email, or contact support.',
        code: 'EMAIL_NOT_SET',
      });
    }
    // Logging in with a number nobody registered: there is no email to send a code to.
    if (purpose === 'login' && !register) throw notRegistered();
    if (purpose !== 'login' || !typed) {
      throw new BadRequestException({ message: 'Enter your email address. We send your sign-in code there.', code: 'EMAIL_REQUIRED' });
    }
    if (await takenByOther(typed)) throw new BadRequestException({ message: 'That email is used by another account.', code: 'EMAIL_IN_USE' });
    return typed;
  }

  constructor(
    private readonly db: PrismaService,
    private readonly limits: RateLimitService,
    private readonly events: SecurityEventsService,
    private readonly codes: AccessCodesService,
  ) {}

  // ---------------------------------------------------------------- OTP

  private lockKey = (mobile: string) => `otp-fail:${mobileKey(mobile)}`;

  private async assertNotLocked(mobile: string) {
    const fails = await this.limits.peek(this.lockKey(mobile), env.otpLockMinutes * 60_000);
    if (fails >= env.otpFailuresBeforeLock) {
      throw new HttpException(
        { message: 'Too many wrong codes for this number. Try again later.', code: 'LOCKED' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * Sends a code. The answer is the same whether or not the number has an account, so the
   * login page cannot be used to find out who is registered. (By email this cannot hold: a number
   * without an account has no address to send to.) `register`: asked on the Register page.
   * `mobile` may also be an email address, for someone who signs in with only an email.
   * `forUser`: the signed-in account asking (step-up, email change); only that account can use the code.
   */
  async requestOtp(mobile: string, meta: SessionMeta = {}, purpose: OtpPurpose = 'login', typedEmail?: string, register = false, forUser?: string) {
    await this.limits.enforce(`otp-req-ip:${meta.ip ?? 'unknown'}`, env.otpIpRequestsPer15Min, MIN15,
      'Too many codes requested from this network. Try again in 15 minutes.');
    await this.assertNotLocked(mobile);
    // Email changes always go to the new email; otherwise SMS, or email until SMS is set up.
    const channel = purpose === 'email_change' ? 'email' : this.codeChannel(mobile);
    // Without a way to deliver (outside dev mode) refuse before making a code nobody will receive.
    if (!env.otpDevMode && channel === 'sms' && !this.sender.configured) await this.sender.send(mobile, '');
    if (!env.otpDevMode && channel === 'email' && !this.emailSender.configured) await this.emailSender.send('', '');
    const email = channel === 'email' ? await this.emailTarget(mobile, purpose, typedEmail, register) : null;
    const { recent, last } = await this.db.system(async (tx) => ({
      recent: await tx.otpCode.count({ where: { mobile, purpose, createdAt: { gt: new Date(Date.now() - MIN15) } } }),
      last: await tx.otpCode.findFirst({ where: { mobile, purpose }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    }));
    const wait = last ? Math.ceil((last.createdAt.getTime() + env.otpResendSeconds * 1000 - Date.now()) / 1000) : 0;
    if (wait > 0) {
      throw new HttpException(
        { message: `Please wait ${wait} seconds before asking for another code.`, code: 'RESEND_COOLDOWN', retryAfter: wait },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (recent >= env.otpCodesPer15Min) {
      throw new HttpException({ message: 'Too many codes requested. Try again in 15 minutes.', code: 'RATE_LIMITED' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const owner = forUser ? { id: forUser } : isEmail(mobile) ? await this.db.system((tx) => tx.user.findUnique({ where: { email: mobile }, select: { id: true } })) : null;
    const code = String(randomInt(100000, 1000000));
    await this.db.system((tx) =>
      tx.otpCode.create({
        data: { mobile, purpose, channel, email, userId: owner?.id, ip: meta.ip?.slice(0, 64), codeHash: hmac(purpose, mobile, code), expiresAt: new Date(Date.now() + OTP_TTL_MS) },
      }),
    );
    const out = {
      sent: true as const, expiresInSeconds: OTP_TTL_MS / 1000, resendAfterSeconds: env.otpResendSeconds,
      channel, sentTo: email ? maskEmail(email) : null,
    };
    if (env.otpDevMode) return { ...out, devCode: code };
    if (email) await this.emailSender.send(email, code);
    else await this.sender.send(mobile, code);
    return out;
  }

  /**
   * Checks a code and consumes it. Each try is claimed with one conditional update before the
   * comparison, so parallel guesses cannot get past the per-code limit. Wrong codes also count
   * towards a lock on the number. `beforeConsume` may refuse a correct code and leave it usable.
   */
  private async checkOtp(mobile: string, code: string, purpose: OtpPurpose, meta: SessionMeta, userId?: string | null, beforeConsume?: () => Promise<void>) {
    await this.limits.enforce(`otp-ver-ip:${meta.ip ?? 'unknown'}`, env.otpIpVerifiesPer15Min, MIN15,
      'Too many tries from this network. Try again in 15 minutes.');
    await this.assertNotLocked(mobile);
    const otp = await this.db.system((tx) =>
      tx.otpCode.findFirst({
        // A signed-in person's code counts only for the account that asked: an email can move to another one.
        where: { mobile, purpose, consumedAt: null, expiresAt: { gt: new Date() }, ...(userId ? { userId } : {}) },
        orderBy: { createdAt: 'desc' },
      }),
    );
    const claimed = otp
      ? (await this.db.system((tx) => tx.otpCode.updateMany({
          where: { id: otp.id, consumedAt: null, attempts: { lt: MAX_ATTEMPTS } },
          data: { attempts: { increment: 1 } },
        }))).count === 1
      : false;
    const ok = !!otp && claimed && timingSafeEqual(Buffer.from(otp.codeHash), Buffer.from(hmac(purpose, mobile, code)));
    if (!ok) {
      const fails = await this.limits.hit(this.lockKey(mobile), env.otpLockMinutes * 60_000);
      const uid = userId ?? (await this.db.system((tx) => tx.user.findUnique({ where: byContact(mobile), select: { id: true } })))?.id;
      await this.events.record({ type: purpose === 'login' ? 'login_failed' : 'step_up_failed', severity: 'info', userId: uid, mobile, ip: meta.ip, userAgent: meta.userAgent, deviceHash: meta.deviceHash, meta: { reason: otp ? 'wrong_code' : 'no_live_code' } });
      if (fails === env.otpFailuresBeforeLock) {
        await this.events.record({ type: 'otp_locked', severity: 'warn', userId: uid, mobile, ip: meta.ip, userAgent: meta.userAgent, meta: { minutes: env.otpLockMinutes } });
      }
      throw new BadRequestException({ message: WRONG_CODE, code: 'INVALID_OTP' });
    }
    await beforeConsume?.();
    // Consume atomically so the same code cannot be used twice.
    const consumed = await this.db.system((tx) => tx.otpCode.updateMany({ where: { id: otp.id, consumedAt: null }, data: { consumedAt: new Date() } }));
    if (consumed.count !== 1) throw new BadRequestException({ message: WRONG_CODE, code: 'INVALID_OTP' });
    await this.limits.reset(this.lockKey(mobile));
    return otp;
  }

  /**
   * The account a correct code opens. An SMS code proves the mobile number. An email code opens
   * only the account that email belongs to, or creates a new account for a number nobody has, with
   * that email; it never attaches an email to someone else's existing account.
   */
  private async signInUser(tx: Tx, mobile: string, otp: { channel: string; email: string | null; userId: string | null }) {
    const now = new Date();
    if (isEmail(mobile)) {
      // The code was sent to this very address, so it proves the email and nothing about any number.
      // It opens only the account it was asked for. The row stays locked until the session exists, so
      // the address cannot move to someone else in between.
      const [held] = await tx.$queryRaw<{ id: string; mobile: string | null; email_verified_at: Date | null }[]>`
        SELECT id, mobile, email_verified_at FROM users WHERE email = ${mobile} FOR UPDATE`;
      if ((held?.id ?? null) !== otp.userId) throw new BadRequestException({ message: WRONG_CODE, code: 'INVALID_OTP' });
      if (!held) {
        // Someone else took the address at this very moment: the unique email refuses this account.
        return tx.user.create({ data: { email: mobile, emailVerifiedAt: now } }).catch((e: { code?: string }) => {
          throw e.code === 'P2002' ? new BadRequestException({ message: WRONG_CODE, code: 'INVALID_OTP' }) : e;
        });
      }
      // An email an organisation owner added for a staff member is not that person's own proof. Where
      // codes go by SMS it opens nothing until they have used it themselves.
      if (held.mobile && !held.email_verified_at && this.sender.configured) {
        throw new ForbiddenException({ message: 'Log in with your mobile number. This email was added for you and is not confirmed yet.', code: 'MOBILE_LOGIN_NEEDED' });
      }
      return tx.user.update({ where: { id: held.id }, data: { emailVerifiedAt: now } });
    }
    if (otp.channel !== 'email') {
      return tx.user.upsert({ where: { mobile }, create: { mobile, mobileVerifiedAt: now }, update: { mobileVerifiedAt: now } });
    }
    const user = await tx.user.findUnique({ where: { mobile } });
    if (!otp.email) throw new BadRequestException({ message: WRONG_CODE, code: 'INVALID_OTP' });
    if (!user) {
      if (await tx.user.findUnique({ where: { email: otp.email }, select: { id: true } })) {
        throw new BadRequestException({ message: 'That email is used by another account.', code: 'EMAIL_IN_USE' });
      }
      return tx.user.create({ data: { mobile, email: otp.email, emailVerifiedAt: now } });
    }
    if (user.email !== otp.email) {
      throw new ForbiddenException({ message: 'The email for this number has changed. Ask for a new code.', code: 'EMAIL_CHANGED' });
    }
    return user.emailVerifiedAt ? user : tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: now } });
  }

  // ---------------------------------------------------------------- Email on the account

  /** Sends a code to a new email for the signed-in person. Replacing an email they already have needs a fresh step-up (controller). */
  async emailChangeRequest(userId: string, email: string, meta: SessionMeta = {}) {
    const user = await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId } }));
    // The same address may be confirmed: an organisation owner may have added it for them.
    if (user.email === email && user.emailVerifiedAt) throw new BadRequestException({ message: 'That is already your email.', code: 'SAME_EMAIL' });
    return this.requestOtp(contactOf(user), meta, 'email_change', email, false, userId);
  }

  async currentEmail(userId: string) {
    return (await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } }))).email;
  }

  async emailChangeVerify(userId: string, code: string, meta: SessionMeta = {}) {
    const user = await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId } }));
    const otp = await this.checkOtp(contactOf(user), code, 'email_change', meta, userId);
    const email = otp.email!;
    await this.db.system(async (tx) => {
      const other = await tx.user.findUnique({ where: { email }, select: { id: true } });
      if (other && other.id !== userId) throw new BadRequestException({ message: 'That email is used by another account.', code: 'EMAIL_IN_USE' });
      await tx.user.update({ where: { id: userId }, data: { email, emailVerifiedAt: new Date() } });
    });
    await this.events.record({ type: 'email_changed', severity: user.email ? 'warn' : 'info', userId, ip: meta.ip, userAgent: meta.userAgent, meta: { had: !!user.email } });
    return { email };
  }

  // ---------------------------------------------------------------- Workspaces

  /** Every portal this person may open, read from the database. Nothing here comes from the request. */
  async workspacesFor(tx: Tx, userId: string): Promise<WorkspaceOption[]> {
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    const memberships = await tx.membership.findMany({
      where: { userId, active: true },
      include: { clinic: { select: { id: true, name: true, suspendedAt: true, specialty: true, facilityType: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const doctorAt = new Set((await tx.doctor.findMany({ where: { userId, active: true }, select: { clinicId: true } })).map((d) => d.clinicId));
    const out: WorkspaceOption[] = memberships.map((m) => {
      const portal = orgPortal(m.clinic);
      return {
        kind: 'CLINIC', clinicId: m.clinic.id, name: m.clinic.name, role: m.role,
        isDoctor: doctorAt.has(m.clinicId), suspended: !!m.clinic.suspendedAt, specialty: m.clinic.specialty,
        portal, needsCode: true,
      };
    });
    const patientClinics = user.mobile ? await tx.patient.groupBy({ by: ['clinicId'], where: { mobile: user.mobile, erasedAt: null } }) : [];
    // The patient/client portal is where people manage appointments with any provider. It opens
    // for anyone with records on this number, and for anyone who is not clinic staff (a visitor
    // who signs in to book). Staff with no record of their own are not offered it.
    if (patientClinics.length || !memberships.length) out.push({ kind: 'PATIENT', clinics: patientClinics.length });
    // Platform admin is never offered here: it opens only through the admin passcode sign-in.
    return out;
  }

  /**
   * Which workspace to open straight after sign-in, if the choice is clear and needs nothing
   * more: the only one matching the portal chosen on the login page, or, with no portal chosen,
   * the only one this account has or the one the person chose to always open. Hospital, clinic
   * and client workspaces are never opened here: they need the organisation's access code first.
   * Only ever one of the workspaces just read from the database.
   */
  private autoPick(options: WorkspaceOption[], intent?: PortalIntent, preferred?: string | null): WorkspaceOption | null {
    const usable = options.filter((o) => !(o.kind === 'CLINIC' && (o.suspended || o.needsCode)));
    const saved = preferred ? usable.find((o) => workspaceKey(o) === preferred) ?? null : null;
    if (intent) {
      const matches = usable.filter((o) => portalMatches(o, intent));
      if (matches.length === 1) return matches[0];
      // Several fit: the saved choice if it is one of them, else the person picks. None: nothing opens.
      return saved && matches.includes(saved) ? saved : null;
    }
    if (saved) return saved;
    return options.length === 1 && usable.length === 1 ? usable[0] : null;
  }

  /**
   * Checks the code and signs in. Only `register` may create an account; a login with a number
   * nobody registered is refused as NOT_REGISTERED. The code stays usable then, so the person can
   * go on to register with it instead of waiting for another.
   */
  async verifyOtp(mobile: string, code: string, meta: SessionMeta = {}, intent?: PortalIntent, register = false) {
    const exists = async () => (await this.db.system((tx) => tx.user.count({ where: byContact(mobile) }))) > 0;
    let known = true;
    const otp = await this.checkOtp(mobile, code, 'login', meta, null, async () => {
      known = await exists();
      if (!known && !register) throw isEmail(mobile) ? notRegistered('This email is not registered yet. Register first, then log in.') : notRegistered();
    });
    const out = await this.openSignIn((tx) => this.signInUser(tx, mobile, otp), meta, intent, otp.channel === 'email' ? 'email' : 'sms');
    return { ...out, registered: !known };
  }

  /**
   * Sign in with a Google account whose email Google has verified. It opens only the account that
   * email belongs to. With no such account, logging in is refused as NOT_REGISTERED; registering
   * for an organisation needs a mobile number once (a patient or customer does not): a number nobody has
   * gets a new account with this email; a number that already has an account is never taken over
   * (its email has to be added by its owner, a platform admin, or the person first).
   * Access codes, the admin passcode and roles apply exactly as after an SMS code.
   */
  async signInWithGoogle(email: string, meta: SessionMeta = {}, intent?: PortalIntent, mobile?: string, register = false) {
    let registered = false;
    const out = await this.openSignIn(async (tx) => {
      const byEmail = await tx.user.findUnique({ where: { email } });
      if (byEmail) {
        return byEmail.emailVerifiedAt ? byEmail : tx.user.update({ where: { id: byEmail.id }, data: { emailVerifiedAt: new Date() } });
      }
      if (!register) throw notRegistered('No account uses this Google email yet. Register first, or log in with your mobile number.');
      // A patient or customer needs nothing more than the email; an organisation also needs a number.
      if (!mobile && normalizePortal(intent) === 'patient') {
        registered = true;
        return tx.user.create({ data: { email, emailVerifiedAt: new Date() } });
      }
      if (!mobile) throw new HttpException({ message: 'Enter your mobile number to finish setting up your account.', code: 'MOBILE_REQUIRED' }, HttpStatus.CONFLICT);
      const byMobile = await tx.user.findUnique({ where: { mobile } });
      if (byMobile) {
        throw new ForbiddenException({
          message: 'This mobile number already has an account with a different email. Ask your organisation owner or support to add this Google email to it.',
          code: 'MOBILE_HAS_ACCOUNT',
        });
      }
      registered = true;
      return tx.user.create({ data: { mobile, email, emailVerifiedAt: new Date() } });
    }, meta, intent, 'google');
    return { ...out, registered };
  }

  private async openSignIn(getUser: (tx: Tx) => Promise<{ id: string; mobile: string | null; name: string | null; preferredWorkspace: string | null; mfaEnabledAt: Date | null }>, meta: SessionMeta, intent: PortalIntent | undefined, via: SignInMethod) {
    const result = await this.db.system(async (tx) => {
      const user = await getUser(tx);
      const workspaces = await this.workspacesFor(tx, user.id);
      const pick = this.autoPick(workspaces, intent, user.preferredWorkspace);
      const clinicId = pick?.kind === 'CLINIC' ? pick.clinicId : null;
      const { token, sessionId } = await startSession(tx, user.id, clinicId, meta, { workspace: pick ? (pick.kind as Workspace) : null, via });
      const assessment = await this.assessLogin(tx, user.id, meta);
      await this.events.record({
        type: 'login_success', userId: user.id, clinicId, ip: meta.ip, userAgent: meta.userAgent, deviceHash: meta.deviceHash,
        meta: { workspace: pick?.kind ?? null, newDevice: assessment.newDevice, method: via },
      }, tx);
      if (assessment.suspicious) {
        await this.events.record({ type: 'suspicious_login', severity: 'warn', userId: user.id, ip: meta.ip, userAgent: meta.userAgent, deviceHash: meta.deviceHash, meta: { reasons: assessment.reasons } }, tx);
      } else if (assessment.newDevice) {
        await this.events.record({ type: 'new_device', userId: user.id, ip: meta.ip, userAgent: meta.userAgent, deviceHash: meta.deviceHash }, tx);
      }
      return { user, workspaces, pick, token, sessionId };
    });
    const { user, workspaces, pick, token, sessionId } = result;
    const clinics = workspaces.flatMap((w) => (w.kind === 'CLINIC' ? [{ id: w.clinicId, name: w.name, role: w.role, suspended: w.suspended, specialty: w.specialty }] : []));
    const portal = normalizePortal(intent);
    const fits = portal ? workspaces.filter((w) => portalMatches(w, portal)) : [];
    return {
      user: { id: user.id, mobile: user.mobile, name: user.name },
      workspaces,
      workspace: pick?.kind ?? null,
      clinics,
      /** Hospital, clinic and client: the next step is the organisation's access code (POST /auth/portal). */
      accessCodeRequired: portal === 'hospital' || portal === 'clinic' || portal === 'client',
      /** Patient chosen, but this account has no patient workspace. Nothing was opened. */
      portalDenied: portal === 'patient' && fits.length === 0 ? { message: PORTAL_DENIED } : null,
      /** Several workspaces fit the chosen portal: the person picks one of these. */
      choices: !pick && fits.length > 1 ? fits : [],
      platformAdmin: false, // admin opens only through the passcode sign-in
      mfaRequired: !!user.mfaEnabledAt,
      clinicId: pick?.kind === 'CLINIC' ? pick.clinicId : null,
      role: pick?.kind === 'CLINIC' ? pick.role : null,
      token,
      sessionId,
    };
  }

  /**
   * Platform-admin sign-in with the passcode set in ADMIN_PASSCODE_HASH, for the one number in
   * ADMIN_PASSCODE_MOBILE. Replaces the SMS code for that person only. The authenticator app is
   * still required before any admin action; on the very first passcode sign-in it can be set up
   * from the Security page (the session counts as freshly verified). Wrong tries lock the passcode.
   */
  async adminPasscodeLogin(mobile: string, passcode: string, meta: SessionMeta = {}, accessCode?: string) {
    const lockKey = 'admin-passcode-fail';
    await this.limits.enforce(`admin-passcode-ip:${meta.ip ?? 'unknown'}`, 10, MIN15, 'Too many tries from this network. Try again in 15 minutes.');
    if ((await this.limits.peek(lockKey, 3600_000)) >= 5) {
      throw new HttpException({ message: 'Passcode sign-in is locked for an hour after too many wrong tries.', code: 'LOCKED' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const configured = !!env.adminPasscodeHash && !!env.adminPasscodeMobile;
    // Always run the hash so a wrong number takes as long as a wrong passcode.
    const ok = configured
      ? (await verifyPasscode(passcode, env.adminPasscodeHash)) && mobile === env.adminPasscodeMobile
      : (await verifyPasscode(passcode, DUMMY_HASH), false);
    const wrong = 'Wrong number, passcode or administrator access code.';
    if (!ok) {
      await this.limits.hit(lockKey, 3600_000);
      await this.events.record({ type: 'login_failed', severity: 'warn', mobile, ip: meta.ip, userAgent: meta.userAgent, meta: { method: 'admin_passcode' } });
      throw new UnauthorizedException(configured ? wrong : 'Passcode sign-in is not set up on this server.');
    }
    // The administrator's own access code. Only the very first sign-in (or one after a reset made
    // on the server with ADMIN_ACCESS_CODE_RESET_AT) goes without; it then issues one after the
    // authenticator check. The answer never says which of number, passcode or code was wrong.
    const existing = await this.db.system((tx) => tx.user.upsert({ where: { mobile }, create: { mobile }, update: {} }));
    const bootstrap = await this.codes.adminBootstrapAllowed(existing.id);
    let accessCodeId: string | null = null;
    if (!bootstrap) {
      try {
        accessCodeId = (await this.codes.verify({ type: 'ADMIN', code: accessCode ?? '', userId: existing.id, mobile }, meta)).code.id;
      } catch (e) {
        if (e instanceof HttpException && e.getStatus() === HttpStatus.TOO_MANY_REQUESTS) throw e;
        await this.limits.hit(lockKey, 3600_000);
        throw new UnauthorizedException(wrong);
      }
    }
    await this.limits.reset(lockKey);
    const out = await this.db.system(async (tx) => {
      let user = await tx.user.findUniqueOrThrow({ where: { id: existing.id } });
      if (!user.platformRole && !user.platformAdmin) {
        user = await tx.user.update({ where: { id: user.id }, data: { platformAdmin: true, platformRole: PlatformRole.SUPER } });
        await tx.platformAuditLog.create({ data: { userId: user.id, action: 'grant_admin', meta: { targetUserId: user.id, role: PlatformRole.SUPER, via: 'admin_passcode' } } });
      }
      const { token, sessionId } = await startSession(tx, user.id, null, meta, { workspace: Workspace.ADMIN, via: 'admin_passcode', accessCodeId });
      // Counts as a fresh check, so the authenticator can be set up straight away.
      await tx.session.update({ where: { id: sessionId }, data: { stepUpAt: new Date() } });
      await this.events.record({
        type: 'login_success', severity: 'warn', userId: user.id, ip: meta.ip, userAgent: meta.userAgent, deviceHash: meta.deviceHash,
        meta: { workspace: 'ADMIN', method: 'admin_passcode', sessionId },
      }, tx);
      return { user, token, sessionId };
    });
    const workspaces = await this.db.system((tx) => this.workspacesFor(tx, out.user.id));
    return {
      user: { id: out.user.id, mobile: out.user.mobile, name: out.user.name },
      workspaces,
      workspace: 'ADMIN' as const,
      clinics: [],
      platformAdmin: true,
      mfaRequired: !!out.user.mfaEnabledAt,
      mfaEnrolmentRequired: !out.user.mfaEnabledAt,
      /** First sign-in: after the authenticator, issue the administrator access code (shown once). */
      adminAccessCodeSetupRequired: bootstrap,
      clinicId: null,
      role: null,
      token: out.token,
      sessionId: out.sessionId,
    };
  }

  /**
   * Issues the passcode administrator's own access code, once: on their first sign-in, or after
   * a reset set on the server. Needs this very passcode session with the authenticator passed.
   * The code is shown once; later sign-ins need it.
   */
  async adminAccessCodeBootstrap(userId: string, sessionId: string, meta: SessionMeta = {}) {
    const { user, session } = await this.db.system(async (tx) => ({
      user: await tx.user.findUniqueOrThrow({ where: { id: userId } }),
      session: await tx.session.findUniqueOrThrow({ where: { id: sessionId } }),
    }));
    const passcodeAdmin = !!env.adminPasscodeHash && user.mobile === env.adminPasscodeMobile && (user.platformRole || user.platformAdmin);
    if (!passcodeAdmin || session.via !== 'admin_passcode' || session.workspace !== Workspace.ADMIN || !session.mfaAt) {
      throw new ForbiddenException('Sign in with the admin passcode and your authenticator first.');
    }
    if (session.accessVerifiedAt || !(await this.codes.adminBootstrapAllowed(userId))) {
      throw new ForbiddenException('Your administrator access code was already issued. Rotate it from Access management.');
    }
    const issued = await this.db.system(async (tx) => {
      const out = await this.codes.issueAdminCode({ userId, ip: meta.ip }, userId, { reason: 'bootstrap' }, tx);
      await tx.session.update({ where: { id: sessionId }, data: { accessCodeId: out.id, accessVerifiedAt: new Date() } });
      await tx.platformAuditLog.create({ data: { userId, action: 'admin_access_code_issued', meta: { codeId: out.id, via: 'bootstrap' } } });
      return out;
    });
    await this.events.record({ type: 'admin_access_code_issued', severity: 'warn', userId, ip: meta.ip, userAgent: meta.userAgent, meta: { via: 'bootstrap' } });
    return issued;
  }

  /**
   * Opens the portal chosen on the login page for a person who has proved their number.
   * Patient opens only if this account has a patient workspace. Hospital, clinic and client each
   * need that organisation's own access code of the matching type (or a one-time invitation to it). Administrator is not opened
   * here: it has its own sign-in. When the account may not open the portal, nothing changes and
   * the person is told so; they are never moved into another portal instead.
   */
  async openPortal(
    userId: string, sessionId: string,
    input: { portal: PortalIntent; accessCode?: string; clinicId?: string; remember?: boolean }, meta: SessionMeta = {},
  ) {
    const portal = normalizePortal(input.portal)!;
    const denied = async (reason: string) => {
      await this.events.record({ type: 'portal_denied', severity: 'warn', userId, ip: meta.ip, userAgent: meta.userAgent, meta: { portal, reason } });
      return new ForbiddenException({ message: PORTAL_DENIED, code: 'PORTAL_DENIED' });
    };
    if (portal === 'admin') {
      throw new ForbiddenException({ message: 'Administrators sign in with the administrator passcode, access code and authenticator.', code: 'ADMIN_SIGN_IN' });
    }
    const options = await this.workspaces(userId);
    if (portal === 'patient') {
      if (!options.some((o) => o.kind === 'PATIENT')) throw await denied('no_patient_workspace');
      return { ...(await this.selectWorkspace(userId, sessionId, { kind: Workspace.PATIENT, remember: input.remember }, meta)), choices: [] };
    }
    // Hospital, clinic or client: the code decides which organisation; membership decides whether it opens.
    if (!input.accessCode?.trim()) {
      throw new BadRequestException({ message: `Enter your ${portal} access code.`, code: 'ACCESS_CODE_REQUIRED' });
    }
    const mobile = await this.db.system((tx) => this.organisationMobile(tx, userId, sessionId));
    const verified = await this.codes.verify({ type: codeTypeFor(portal), code: input.accessCode, userId, mobile }, meta);
    const out = await this.selectWorkspace(userId, sessionId, { kind: Workspace.CLINIC, clinicId: verified.clinicId!, remember: input.remember }, meta, verified);
    // An owner joining through an invitation to an organisation with no sign-in code yet gets
    // its first one now, shown this one time, to use (and share with staff) from then on.
    let accessCode: { code: string; type: string; expiresAt: Date | null } | null = null;
    if (verified.redeemed && verified.role === Role.OWNER && !(await this.codes.hasActiveLoginCode(verified.clinicId!))) {
      const issued = await this.codes.rotateOrgCode({ userId, ip: meta.ip }, verified.clinicId!);
      accessCode = { code: issued.code, type: issued.type, expiresAt: issued.expiresAt };
    }
    return { ...out, redeemed: verified.redeemed, accessCode, choices: [] };
  }

  /**
   * The mobile number this person uses with organisations, or a refusal. Signing in with an email,
   * or with a code sent to one, is for patients and customers: where codes go by SMS, staff still
   * prove their number (or use Google) before an organisation opens, so an email code cannot stand in
   * for the SMS one. Older sessions do not say where their code went, so those log in again.
   */
  private async organisationMobile(tx: Tx, userId: string, sessionId: string): Promise<string> {
    const { mobile } = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { mobile: true } });
    if (!mobile) throw mobileNeeded();
    const { via } = await tx.session.findUniqueOrThrow({ where: { id: sessionId }, select: { via: true } });
    if (this.sender.configured && via !== 'sms' && via !== 'google' && via !== 'admin_passcode') {
      throw new ForbiddenException({ message: 'Log in with your mobile number to open an organisation.', code: 'MOBILE_LOGIN_NEEDED' });
    }
    return mobile;
  }

  /** A sign-in from a device and network never seen for this person, or after several wrong codes, is flagged. */
  private async assessLogin(tx: Tx, userId: string, meta: SessionMeta) {
    const prior = await tx.securityEvent.count({ where: { userId, type: 'login_success' } });
    if (prior === 0) return { newDevice: false, suspicious: false, reasons: [] as string[] };
    const knownDevice = !!meta.deviceHash && (await tx.securityEvent.count({ where: { userId, type: 'login_success', deviceHash: meta.deviceHash } })) > 0;
    const prefix = netPrefix(meta.ip);
    const knownNet = !!prefix && (await tx.securityEvent.count({
      where: { userId, type: 'login_success', ip: { startsWith: prefix }, at: { gt: new Date(Date.now() - 90 * 86_400_000) } },
    })) > 0;
    const recentFails = await tx.securityEvent.count({ where: { userId, type: 'login_failed', at: { gt: new Date(Date.now() - 3600_000) } } });
    const reasons: string[] = [];
    if (!knownDevice) reasons.push('new_device');
    if (!knownNet) reasons.push('new_network');
    if (recentFails >= 3) reasons.push('failed_codes_first');
    return { newDevice: !knownDevice, suspicious: (!knownDevice && !knownNet) || recentFails >= 3, reasons };
  }

  async workspaces(userId: string) {
    return this.db.system((tx) => this.workspacesFor(tx, userId));
  }

  /**
   * Opens a workspace on this device: the old session ends and a new one starts, bound to the
   * workspace. The choice is checked against what the database allows, never trusted.
   */
  async selectWorkspace(
    userId: string, sessionId: string, input: { kind: Workspace; clinicId?: string; remember?: boolean; accessCode?: string }, meta: SessionMeta = {},
    verified?: { code: { id: string }; clinicId: string | null },
  ) {
    // A hospital or clinic workspace needs its access code: checked here when one is sent along.
    if (!verified && input.kind === Workspace.CLINIC && input.accessCode?.trim()) {
      const opt = (await this.workspaces(userId)).find((o) => o.kind === 'CLINIC' && o.clinicId === input.clinicId);
      if (opt?.kind === 'CLINIC' && opt.needsCode) {
        const mobile = await this.db.system((tx) => this.organisationMobile(tx, userId, sessionId));
        verified = await this.codes.verify({ type: codeTypeFor(opt.portal), code: input.accessCode, userId, mobile }, meta);
      }
    }
    const out = await this.db.system(async (tx) => {
      const options = await this.workspacesFor(tx, userId);
      const opt = options.find((o) => o.kind === input.kind && (o.kind !== 'CLINIC' || o.clinicId === input.clinicId));
      if (!opt) return null;
      if (opt.kind === 'CLINIC' && opt.suspended) throw new ForbiddenException("This clinic's account is paused. Please contact support.");
      const old0 = await tx.session.findUniqueOrThrow({ where: { id: sessionId } });
      let accessCodeId: string | null = null;
      if (opt.kind === 'CLINIC' && opt.needsCode) {
        await this.organisationMobile(tx, userId, sessionId);
        if (verified && verified.clinicId === opt.clinicId) accessCodeId = verified.code.id;
        // Re-opening the organisation this session already proved its code for.
        else if (old0.clinicId === opt.clinicId && old0.accessVerifiedAt && old0.accessCodeId) accessCodeId = old0.accessCodeId;
        else if (verified) throw new ForbiddenException({ message: PORTAL_DENIED, code: 'PORTAL_DENIED' });
        else {
          throw new ForbiddenException({
            message: `Enter your ${opt.portal} access code to open this ${opt.portal === 'client' ? 'business' : opt.portal}.`,
            code: 'ACCESS_CODE_REQUIRED', portal: opt.portal,
          });
        }
      }
      // "Always open this one": saved only for a workspace just checked above; false forgets it.
      if (input.remember !== undefined) {
        await tx.user.update({ where: { id: userId }, data: { preferredWorkspace: input.remember ? workspaceKey(opt) : null } });
      }
      const old = await tx.session.findUniqueOrThrow({ where: { id: sessionId } });
      await tx.session.update({ where: { id: sessionId }, data: { revokedAt: new Date(), revokedReason: 'switched' } });
      const clinicId = opt.kind === 'CLINIC' ? opt.clinicId : null;
      // The authenticator check already passed on this device carries over to the new session.
      const started = await startSession(tx, userId, clinicId, { ...meta, deviceHash: meta.deviceHash ?? old.deviceHash }, {
        workspace: opt.kind as Workspace, mfaAt: old.mfaAt, via: (old.via as SignInMethod | null) ?? undefined,
        // Moving to the admin workspace keeps the administrator code check of this same session.
        accessCodeId: accessCodeId ?? (opt.kind === 'ADMIN' ? old.accessCodeId : null),
      });
      await this.events.record({ type: 'workspace_opened', userId, clinicId, ip: meta.ip, userAgent: meta.userAgent, deviceHash: meta.deviceHash ?? old.deviceHash, meta: { kind: opt.kind } }, tx);
      return { ...started, workspace: opt.kind, clinicId, role: opt.kind === 'CLINIC' ? opt.role : null, portal: opt.kind === 'CLINIC' ? opt.portal : opt.kind === 'PATIENT' ? 'patient' : 'admin' };
    });
    if (!out) {
      // Recorded on its own: inside the refused transaction it would be rolled back with it.
      await this.events.record({ type: 'workspace_denied', severity: 'warn', userId, clinicId: input.clinicId ?? null, ip: meta.ip, userAgent: meta.userAgent, meta: { kind: input.kind } });
      throw new ForbiddenException(input.kind === 'CLINIC' ? 'You are not a member of this clinic' : 'You do not have access to this portal');
    }
    return out;
  }

  /** Moves this device to another clinic (kept for the existing clinic switcher). */
  async switchClinic(userId: string, sessionId: string, clinicId: string, meta: SessionMeta = {}) {
    return this.selectWorkspace(userId, sessionId, { kind: Workspace.CLINIC, clinicId }, meta);
  }

  /** True while a session can still be used (not revoked, not past its end). */
  async isLive(sessionId: string) {
    const s = await this.db.system((tx) => tx.session.findUnique({ where: { id: sessionId }, select: { revokedAt: true, expiresAt: true } }));
    return !!s && !s.revokedAt && s.expiresAt.getTime() > Date.now();
  }

  /** Ends this device's session for good. Safe to call again, or for a session that already ended. */
  async logout(userId: string, sessionId: string, meta: SessionMeta = {}) {
    const { count } = await this.db.system((tx) =>
      tx.session.updateMany({ where: { id: sessionId, userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'signed_out' } }));
    if (count) await this.events.record({ type: 'logout', userId, ip: meta.ip, userAgent: meta.userAgent });
    return { ok: true };
  }

  /** This user's signed-in devices. */
  async sessions(userId: string, currentId: string) {
    const rows = await this.db.system((tx) =>
      tx.session.findMany({
        where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { lastSeenAt: 'desc' },
        select: { id: true, clinicId: true, workspace: true, ip: true, userAgent: true, createdAt: true, lastSeenAt: true, mfaAt: true },
      }),
    );
    return rows.map((r) => ({ ...r, current: r.id === currentId }));
  }

  /** Sign out one of your own devices, or all others when id is 'others'. */
  async revoke(userId: string, currentId: string, id: string, meta: SessionMeta = {}) {
    const where = id === 'others'
      ? { userId, revokedAt: null, id: { not: currentId } }
      : { userId, revokedAt: null, id };
    const { count } = await this.db.system((tx) => tx.session.updateMany({ where, data: { revokedAt: new Date(), revokedReason: 'revoked_by_user' } }));
    if (id !== 'others' && count === 0) throw new NotFoundException('Session not found');
    await this.events.record({ type: 'session_revoked', userId, ip: meta.ip, userAgent: meta.userAgent, meta: { target: id === 'others' ? 'others' : 'one', count } });
    return { signedOut: count };
  }

  /** Sign-up step 2: a signed-in user creates their clinic and becomes its owner. */
  async createClinic(userId: string, sessionId: string, input: { clinicName: string; ownerName: string; city?: string; address?: string; phone?: string; specialty?: string; portal?: OrgPortal }, meta: SessionMeta = {}) {
    const specialty = input.specialty ?? 'general';
    const facilityType = input.portal === 'hospital' ? 'hospital' : 'clinic';
    // Registered as a hospital, clinic or client: the kind of organisation has to belong there,
    // because it decides which access code they get and which portal they log in to.
    if (input.portal && orgPortal({ specialty, facilityType }) !== input.portal) {
      throw new BadRequestException({ message: `That type of organisation cannot be registered as a ${input.portal}.`, code: 'WRONG_KIND' });
    }
    return this.db.system(async (tx) => {
      await this.organisationMobile(tx, userId, sessionId);
      const clinic = await tx.clinic.create({
        // New clinics try the Clinic plan free; platform admin moves them to a paid plan.
        data: {
          name: input.clinicName, city: input.city, address: input.address, phone: input.phone, specialty, facilityType,
          plan: 'clinic', trialEndsAt: new Date(Date.now() + trialDays() * 86_400_000),
        },
      });
      await tx.user.update({ where: { id: userId }, data: { name: input.ownerName } });
      await tx.membership.create({ data: { userId, clinicId: clinic.id, role: Role.OWNER } });
      // A new clinic gets its own access code at once, shown to the owner this one time.
      const issued = await this.codes.rotateOrgCode({ userId, ip: meta.ip }, clinic.id, {}, tx);
      const old = await tx.session.update({ where: { id: sessionId }, data: { revokedAt: new Date(), revokedReason: 'switched' } });
      const started = await startSession(tx, userId, clinic.id, { ...meta, deviceHash: meta.deviceHash ?? old.deviceHash }, {
        workspace: Workspace.CLINIC, mfaAt: old.mfaAt, via: (old.via as SignInMethod | null) ?? undefined, accessCodeId: issued.id,
      });
      return { clinic, ...started, role: Role.OWNER, accessCode: { code: issued.code, type: issued.type, expiresAt: issued.expiresAt } };
    });
  }

  // ---------------------------------------------------------------- MFA (authenticator app)

  /** Step 1 of turning on an authenticator: a new secret to scan. Not active until a code is confirmed. */
  async mfaSetup(userId: string, sessionId?: string) {
    const user = await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId } }));
    if (user.mfaEnabledAt) throw new BadRequestException('An authenticator is already set up. Turn it off first to replace it.');
    // Admins set theirs up from the server, except the passcode admin's first set-up in that same session.
    const viaPasscode = !!sessionId && !!env.adminPasscodeHash && user.mobile === env.adminPasscodeMobile
      && (await this.db.system((tx) => tx.session.count({ where: { id: sessionId, userId, via: 'admin_passcode', revokedAt: null } }))) > 0;
    if ((user.platformRole || user.platformAdmin) && !viaPasscode) {
      throw new ForbiddenException('Platform admin authenticators are set up from the server only (platform-admin mfa-reset).');
    }
    const secret = newTotpSecret();
    await this.db.system((tx) => tx.user.update({ where: { id: userId }, data: { mfaPendingEnc: encrypt(secret) } }));
    return { secret, otpauthUri: otpauthUri(secret, maskContact(user)) };
  }

  /** Step 2: the first correct code turns it on and returns one-time recovery codes (shown once). */
  async mfaEnable(userId: string, sessionId: string, code: string, meta: SessionMeta = {}) {
    const user = await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId } }));
    if (!user.mfaPendingEnc) throw new BadRequestException('Start the set-up again.');
    const secret = decrypt(user.mfaPendingEnc);
    if (verifyTotp(secret, code) === null) throw new BadRequestException({ message: 'That code did not match. Check the time on your phone and try again.', code: 'INVALID_MFA' });
    const codes = await this.db.system(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { mfaSecretEnc: user.mfaPendingEnc, mfaPendingEnc: null, mfaEnabledAt: new Date() } });
      await tx.session.update({ where: { id: sessionId }, data: { mfaAt: new Date() } });
      return newRecoveryCodes(tx, userId);
    });
    await this.events.record({ type: 'mfa_enabled', severity: 'info', userId, ip: meta.ip, userAgent: meta.userAgent });
    return { enabled: true, recoveryCodes: codes };
  }

  /** The authenticator check after sign-in. Each code works once; five misses lock it for 15 minutes. */
  async mfaVerify(userId: string, sessionId: string, code: string, meta: SessionMeta = {}) {
    const user = await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId } }));
    if (!user.mfaSecretEnc) throw new BadRequestException('No authenticator is set up for this account.');
    await this.assertTotp(user.id, decrypt(user.mfaSecretEnc), code, meta);
    await this.db.system((tx) => tx.session.update({ where: { id: sessionId }, data: { mfaAt: new Date() } }));
    await this.events.record({ type: 'mfa_verified', userId, ip: meta.ip, userAgent: meta.userAgent, deviceHash: meta.deviceHash });
    return { ok: true };
  }

  private async assertTotp(userId: string, secret: string, code: string, meta: SessionMeta) {
    const tries = await this.limits.hit(`mfa:${userId}`, MIN15);
    if (tries > 5) {
      throw new HttpException({ message: 'Too many wrong codes. Try again in 15 minutes, or use a recovery code.', code: 'LOCKED' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const step = verifyTotp(secret, code);
    // A code seen once is refused afterwards, so one read over a shoulder cannot be replayed.
    const replay = step !== null && (await this.limits.hit(`totp-used:${userId}:${step}`, 120_000)) > 1;
    if (step === null || replay) {
      await this.events.record({ type: 'mfa_failed', severity: 'warn', userId, ip: meta.ip, userAgent: meta.userAgent, meta: { replay } });
      throw new BadRequestException({ message: 'That authenticator code is wrong or was already used.', code: 'INVALID_MFA' });
    }
    await this.limits.reset(`mfa:${userId}`);
  }

  /** Account recovery when the phone with the authenticator is lost: one recovery code, once. */
  async mfaRecover(userId: string, sessionId: string, recoveryCode: string, meta: SessionMeta = {}) {
    const tries = await this.limits.hit(`mfa-recover:${userId}`, 3600_000);
    if (tries > 5) throw new HttpException({ message: 'Too many tries. Try again in an hour.', code: 'LOCKED' }, HttpStatus.TOO_MANY_REQUESTS);
    const used = await this.db.system(async (tx) => {
      const r = await tx.mfaRecoveryCode.updateMany({
        where: { userId, codeHash: hashRecovery(recoveryCode), usedAt: null },
        data: { usedAt: new Date() },
      });
      if (r.count !== 1) return false;
      await tx.session.update({ where: { id: sessionId }, data: { mfaAt: new Date() } });
      return true;
    });
    if (!used) {
      await this.events.record({ type: 'mfa_recovery_failed', severity: 'warn', userId, ip: meta.ip, userAgent: meta.userAgent });
      throw new BadRequestException({ message: 'That recovery code is wrong or was already used.', code: 'INVALID_RECOVERY' });
    }
    const left = await this.db.system((tx) => tx.mfaRecoveryCode.count({ where: { userId, usedAt: null } }));
    await this.events.record({ type: 'mfa_recovery_used', severity: 'warn', userId, ip: meta.ip, userAgent: meta.userAgent, meta: { left } });
    return { ok: true, recoveryCodesLeft: left };
  }

  /** Turns the authenticator off. Needs a fresh step-up and a current code (or recovery code). */
  async mfaDisable(userId: string, code: string, meta: SessionMeta = {}) {
    const user = await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId } }));
    if (!user.mfaSecretEnc) throw new BadRequestException('No authenticator is set up.');
    if (user.platformRole || user.platformAdmin) throw new ForbiddenException('Platform admins must keep their authenticator.');
    await this.assertTotp(userId, decrypt(user.mfaSecretEnc), code, meta);
    await this.db.system(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { mfaSecretEnc: null, mfaPendingEnc: null, mfaEnabledAt: null } });
      await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    });
    await this.events.record({ type: 'mfa_disabled', severity: 'warn', userId, ip: meta.ip, userAgent: meta.userAgent });
    return { enabled: false };
  }

  // ---------------------------------------------------------------- Step-up for sensitive actions

  async stepUpRequest(userId: string, meta: SessionMeta = {}) {
    const user = await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId } }));
    if (user.mfaEnabledAt) return { method: 'authenticator' as const };
    return { method: 'otp' as const, ...(await this.requestOtp(contactOf(user), meta, 'step_up', undefined, false, userId)) };
  }

  /** Re-checks the person (authenticator code if they have one, else a fresh SMS code) before a sensitive action. */
  async stepUpVerify(userId: string, sessionId: string, code: string, meta: SessionMeta = {}) {
    const user = await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId } }));
    if (user.mfaSecretEnc) await this.assertTotp(userId, decrypt(user.mfaSecretEnc), code, meta);
    else await this.checkOtp(contactOf(user), code, 'step_up', meta, userId);
    await this.db.system((tx) => tx.session.update({ where: { id: sessionId }, data: { stepUpAt: new Date() } }));
    await this.events.record({ type: 'step_up', userId, ip: meta.ip, userAgent: meta.userAgent, meta: { method: user.mfaSecretEnc ? 'authenticator' : 'otp' } });
    return { ok: true, validMinutes: Number(process.env.STEP_UP_MINUTES ?? 10) };
  }

  // ---------------------------------------------------------------- Who am I

  /** Who is signed in, and the clinic, role and workspace of this session (always from the database). */
  async me(userId: string, sessionId: string, clinicId?: string, role?: Role) {
    return this.db.system(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      const session = await tx.session.findUniqueOrThrow({ where: { id: sessionId } });
      const workspaces = await this.workspacesFor(tx, userId);
      const clinic = clinicId && role === Role.OWNER
        ? await tx.clinic.findUnique({ where: { id: clinicId }, select: { plan: true, trialEndsAt: true, paidUntil: true } })
        : null;
      const doctor = clinicId
        ? await tx.doctor.findFirst({ where: { clinicId, userId, active: true }, select: { id: true } })
        : null;
      const workspace = session.workspace ?? (session.clinicId ? Workspace.CLINIC : null);
      const prole = user.platformRole ?? (user.platformAdmin ? PlatformRole.SUPER : null);
      const open = workspace === Workspace.CLINIC ? workspaces.find((w) => w.kind === 'CLINIC' && w.clinicId === session.clinicId) : null;
      return {
        user: { id: user.id, mobile: user.mobile, name: user.name, email: user.email },
        /** How sign-in codes are sent right now (sms, or email until SMS is set up). */
        codeChannel: this.codeChannel(contactOf(user)),
        workspaces,
        workspace,
        clinics: workspaces.flatMap((w) => (w.kind === 'CLINIC' ? [{ id: w.clinicId, name: w.name, role: w.role, suspended: w.suspended, specialty: w.specialty }] : [])),
        platformAdmin: !!prole,
        platformRole: prole,
        mfa: { enabled: !!user.mfaEnabledAt, verified: !!session.mfaAt, required: !!user.mfaEnabledAt && !session.mfaAt },
        // Shown only if it is still one of this person's workspaces.
        preferredWorkspace: workspaces.some((w) => workspaceKey(w) === user.preferredWorkspace) ? user.preferredWorkspace : null,
        // Owners see a warning when the trial or paid period is ending or over.
        subscription: clinic ? { plan: planOf(clinic.plan).name, ...subscriptionStatus(clinic) } : null,
        doctorId: doctor?.id ?? null,
        /** Which login portal the open workspace belongs to. */
        portal: workspace === Workspace.PATIENT ? 'patient' : workspace === Workspace.ADMIN ? 'admin' : open?.kind === 'CLINIC' ? open.portal : null,
        accessCodeVerified: !!session.accessVerifiedAt,
        /** Passcode admin on their first sign-in: issue the administrator access code now. */
        adminAccessCodeSetupRequired: workspace === Workspace.ADMIN && !session.accessVerifiedAt && session.via === 'admin_passcode'
          ? await this.codes.adminBootstrapAllowed(userId) : false,
        clinicId: workspace === Workspace.CLINIC ? (clinicId ?? null) : null,
        role: workspace === Workspace.CLINIC ? (role ?? null) : null,
      };
    });
  }
}

/** First three parts of an IPv4 address or first four of IPv6: "the same network". */
function netPrefix(ip?: string): string | null {
  if (!ip) return null;
  const v4 = ip.replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) return v4.split('.').slice(0, 3).join('.') + '.';
  const parts = ip.split(':');
  return parts.length >= 4 ? parts.slice(0, 4).join(':') : ip;
}

/** Stable name of a workspace, for the saved "always open this one" choice. */
export function workspaceKey(o: WorkspaceOption): string {
  return o.kind === 'CLINIC' ? `CLINIC:${o.clinicId}` : o.kind;
}

/** The portal a login request names, with the old 'doctor' name read as clinic. */
export function normalizePortal(p?: PortalIntent | null): Exclude<PortalIntent, 'doctor'> | null {
  if (!p) return null;
  return p === 'doctor' ? 'clinic' : p;
}

/** True when a workspace belongs to the portal asked for. */
export function portalMatches(o: WorkspaceOption, intent: PortalIntent): boolean {
  const p = normalizePortal(intent);
  if (p === 'patient') return o.kind === 'PATIENT';
  if (p === 'admin') return o.kind === 'ADMIN';
  return o.kind === 'CLINIC' && o.portal === p;
}
