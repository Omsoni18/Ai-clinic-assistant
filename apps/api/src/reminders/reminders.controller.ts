import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { Auth, type AuthContext, Roles } from '../common/auth';
import { parse } from '../common/validate';
import { PrismaService } from '../db/prisma.service';
import { ReminderStatus, Role } from '../../generated/prisma/enums';

@Controller('reminders')
export class RemindersController {
  constructor(private readonly db: PrismaService) {}

  /** Recent automatic reminders for the front desk: who got what, and what failed. */
  @Roles(Role.RECEPTIONIST) @Get()
  list(@Auth() auth: AuthContext, @Query() q: unknown) {
    const { status } = parse(z.object({ status: z.enum(ReminderStatus).optional() }), q);
    return this.db.tenant(auth.clinicId, (tx) =>
      tx.reminder.findMany({
        where: { clinicId: auth.clinicId, ...(status ? { status } : {}) },
        orderBy: { createdAt: 'desc' },
        take: 200,
        select: {
          id: true, kind: true, status: true, error: true, createdAt: true, sentAt: true,
          patient: { select: { id: true, name: true, mobile: true } },
          appointment: { select: { id: true, startsAt: true, status: true, confirmedAt: true, doctor: { select: { name: true } } } },
          prescription: { select: { followUpDate: true, doctor: { select: { name: true } } } },
        },
      }),
    );
  }
}
