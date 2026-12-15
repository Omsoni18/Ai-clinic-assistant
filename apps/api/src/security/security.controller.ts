import { Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Auth, type AuthContext, refuseInPatientPortal, Roles, UserOnly, type UserOnlyContext } from '../common/auth';
import { PrismaService } from '../db/prisma.service';
import { maskMobile } from './security-events.service';

type Req_ = { auth: UserOnlyContext };

const SIGN_IN_TYPES = ['login_success', 'workspace_opened', 'login_failed', 'otp_locked', 'new_device', 'suspicious_login', 'logout'];

/**
 * Security Center: every person's own sign-in history, devices, failed attempts and alerts,
 * whatever portal they use. Clinic owners also get their clinic's view (staff sign-ins inside
 * the clinic, emergency record access, support access).
 */
@Controller('security')
export class SecurityController {
  constructor(private readonly db: PrismaService) {}

  @UserOnly() @Get('overview')
  overview(@Req() req: Req_) {
    refuseInPatientPortal(req.auth);
    const { userId, sessionId } = req.auth;
    return this.db.system(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      const session = await tx.session.findUniqueOrThrow({ where: { id: sessionId } });
      const since = new Date(Date.now() - 30 * 86_400_000);
      const [events, sessions, failed30d, recoveryLeft] = await Promise.all([
        tx.securityEvent.findMany({ where: { userId }, orderBy: { at: 'desc' }, take: 60 }),
        tx.session.findMany({
          where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
          orderBy: { lastSeenAt: 'desc' },
          select: { id: true, workspace: true, clinicId: true, ip: true, userAgent: true, createdAt: true, lastSeenAt: true, mfaAt: true },
        }),
        tx.securityEvent.count({ where: { userId, type: { in: ['login_failed', 'step_up_failed', 'mfa_failed'] }, at: { gt: since } } }),
        tx.mfaRecoveryCode.count({ where: { userId, usedAt: null } }),
      ]);
      const logins = events.filter((e) => e.type === 'login_success');
      // The previous sign-in, not this one.
      const lastLogin = logins.find((e) => e.at.getTime() < session.createdAt.getTime() - 1000) ?? logins[1] ?? null;
      const clinics = await tx.clinic.findMany({ where: { id: { in: sessions.flatMap((s) => (s.clinicId ? [s.clinicId] : [])) } }, select: { id: true, name: true } });
      return {
        account: {
          mobile: maskMobile(user.mobile),
          mfaEnabled: !!user.mfaEnabledAt,
          mfaEnabledAt: user.mfaEnabledAt,
          recoveryCodesLeft: user.mfaEnabledAt ? recoveryLeft : null,
          platformRole: user.platformRole,
        },
        thisSession: {
          id: session.id,
          workspace: session.workspace,
          signedInAt: session.createdAt,
          otpVerified: true,
          mfaVerifiedAt: session.mfaAt,
          stepUpAt: session.stepUpAt,
          expiresAt: session.expiresAt,
        },
        lastLogin: lastLogin ? { at: lastLogin.at, ip: lastLogin.ip, userAgent: lastLogin.userAgent } : null,
        failedAttempts30d: failed30d,
        alerts: events.filter((e) => e.severity !== 'info' && !e.acknowledgedAt).map(shape),
        activity: events.filter((e) => SIGN_IN_TYPES.includes(e.type) || e.type.startsWith('mfa_') || e.type.startsWith('step_up') || e.type === 'session_revoked').map(shape),
        sessions: sessions.map((s) => ({ ...s, clinic: clinics.find((c) => c.id === s.clinicId)?.name ?? null, current: s.id === sessionId })),
      };
    });
  }

  /** "This was me": the alert stays in the history but stops showing as open. Own alerts only. */
  @UserOnly() @Post('alerts/:id/ack') @HttpCode(200)
  ack(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    refuseInPatientPortal(req.auth);
    return this.db.system(async (tx) => {
      const { count } = await tx.securityEvent.updateMany({ where: { id, userId: req.auth.userId, acknowledgedAt: null }, data: { acknowledgedAt: new Date() } });
      if (!count) throw new NotFoundException('Alert not found');
      return { ok: true };
    });
  }

  /** Owner's view of this clinic: staff sign-ins here, emergency record access, support access. */
  @Roles() @Get('clinic')
  clinic(@Auth() auth: AuthContext) {
    return this.db.system(async (tx) => {
      const members = await tx.membership.findMany({ where: { clinicId: auth.clinicId }, select: { userId: true, role: true, active: true, user: { select: { name: true } } } });
      const events = await tx.securityEvent.findMany({ where: { clinicId: auth.clinicId }, orderBy: { at: 'desc' }, take: 200 });
      const sessions = await tx.session.findMany({
        where: { clinicId: auth.clinicId, revokedAt: null, expiresAt: { gt: new Date() } },
        select: { userId: true, lastSeenAt: true, ip: true, userAgent: true },
        orderBy: { lastSeenAt: 'desc' },
      });
      const who = (id: string | null) => {
        const m = members.find((x) => x.userId === id);
        return m ? { name: m.user.name, role: m.role } : null;
      };
      return {
        events: events.map((e) => ({ ...shape(e), user: who(e.userId) })),
        emergencyAccess: events.filter((e) => e.type === 'break_glass').map((e) => ({ at: e.at, user: who(e.userId), reason: (e.meta as { reason?: string } | null)?.reason ?? '' })),
        activeStaffSessions: sessions.map((s) => ({ ...s, user: who(s.userId) })),
      };
    });
  }
}

function shape(e: { id: string; type: string; severity: string; at: Date; ip: string | null; userAgent: string | null; meta: unknown; acknowledgedAt: Date | null }) {
  return { id: e.id, type: e.type, severity: e.severity, at: e.at, ip: e.ip, userAgent: e.userAgent, meta: e.meta, acknowledgedAt: e.acknowledgedAt };
}
