import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { UserOnly, type UserOnlyContext } from '../common/auth';
import { PortalService } from './portal.service';

type Req_ = { auth: UserOnlyContext };
const who = (req: Req_) => ({ userId: req.auth.userId, ip: req.auth.ip });

/** Patients' own view: needs a signed-in number, not a clinic. */
@Controller('portal')
@UserOnly()
export class PortalController {
  constructor(private readonly svc: PortalService) {}

  @Get()
  records(@Req() req: Req_) {
    return this.svc.records(who(req));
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
