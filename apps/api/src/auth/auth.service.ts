import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { PrismaService } from '../db/prisma.service';
import { signToken } from '../common/auth';
import { env } from '../config/env';
import { Role } from '../../generated/prisma/enums';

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

  async verifyOtp(mobile: string, code: string) {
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
        include: { clinic: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'asc' },
      });
      const first = memberships[0];
      return {
        user: { id: user.id, mobile: user.mobile, name: user.name },
        clinics: memberships.map((m) => ({ id: m.clinic.id, name: m.clinic.name, role: m.role })),
        // With one clinic, sign straight in. With none, the token can only create a clinic.
        token: memberships.length === 1 ? signToken(user.id, first.clinicId, first.role) : signToken(user.id),
        clinicId: memberships.length === 1 ? first.clinicId : null,
        role: memberships.length === 1 ? first.role : null,
      };
    });
  }

  async switchClinic(userId: string, clinicId: string) {
    const m = await this.db.system((tx) =>
      tx.membership.findUnique({ where: { userId_clinicId: { userId, clinicId } } }),
    );
    if (!m || !m.active) throw new ForbiddenException('You are not a member of this clinic');
    return { token: signToken(userId, clinicId, m.role), clinicId, role: m.role };
  }

  /** Sign-up step 2: a signed-in user creates their clinic and becomes its owner. */
  async createClinic(userId: string, input: { clinicName: string; ownerName: string; city?: string; address?: string; phone?: string }) {
    return this.db.system(async (tx) => {
      const clinic = await tx.clinic.create({
        data: { name: input.clinicName, city: input.city, address: input.address, phone: input.phone },
      });
      await tx.user.update({ where: { id: userId }, data: { name: input.ownerName } });
      await tx.membership.create({ data: { userId, clinicId: clinic.id, role: Role.OWNER } });
      return { clinic, token: signToken(userId, clinic.id, Role.OWNER), role: Role.OWNER };
    });
  }

  async me(userId: string, clinicId?: string) {
    return this.db.system(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      const memberships = await tx.membership.findMany({
        where: { userId, active: true },
        include: { clinic: { select: { id: true, name: true } } },
      });
      const doctor = clinicId
        ? await tx.doctor.findFirst({ where: { clinicId, userId }, select: { id: true } })
        : null;
      return {
        user: { id: user.id, mobile: user.mobile, name: user.name },
        clinics: memberships.map((m) => ({ id: m.clinic.id, name: m.clinic.name, role: m.role })),
        doctorId: doctor?.id ?? null,
      };
    });
  }
}
