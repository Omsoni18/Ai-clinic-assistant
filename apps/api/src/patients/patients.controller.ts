import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Auth, type AuthContext, Roles } from '../common/auth';
import { parse } from '../common/validate';
import { Role } from '../../generated/prisma/enums';
import { patientInput, patientPatch, PatientsService, preferencesInput } from './patients.service';

@Controller('patients')
export class PatientsController {
  constructor(private readonly patients: PatientsService) {}

  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.NURSE)
  @Get()
  search(@Auth() auth: AuthContext, @Query('q') q = '') {
    return this.patients.search(auth, q.trim());
  }

  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.NURSE)
  @Post()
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
    // Only clinical staff may edit allergies and chronic conditions.
    if (auth.role === Role.RECEPTIONIST) {
      delete input.allergies;
      delete input.chronicConditions;
      delete input.notes;
    }
    return this.patients.update(auth, id, input);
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
