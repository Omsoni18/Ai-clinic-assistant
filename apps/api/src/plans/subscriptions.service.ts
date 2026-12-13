import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService, type Tx } from '../db/prisma.service';
import { addDays, dbDate, fromDbDate, istDate } from '../common/time';
import { type Cycle, financialYear, GST_PERCENT, PLAN_CODES, PLANS, type PlanCode, periodEnd, planOf, quote, SETUP_FEE_PAISE, subscriptionStatus } from './plans';

const sellerFromEnv = () => ({
  name: process.env.PLATFORM_LEGAL_NAME || null,
  gstin: process.env.PLATFORM_GSTIN || null,
  address: process.env.PLATFORM_ADDRESS || null,
});

/** Plans, limits and subscription payments. Card or UPI checkout for the platform is not built yet. */
@Injectable()
export class SubscriptionsService {
  constructor(private readonly db: PrismaService) {}

  /** Throws when adding one more doctor or branch would go over the clinic's plan. */
  async assertWithinLimit(tx: Tx, clinicId: string, what: 'doctors' | 'branches') {
    const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { plan: true } });
    const plan = planOf(clinic.plan);
    const used = what === 'doctors'
      ? await tx.doctor.count({ where: { clinicId, active: true } })
      : await tx.branch.count({ where: { clinicId } });
    if (used >= plan[what]) {
      const noun = what === 'doctors' ? (plan.doctors === 1 ? 'doctor' : 'doctors') : (plan.branches === 1 ? 'branch' : 'branches');
      throw new ForbiddenException(`The ${plan.name} plan allows ${plan[what]} ${noun}. Move to a bigger plan to add more.`);
    }
  }

  /** Full view for the clinic owner (and platform admin). */
  async overview(clinicId: string) {
    return this.db.tenant(clinicId, async (tx) => {
      const c = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId } });
      const [doctors, branches, payments] = await Promise.all([
        tx.doctor.count({ where: { clinicId, active: true } }),
        tx.branch.count({ where: { clinicId } }),
        tx.subscriptionPayment.findMany({ where: { clinicId }, orderBy: { createdAt: 'desc' } }),
      ]);
      const plan = planOf(c.plan);
      return {
        plan: { code: c.plan, ...plan },
        cycle: c.billingCycle,
        trialEndsAt: c.trialEndsAt,
        paidUntil: c.paidUntil ? fromDbDate(c.paidUntil) : null,
        ...subscriptionStatus(c),
        usage: { doctors, branches },
        nextPayment: { plan: c.plan, cycle: c.billingCycle, ...quote(c.plan, c.billingCycle, payments.length === 0) },
        payments: payments.map((p) => ({ ...p, periodStart: fromDbDate(p.periodStart), periodEnd: fromDbDate(p.periodEnd) })),
        catalogue: PLAN_CODES.map((code) => ({ code, ...PLANS[code], yearlyPaise: PLANS[code].monthlyPaise * 10 })),
        setupFeePaise: SETUP_FEE_PAISE,
        gstPercent: GST_PERCENT,
      };
    });
  }

  /** Tax invoice for one payment. Seller details come from PLATFORM_* settings. */
  async invoice(clinicId: string, paymentId: string) {
    return this.db.tenant(clinicId, async (tx) => {
      const p = await tx.subscriptionPayment.findFirst({ where: { id: paymentId, clinicId } });
      if (!p) throw new NotFoundException('Invoice not found');
      const c = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { name: true, address: true, city: true, gstin: true } });
      const seller = sellerFromEnv();
      // Place of supply from the GST state codes; without the buyer's GSTIN, assume the same state.
      const interState = !!(seller.gstin && c.gstin && seller.gstin.slice(0, 2) !== c.gstin.slice(0, 2));
      const half = Math.floor(p.gstPaise / 2);
      return {
        ...p,
        periodStart: fromDbDate(p.periodStart),
        periodEnd: fromDbDate(p.periodEnd),
        planName: planOf(p.plan).name,
        seller,
        sellerReady: !!(seller.name && seller.gstin && seller.address),
        buyer: c,
        tax: interState
          ? { igstPaise: p.gstPaise }
          : { cgstPaise: half, sgstPaise: p.gstPaise - half },
        sacCode: '998314',
      };
    });
  }

  /** Platform admin: change plan, billing cycle or trial end. */
  async setPlan(clinicId: string, input: { plan?: PlanCode; cycle?: Cycle; trialEndsOn?: string | null }) {
    return this.db.system(async (tx) => {
      const c = await tx.clinic.findUnique({ where: { id: clinicId } });
      if (!c) throw new NotFoundException('Clinic not found');
      if (input.plan) {
        const target = PLANS[input.plan];
        const doctors = await tx.doctor.count({ where: { clinicId, active: true } });
        const branches = await tx.branch.count({ where: { clinicId } });
        if (doctors > target.doctors || branches > target.branches) {
          throw new BadRequestException(`This clinic has ${doctors} active doctors and ${branches} branches, more than the ${target.name} plan allows.`);
        }
      }
      const updated = await tx.clinic.update({
        where: { id: clinicId },
        data: {
          plan: input.plan,
          billingCycle: input.cycle,
          trialEndsAt: input.trialEndsOn === undefined ? undefined : input.trialEndsOn === null ? null : new Date(`${input.trialEndsOn}T23:59:59+05:30`),
        },
      });
      return { before: { plan: c.plan, cycle: c.billingCycle, trialEndsAt: c.trialEndsAt }, after: { plan: updated.plan, cycle: updated.billingCycle, trialEndsAt: updated.trialEndsAt } };
    });
  }

  /**
   * Platform admin records money received (UPI, bank transfer…) for the clinic's current plan
   * and cycle. The amount is always the plan price; the paid period starts the day after the
   * last paid day, or today.
   */
  async recordPayment(clinicId: string, recordedById: string | null, input: { method: string; reference?: string }, now = new Date()) {
    return this.db.system(async (tx) => {
      const c = await tx.clinic.findUnique({ where: { id: clinicId } });
      if (!c) throw new NotFoundException('Clinic not found');
      const first = (await tx.subscriptionPayment.count({ where: { clinicId } })) === 0;
      const q = quote(c.plan, c.billingCycle, first);
      const today = istDate(now);
      const lastPaid = c.paidUntil ? fromDbDate(c.paidUntil) : null;
      const start = lastPaid && lastPaid >= today ? addDays(lastPaid, 1) : today;
      const end = periodEnd(start, c.billingCycle);
      const fy = financialYear(today);
      const counter = await tx.platformCounter.upsert({
        where: { key: `subscription_invoice:${fy}` },
        create: { key: `subscription_invoice:${fy}`, value: 1 },
        update: { value: { increment: 1 } },
      });
      const payment = await tx.subscriptionPayment.create({
        data: {
          clinicId, number: `SUB/${fy}/${String(counter.value).padStart(4, '0')}`,
          plan: c.plan, cycle: c.billingCycle, periodStart: dbDate(start), periodEnd: dbDate(end),
          ...q, method: input.method, reference: input.reference, recordedById,
        },
      });
      await tx.clinic.update({ where: { id: clinicId }, data: { paidUntil: dbDate(end), trialEndsAt: null } });
      return { ...payment, periodStart: start, periodEnd: end };
    });
  }
}
