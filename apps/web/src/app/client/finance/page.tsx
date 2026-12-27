'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, rupees, todayIST } from '@/lib/api';
import { CYCLE_LABEL, SUB_STATUS } from '@/lib/plans';
import { tk, useT } from '@/lib/i18n';
import { ErrorNote, Shell } from '@/components/Shell';
import { AreaHeader, Stat } from '@/components/ClientUi';
import { LockIcon } from '@/components/StepUp';
import { OverviewSkeleton } from '@/components/States';

interface Finance {
  clinicBilling: {
    from: string; to: string; billedPaise: number; bills: number; cancelledBills: number; collectedPaise: number;
    refundedPaise: number; outstandingPaise: number; byMethod: Record<string, number>;
    recentPayments: { id: string; method: string; amountPaise: number; at: string; invoiceNumber: string }[];
    refunds: { id: string; amountPaise: number; reason: string | null; status: string; at: string; method: string; invoiceNumber: string }[];
  };
  platformSubscription: null | {
    plan: string; status: string; endsOn: string | null; cycle: string; nextPayment: { totalPaise: number };
    invoices: { id: string; number: string; totalPaise: number; periodStart: string; periodEnd: string; method: string; createdAt: string }[];
  };
  permissions: { refunds: boolean; cancelBills: boolean; gatewaySettings: boolean; platformSubscription: boolean; stepUpRequired: boolean };
}

const REFUND_STATUS: Record<string, string> = { PENDING: tk('Pending'), PROCESSED: tk('Processed'), FAILED: tk('Failed') };
const PAY_METHOD: Record<string, string> = { CASH: tk('Cash'), CARD: tk('Card'), UPI: 'UPI', UPI_LINK: tk('Payment link'), OTHER: tk('Other') };

