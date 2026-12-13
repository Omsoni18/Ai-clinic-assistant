import { tk } from '@/lib/i18n';

export type InvoiceStatus = 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'CANCELLED';
export type PaymentMethod = 'CASH' | 'CARD' | 'UPI' | 'UPI_LINK' | 'OTHER';

export const INVOICE_STATUS: Record<InvoiceStatus, { label: string; style: string }> = {
  ISSUED: { label: tk('Unpaid'), style: 'bg-amber-50 text-amber-700' },
  PARTIALLY_PAID: { label: tk('Part paid'), style: 'bg-sky-50 text-sky-700' },
  PAID: { label: tk('Paid'), style: 'bg-emerald-50 text-emerald-700' },
  CANCELLED: { label: tk('Cancelled'), style: 'bg-slate-100 text-slate-500 line-through' },
};

export const METHOD_LABEL: Record<PaymentMethod, string> = {
  CASH: tk('Cash'),
  CARD: tk('Card'),
  UPI: tk('UPI at desk'),
  UPI_LINK: tk('Online link'),
  OTHER: tk('Other'),
};

/** Rupees with paise when there are any, Indian digit grouping. */
export const inr = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** "1,250.50" or "1250" typed by staff → paise. NaN when not a number. */
export const toPaise = (rupees: string) => Math.round(Number(rupees.replace(/,/g, '').trim()) * 100);
