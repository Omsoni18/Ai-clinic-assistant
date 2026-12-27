import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Auth, type AuthContext, Roles } from '../common/auth';
import { parse } from '../common/validate';
import { Role } from '../../generated/prisma/enums';
import { Idempotent } from '../idempotency/idempotency.interceptor';
import { patientInput, patientPatch, PatientsService, preferencesInput } from './patients.service';
import { MINUTE, RateLimit } from '../security/rate-limit.guard';

@Controller('patients')
export class PatientsController {
  constructor(private readonly patients: PatientsService) {}

  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.NURSE)
  @Get()
  search(@Auth() auth: AuthContext, @Query('q') q = '') {
    return this.patients.search(auth, q.trim());
  }

  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.NURSE)
  @Idempotent((patient) => patient?.id) @Post()
  create(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.patients.create(auth, parse(patientInput, body));
  }

  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.NURSE)
  @Get(':id')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.patients.get(auth, id);
  }

  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.NURSE)
  @Patch(':id')
  update(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(patientPatch, body);
    // Only clinical staff may edit allergies and chronic conditions (checked again in the service).
    if (auth.role === Role.RECEPTIONIST || auth.role === Role.ACCOUNTANT) {
      delete input.allergies;
      delete input.chronicConditions;
      delete input.notes;
    }
    return this.patients.update(auth, id, input);
  }

  /** Break-glass access for a doctor who does not treat this patient. */
  @Roles(Role.DOCTOR)
  @RateLimit('emergency-access', 20, 60 * MINUTE)
  @Post(':id/emergency-access')
  emergency(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { reason } = parse(z.object({ reason: z.string().trim().min(10, 'Write why you need the record (at least 10 characters)').max(500) }), body);
    return this.patients.emergencyAccess(auth, id, reason);
  }

  /** Reminders on or off, offers opt-in. Recorded as consent changes. */
  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.NURSE)
  @Patch(':id/preferences')
  preferences(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.patients.setPreferences(auth, id, parse(preferencesInput, body));
  }

  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.NURSE)
  @Post(':id/family')
  link(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { patientId } = parse(z.object({ patientId: z.uuid() }), body);
    return this.patients.linkFamily(auth, id, patientId);
  }
}
