import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Auth, type AuthContext, Roles } from '../common/auth';
import { dateSchema, parse } from '../common/validate';
import { istDate } from '../common/time';
import { Idempotent } from '../idempotency/idempotency.interceptor';
import { PrismaService } from '../db/prisma.service';
import { AppointmentSource, AppointmentStatus, Role } from '../../generated/prisma/enums';
import { AppointmentsService } from './appointments.service';
import { WaitlistService } from '../waitlist/waitlist.service';

const FRONT = [Role.RECEPTIONIST, Role.DOCTOR, Role.NURSE] as const;

@Controller('appointments')
export class AppointmentsController {
  constructor(
    private readonly db: PrismaService,
    private readonly appts: AppointmentsService,
    private readonly waitlist: WaitlistService,
  ) {}

  @Roles(...FRONT) @Get('slots')
  slots(@Auth() auth: AuthContext, @Query() q: unknown) {
    const { doctorId, date } = parse(z.object({ doctorId: z.uuid(), date: dateSchema }), q);
    return this.db.tenant(auth.clinicId, (tx) => this.appts.slots(tx, auth.clinicId, doctorId, date));
  }

  @Roles(...FRONT) @Get('queue')
  queue(@Auth() auth: AuthContext, @Query() q: unknown) {
    const { date, doctorId } = parse(z.object({ date: dateSchema.optional(), doctorId: z.uuid().optional() }), q);
    return this.db.tenant(auth.clinicId, (tx) => this.appts.queue(tx, auth.clinicId, date ?? istDate(), doctorId));
  }

  /** Day, week and month calendar. At most 42 days (six weeks) per request. */
  @Roles(...FRONT) @Get('calendar')
  calendar(@Auth() auth: AuthContext, @Query() q: unknown) {
    const { from, to, doctorId } = parse(
      z.object({ from: dateSchema, to: dateSchema, doctorId: z.uuid().optional() })
        .refine((v) => v.from <= v.to, 'from must be on or before to')
        .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 41, 'Ask for 42 days or fewer'),
      q,
    );
    return this.db.tenant(auth.clinicId, (tx) => this.appts.calendar(tx, auth.clinicId, from, to, doctorId));
  }

  @Roles(Role.RECEPTIONIST, Role.DOCTOR) @Idempotent() @Post()
  book(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(
      z.object({ patientId: z.uuid(), doctorId: z.uuid(), startsAt: z.iso.datetime({ offset: true }), notes: z.string().optional() }),
      body,
    );
    return this.db.tenant(auth.clinicId, (tx) =>
      this.appts.book(tx, auth.clinicId, { ...input, startsAt: new Date(input.startsAt), source: AppointmentSource.DESK }),
    );
  }

  @Roles(Role.RECEPTIONIST, Role.DOCTOR, Role.NURSE) @Idempotent() @Post('walk-in')
  walkIn(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(z.object({ patientId: z.uuid(), doctorId: z.uuid() }), body);
    return this.db.tenant(auth.clinicId, (tx) => this.appts.walkIn(tx, auth.clinicId, input));
  }

  @Roles(Role.RECEPTIONIST, Role.DOCTOR) @Post(':id/reschedule')
  async reschedule(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { startsAt } = parse(z.object({ startsAt: z.iso.datetime({ offset: true }) }), body);
    const moved = await this.db.tenant(auth.clinicId, (tx) => this.appts.reschedule(tx, auth.clinicId, id, new Date(startsAt)));
    this.waitlist.kick(); // the old slot is free now
    return moved;
  }

  /** Check in, mark no-show, cancel, start or finish a consultation. */
  @Roles(...FRONT) @Patch(':id/status')
  async status(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { status } = parse(z.object({ status: z.enum(AppointmentStatus) }), body);
    const appt = await this.db.tenant(auth.clinicId, (tx) => this.appts.setStatus(tx, auth.clinicId, id, status));
    if (status === AppointmentStatus.CANCELLED) this.waitlist.kick();
    return appt;
  }
}
