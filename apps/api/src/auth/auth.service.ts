import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { PrismaService } from '../db/prisma.service';
import { type SessionMeta, startSession } from '../common/auth';
import { env } from '../config/env';
import { Role } from '../../generated/prisma/enums';
import { planOf, subscriptionStatus, trialDays } from '../plans/plans';

const OTP_TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_CODES_PER_15_MIN = 5;

function hash(code: string, mobile: string): string {
  return createHash('sha256').update(`${mobile}:${code}:${env.jwtSecret}`).digest('hex');
}

/** Sends the OTP SMS. Swap in an SMS provider (e.g. MSG91, Gupshup) before launch. */
export interface OtpSender { send(mobile: string, code: string): Promise<void> }

@Injectable()
export class AuthService {
  private readonly log = new Logger(AuthService.name);
  private sender: OtpSender = {
    send: async (mobile) => this.log.warn(`No SMS provider configured; OTP for ${mobile.slice(0, 4)}****** not sent`),
  };

  constructor(private readonly db: PrismaService) {}

  async requestOtp(mobile: string): Promise<{ sent: true; devCode?: string }> {
    const recent = await this.db.system((tx) =>
      tx.otpCode.count({ where: { mobile, createdAt: { gt: new Date(Date.now() - 15 * 60 * 1000) } } }),
    );
    if (recent >= MAX_CODES_PER_15_MIN) {
      throw new HttpException('Too many codes requested. Try again in 15 minutes.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const code = String(randomInt(100000, 1000000));
    await this.db.system((tx) =>
      tx.otpCode.create({ data: { mobile, codeHash: hash(code, mobile), expiresAt: new Date(Date.now() + OTP_TTL_MS) } }),
    );
    if (env.otpDevMode) {
      this.log.log(`[dev] OTP for ${mobile}: ${code}`);
      return { sent: true, devCode: code };
    }
    await this.sender.send(mobile, code);
    return { sent: true };
  }

  async verifyOtp(mobile: string, code: string, meta: SessionMeta = {}) {
    const otp = await this.db.system((tx) =>
      tx.otpCode.findFirst({
        where: { mobile, consumedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      }),
    );
    if (!otp || otp.attempts >= MAX_ATTEMPTS) throw new BadRequestException('Code expired. Request a new one.');
    if (!timingSafeEqual(Buffer.from(otp.codeHash), Buffer.from(hash(code, mobile)))) {
      // Committed on its own so the failed attempt counts even though we throw.
      await this.db.system((tx) => tx.otpCode.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } }));
      throw new BadRequestException('Wrong code');
    }

    return this.db.system(async (tx) => {
      // Consume atomically so the same code cannot sign in twice.
      const consumed = await tx.otpCode.updateMany({ where: { id: otp.id, consumedAt: null }, data: { consumedAt: new Date() } });
      if (consumed.count !== 1) throw new BadRequestException('Code expired. Request a new one.');

      const user = await tx.user.upsert({ where: { mobile }, create: { mobile }, update: {} });
      const memberships = await tx.membership.findMany({
        where: { userId: user.id, active: true },
        include: { clinic: { select: { id: true, name: true, suspendedAt: true, specialty: true } } },
        orderBy: { createdAt: 'asc' },
      });
      const first = memberships[0];
      // With one clinic (that is not paused), sign straight in. Otherwise the session has no clinic yet.
      const direct = memberships.length === 1 && !first.clinic.suspendedAt && !user.platformAdmin;
      const token = await startSession(tx, user.id, direct ? first.clinicId : null, meta);
      return {
        user: { id: user.id, mobile: user.mobile, name: user.name },
        clinics: memberships.map((m) => ({ id: m.clinic.id, name: m.clinic.name, role: m.role, suspended: !!m.clinic.suspendedAt, specialty: m.clinic.specialty })),
        platformAdmin: user.platformAdmin,
        token,
        clinicId: direct ? first.clinicId : null,
        role: direct ? first.role : null,
      };
    });
  }

