import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Auth, type AuthContext, Roles } from '../common/auth';
import { parse } from '../common/validate';
import { GST_RATES } from '../billing/billing.service';
import { Role } from '../../generated/prisma/enums';
import { Idempotent } from '../idempotency/idempotency.interceptor';
import { PackagesService } from './packages.service';

const packageInput = z.object({
  name: z.string().trim().min(2).max(120),
  sittings: z.number().int().min(2).max(100),
  pricePaise: z.number().int().min(0).max(100_000_000),
  gstRate: z.number().refine((r) => (GST_RATES as readonly number[]).includes(r), 'GST rate must be 0, 5, 18 or 40').default(0),
});

@Controller()
export class PackagesController {
  constructor(private readonly svc: PackagesService) {}

  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.ACCOUNTANT, Role.NURSE) @Get('packages')
  list(@Auth() auth: AuthContext, @Query('all') all?: string) {
    return this.svc.catalogue(auth.clinicId, all === 'true' && auth.role === Role.OWNER);
  }

  @Roles() @Post('packages')
  create(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.svc.createPackage(auth, parse(packageInput, body));
  }

  @Roles() @Patch('packages/:id')
  update(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.updatePackage(auth, id, parse(packageInput.partial().extend({ active: z.boolean().optional() }), body));
  }

  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.ACCOUNTANT, Role.NURSE) @Get('patients/:id/packages')
  forPatient(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.forPatient(auth.clinicId, id);
  }

  /** Selling a package issues its bill, so it is for the desk and the doctor. */
  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.ACCOUNTANT) @Idempotent() @Post('patients/:id/packages')
  enrol(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { packageId } = parse(z.object({ packageId: z.uuid() }), body);
    return this.svc.enrol(auth, id, packageId);
  }

  @Roles(Role.DOCTOR, Role.RECEPTIONIST, Role.NURSE) @Idempotent() @Post('patient-packages/:id/sittings')
  sitting(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.recordSitting(auth, id, parse(z.object({ appointmentId: z.uuid().optional(), note: z.string().trim().max(300).optional() }), body));
  }

  @Roles(Role.ACCOUNTANT) @Post('patient-packages/:id/cancel') @HttpCode(200)
  cancel(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(300) }), body);
    return this.svc.cancel(auth, id, reason);
  }
}
