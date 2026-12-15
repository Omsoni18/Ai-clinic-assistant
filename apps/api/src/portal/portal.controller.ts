import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { z } from 'zod';
import { dateSchema, parse } from '../common/validate';
import type { Response } from 'express';
import { PatientPortal, type UserOnlyContext } from '../common/auth';
import { PortalService } from './portal.service';

type Req_ = { auth: UserOnlyContext };
const who = (req: Req_) => ({ userId: req.auth.userId, ip: req.auth.ip });

/** Patients' own view: the session must be in the patient workspace. Records show only once linked with consent. */
@Controller('portal')
@PatientPortal()
export class PortalController {
  constructor(private readonly svc: PortalService) {}

  @Get()
  records(@Req() req: Req_) {
    return this.svc.records(who(req));
  }

  @Get('links')
  links(@Req() req: Req_) {
    return this.svc.links(who(req));
  }

  @Post('links/:clinicId') @HttpCode(200)
  link(@Req() req: Req_, @Param('clinicId', ParseUUIDPipe) clinicId: string, @Body() body: unknown) {
    const input = parse(z.object({
      consent: z.literal(true, { error: 'Tick the box to agree before linking' }),
      dob: dateSchema.optional(),
    }), body);
    return this.svc.link(who(req), clinicId, input);
  }

  @Delete('links/:clinicId')
  unlink(@Req() req: Req_, @Param('clinicId', ParseUUIDPipe) clinicId: string) {
    return this.svc.unlink(who(req), clinicId);
  }

  @Get('access-log')
  accessLog(@Req() req: Req_) {
    return this.svc.accessLog(who(req));
  }

  @Get('prescriptions/:id/pdf')
  async pdf(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const buf = await this.svc.prescriptionPdf(who(req), id);
    res.type('application/pdf').setHeader('Cache-Control', 'private, no-store').setHeader('X-Content-Type-Options', 'nosniff').send(buf);
  }

  @Post('appointments/:id/cancel') @HttpCode(200)
  cancel(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.cancel(who(req), id);
  }
}