  /** Moves this device to another clinic: the old session ends and a new one starts. */
  async switchClinic(userId: string, sessionId: string, clinicId: string, meta: SessionMeta = {}) {
    return this.db.system(async (tx) => {
      const m = await tx.membership.findUnique({ where: { userId_clinicId: { userId, clinicId } }, include: { clinic: { select: { suspendedAt: true } } } });
      if (!m || !m.active) throw new ForbiddenException('You are not a member of this clinic');
      if (m.clinic.suspendedAt) throw new ForbiddenException("This clinic's account is paused. Please contact support.");
      await tx.session.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
      return { token: await startSession(tx, userId, clinicId, meta), clinicId, role: m.role };
    });
  }

  async logout(sessionId: string) {
    await this.db.system((tx) => tx.session.update({ where: { id: sessionId }, data: { revokedAt: new Date() } }));
    return { ok: true };
  }

  /** This user's signed-in devices. */
  async sessions(userId: string, currentId: string) {
    const rows = await this.db.system((tx) =>
      tx.session.findMany({
        where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { lastSeenAt: 'desc' },
        select: { id: true, clinicId: true, ip: true, userAgent: true, createdAt: true, lastSeenAt: true },
      }),
    );
    return rows.map((r) => ({ ...r, current: r.id === currentId }));
  }

  /** Sign out one of your own devices, or all others when id is 'others'. */
  async revoke(userId: string, currentId: string, id: string) {
    const where = id === 'others'
      ? { userId, revokedAt: null, id: { not: currentId } }
      : { userId, revokedAt: null, id };
    const { count } = await this.db.system((tx) => tx.session.updateMany({ where, data: { revokedAt: new Date() } }));
    if (id !== 'others' && count === 0) throw new NotFoundException('Session not found');
    return { signedOut: count };
  }

  /** Sign-up step 2: a signed-in user creates their clinic and becomes its owner. */
  async createClinic(userId: string, sessionId: string, input: { clinicName: string; ownerName: string; city?: string; address?: string; phone?: string; specialty?: string }, meta: SessionMeta = {}) {
    return this.db.system(async (tx) => {
      const clinic = await tx.clinic.create({
        // New clinics try the Clinic plan free; platform admin moves them to a paid plan.
        data: {
          name: input.clinicName, city: input.city, address: input.address, phone: input.phone, specialty: input.specialty ?? 'general',
          plan: 'clinic', trialEndsAt: new Date(Date.now() + trialDays() * 86_400_000),
        },
      });
      await tx.user.update({ where: { id: userId }, data: { name: input.ownerName } });
      await tx.membership.create({ data: { userId, clinicId: clinic.id, role: Role.OWNER } });
      await tx.session.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
      return { clinic, token: await startSession(tx, userId, clinic.id, meta), role: Role.OWNER };
    });
  }

  /** Who is signed in, and the clinic and role of this session (always from the database). */
  async me(userId: string, clinicId?: string, role?: Role) {
    return this.db.system(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      const memberships = await tx.membership.findMany({
        where: { userId, active: true },
        include: { clinic: { select: { id: true, name: true, suspendedAt: true, specialty: true } } },
      });
      const clinic = clinicId && role === Role.OWNER
        ? await tx.clinic.findUnique({ where: { id: clinicId }, select: { plan: true, trialEndsAt: true, paidUntil: true } })
        : null;
      const doctor = clinicId
        ? await tx.doctor.findFirst({ where: { clinicId, userId }, select: { id: true } })
        : null;
      return {
        user: { id: user.id, mobile: user.mobile, name: user.name },
        clinics: memberships.map((m) => ({ id: m.clinic.id, name: m.clinic.name, role: m.role, suspended: !!m.clinic.suspendedAt, specialty: m.clinic.specialty })),
        platformAdmin: user.platformAdmin,
        // Owners see a warning when the trial or paid period is ending or over.
        subscription: clinic ? { plan: planOf(clinic.plan).name, ...subscriptionStatus(clinic) } : null,
        doctorId: doctor?.id ?? null,
        clinicId: clinicId ?? null,
        role: role ?? null,
      };
    });
  }
}
