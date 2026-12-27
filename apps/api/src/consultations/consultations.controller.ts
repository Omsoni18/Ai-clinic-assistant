import {
  Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import { SttService } from '../ai/stt.service';
import { Auth, type AuthContext, Public, Roles } from '../common/auth';
import { parse } from '../common/validate';
import { PrismaService } from '../db/prisma.service';
import { DrugsService } from '../drugs/drugs.service';
import { Role } from '../../generated/prisma/enums';
import { ConsultationsService, draftUpdateSchema, vitalsSchema } from './consultations.service';
import { MINUTE, RateLimit } from '../security/rate-limit.guard';

@Controller()
export class ConsultationsController {
  constructor(
    private readonly svc: ConsultationsService,
    private readonly stt: SttService,
    private readonly db: PrismaService,
    private readonly drugs: DrugsService,
  ) {}

  @Roles(Role.DOCTOR, Role.NURSE) @Post('visits')
  open(@Auth() auth: AuthContext, @Body() body: unknown) {
    const { appointmentId } = parse(z.object({ appointmentId: z.uuid() }), body);
    return this.svc.openVisit(auth, appointmentId);
  }

  @Roles(Role.DOCTOR, Role.NURSE) @Get('visits/:id')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getVisit(auth, id);
  }

  @Roles(Role.DOCTOR, Role.NURSE) @Put('visits/:id/vitals')
  vitals(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.recordVitals(auth, id, parse(vitalsSchema, body));
  }

  /** Send either `transcript` (typed or pasted) or an `audio` file. */
  @RateLimit('dictation', 40, 10 * MINUTE)
  @Roles(Role.DOCTOR) @Post('visits/:id/dictation')
  @UseInterceptors(FileInterceptor('audio', { limits: { fileSize: 15 * 1024 * 1024 } }))
  async dictate(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { transcript?: string; language?: string },
    @UploadedFile() audio?: Express.Multer.File,
  ) {
    const transcript = audio
      ? await this.stt.transcribe(audio.buffer, audio.mimetype, body.language)
      : parse(z.object({ transcript: z.string().min(5).max(10000) }), body).transcript;
    return this.svc.dictate(auth, id, transcript);
  }

  @Roles(Role.DOCTOR) @Post('visits/:id/prescription')
  blank(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.blankDraft(auth, id);
  }

  @Roles(Role.DOCTOR) @Patch('prescriptions/:id')
  update(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.updateDraft(auth, id, parse(draftUpdateSchema, body));
  }

  @Roles(Role.DOCTOR) @Post('prescriptions/:id/sign')
  sign(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.sign(auth, id);
  }

  /** Receptionists can re-send a signed prescription to the patient without seeing it. */
  @RateLimit('rx-resend', 30, 10 * MINUTE)
  @Roles(Role.DOCTOR, Role.RECEPTIONIST) @Post('prescriptions/:id/resend') @HttpCode(200)
  resend(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.resend(auth, id);
  }

  /** Clinical document: doctors (and owners) only. */
  @Roles(Role.DOCTOR) @Get('prescriptions/:id/pdf')
  async pdf(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const buf = await this.svc.pdfForStaff(auth, id);
    res.type('application/pdf').send(buf);
  }

  @Roles(Role.DOCTOR) @Get('drugs')
  searchDrugs(@Auth() auth: AuthContext, @Query('q') q = '') {
    return this.db.tenant(auth.clinicId, (tx) => this.drugs.search(tx, q));
  }

  @RateLimit('rx-verify', 60, MINUTE)
  @Public() @Get('public/rx/:token/verify')
  verify(@Param('token', ParseUUIDPipe) token: string) {
    return this.svc.verify(token);
  }

  @RateLimit('rx-pdf', 60, MINUTE)
  @Public() @Get('public/rx/:token/pdf')
  async publicPdf(@Param('token', ParseUUIDPipe) token: string, @Query('sig') sig = '', @Res() res: Response) {
    const buf = await this.svc.publicPdf(token, sig);
    res.type('application/pdf').setHeader('Cache-Control', 'private, no-store').send(buf);
  }
}
