import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Auth, type AuthContext, Public, Roles, StepUp } from '../common/auth';
import { dateSchema, parse } from '../common/validate';
import { pageQuery, sendPage } from '../common/paging';
import { istDate } from '../common/time';
import { env } from '../config/env';
import { Idempotent } from '../idempotency/idempotency.interceptor';
import { PrismaService } from '../db/prisma.service';
import { InvoiceStatus, Role } from '../../generated/prisma/enums';
import { BillingService, gstCsv } from './billing.service';

const FRONT = [Role.RECEPTIONIST, Role.ACCOUNTANT] as const;
const gstQuery = z.object({ from: dateSchema, to: dateSchema, format: z.enum(['json', 'csv']).default('json') });

@Controller('billing')
export class BillingController {
  constructor(private readonly billing: BillingService, private readonly db: PrismaService) {}

  /** Name and number only, so the accountant can bill without seeing clinical records. */
  @Roles(...FRONT, Role.DOCTOR) @Get('patients')
  patients(@Auth() auth: AuthContext, @Query('q') q = '') {
    const term = q.trim();
    const digits = term.replace(/\D/g, '');
    return this.db.tenant(auth.clinicId, (tx) =>
      tx.patient.findMany({
        where: {
          clinicId: auth.clinicId,
          ...(term
            ? { OR: [{ name: { contains: term, mode: 'insensitive' as const } }, ...(digits.length >= 3 ? [{ mobile: { contains: digits } }] : [])] }
            : {}),
        },
        orderBy: { name: 'asc' },
        take: 20,
        select: { id: true, name: true, mobile: true },
      }),
    );
  }

  @Roles(...FRONT, Role.DOCTOR) @Get('invoices')
  async list(@Auth() auth: AuthContext, @Query() q: unknown, @Res({ passthrough: true }) res: Response) {
    const { limit, after, unpaid, ...filter } = parse(pageQuery(50).extend({
      status: z.enum(InvoiceStatus).optional(), unpaid: z.enum(['true', 'false']).optional(), patientId: z.uuid().optional(), date: dateSchema.optional(),
    }), q);
    const page = { limit, after };
    return sendPage(res, await this.billing.list(auth.clinicId, { ...filter, unpaid: unpaid === 'true' }, page), page);
  }

  @Roles(...FRONT, Role.DOCTOR) @Idempotent() @Post('invoices')
  create(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.billing.create(auth, body);
  }

  @Roles(...FRONT, Role.DOCTOR) @Get('invoices/:id')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.billing.get(auth, id);
  }

  @Roles(Role.ACCOUNTANT) @StepUp() @Post('invoices/:id/cancel') @HttpCode(200)
  cancel(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(300) }), body);
    return this.billing.cancel(auth, id, reason);
  }

  @Roles(...FRONT) @Idempotent() @Post('invoices/:id/payments')
  pay(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.billing.recordManual(auth, id, body);
  }

  @Roles(...FRONT) @Idempotent() @Post('invoices/:id/payment-link')
  link(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { send } = parse(z.object({ send: z.boolean().default(true) }), body ?? {});
    return this.billing.paymentLink(auth.clinicId, id, { send, auth });
  }

  @Roles(...FRONT) @Post('payments/:id/cancel-link') @HttpCode(200)
  cancelLink(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.billing.cancelLink(auth, id);
  }

  @Roles(Role.ACCOUNTANT) @StepUp() @Idempotent() @Post('payments/:id/refund')
  refund(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.billing.refund(auth, id, body);
  }

  /** Asks Razorpay about a refund that is still waiting. */
  @Roles(Role.ACCOUNTANT) @Post('refunds/:id/check') @HttpCode(200)
  checkRefund(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.billing.checkRefund(auth, id);
  }

  @Roles(Role.ACCOUNTANT) @Get('reports/daily')
  daily(@Auth() auth: AuthContext, @Query('date') date?: string) {
    const d = parse(dateSchema.optional(), date) ?? istDate();
    return this.billing.daily(auth.clinicId, d);
  }

  @Roles(Role.ACCOUNTANT) @Get('reports/gst')
  async gst(@Auth() auth: AuthContext, @Query() q: Record<string, string>, @Res({ passthrough: true }) res: Response) {
    const { from, to, format } = parse(gstQuery, q);
    const report = await this.billing.gstReport(auth.clinicId, from, to);
    if (format !== 'csv') return report;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="gst-${from}-to-${to}.csv"`);
    return '\uFEFF' + gstCsv(report);
  }

  @Roles() @Get('settings')
  settings(@Auth() auth: AuthContext) {
    return this.billing.getSettings(auth.clinicId, env.apiPublicUrl);
  }

  @Roles() @StepUp() @Put('settings')
  saveSettings(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.billing.saveSettings(auth, body);
  }

  @Roles() @StepUp() @Delete('settings')
  clearSettings(@Auth() auth: AuthContext) {
    return this.billing.clearSettings(auth);
  }
}

/**
 * Razorpay calls this when a link is paid or a refund finishes. Set it per clinic in the Razorpay
 * dashboard as {API_PUBLIC_URL}/payments/razorpay/webhook/{clinicId}, with the clinic's webhook secret.
 */
@Controller('payments/razorpay/webhook')
export class RazorpayWebhookController {
  constructor(private readonly billing: BillingService) {}

  @Public() @Post(':clinicId') @HttpCode(200)
  receive(@Param('clinicId', ParseUUIDPipe) clinicId: string, @Req() req: Request & { rawBody?: Buffer }, @Body() body: unknown) {
    return this.billing.webhook(
      clinicId,
      req.rawBody,
      req.header('x-razorpay-signature'),
      req.header('x-razorpay-event-id'),
      body as Parameters<BillingService['webhook']>[4],
    );
  }
}
