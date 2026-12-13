import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Auth, type AuthContext, Roles } from '../common/auth';
import { dateSchema, parse } from '../common/validate';
import { istDate } from '../common/time';
import { PrismaService } from '../db/prisma.service';
import { AppointmentSource, Role } from '../../generated/prisma/enums';
import { WaitlistService } from './waitlist.service';

@Controller('waitlist')
export class WaitlistController {
  constructor(private readonly db: PrismaService, private readonly waitlist: WaitlistService) {}

  @Roles(Role.RECEPTIONIST, Role.DOCTOR, Role.NURSE) @Get()
  list(@Auth() auth: AuthContext, @Query() q: unknown) {
    const { date, doctorId } = parse(z.object({ date: dateSchema.optional(), doctorId: z.uuid().optional() }), q);
    return this.db.tenant(auth.clinicId, (tx) => this.waitlist.list(tx, auth.clinicId, date ?? istDate(), doctorId));
  }

  @Roles(Role.RECEPTIONIST, Role.DOCTOR) @Post()
  async add(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(
      z.object({ patientId: z.uuid(), doctorId: z.uuid(), date: dateSchema, note: z.string().max(200).optional() }),
      body,
    );
    const entry = await this.db.tenant(auth.clinicId, (tx) =>
      this.waitlist.add(tx, auth.clinicId, { ...input, source: AppointmentSource.DESK }),
    );
    // If a slot is already free, the patient gets the offer straight away.
    this.waitlist.kick();
    return entry;
  }

  @Roles(Role.RECEPTIONIST, Role.DOCTOR) @Post(':id/remove')
  remove(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tenant(auth.clinicId, (tx) => this.waitlist.remove(tx, auth.clinicId, id, 'Removed by staff'));
  }
}
