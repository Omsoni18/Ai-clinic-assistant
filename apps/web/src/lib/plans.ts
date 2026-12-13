import { tk } from './i18n';

export interface Payment {
  id: string; number: string; plan: string; cycle: 'MONTHLY' | 'YEARLY'; periodStart: string; periodEnd: string;
  basePaise: number; setupFeePaise: number; gstPaise: number; totalPaise: number; method: string; reference: string | null; createdAt: string;
}
export interface Subscription {
  plan: { code: string; name: string; monthlyPaise: number; doctors: number; branches: number };
  cycle: 'MONTHLY' | 'YEARLY';
  trialEndsAt: string | null;
  paidUntil: string | null;
  status: 'TRIAL' | 'ACTIVE' | 'GRACE' | 'EXPIRED';
  endsOn: string | null;
  daysLeft: number;
  usage: { doctors: number; branches: number };
  nextPayment: { plan: string; cycle: string; basePaise: number; setupFeePaise: number; gstPaise: number; totalPaise: number };
  payments: Payment[];
  catalogue: { code: string; name: string; monthlyPaise: number; yearlyPaise: number; doctors: number; branches: number }[];
  setupFeePaise: number;
  gstPercent: number;
}

export const SUB_STATUS: Record<string, { label: string; style: string }> = {
  TRIAL: { label: tk('Free trial'), style: 'bg-sky-50 text-sky-700' },
  ACTIVE: { label: tk('Paid'), style: 'bg-emerald-50 text-emerald-700' },
  GRACE: { label: tk('Payment due'), style: 'bg-amber-50 text-amber-800' },
  EXPIRED: { label: tk('Expired'), style: 'bg-red-50 text-red-700' },
};
export const CYCLE_LABEL: Record<string, string> = { MONTHLY: tk('Monthly'), YEARLY: tk('Yearly') };
export const METHOD_LABEL: Record<string, string> = {
  upi: 'UPI', bank_transfer: tk('Bank transfer'), card: tk('Card'), cash: tk('Cash'), cheque: tk('Cheque'),
};
