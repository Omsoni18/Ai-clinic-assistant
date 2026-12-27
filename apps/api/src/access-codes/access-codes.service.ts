import {
  BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService, type Tx } from '../db/prisma.service';
import type { SessionMeta } from '../common/auth';
import { env } from '../config/env';
import { RateLimitService } from '../security/rate-limit.service';
import { maskContact, SecurityEventsService } from '../security/security-events.service';
import { AccessCodeKind, AccessCodeType, Role } from '../../generated/prisma/enums';
import type { AccessCode } from '../../generated/prisma/client';
import {
  type CodeType, codeTypeFor, hashCode, INVALID_CODE, newCode, normalize, orgPortal, PORTAL_DENIED, portalLabel,
} from './codes';

const MIN15 = 15 * 60_000;
const DAY = 86_400_000;

/** Default lifetimes. Admins can choose others when they make a code. */
export const DEFAULT_DAYS = { LOGIN: 365, INVITE: 7, ADMIN: 180 } as const;

/** Who makes a change. Null for the server command line. */
export interface Actor { userId: string | null; ip?: string }

export type Verified = { code: AccessCode; clinicId: string | null; role: Role | null; redeemed: boolean };

const userKey = (userId: string) => createHash('sha256').update(`acode:${userId}`).digest('hex').slice(0, 32);

/** Fields safe to show in lists. Never the hash. */
export function view(c: AccessCode, now = Date.now()) {
  const status = c.revokedAt ? (c.revokedReason === 'redeemed' ? 'used' : c.revokedReason === 'rotated' ? 'rotated' : 'revoked')
    : c.expiresAt && c.expiresAt.getTime() <= now ? 'expired'
      : c.maxUses !== null && c.useCount >= c.maxUses ? 'used'
        : 'active';
  return {
    id: c.id, type: c.type, kind: c.kind, hint: `…${c.hint}`, clinicId: c.clinicId, userId: c.userId,
    inviteMobile: c.inviteMobile ? `+91 ••••••${c.inviteMobile.slice(-4)}` : null, inviteRole: c.inviteRole, label: c.label,
    expiresAt: c.expiresAt, maxUses: c.maxUses, useCount: c.useCount, failedCount: c.failedCount, lastUsedAt: c.lastUsedAt,
    revokedAt: c.revokedAt, revokedReason: c.revokedReason, createdAt: c.createdAt, status,
  };
}

/**
 * Hospital, clinic and administrator access codes: made, checked, revoked and rotated here only.
 *
 * - A code is random (80 bits), shown once when made, and stored only as a keyed hash.
 * - Each code has a type (HOSPITAL, CLINIC, ADMIN) and is accepted only by its own portal.
 * - An organisation's LOGIN code opens it only for people who are already its members.
 * - An INVITE code is one-time: it adds the person to the organisation with its role, then stops.
 * - An ADMIN code belongs to one administrator and is checked with the admin passcode and authenticator.
 * - Every use and every failed try is written to access_code_events; failures are rate-limited.
 */
@Injectable()
export class AccessCodesService {
  constructor(
    private readonly db: PrismaService,
    private readonly limits: RateLimitService,
    private readonly events: SecurityEventsService,
  ) {}

  // ------------------------------------------------------------------ making codes

  private async insert(tx: Tx, data: {
    type: CodeType; kind: AccessCodeKind; clinicId?: string | null; userId?: string | null; inviteMobile?: string | null;
    inviteRole?: Role | null; label?: string | null; days?: number | null; maxUses?: number | null; createdById?: string | null;
  }) {
    const plain = newCode(data.type);
    const n = normalize(plain, data.type)!;
    const row = await tx.accessCode.create({
      data: {
        type: data.type as AccessCodeType, kind: data.kind, codeHash: hashCode(n), hint: n.slice(-4),
        clinicId: data.clinicId ?? null, userId: data.userId ?? null, inviteMobile: data.inviteMobile ?? null,
        inviteRole: data.inviteRole ?? null, label: data.label ?? null, maxUses: data.maxUses ?? null,
        expiresAt: data.days ? new Date(Date.now() + data.days * DAY) : null, createdById: data.createdById ?? null,
      },
    });
    return { row, plain };
  }

