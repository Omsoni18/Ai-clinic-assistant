'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { addDays, api, dateLabel, timeIST, todayIST } from '@/lib/api';
import { can, useSession } from '@/lib/session';
import { INVOICE_STATUS, inr, METHOD_LABEL, type InvoiceStatus, type PaymentMethod } from '@/lib/billing';
import { ErrorNote, Shell } from '@/components/Shell';
import { tk, useT } from '@/lib/i18n';
import { Bone, EmptyState, RowsSkeleton, Waiting } from '@/components/States';

interface Row {
  id: string; number: string; totalPaise: number; receivedPaise: number; paidPaise: number; status: InvoiceStatus; createdAt: string;
  patient: { id: string; name: string; mobile: string };
}
interface Daily {
  methods: { method: PaymentMethod; count: number; receivedPaise: number; refundedPaise: number; netPaise: number }[];
  receivedPaise: number; refundedPaise: number; netPaise: number; invoicesIssued: number; billedPaise: number; gstPaise: number;
  outstandingPaise: number; outstandingInvoices: number; pendingLinks: { count: number; amountPaise: number };
}

const FILTERS: { key: '' | InvoiceStatus | 'OPEN'; label: string }[] = [
  { key: '', label: tk('All') },
  { key: 'OPEN', label: tk('Unpaid') },
  { key: 'PAID', label: tk('Paid') },
  { key: 'CANCELLED', label: tk('Cancelled') },
];

export default function BillingPage() {
  const { session } = useSession();
  const role = session?.role;
  const t = useT();
  const [date, setDate] = useState(todayIST());
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['key']>('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [daily, setDaily] = useState<Daily | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState({ rows: false, daily: false });

  const load = useCallback(() => {
    setError(null);
    // "Unpaid" spans all dates: it is the list to chase.
    const q = filter === 'OPEN' ? '' : `?date=${date}${filter ? `&status=${filter}` : ''}`;
    api<Row[]>(`/billing/invoices${q}`)
      .then((r) => setRows(filter === 'OPEN' ? r.filter((x) => x.status === 'ISSUED' || x.status === 'PARTIALLY_PAID') : r))
      .catch((e) => { setError(e.message); setFailed((f) => ({ ...f, rows: true })); });
    if (can(role, 'ACCOUNTANT')) api<Daily>(`/billing/reports/daily?date=${date}`).then(setDaily).catch((e) => { setError(e.message); setFailed((f) => ({ ...f, daily: true })); });
  }, [date, filter, role]);
  useEffect(() => { if (role) load(); }, [load, role]);

  return (
    <Shell>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h1">{t('Billing')}</h1>
          <p className="text-sm text-slate-500">{filter === 'OPEN' ? t('All unpaid bills') : dateLabel(date)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {filter !== 'OPEN' && (
            <>
              <button className="btn-secondary" onClick={() => setDate(addDays(date, -1))} aria-label={t('Previous day')}>‹</button>
              <input type="date" aria-label={t('Date')} className="input w-auto" value={date} onChange={(e) => setDate(e.target.value)} />
              <button className="btn-secondary" onClick={() => setDate(addDays(date, 1))} aria-label={t('Next day')}>›</button>
            </>
          )}
          {can(role, 'ACCOUNTANT') && <Link href="/billing/gst" className="btn-secondary">{t('GST summary')}</Link>}
          <Link href="/billing/new" className="btn-primary">{t('New bill')}</Link>
        </div>
      </div>
      <ErrorNote error={error} />

      {!daily && !failed.daily && filter !== 'OPEN' && can(role, 'ACCOUNTANT') && (
        <Waiting className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => <div key={i} className="card h-[90px] space-y-2"><Bone className="h-3 w-20" /><Bone className="h-6 w-24" /><Bone className="h-3 w-16" /></div>)}
          <div className="card h-[232px] space-y-3 sm:col-span-2 sm:h-[104px] lg:col-span-4"><Bone className="h-3 w-32" /><Bone className="h-10 w-full" /></div>
        </Waiting>
      )}
      {daily && filter !== 'OPEN' && (
        <section className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label={t('Collected (net)')} value={inr(daily.netPaise)} note={daily.refundedPaise ? t('{received} in, {refunded} refunded', { received: inr(daily.receivedPaise), refunded: inr(daily.refundedPaise) }) : t('{n} payments', { n: daily.methods.reduce((a, m) => a + m.count, 0) })} />
          <Stat label={t('Billed')} value={inr(daily.billedPaise)} note={`${t('{n} bills', { n: daily.invoicesIssued })}${daily.gstPaise ? ` · GST ${inr(daily.gstPaise)}` : ''}`} />
          <Stat label={t('Unpaid, all days')} value={inr(daily.outstandingPaise)} note={t('{n} bills', { n: daily.outstandingInvoices })} />
          <Stat label={t('Links waiting')} value={inr(daily.pendingLinks.amountPaise)} note={t('{n} sent, not paid yet', { n: daily.pendingLinks.count })} />
          <div className="card sm:col-span-2 lg:col-span-4">
            <h2 className="h2 mb-2">{t('Cash-up by method')}</h2>
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
              {daily.methods.map((m) => (
                <div key={m.method} className="rounded-lg bg-slate-50 px-3 py-2">
                  <div className="text-xs text-slate-500">{t(METHOD_LABEL[m.method])}</div>
                  <div className="font-semibold tabular-nums">{inr(m.netPaise)}</div>
                  {m.refundedPaise > 0 && <div className="text-xs text-red-600">−{inr(m.refundedPaise)} {t('refunds')}</div>}
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <div className="mb-2 flex gap-1">
        {FILTERS.map((f) => (
          <button key={f.key} className={filter === f.key ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => setFilter(f.key)}>{t(f.label)}</button>
        ))}
      </div>
      <div className="card p-0">
        {rows === null ? !failed.rows && <RowsSkeleton />
          : rows.length === 0 ? (
            <EmptyState icon="receipt" title={filter === 'OPEN' ? t('No unpaid bills') : t('No bills here.')}
              action={!filter && <Link href="/billing/new" className="btn-primary">{t('New bill')}</Link>}>
              {!filter && t('Bills made on this day show here.')}
            </EmptyState>
          )
          : (
            <ul className="divide-y divide-slate-100">
              {rows.map((r) => (
                <li key={r.id}>
                  <Link href={`/billing/${r.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-slate-50">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{r.patient.name}</div>
                      <div className="text-xs text-slate-500">{r.number} · {filter === 'OPEN' ? dateLabel(r.createdAt) : timeIST(r.createdAt)}</div>
                    </div>
                    <div className="text-right tabular-nums">
                      <div className="font-semibold">{inr(r.totalPaise)}</div>
                      {r.status === 'PARTIALLY_PAID' && <div className="text-xs text-slate-500">{t('{amount} due', { amount: inr(r.totalPaise - r.receivedPaise) })}</div>}
                    </div>
                    <span className={`badge ${INVOICE_STATUS[r.status].style}`}>{t(INVOICE_STATUS[r.status].label)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
      </div>
    </Shell>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="card">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      <div className="text-xs text-slate-500">{note}</div>
    </div>
  );
}
