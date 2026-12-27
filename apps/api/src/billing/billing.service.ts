import {
  BadGatewayException, BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException,
  type OnModuleInit,
} from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import QRCode from 'qrcode';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../common/auth';
import { CircuitOpenError } from '../common/circuit-breaker';
import { decrypt, encrypt } from '../common/crypto';
import { parse } from '../common/validate';
import { addDays, istDate, istDateTime } from '../common/time';
import { pageArgs, type Page } from '../common/paging';
import { PrismaService, type Tx } from '../db/prisma.service';
import { type JobRun, JobsService, PermanentJobError } from '../jobs/jobs.service';
import { contactOnly } from '../portal/contact-only';
import { MessagingService } from '../whatsapp/messaging.service';
import { InvoiceStatus, MessageAuthor, PackageStatus, PaymentMethod, PaymentStatus, RefundStatus } from '../../generated/prisma/enums';
import { lang, templateMessage } from '../reminders/reminder-texts';
import { RazorpayAccessError, RazorpayClient, type RazorpayCreds, RazorpayUnknownError } from './razorpay.client';

/** GST slabs in force since 22 Sep 2025. Most clinical care is exempt (0%). */
export const GST_RATES = [0, 5, 18, 40] as const;

const itemSchema = z.object({
  description: z.string().trim().min(1).max(200),
  qty: z.number().int().min(1).max(1000),
  unitPaise: z.number().int().min(0).max(100_000_000),
  gstRate: z.number().refine((r) => (GST_RATES as readonly number[]).includes(r), 'GST rate must be 0, 5, 18 or 40').default(0),
});
export type InvoiceItem = z.infer<typeof itemSchema>;

export const invoiceInput = z.object({
  patientId: z.uuid(),
  appointmentId: z.uuid().optional(),
  items: z.array(itemSchema).min(1).max(50),
  notes: z.string().trim().max(500).optional(),
});

export const manualPaymentInput = z.object({
  method: z.enum([PaymentMethod.CASH, PaymentMethod.CARD, PaymentMethod.UPI, PaymentMethod.OTHER]),
  amountPaise: z.number().int().min(1),
  reference: z.string().trim().max(100).optional(),
});

export const refundInput = z.object({
  amountPaise: z.number().int().min(1),
  reason: z.string().trim().min(3).max(300),
});

export const settingsInput = z.object({
  keyId: z.string().trim().regex(/^rzp_(test|live)_[A-Za-z0-9]+$/, 'Key id looks like rzp_live_XXXX or rzp_test_XXXX'),
  keySecret: z.string().trim().min(8).optional(),
  webhookSecret: z.string().trim().min(8).optional(),
});

const LINK_DAYS = 7;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** Line totals in paise. GST is rounded per line. */
export function totals(items: InvoiceItem[]) {
  const lines = items.map((i) => {
    const base = i.qty * i.unitPaise;
    return { base, gst: Math.round((base * i.gstRate) / 100) };
  });
  const subtotalPaise = sum(lines.map((l) => l.base));
  const gstPaise = sum(lines.map((l) => l.gst));
  return { subtotalPaise, gstPaise, totalPaise: subtotalPaise + gstPaise };
}

/** Intra-state split: CGST gets the odd paisa so the halves always add up. */
export function split(gstPaise: number) {
  const sgstPaise = Math.floor(gstPaise / 2);
  return { cgstPaise: gstPaise - sgstPaise, sgstPaise };
}