export default function FinanceArea() {
  const t = useT();
  const today = todayIST();
  const [range, setRange] = useState({ from: `${today.slice(0, 8)}01`, to: today });
  const [d, setD] = useState<Finance | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((r: { from: string; to: string }) => {
    setError(null);
    api<Finance>(`/client/finance?from=${r.from}&to=${r.to}`).then(setD).catch((e) => setError(e.message));
  }, []);
  useEffect(() => { load(range); }, [load]); // eslint-disable-line react-hooks/exhaustive-deps

  const b = d?.clinicBilling;
  const maxMethod = b ? Math.max(1, ...Object.values(b.byMethod)) : 1;
  return (
    <Shell>
      <AreaHeader no="02" title={t('Finance')} note={t('Clinic billing: what patients pay you. Refunds, cancelled bills and payment keys ask you to confirm it is you first.')} />
      <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); load(range); }}>
        <label className="text-xs">{t('From')}<input type="date" className="input mt-1" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
        <label className="text-xs">{t('To')}<input type="date" className="input mt-1" value={range.to} min={range.from} max={today} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
        <button className="btn-secondary">{t('Show')}</button>
        <Link href="/billing" className="btn-primary ml-auto">{t('Open billing')}</Link>
      </form>
      <ErrorNote error={error} />
      {!d || !b ? !error && <OverviewSkeleton /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat label={t('Billed')} value={rupees(b.billedPaise)} />
            <Stat label={t('Collected')} value={rupees(b.collectedPaise)} tone="bg-lime/40" />
            <Stat label={t('Refunded')} value={rupees(b.refundedPaise)} />
            <Stat label={t('Outstanding')} value={rupees(b.outstandingPaise)} tone={b.outstandingPaise ? 'bg-pop/50' : ''} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="card space-y-3">
              <h2 className="h2">{t('Collections by method')}</h2>
              {Object.keys(b.byMethod).length === 0 ? <p className="text-sm text-slate-500">{t('No payments in this period.')}</p> : (
                <ul className="space-y-2 text-sm">
                  {Object.entries(b.byMethod).map(([m, paise]) => (
                    <li key={m}>
                      <div className="flex justify-between"><span>{t(PAY_METHOD[m] ?? m)}</span><span className="tabular-nums">{rupees(paise)}</span></div>
                      <div className="mt-1 h-1.5 bg-surface-2"><div className="h-full animate-grow bg-ink" style={{ width: `${(paise / maxMethod) * 100}%` }} /></div>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-muted">{t('{n} bills, {c} cancelled, {from} to {to}', { n: b.bills, c: b.cancelledBills, from: dateLabel(b.from), to: dateLabel(b.to) })}</p>
            </section>
            <section className="card space-y-3">
              <h2 className="h2">{t('Recent receipts')}</h2>
              {b.recentPayments.length === 0 ? <p className="text-sm text-slate-500">{t('No payments in this period.')}</p> : (
                <ul className="divide-y divide-slate-100 text-sm">
                  {b.recentPayments.map((p) => (
                    <li key={p.id} className="flex justify-between gap-2 py-1.5">
                      <span>{p.invoiceNumber} · {t(PAY_METHOD[p.method] ?? p.method)}</span>
                      <span className="tabular-nums">{rupees(p.amountPaise)} <span className="text-xs text-muted">· {dateLabel(p.at)}</span></span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="card space-y-3">
              <h2 className="h2">{t('Refunds')}</h2>
              {b.refunds.length === 0 ? <p className="text-sm text-slate-500">{t('No refunds in this period.')}</p> : (
                <ul className="divide-y divide-slate-100 text-sm">
                  {b.refunds.map((r) => (
                    <li key={r.id} className="py-1.5">
                      <div className="flex justify-between gap-2"><span>{r.invoiceNumber} · {t(REFUND_STATUS[r.status] ?? r.status)}</span><span className="tabular-nums">{rupees(r.amountPaise)}</span></div>
                      {r.reason && <div className="text-xs text-muted">{r.reason}</div>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="card space-y-2">
              <h2 className="h2">{t('Your permissions here')}</h2>
              <ul className="space-y-1 text-sm">
                <li>{d.permissions.refunds ? '✓' : '—'} {t('Refunds and cancelling bills')} <span className="inline-flex items-center gap-1 text-xs text-muted"><LockIcon className="h-3 w-3" />{t('confirm it is you')}</span></li>
                <li>{d.permissions.gatewaySettings ? '✓' : '—'} {t('Payment gateway keys')}</li>
                <li>{d.permissions.platformSubscription ? '✓' : '—'} {t('Subscription invoices from us')}</li>
              </ul>
            </section>
          </div>

          {d.platformSubscription && (
            <section className="border-[0.8px] border-ink bg-surface p-4">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <h2 className="h2">{t('What you pay us')}</h2>
                <span className="text-xs text-muted">{t('Kept separate from patient billing')}</span>
                <span className={`badge ml-auto ${SUB_STATUS[d.platformSubscription.status]?.style ?? ''}`}>{t(SUB_STATUS[d.platformSubscription.status]?.label ?? d.platformSubscription.status)}</span>
              </div>
              <p className="mb-2 text-sm">
                {t(d.platformSubscription.plan)} · {t(CYCLE_LABEL[d.platformSubscription.cycle] ?? d.platformSubscription.cycle)}
                {d.platformSubscription.endsOn ? ` · ${t('until')} ${dateLabel(d.platformSubscription.endsOn)}` : ''}
                {' · '}{t('Next payment')} <b className="tabular-nums">{rupees(d.platformSubscription.nextPayment.totalPaise)}</b>
              </p>
              {d.platformSubscription.invoices.length === 0 ? <p className="text-sm text-slate-500">{t('No payments yet.')}</p> : (
                <ul className="divide-y divide-slate-200 text-sm">
                  {d.platformSubscription.invoices.map((i) => (
                    <li key={i.id} className="flex flex-wrap justify-between gap-2 py-1.5">
                      <span className="tabular-nums">{i.number}</span>
                      <span>{dateLabel(i.periodStart)} – {dateLabel(i.periodEnd)}</span>
                      <span className="tabular-nums">{rupees(i.totalPaise)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <Link href="/settings/plan" className="mt-3 inline-block text-sm underline">{t('Plan and billing')}</Link>
            </section>
          )}
        </div>
      )}
    </Shell>
  );
}
