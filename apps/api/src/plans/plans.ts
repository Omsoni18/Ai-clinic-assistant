import { addDays, fromDbDate, istDate } from '../common/time';

/** Prices from the product spec (monthly, before 18% GST). Yearly = 10 months; set-up fee waived on yearly. */
export const PLANS = {
  starter: { name: 'Starter', monthlyPaise: 199_900, doctors: 1, branches: 1 },
  clinic: { name: 'Clinic', monthlyPaise: 399_900, doctors: 3, branches: 1 },
  pro: { name: 'Pro', monthlyPaise: 699_900, doctors: 10, branches: 10 },
} as const;
export type PlanCode = keyof typeof PLANS;
export const PLAN_CODES = Object.keys(PLANS) as PlanCode[];
export const SETUP_FEE_PAISE = 299_900;
export const GST_PERCENT = 18;
export const GRACE_DAYS = 7;
export const trialDays = () => Number(process.env.TRIAL_DAYS ?? 14);

export type Cycle = 'MONTHLY' | 'YEARLY';
export const planOf = (code: string) => PLANS[(code in PLANS ? code : 'starter') as PlanCode];

export function quote(plan: string, cycle: Cycle, firstPayment: boolean) {
  const p = planOf(plan);
  const basePaise = cycle === 'YEARLY' ? p.monthlyPaise * 10 : p.monthlyPaise;
  const setupFeePaise = firstPayment && cycle === 'MONTHLY' ? SETUP_FEE_PAISE : 0;
  const gstPaise = Math.round(((basePaise + setupFeePaise) * GST_PERCENT) / 100);
  return { basePaise, setupFeePaise, gstPaise, totalPaise: basePaise + setupFeePaise + gstPaise };
}

/** Same day next month (or year), minus one day; clamps 31 Jan to the end of February. */
export function periodEnd(start: string, cycle: Cycle): string {
  const [y, m, d] = start.split('-').map(Number);
  const months = cycle === 'YEARLY' ? 12 : 1;
  const ty = y + Math.floor((m - 1 + months) / 12);
  const tm = ((m - 1 + months) % 12) + 1;
  const last = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  const end = `${ty}-${String(tm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
  return addDays(end, -1);
}

export type SubStatus = 'TRIAL' | 'ACTIVE' | 'GRACE' | 'EXPIRED';

/**
 * Where a clinic stands. Nothing is locked automatically when it lapses: the owner sees a
 * warning, and platform admin decides whether to pause the account.
 */
export function subscriptionStatus(c: { trialEndsAt: Date | null; paidUntil: Date | null }, now = new Date()) {
  const today = istDate(now);
  const paid = c.paidUntil ? fromDbDate(c.paidUntil) : null;
  if (paid && paid >= today) return { status: 'ACTIVE' as SubStatus, endsOn: paid, daysLeft: daysBetween(today, paid) };
  const trial = c.trialEndsAt ? istDate(c.trialEndsAt) : null;
  if (c.trialEndsAt && c.trialEndsAt > now) return { status: 'TRIAL' as SubStatus, endsOn: trial!, daysLeft: daysBetween(today, trial!) };
  const ended = [paid, trial].filter((x): x is string => !!x).sort().pop() ?? null;
  if (ended && daysBetween(ended, today) <= GRACE_DAYS) {
    return { status: 'GRACE' as SubStatus, endsOn: ended, daysLeft: GRACE_DAYS - daysBetween(ended, today) };
  }
  return { status: 'EXPIRED' as SubStatus, endsOn: ended, daysLeft: 0 };
}

function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Indian financial year label for a date, e.g. 2026-12-13 -> 2026-27. */
export function financialYear(date: string) {
  const [y, m] = date.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