const csvCell = (v: string | number) => {
  const s = String(v);
  // Quote, and stop spreadsheet formula injection.
  return /^[=+\-@\t\r]/.test(s) ? `"'${s.replace(/"/g, '""')}"` : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const amt = (paise: number) => (paise / 100).toFixed(2);

/** CSV of a GST report: one row per invoice and rate, then per-rate totals. */
export function gstCsv(r: Awaited<ReturnType<BillingService['gstReport']>>): string {
  const out: (string | number)[][] = [
    ['Clinic', r.clinic.name], ['GSTIN', r.clinic.gstin ?? ''], ['Period', `${r.from} to ${r.to}`], [],
    ['Invoice', 'Date', 'Status', 'GST rate %', 'Taxable value', 'CGST', 'SGST', 'Total GST', 'Invoice value'],
  ];
  for (const inv of r.invoices) for (const x of inv.rates) {
    out.push([inv.number, inv.date, inv.cancelled ? 'Cancelled (not counted)' : 'Issued', x.rate, amt(x.taxablePaise), amt(x.cgstPaise), amt(x.sgstPaise), amt(x.gstPaise), amt(x.taxablePaise + x.gstPaise)]);
  }
  out.push([], ['Summary by rate'], ['GST rate %', 'Taxable value', 'CGST', 'SGST', 'Total GST']);
  for (const x of r.byRate) out.push([x.rate, amt(x.taxablePaise), amt(x.cgstPaise), amt(x.sgstPaise), amt(x.gstPaise)]);
  out.push(['Total', amt(r.totals.taxablePaise), amt(r.totals.cgstPaise), amt(r.totals.sgstPaise), amt(r.totals.gstPaise)]);
  return out.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** Indian financial year label for a date, e.g. 2026-12-13 → "2026-27" */
export function financialYear(date: string): string {
  const [y, m] = date.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String(start + 1).slice(2)}`;
}

type WebhookBody = {
  event?: string;
  payload?: {
    payment_link?: { entity?: { id?: string; status?: string } };
    payment?: { entity?: { id?: string; amount?: number; status?: string; method?: string } };
    refund?: { entity?: { id?: string; payment_id?: string; amount?: number; status?: string; notes?: Record<string, string> } };
  };
};

/** Asks Razorpay again about a refund it gave no clear answer to. */
const REFUND_JOB = 'billing.refund';

@Injectable()
export class BillingService implements OnModuleInit {
  private readonly log = new Logger(BillingService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly razorpay: RazorpayClient,
    private readonly messaging: MessagingService,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit() {
    this.jobs.register(REFUND_JOB, async (job: JobRun<{ refundId: string }>) => {
      await this.sendRefund(job.clinicId, job.payload.refundId, true);
    });
  }

  // ---------- Invoices ----------

  async create(auth: AuthContext, raw: unknown) {
    const input = parse(invoiceInput, raw);
    return this.db.tenant(auth.clinicId, (tx) => this.createInTx(tx, auth, input));
  }

  /** Issues an invoice inside the caller's transaction (also used when selling a package). */
  async createInTx(tx: Tx, auth: AuthContext, input: z.infer<typeof invoiceInput>) {
    const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: auth.clinicId }, select: { gstin: true } });
    if (!clinic.gstin && input.items.some((i) => i.gstRate > 0)) {
      throw new BadRequestException('Add the clinic GSTIN in Settings before charging GST.');
    }
    const patient = await tx.patient.findFirst({ where: { id: input.patientId, clinicId: auth.clinicId }, select: { id: true } });
    if (!patient) throw new NotFoundException('Patient not found');
    if (input.appointmentId) {
      const appt = await tx.appointment.findFirst({ where: { id: input.appointmentId, clinicId: auth.clinicId, patientId: patient.id } });
      if (!appt) throw new BadRequestException('That appointment is not for this patient');
    }
    // The row lock on the clinic makes invoice numbers gap-free and unique under concurrency.
    const { invoiceSeq } = await tx.clinic.update({
      where: { id: auth.clinicId }, data: { invoiceSeq: { increment: 1 } }, select: { invoiceSeq: true },
    });
    const number = `INV/${financialYear(istDate())}/${String(invoiceSeq).padStart(4, '0')}`;
    const t = totals(input.items);
    const inv = await tx.invoice.create({
      data: {
        clinicId: auth.clinicId, patientId: patient.id, appointmentId: input.appointmentId, number,
        items: input.items, ...t, notes: input.notes, createdById: auth.userId,
        status: t.totalPaise === 0 ? InvoiceStatus.PAID : InvoiceStatus.ISSUED,
      },
    });
    await this.audit.log(tx, auth, 'create', 'invoice', inv.id, { number, totalPaise: t.totalPaise, patientId: patient.id });
    return inv;
  }

  list(clinicId: string, q: { status?: InvoiceStatus; unpaid?: boolean; patientId?: string; date?: string }, page: Page) {
    return this.db.tenant(clinicId, (tx) =>
      tx.invoice.findMany({
        where: {
          clinicId,
          ...(q.unpaid ? { status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID] } } : q.status ? { status: q.status } : {}),
          ...(q.patientId ? { patientId: q.patientId } : {}),
          ...(q.date ? { createdAt: { gte: istDateTime(q.date, '00:00'), lt: istDateTime(addDays(q.date, 1), '00:00') } } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...pageArgs(page),
        select: {
          id: true, number: true, totalPaise: true, receivedPaise: true, paidPaise: true, status: true, createdAt: true,
          patient: { select: { id: true, name: true, mobile: true } },
        },
      }),
    );
  }

  async get(auth: AuthContext, id: string) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const inv = await tx.invoice.findFirst({
        where: { id, clinicId: auth.clinicId },
        include: {
          patient: { select: { id: true, name: true, mobile: true } },
          appointment: { select: { id: true, startsAt: true, doctor: { select: { name: true } } } },
          payments: { orderBy: { createdAt: 'asc' }, include: { refunds: { orderBy: { createdAt: 'asc' } } } },
          clinic: { select: { name: true, address: true, city: true, phone: true, gstin: true } },
          patientPackage: { select: { id: true, name: true, sittingsTotal: true, sittingsUsed: true, status: true, cancelledReason: true } },
        },
      });
      if (!inv) throw new NotFoundException('Invoice not found');
      const refundedPaise = sum(inv.payments.flatMap((p) => p.refunds.filter((r) => r.status === RefundStatus.PROCESSED).map((r) => r.amountPaise)));
      // A QR of an unpaid link lets the patient pay from their phone at the desk.
      const payments = await Promise.all(inv.payments.map(async (p) => ({
        ...p,
        qr: p.status === PaymentStatus.PENDING && p.linkUrl ? await QRCode.toDataURL(p.linkUrl, { margin: 1, width: 220 }) : null,
      })));
      return {
        ...inv,
        payments,
        refundedPaise,
        duePaise: inv.status === InvoiceStatus.CANCELLED ? 0 : Math.max(0, inv.totalPaise - inv.receivedPaise),
      };
    });
  }

  async cancel(auth: AuthContext, id: string, reason: string) {
    const links = await this.db.tenant(auth.clinicId, async (tx) => {
      const inv = await this.invoiceForUpdate(tx, auth.clinicId, id);
      if (inv.status === InvoiceStatus.CANCELLED) return [];
      if (inv.paidPaise > 0) throw new BadRequestException('Refund the payments on this invoice before cancelling it.');
      const pending = await tx.payment.findMany({ where: { invoiceId: id, status: PaymentStatus.PENDING } });
      await tx.payment.updateMany({ where: { invoiceId: id, status: PaymentStatus.PENDING }, data: { status: PaymentStatus.CANCELLED } });
      await tx.invoice.update({ where: { id }, data: { status: InvoiceStatus.CANCELLED, cancelledAt: new Date() } });
      await this.audit.log(tx, auth, 'cancel', 'invoice', id, { reason });
      // A package sold on this bill goes with it, so no unpaid sittings are left open.
      const pp = await tx.patientPackage.findFirst({ where: { invoiceId: id, status: PackageStatus.ACTIVE } });
      if (pp) {
        await tx.patientPackage.update({ where: { id: pp.id }, data: { status: PackageStatus.CANCELLED, cancelledReason: `Bill cancelled: ${reason}` } });
        await this.audit.log(tx, auth, 'cancel', 'patient_package', pp.id, { reason: 'bill cancelled', invoiceId: id });
      }
      return pending.filter((p) => p.gatewayLinkId).map((p) => p.gatewayLinkId!);
    });
    await this.cancelLinks(auth.clinicId, links);
    return { cancelled: true };
  }

  // ---------- Payments ----------

  async recordManual(auth: AuthContext, invoiceId: string, raw: unknown) {
    const input = parse(manualPaymentInput, raw);
    return this.db.tenant(auth.clinicId, async (tx) => {
      const inv = await this.invoiceForUpdate(tx, auth.clinicId, invoiceId);
      if (inv.status === InvoiceStatus.CANCELLED) throw new BadRequestException('This invoice is cancelled.');
      const due = inv.totalPaise - inv.receivedPaise;
      if (input.amountPaise > due) throw new BadRequestException(`Only ${rupees(Math.max(due, 0))} is due on this invoice.`);
      const now = new Date();
      const p = await tx.payment.create({
        data: {
          clinicId: auth.clinicId, invoiceId, method: input.method, amountPaise: input.amountPaise,
          reference: input.reference, status: PaymentStatus.SUCCEEDED, recordedById: auth.userId, confirmedAt: now,
        },
      });
      await this.recompute(tx, invoiceId);
      await this.audit.log(tx, auth, 'payment', 'invoice', invoiceId, { paymentId: p.id, method: p.method, amountPaise: p.amountPaise });
      return p;
    });
  }

  /**
   * Creates (or reuses) a Razorpay payment link for what is due. The payment stays PENDING and is
   * only counted when Razorpay's signed webhook says it was paid.
   */
  async paymentLink(clinicId: string, invoiceId: string, opts: { send: boolean; auth?: AuthContext }) {
    const prep = await this.db.tenant(clinicId, async (tx) => {
      const creds = await this.creds(tx, clinicId);
      const inv = await this.invoiceForUpdate(tx, clinicId, invoiceId);
      if (inv.status === InvoiceStatus.CANCELLED) throw new BadRequestException('This invoice is cancelled.');
      const due = inv.totalPaise - inv.receivedPaise;
      if (due <= 0) throw new BadRequestException('Nothing is due on this invoice.');
      const patient = await tx.patient.findUniqueOrThrow({ where: { id: inv.patientId }, select: { id: true, name: true, mobile: true, language: true } });
      const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { name: true } });
      const pending = await tx.payment.findMany({ where: { invoiceId, status: PaymentStatus.PENDING, method: PaymentMethod.UPI_LINK } });
      const reusable = pending.find((p) => p.amountPaise === due && p.linkUrl && p.createdAt.getTime() > Date.now() - (LINK_DAYS - 1) * 86_400_000);
      // Links for an old amount (e.g. before a part payment at the desk) are withdrawn.
      const stale = pending.filter((p) => p !== reusable);
      if (stale.length) {
        await tx.payment.updateMany({ where: { id: { in: stale.map((p) => p.id) } }, data: { status: PaymentStatus.CANCELLED } });
      }
      const payment = reusable ?? await tx.payment.create({
        data: { clinicId, invoiceId, method: PaymentMethod.UPI_LINK, amountPaise: due, status: PaymentStatus.PENDING, recordedById: opts.auth?.userId },
      });
      // A number someone only typed while booking by email gets no bills.
      const numberTyped = (await contactOnly(tx, [patient])).size > 0;
      return { creds, inv, patient, clinic, payment, numberTyped, reused: !!reusable, stale: stale.filter((p) => p.gatewayLinkId).map((p) => p.gatewayLinkId!) };
    });
    await this.cancelLinks(clinicId, prep.stale);

    let url = prep.payment.linkUrl;
    if (!prep.reused) {
      try {
        const link = await this.razorpay.createLink(prep.creds, {
          amountPaise: prep.payment.amountPaise,
          description: `${prep.clinic.name} – ${prep.inv.number}`,
          referenceId: `${prep.payment.id.replace(/-/g, '').slice(0, 32)}`,
          customer: { name: prep.patient.name, contact: prep.patient.mobile },
          expireBy: new Date(Date.now() + LINK_DAYS * 86_400_000),
          notes: { clinic_id: clinicId, invoice_id: invoiceId, payment_id: prep.payment.id, invoice_number: prep.inv.number },
        });
        url = link.shortUrl;
        await this.db.tenant(clinicId, async (tx) => {
          await tx.payment.update({ where: { id: prep.payment.id }, data: { gatewayLinkId: link.id, linkUrl: link.shortUrl } });
          if (opts.auth) await this.audit.log(tx, opts.auth, 'payment_link', 'invoice', invoiceId, { paymentId: prep.payment.id, amountPaise: prep.payment.amountPaise });
        });
      } catch (e) {
        await this.db.tenant(clinicId, (tx) => tx.payment.update({ where: { id: prep.payment.id }, data: { status: PaymentStatus.FAILED } }));
        throw e;
      }
    }

    let sent = false;
    if (opts.send && !prep.numberTyped) {
      try {
        const l = lang(prep.patient.language);
        await this.messaging.send(
          clinicId, prep.patient.mobile,
          templateMessage('payment_link', l, [firstName(prep.patient.name), prep.clinic.name, prep.inv.number, rupees(prep.payment.amountPaise), url!, String(LINK_DAYS)]),
          MessageAuthor.SYSTEM, prep.patient.id,
        );
        sent = true;
      } catch (e) {
        this.log.warn(`Payment link WhatsApp failed: ${(e as Error).message}`);
      }
    }
    return { paymentId: prep.payment.id, url, amountPaise: prep.payment.amountPaise, sent, numberTyped: prep.numberTyped, status: PaymentStatus.PENDING };
  }

  /** Withdraws an unpaid link (staff changed their mind, or collected at the desk instead). */
  async cancelLink(auth: AuthContext, paymentId: string) {
    const linkId = await this.db.tenant(auth.clinicId, async (tx) => {
      const p = await tx.payment.findFirst({ where: { id: paymentId, clinicId: auth.clinicId } });
      if (!p) throw new NotFoundException('Payment not found');
      if (p.status !== PaymentStatus.PENDING) throw new BadRequestException('Only an unpaid link can be withdrawn.');
      await tx.payment.update({ where: { id: p.id }, data: { status: PaymentStatus.CANCELLED } });
      await this.audit.log(tx, auth, 'payment_link_cancel', 'invoice', p.invoiceId, { paymentId });
      return p.gatewayLinkId;
    });
    if (linkId) await this.cancelLinks(auth.clinicId, [linkId]);
    return { cancelled: true };
  }

  // ---------- Refunds ----------

  async refund(auth: AuthContext, paymentId: string, raw: unknown) {
    const input = parse(refundInput, raw);
    const prep = await this.db.tenant(auth.clinicId, async (tx) => {
      const p = await tx.payment.findFirst({ where: { id: paymentId, clinicId: auth.clinicId }, include: { refunds: true } });
      if (!p) throw new NotFoundException('Payment not found');
      // Lock the invoice so two refunds cannot both pass the limit check.
      await this.invoiceForUpdate(tx, auth.clinicId, p.invoiceId);
      if (p.status !== PaymentStatus.SUCCEEDED) throw new BadRequestException('Only a received payment can be refunded.');
      const refundable = p.amountPaise - sum(p.refunds.filter((r) => r.status !== RefundStatus.FAILED).map((r) => r.amountPaise));
      if (input.amountPaise > refundable) throw new BadRequestException(`At most ${rupees(refundable)} can be refunded from this payment.`);
      const viaGateway = p.method === PaymentMethod.UPI_LINK && !!p.gatewayPaymentId;
      const creds = viaGateway ? await this.creds(tx, auth.clinicId) : null;
      const refund = await tx.refund.create({
        data: {
          clinicId: auth.clinicId, paymentId: p.id, amountPaise: input.amountPaise, reason: input.reason, createdById: auth.userId,
          // Cash, card and UPI paid at the desk are refunded by staff by hand, so they are done when recorded.
          status: viaGateway ? RefundStatus.PENDING : RefundStatus.PROCESSED,
          processedAt: viaGateway ? null : new Date(),
        },
      });
      if (!viaGateway) await this.recompute(tx, p.invoiceId);
      // In case the call below gets no clear answer, or this server stops before it does.
      else await this.jobs.enqueue(tx, { clinicId: auth.clinicId, kind: REFUND_JOB, payload: { refundId: refund.id }, dedupeKey: `refund:${refund.id}`, delaySeconds: 60, maxAttempts: 48 });
      await this.audit.log(tx, auth, 'refund', 'invoice', p.invoiceId, { paymentId, refundId: refund.id, amountPaise: input.amountPaise, reason: input.reason });
      return { refund, payment: p, creds };
    });
    if (!prep.creds) return prep.refund;

    try {
      return await this.sendRefund(auth.clinicId, prep.refund.id);
    } catch (e) {
      if (!(e instanceof RazorpayUnknownError)) throw e;
      // It may have gone through, so it stays pending; the queued job asks Razorpay again.
      this.log.warn(`Refund ${prep.refund.id} not confirmed yet: ${e.message}`);
      return prep.refund;
    }
  }

  /**
   * Sends a pending refund to Razorpay and notes the answer. The refund's id is the idempotency
   * key, so sending it again after an unclear answer never refunds twice. A clear refusal marks it
   * failed; an unclear answer leaves it pending. When asking again, Razorpay's own list of refunds
   * is read first: an earlier try may have worked, and only that list can say it did not.
   */
  private async sendRefund(clinicId: string, refundId: string, again = false) {
    const { refund, creds } = await this.db.tenant(clinicId, async (tx) => ({
      refund: await tx.refund.findFirstOrThrow({ where: { id: refundId, clinicId }, include: { payment: true } }),
      creds: await this.creds(tx, clinicId),
    }));
    if (refund.status !== RefundStatus.PENDING || (refund.gatewayRefundId && !again)) return refund; // settled meanwhile, e.g. by the webhook
    let r = again ? await this.razorpay.findRefund(creds, refund.payment.gatewayPaymentId!, refund.id) : null;
    if (!r && refund.gatewayRefundId) return refund;
    try {
      r ??= await this.razorpay.refund(creds, refund.payment.gatewayPaymentId!, refund.amountPaise, { refund_id: refund.id });
    } catch (e) {
      // Not looked at by Razorpay: ends a first try, but says nothing about an earlier one.
      const unclear = e instanceof RazorpayUnknownError || (again && (e instanceof CircuitOpenError || e instanceof RazorpayAccessError));
      if (!unclear) {
        await this.db.tenant(clinicId, (tx) => tx.refund.updateMany({ where: { id: refund.id, status: RefundStatus.PENDING }, data: { status: RefundStatus.FAILED } }));
        if (again) throw new PermanentJobError((e as Error).message);
      }
      throw e;
    }
    // The refund API is an authenticated call to Razorpay, so its answer can be trusted;
    // a "pending" refund is finished by the refund.processed webhook.
    const { id: gatewayRefundId, status } = r;
    return this.db.tenant(clinicId, async (tx) => {
      const processed = status === 'processed';
      const updated = await tx.refund.update({
        where: { id: refund.id },
        data: { gatewayRefundId, ...(processed ? { status: RefundStatus.PROCESSED, processedAt: new Date() } : status === 'failed' ? { status: RefundStatus.FAILED } : {}) },
      });
      if (processed) await this.recompute(tx, refund.payment.invoiceId);
      return updated;
    });
  }

  /** Staff ask what became of a refund that is still waiting, e.g. after the automatic tries ended. */
  async checkRefund(auth: AuthContext, refundId: string) {
    const found = await this.db.tenant(auth.clinicId, (tx) => tx.refund.findFirst({ where: { id: refundId, clinicId: auth.clinicId }, select: { id: true } }));
    if (!found) throw new NotFoundException('Refund not found');
    try {
      return await this.sendRefund(auth.clinicId, refundId, true);
    } catch (e) {
      if (e instanceof PermanentJobError) throw new BadGatewayException(e.message);
      throw e;
    }
  }

  // ---------- Razorpay webhook ----------

  async webhook(clinicId: string, rawBody: Buffer | undefined, signature: string | undefined, eventId: string | undefined, body: WebhookBody) {
    const clinic = await this.db.system((tx) =>
      tx.clinic.findUnique({ where: { id: clinicId }, select: { razorpayWebhookSecretEnc: true } }),
    );
    if (!clinic?.razorpayWebhookSecretEnc || !rawBody || !signature) throw new ForbiddenException('Webhook not accepted');
    const expected = createHmac('sha256', decrypt(clinic.razorpayWebhookSecretEnc)).update(rawBody).digest('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(signature);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ForbiddenException('Bad signature');

    const id = eventId || `sha256:${createHash('sha256').update(rawBody).digest('hex')}`;
    await this.db.tenant(clinicId, async (tx) => {
      if (await tx.gatewayEvent.findUnique({ where: { id } })) return;
      const result = await this.applyEvent(tx, clinicId, body);
      await tx.gatewayEvent.create({ data: { id, clinicId, event: body.event ?? 'unknown' } });
      if ('receipt' in result && result.receipt) {
        const r = result.receipt;
        const msg = templateMessage('payment_receipt', lang(r.language), [firstName(r.name), r.clinic, rupees(r.amountPaise), r.number]);
        await this.messaging.queue(tx, clinicId, r.mobile, msg, { patientId: r.patientId });
      }
    });
    this.jobs.kick();
    return { ok: true };
  }

  private async applyEvent(tx: Tx, clinicId: string, body: WebhookBody) {
    const system = { clinicId, userId: undefined as unknown as string };
    switch (body.event) {
      case 'payment_link.paid': {
        const linkId = body.payload?.payment_link?.entity?.id;
        const pay = body.payload?.payment?.entity;
        const p = linkId ? await tx.payment.findUnique({ where: { gatewayLinkId: linkId } }) : null;
        if (!p || p.clinicId !== clinicId || !pay?.id || typeof pay.amount !== 'number') {
          this.log.warn(`payment_link.paid for unknown link ${linkId}`);
          return { applied: false };
        }
        if (p.status === PaymentStatus.SUCCEEDED) return { applied: false };
        // Money was received even if staff had withdrawn the link, so it is always recorded.
        await tx.payment.update({
          where: { id: p.id },
          data: { status: PaymentStatus.SUCCEEDED, amountPaise: pay.amount, gatewayPaymentId: pay.id, confirmedAt: new Date() },
        });
        const inv = await this.recompute(tx, p.invoiceId);
        await this.audit.log(tx, system, 'payment_confirmed', 'invoice', p.invoiceId, {
          paymentId: p.id, gatewayPaymentId: pay.id, amountPaise: pay.amount, expectedPaise: p.amountPaise, wasWithdrawn: p.status !== PaymentStatus.PENDING,
        });
        const full = await tx.invoice.findUniqueOrThrow({
          where: { id: inv.id }, select: { number: true, patient: { select: { id: true, name: true, mobile: true, language: true } }, clinic: { select: { name: true } } },
        });
        return {
          applied: true,
          receipt: (await contactOnly(tx, [full.patient])).size ? undefined : {
            mobile: full.patient.mobile, name: full.patient.name, language: full.patient.language, patientId: full.patient.id,
            clinic: full.clinic.name, number: full.number, amountPaise: pay.amount,
          },
        };
      }
      case 'payment_link.expired':
      case 'payment_link.cancelled': {
        const linkId = body.payload?.payment_link?.entity?.id;
        if (linkId) await tx.payment.updateMany({ where: { gatewayLinkId: linkId, clinicId, status: PaymentStatus.PENDING }, data: { status: PaymentStatus.CANCELLED } });
        return { applied: true };
      }
      case 'refund.processed':
      case 'refund.failed': {
        const e = body.payload?.refund?.entity;
        const r = e?.id
          ? (await tx.refund.findUnique({ where: { gatewayRefundId: e.id } }))
            ?? (e.notes?.refund_id ? await tx.refund.findFirst({ where: { id: e.notes.refund_id, clinicId } }) : null)
          : null;
        if (!r || r.clinicId !== clinicId || r.status !== RefundStatus.PENDING) return { applied: false };
        const processed = body.event === 'refund.processed';
        await tx.refund.update({
          where: { id: r.id },
          data: { gatewayRefundId: e!.id, status: processed ? RefundStatus.PROCESSED : RefundStatus.FAILED, processedAt: processed ? new Date() : null },
        });
        const p = await tx.payment.findUniqueOrThrow({ where: { id: r.paymentId } });
        await this.recompute(tx, p.invoiceId);
        await this.audit.log(tx, system, processed ? 'refund_processed' : 'refund_failed', 'invoice', p.invoiceId, { refundId: r.id });
        return { applied: true };
      }
      default:
        return { applied: false };
    }
  }

  // ---------- Reports ----------

  async daily(clinicId: string, date: string) {
    const from = istDateTime(date, '00:00');
    const to = istDateTime(addDays(date, 1), '00:00');
    return this.db.tenant(clinicId, async (tx) => {
      const payments = await tx.payment.findMany({
        where: { clinicId, status: PaymentStatus.SUCCEEDED, confirmedAt: { gte: from, lt: to } },
        select: { method: true, amountPaise: true },
      });
      const refunds = await tx.refund.findMany({
        where: { clinicId, status: RefundStatus.PROCESSED, processedAt: { gte: from, lt: to } },
        select: { amountPaise: true, payment: { select: { method: true } } },
      });
      const invoices = await tx.invoice.findMany({
        where: { clinicId, createdAt: { gte: from, lt: to }, status: { not: InvoiceStatus.CANCELLED } },
        select: { totalPaise: true, gstPaise: true },
      });
      const open = await tx.invoice.findMany({
        where: { clinicId, status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID] } },
        select: { totalPaise: true, receivedPaise: true },
      });
      const pendingLinks = await tx.payment.aggregate({
        where: { clinicId, status: PaymentStatus.PENDING }, _sum: { amountPaise: true }, _count: true,
      });
      const methods = Object.values(PaymentMethod).map((method) => {
        const received = sum(payments.filter((p) => p.method === method).map((p) => p.amountPaise));
        const refunded = sum(refunds.filter((r) => r.payment.method === method).map((r) => r.amountPaise));
        return { method, count: payments.filter((p) => p.method === method).length, receivedPaise: received, refundedPaise: refunded, netPaise: received - refunded };
      });
      return {
        date,
        methods,
        receivedPaise: sum(payments.map((p) => p.amountPaise)),
        refundedPaise: sum(refunds.map((r) => r.amountPaise)),
        netPaise: sum(payments.map((p) => p.amountPaise)) - sum(refunds.map((r) => r.amountPaise)),
        invoicesIssued: invoices.length,
        billedPaise: sum(invoices.map((i) => i.totalPaise)),
        gstPaise: sum(invoices.map((i) => i.gstPaise)),
        outstandingPaise: sum(open.map((i) => i.totalPaise - i.receivedPaise)),
        outstandingInvoices: open.length,
        pendingLinks: { count: pendingLinks._count, amountPaise: pendingLinks._sum.amountPaise ?? 0 },
      };
    });
  }

  /**
   * GST summary for a date range (IST, inclusive), for the accountant's filing.
   * Patient bills are B2C services supplied where the clinic is, so tax is split
   * evenly into CGST and SGST. Cancelled invoices are listed but not counted.
   */
  async gstReport(clinicId: string, from: string, to: string) {
    if (to < from) throw new BadRequestException('The end date is before the start date');
    if (addDays(from, 366) <= to) throw new BadRequestException('Pick a range of at most one year');
    const start = istDateTime(from, '00:00');
    const end = istDateTime(addDays(to, 1), '00:00');
    return this.db.tenant(clinicId, async (tx) => {
      const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { name: true, gstin: true } });
      const invoices = await tx.invoice.findMany({
        where: { clinicId, createdAt: { gte: start, lt: end } },
        orderBy: { createdAt: 'asc' },
        select: { id: true, number: true, createdAt: true, status: true, items: true },
      });
      const byRate = new Map<number, { taxablePaise: number; gstPaise: number }>();
      const rows = invoices.map((inv) => {
        const cancelled = inv.status === InvoiceStatus.CANCELLED;
        const lines = (inv.items as InvoiceItem[]).map((i) => {
          const base = i.qty * i.unitPaise;
          return { rate: i.gstRate, base, gst: Math.round((base * i.gstRate) / 100) };
        });
        const rates = new Map<number, { taxablePaise: number; gstPaise: number }>();
        for (const l of lines) {
          const r = rates.get(l.rate) ?? { taxablePaise: 0, gstPaise: 0 };
          r.taxablePaise += l.base; r.gstPaise += l.gst;
          rates.set(l.rate, r);
          if (!cancelled) {
            const t = byRate.get(l.rate) ?? { taxablePaise: 0, gstPaise: 0 };
            t.taxablePaise += l.base; t.gstPaise += l.gst;
            byRate.set(l.rate, t);
          }
        }
        return {
          id: inv.id, number: inv.number, date: istDate(inv.createdAt), cancelled,
          rates: [...rates.entries()].sort((a, b) => a[0] - b[0]).map(([rate, v]) => ({ rate, ...v, ...split(v.gstPaise) })),
        };
      });
      const totalsByRate = [...byRate.entries()].sort((a, b) => a[0] - b[0])
        .map(([rate, v]) => ({ rate, ...v, ...split(v.gstPaise) }));
      const taxablePaise = sum(totalsByRate.map((r) => r.taxablePaise));
      const gstPaise = sum(totalsByRate.map((r) => r.gstPaise));
      return {
        clinic: { name: clinic.name, gstin: clinic.gstin },
        from, to,
        invoices: rows,
        byRate: totalsByRate,
        totals: { invoices: rows.filter((r) => !r.cancelled).length, cancelled: rows.filter((r) => r.cancelled).length, taxablePaise, gstPaise, ...split(gstPaise), totalPaise: taxablePaise + gstPaise },
      };
    });
  }

  // ---------- Gateway settings ----------

  getSettings(clinicId: string, apiPublicUrl: string) {
    return this.db.tenant(clinicId, async (tx) => {
      const c = await tx.clinic.findUniqueOrThrow({
        where: { id: clinicId }, select: { razorpayKeyId: true, razorpaySecretEnc: true, razorpayWebhookSecretEnc: true },
      });
      return {
        provider: 'razorpay',
        keyId: c.razorpayKeyId,
        hasKeySecret: !!c.razorpaySecretEnc,
        hasWebhookSecret: !!c.razorpayWebhookSecretEnc,
        ready: !!(c.razorpayKeyId && c.razorpaySecretEnc && c.razorpayWebhookSecretEnc),
        webhookUrl: `${apiPublicUrl}/payments/razorpay/webhook/${clinicId}`,
        webhookEvents: ['payment_link.paid', 'payment_link.expired', 'payment_link.cancelled', 'refund.processed', 'refund.failed'],
      };
    });
  }

  saveSettings(auth: AuthContext, raw: unknown) {
    const input = parse(settingsInput, raw);
    return this.db.tenant(auth.clinicId, async (tx) => {
      const current = await tx.clinic.findUniqueOrThrow({ where: { id: auth.clinicId }, select: { razorpayKeyId: true } });
      if (current.razorpayKeyId !== input.keyId && !input.keySecret) {
        throw new BadRequestException('Enter the key secret for this key id.');
      }
      await tx.clinic.update({
        where: { id: auth.clinicId },
        data: {
          razorpayKeyId: input.keyId,
          ...(input.keySecret ? { razorpaySecretEnc: encrypt(input.keySecret) } : {}),
          ...(input.webhookSecret ? { razorpayWebhookSecretEnc: encrypt(input.webhookSecret) } : {}),
        },
      });
      // Never log the secrets themselves.
      await this.audit.log(tx, auth, 'update', 'payment_settings', auth.clinicId, {
        keyId: input.keyId, keySecretChanged: !!input.keySecret, webhookSecretChanged: !!input.webhookSecret,
      });
      return { saved: true };
    });
  }

  clearSettings(auth: AuthContext) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      await tx.clinic.update({ where: { id: auth.clinicId }, data: { razorpayKeyId: null, razorpaySecretEnc: null, razorpayWebhookSecretEnc: null } });
      await this.audit.log(tx, auth, 'delete', 'payment_settings', auth.clinicId);
      return { cleared: true };
    });
  }

  // ---------- Helpers ----------

  /** Unpaid invoices of a patient, newest first (used by the WhatsApp assistant). */
  unpaidFor(tx: Tx, clinicId: string, patientIds: string[]) {
    return tx.invoice.findMany({
      where: { clinicId, patientId: { in: patientIds }, status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID] } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, number: true, totalPaise: true, receivedPaise: true, createdAt: true, patientId: true },
    });
  }

  private async creds(tx: Tx, clinicId: string): Promise<RazorpayCreds> {
    const c = await tx.clinic.findUniqueOrThrow({
      where: { id: clinicId }, select: { razorpayKeyId: true, razorpaySecretEnc: true, razorpayWebhookSecretEnc: true },
    });
    // Without the webhook secret a paid link could never be confirmed, so links are refused too.
    if (!c.razorpayKeyId || !c.razorpaySecretEnc || !c.razorpayWebhookSecretEnc) {
      throw new ServiceUnavailableException('Online payments are not set up. The clinic owner can add Razorpay keys in Settings, under Online payments.');
    }
    return { keyId: c.razorpayKeyId, keySecret: decrypt(c.razorpaySecretEnc) };
  }

  private async invoiceForUpdate(tx: Tx, clinicId: string, id: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM invoices WHERE id = ${id}::uuid AND clinic_id = ${clinicId}::uuid FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('Invoice not found');
    return tx.invoice.findUniqueOrThrow({ where: { id } });
  }

  /**
   * Received = confirmed payments; the status follows from it, so a refund (a goodwill or
   * correction payout) never asks the patient to pay again. Paid = received minus refunds.
   */
  private async recompute(tx: Tx, invoiceId: string) {
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { payments: { include: { refunds: true } } } });
    const received = sum(inv.payments.filter((p) => p.status === PaymentStatus.SUCCEEDED).map((p) => p.amountPaise));
    const refunded = sum(inv.payments.flatMap((p) => p.refunds.filter((r) => r.status === RefundStatus.PROCESSED).map((r) => r.amountPaise)));
    const status = inv.status === InvoiceStatus.CANCELLED
      ? InvoiceStatus.CANCELLED
      : received >= inv.totalPaise ? InvoiceStatus.PAID : received > 0 ? InvoiceStatus.PARTIALLY_PAID : InvoiceStatus.ISSUED;
    return tx.invoice.update({ where: { id: invoiceId }, data: { receivedPaise: received, paidPaise: received - refunded, status } });
  }

  private async cancelLinks(clinicId: string, linkIds: string[]) {
    if (!linkIds.length) return;
    try {
      const creds = await this.db.tenant(clinicId, (tx) => this.creds(tx, clinicId));
      for (const id of linkIds) {
        await this.razorpay.cancelLink(creds, id).catch((e) => this.log.warn(`Could not cancel link ${id}: ${(e as Error).message}`));
      }
    } catch (e) {
      this.log.warn(`Could not cancel links: ${(e as Error).message}`);
    }
  }
}

const firstName = (name: string) => name.trim().split(/\s+/)[0];
