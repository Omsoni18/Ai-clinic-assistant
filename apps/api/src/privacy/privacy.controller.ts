import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Auth, type AuthContext, Roles, StepUp } from '../common/auth';
import { parse } from '../common/validate';
import { PrivacyService } from './privacy.service';
import { MINUTE, RateLimit } from '../security/rate-limit.guard';

/** Patient data requests (DPDP): clinic owners only, after re-confirming who they are (step-up). */
@Controller('patients/:id')
export class PrivacyController {
  constructor(private readonly privacy: PrivacyService) {}

  @RateLimit('export', 20, 60 * MINUTE)
  @Roles() @StepUp() @Get('export')
  async export(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { filename, data } = await this.privacy.export(auth, id);
    res
      .type('application/zip')
      .setHeader('Content-Disposition', `attachment; filename="${filename.replace(/[^\w.\-]+/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`)
      .setHeader('Cache-Control', 'private, no-store')
      .send(data);
  }

  @Roles() @StepUp() @Post('erase') @HttpCode(200)
  erase(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { confirmName } = parse(z.object({ confirmName: z.string().min(1).max(200) }), body);
    return this.privacy.erase(auth, id, confirmName);
  }
}