  private log(tx: Tx, e: { codeId?: string | null; type?: CodeType | null; clinicId?: string | null; userId?: string | null; actorId?: string | null; action: string; ip?: string; meta?: Record<string, unknown> }) {
    return tx.accessCodeEvent.create({
      data: {
        codeId: e.codeId ?? null, type: (e.type as AccessCodeType) ?? null, clinicId: e.clinicId ?? null, userId: e.userId ?? null,
        actorId: e.actorId ?? null, action: e.action, ip: e.ip?.slice(0, 64), meta: e.meta as never,
      },
    });
  }

  private async org(tx: Tx, clinicId: string) {
    const org = await tx.clinic.findUnique({ where: { id: clinicId }, select: { id: true, name: true, specialty: true, facilityType: true } });
    if (!org) throw new NotFoundException('Organisation not found');
    return org;
  }

  /** The code type an organisation's staff use: HOSPITAL, CLINIC or CLIENT. */
  async typeOf(tx: Tx, clinicId: string): Promise<'HOSPITAL' | 'CLINIC' | 'CLIENT'> {
    return codeTypeFor(orgPortal(await this.org(tx, clinicId)));
  }

  private async requireType(tx: Tx, clinicId: string, want?: CodeType) {
    // Holds the organisation until this transaction ends, so a code is never added to an
    // organisation that is being deleted (admin_delete_organisation locks it FOR UPDATE).
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM clinics WHERE id = ${clinicId}::uuid FOR SHARE`;
    if (!locked.length) throw new NotFoundException('Organisation not found');
    const type = await this.typeOf(tx, clinicId);
    if (want && want !== type) {
      throw new BadRequestException(`This organisation is a ${portalLabel(orgPortal(await this.org(tx, clinicId)))}: use a ${type.toLowerCase()} code.`);
    }
    return type;
  }

  /**
   * Makes a new sign-in code for an organisation and retires the one before it (rotation), in
   * one transaction. Sessions already open stay open; use revoke to end them as well.
   */
  async rotateOrgCode(actor: Actor, clinicId: string, opts: { days?: number | null } = {}, tx?: Tx) {
    const run = async (t: Tx) => {
      const type = await this.requireType(t, clinicId);
      const days = opts.days === undefined ? DEFAULT_DAYS.LOGIN : opts.days;
      const { row, plain } = await this.insert(t, { type, kind: AccessCodeKind.LOGIN, clinicId, days, createdById: actor.userId });
      const old = await t.accessCode.findMany({ where: { clinicId, kind: AccessCodeKind.LOGIN, revokedAt: null, id: { not: row.id } }, select: { id: true } });
      if (old.length) {
        await t.accessCode.updateMany({
          where: { id: { in: old.map((o) => o.id) } },
          data: { revokedAt: new Date(), revokedById: actor.userId, revokedReason: 'rotated', replacedById: row.id },
        });
        for (const o of old) await this.log(t, { codeId: o.id, type, clinicId, actorId: actor.userId, action: 'rotated', ip: actor.ip, meta: { replacedBy: row.id } });
      }
      await this.log(t, { codeId: row.id, type, clinicId, actorId: actor.userId, action: 'created', ip: actor.ip, meta: { kind: 'LOGIN', days } });
      return { code: plain, ...view(row) };
    };
    return tx ? run(tx) : this.db.system(run);
  }

  /** One-time invitation into an organisation. Owners may not be invited by an organisation; only by platform admin. */
  async createInvite(actor: Actor, input: { clinicId: string; role: Role; mobile?: string | null; days?: number; label?: string | null; type?: CodeType }, opts: { byOwner?: boolean } = {}, tx?: Tx) {
    if (opts.byOwner && input.role === Role.OWNER) throw new ForbiddenException('Only the platform team can invite another owner.');
    const run = async (t: Tx) => {
      const type = await this.requireType(t, input.clinicId, input.type);
      const days = input.days ?? DEFAULT_DAYS.INVITE;
      const { row, plain } = await this.insert(t, {
        type, kind: AccessCodeKind.INVITE, clinicId: input.clinicId, inviteMobile: input.mobile ?? null, inviteRole: input.role,
        label: input.label ?? null, days, maxUses: 1, createdById: actor.userId,
      });
      await this.log(t, { codeId: row.id, type, clinicId: input.clinicId, actorId: actor.userId, action: 'created', ip: actor.ip, meta: { kind: 'INVITE', role: input.role, days, forMobile: !!input.mobile, byOwner: !!opts.byOwner } });
      return { code: plain, ...view(row) };
    };
    return tx ? run(tx) : this.db.system(run);
  }

  /** An administrator's own access code. Making a new one retires their old ones. */
  async issueAdminCode(actor: Actor, adminUserId: string, opts: { days?: number; reason?: string } = {}, tx?: Tx) {
    const run = async (t: Tx) => {
      const days = opts.days ?? DEFAULT_DAYS.ADMIN;
      const { row, plain } = await this.insert(t, { type: 'ADMIN', kind: AccessCodeKind.LOGIN, userId: adminUserId, days, createdById: actor.userId });
      await t.accessCode.updateMany({
        where: { type: AccessCodeType.ADMIN, userId: adminUserId, revokedAt: null, id: { not: row.id } },
        data: { revokedAt: new Date(), revokedById: actor.userId, revokedReason: 'rotated', replacedById: row.id },
      });
      await this.log(t, { codeId: row.id, type: 'ADMIN', userId: adminUserId, actorId: actor.userId, action: 'created', ip: actor.ip, meta: { days, reason: opts.reason ?? 'issued' } });
      return { code: plain, ...view(row) };
    };
    return tx ? run(tx) : this.db.system(run);
  }

  /**
   * Revokes a code for good. Sessions opened with it are signed out too. `scope` limits an
   * organisation owner to their own organisation's codes.
   */
  async revoke(actor: Actor, codeId: string, reason = 'revoked', scope?: { clinicId: string }) {
    return this.db.system(async (tx) => {
      const c = await tx.accessCode.findUnique({ where: { id: codeId } });
      if (!c || (scope && c.clinicId !== scope.clinicId)) throw new NotFoundException('Code not found');
      if (scope && c.type === AccessCodeType.ADMIN) throw new NotFoundException('Code not found');
      if (c.revokedAt) return view(c);
      const row = await tx.accessCode.update({ where: { id: c.id }, data: { revokedAt: new Date(), revokedById: actor.userId, revokedReason: 'revoked' } });
      const ended = await tx.session.updateMany({ where: { accessCodeId: c.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'access_code_revoked' } });
      await this.log(tx, { codeId: c.id, type: c.type, clinicId: c.clinicId, userId: c.userId, actorId: actor.userId, action: 'revoked', ip: actor.ip, meta: { reason, sessionsEnded: ended.count } });
      return view(row);
    });
  }

  /** Replaces a code with a new one of the same kind and settings (regenerate). */
  async regenerate(actor: Actor, codeId: string, scope?: { clinicId: string }) {
    const c = await this.db.system((tx) => tx.accessCode.findUnique({ where: { id: codeId } }));
    if (!c || (scope && (c.clinicId !== scope.clinicId || c.type === AccessCodeType.ADMIN))) throw new NotFoundException('Code not found');
    const days = c.expiresAt ? Math.max(1, Math.round((c.expiresAt.getTime() - c.createdAt.getTime()) / DAY)) : null;
    if (c.type === AccessCodeType.ADMIN) return this.issueAdminCode(actor, c.userId!, { days: days ?? undefined, reason: 'regenerated' });
    if (c.kind === AccessCodeKind.LOGIN) return this.rotateOrgCode(actor, c.clinicId!, { days });
    return this.db.system(async (tx) => {
      if (!c.revokedAt) {
        await tx.accessCode.update({ where: { id: c.id }, data: { revokedAt: new Date(), revokedById: actor.userId, revokedReason: 'rotated' } });
        await this.log(tx, { codeId: c.id, type: c.type, clinicId: c.clinicId, actorId: actor.userId, action: 'rotated', ip: actor.ip });
      }
      return this.createInvite(actor, { clinicId: c.clinicId!, role: c.inviteRole ?? Role.RECEPTIONIST, mobile: c.inviteMobile, days: days ?? DEFAULT_DAYS.INVITE, label: c.label }, { byOwner: !!scope }, tx);
    });
  }

  // ------------------------------------------------------------------ checking codes

  private async assertNotLocked(userId: string, ip?: string) {
    await this.limits.enforce(`acode-ip:${ip ?? 'unknown'}`, env.accessCodeIpTriesPer15Min, MIN15, 'Too many access code tries from this network. Try again in 15 minutes.');
    if ((await this.limits.peek(`acode-fail:${userKey(userId)}`, MIN15)) >= env.accessCodeFailuresBeforeLock) {
      throw new HttpException({ message: 'Too many wrong access codes. Try again in 15 minutes.', code: 'LOCKED' }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private async fail(userId: string, mobile: string, type: CodeType, reason: string, meta: SessionMeta, code?: AccessCode | null, deny = false): Promise<never> {
    const fails = await this.limits.hit(`acode-fail:${userKey(userId)}`, MIN15);
    await this.db.system(async (tx) => {
      if (code) await tx.accessCode.update({ where: { id: code.id }, data: { failedCount: { increment: 1 } } });
      await this.log(tx, { codeId: code?.id, type, clinicId: code?.clinicId, userId, action: 'verify_failed', ip: meta.ip, meta: { reason, portal: type, codeType: code?.type ?? null } });
    });
    await this.events.record({
      type: 'access_code_failed', severity: fails >= env.accessCodeFailuresBeforeLock ? 'warn' : 'info', userId, mobile,
      clinicId: code?.clinicId ?? null, ip: meta.ip, userAgent: meta.userAgent, deviceHash: meta.deviceHash, meta: { portal: type, reason },
    });
    if (deny) throw new ForbiddenException({ message: PORTAL_DENIED, code: 'PORTAL_DENIED' });
    throw new ForbiddenException({ message: INVALID_CODE, code: 'INVALID_ACCESS_CODE' });
  }

  /**
   * Checks a code typed into the Hospital, Clinic or Administrator portal by a person who has
   * already proved their number (OTP) or passcode. Returns the organisation it opens. A one-time
   * invitation is redeemed here: the person becomes a member with its role (existing roles in
   * other organisations, and an existing membership here, are never changed).
   */
  async verify(input: { type: CodeType; code: string; userId: string; mobile: string }, meta: SessionMeta = {}): Promise<Verified> {
    const { type, userId, mobile } = input;
    await this.assertNotLocked(userId, meta.ip);
    const n = normalize(input.code, type);
    if (!n) return this.fail(userId, mobile, type, 'malformed', meta);
    const code = await this.db.system((tx) => tx.accessCode.findUnique({ where: { codeHash: hashCode(n) } }));
    if (!code) return this.fail(userId, mobile, type, 'unknown', meta);
    // A hospital code never opens a clinic, a clinic code never opens admin, and so on.
    if (code.type !== type) return this.fail(userId, mobile, type, 'wrong_type', meta, code);
    if (code.revokedAt) return this.fail(userId, mobile, type, code.revokedReason === 'redeemed' ? 'used' : 'revoked', meta, code);
    if (code.expiresAt && code.expiresAt.getTime() <= Date.now()) return this.fail(userId, mobile, type, 'expired', meta, code);
    if (code.maxUses !== null && code.useCount >= code.maxUses) return this.fail(userId, mobile, type, 'used', meta, code);

    if (type === 'ADMIN') {
      if (code.userId !== userId) return this.fail(userId, mobile, type, 'not_this_admin', meta, code);
      await this.used(code, userId, meta);
      return { code, clinicId: null, role: null, redeemed: false };
    }

    if (code.kind === AccessCodeKind.INVITE) {
      if (code.inviteMobile && code.inviteMobile !== mobile) return this.fail(userId, mobile, type, 'invite_for_other_number', meta, code, true);
      const out = await this.db.system(async (tx) => {
        // One conditional update claims the invitation, so it cannot be redeemed twice in parallel.
        const claimed = await tx.accessCode.updateMany({
          where: { id: code.id, revokedAt: null, useCount: { lt: code.maxUses ?? 1 } },
          data: { useCount: { increment: 1 }, lastUsedAt: new Date(), revokedAt: new Date(), revokedReason: 'redeemed' },
        });
        if (claimed.count !== 1) return null;
        const existing = await tx.membership.findUnique({ where: { userId_clinicId: { userId, clinicId: code.clinicId! } } });
        let role = existing?.role ?? code.inviteRole ?? Role.RECEPTIONIST;
        if (!existing) await tx.membership.create({ data: { userId, clinicId: code.clinicId!, role } });
        else if (!existing.active) {
          await tx.membership.update({ where: { id: existing.id }, data: { active: true, role: code.inviteRole ?? existing.role } });
          role = code.inviteRole ?? existing.role;
        }
        await this.log(tx, { codeId: code.id, type, clinicId: code.clinicId, userId, action: 'redeemed', ip: meta.ip, meta: { role, alreadyMember: !!existing?.active } });
        return role;
      });
      if (!out) return this.fail(userId, mobile, type, 'used', meta, code);
      await this.limits.reset(`acode-fail:${userKey(userId)}`);
      return { code, clinicId: code.clinicId, role: out, redeemed: true };
    }

    // The organisation's sign-in code: only for its active members.
    const m = await this.db.system((tx) => tx.membership.findUnique({ where: { userId_clinicId: { userId, clinicId: code.clinicId! } } }));
    if (!m || !m.active) return this.fail(userId, mobile, type, 'not_a_member', meta, code, true);
    await this.used(code, userId, meta);
    return { code, clinicId: code.clinicId, role: m.role, redeemed: false };
  }

  private async used(code: AccessCode, userId: string, meta: SessionMeta) {
    await this.db.system(async (tx) => {
      await tx.accessCode.update({ where: { id: code.id }, data: { useCount: { increment: 1 }, lastUsedAt: new Date() } });
      await this.log(tx, { codeId: code.id, type: code.type, clinicId: code.clinicId, userId, action: 'used', ip: meta.ip });
    });
    await this.limits.reset(`acode-fail:${userKey(userId)}`);
  }

  /**
   * True when the organisation has a sign-in code that still works and is of the type its staff
   * use now (a clinic that became a hospital needs a hospital code).
   */
  async hasActiveLoginCode(clinicId: string, tx?: Tx) {
    const run = async (t: Tx) => {
      const type = await this.typeOf(t, clinicId);
      return (await t.accessCode.count({
        where: { clinicId, type, kind: AccessCodeKind.LOGIN, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      })) > 0;
    };
    return tx ? run(tx) : this.db.system(run);
  }

  /** Which of these organisations have a sign-in code that works, by the same rule, in one query. */
  async withActiveLoginCode(tx: Tx, orgs: { id: string; specialty: string; facilityType: string }[]): Promise<Set<string>> {
    const codes = await tx.accessCode.findMany({
      where: {
        clinicId: { in: orgs.map((o) => o.id) }, kind: AccessCodeKind.LOGIN, revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { clinicId: true, type: true },
    });
    const have = new Set(codes.map((c) => `${c.clinicId}:${c.type}`));
    return new Set(orgs.filter((o) => have.has(`${o.id}:${codeTypeFor(orgPortal(o))}`)).map((o) => o.id));
  }

  /** Organisations with no working sign-in code of their type. */
  async orgsMissingCode() {
    return this.db.system(async (tx) => {
      const orgs = await tx.clinic.findMany({ select: { id: true, name: true, city: true, specialty: true, facilityType: true }, orderBy: { createdAt: 'asc' } });
      const have = await this.withActiveLoginCode(tx, orgs);
      return orgs.filter((o) => !have.has(o.id)).map((o) => ({ id: o.id, name: o.name, city: o.city, portal: orgPortal(o) }));
    });
  }

  /**
   * Gives every organisation without a working sign-in code its own new one (hospital, clinic or
   * client, by what the organisation is). Each code is returned this one time, to hand to that
   * organisation's owner. Organisations that already have a code are left alone.
   */
  async issueMissing(actor: Actor, opts: { days?: number | null } = {}) {
    const missing = await this.orgsMissingCode();
    const issued: { clinicId: string; name: string; city: string | null; portal: string; type: string; code: string; hint: string; expiresAt: Date | null }[] = [];
    for (const o of missing) {
      const c = await this.rotateOrgCode(actor, o.id, opts);
      issued.push({ clinicId: o.id, name: o.name, city: o.city, portal: o.portal, type: c.type, code: c.code, hint: c.hint, expiresAt: c.expiresAt });
    }
    return issued;
  }

  // ------------------------------------------------------------------ administrator bootstrap

  /**
   * True when this administrator may be given a code at sign-in: they never had one, or a
   * deployment reset (ADMIN_ACCESS_CODE_RESET_AT) is newer than their newest code.
   */
  async adminBootstrapAllowed(userId: string) {
    const last = await this.db.system((tx) => tx.accessCode.findFirst({ where: { type: AccessCodeType.ADMIN, userId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }));
    if (!last) return true;
    const reset = env.adminAccessCodeResetAt;
    return !!reset && reset.getTime() <= Date.now() && last.createdAt.getTime() < reset.getTime();
  }

  // ------------------------------------------------------------------ lists

  async list(filter: { type?: CodeType; clinicId?: string; status?: string; kind?: AccessCodeKind } = {}) {
    const rows = await this.db.system((tx) => tx.accessCode.findMany({
      where: { type: filter.type as AccessCodeType | undefined, clinicId: filter.clinicId, kind: filter.kind },
      orderBy: { createdAt: 'desc' }, take: 300,
    }));
    const clinics = await this.db.system((tx) => tx.clinic.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.clinicId).filter((x): x is string => !!x))] } },
      select: { id: true, name: true, city: true },
    }));
    const byId = new Map(clinics.map((c) => [c.id, c]));
    const out = rows.map((r) => ({ ...view(r), organisation: r.clinicId ? byId.get(r.clinicId) ?? null : null }));
    return filter.status ? out.filter((r) => r.status === filter.status) : out;
  }

  async history(filter: { codeId?: string; clinicId?: string; limit?: number } = {}) {
    const rows = await this.db.system((tx) => tx.accessCodeEvent.findMany({
      where: { codeId: filter.codeId, clinicId: filter.clinicId },
      orderBy: { at: 'desc' }, take: Math.min(filter.limit ?? 100, 500),
    }));
    const users = await this.db.system((tx) => tx.user.findMany({
      where: { id: { in: [...new Set(rows.flatMap((r) => [r.userId, r.actorId]).filter((x): x is string => !!x))] } },
      select: { id: true, name: true, mobile: true, email: true },
    }));
    const who = new Map(users.map((u) => [u.id, { name: u.name, mobile: u.mobile ? `+91 ••••••${u.mobile.slice(-4)}` : maskContact(u) }]));
    return rows.map((r) => ({ ...r, user: r.userId ? who.get(r.userId) ?? null : null, actor: r.actorId ? who.get(r.actorId) ?? null : null }));
  }
}
