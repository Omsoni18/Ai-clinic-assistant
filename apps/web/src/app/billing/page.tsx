'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { addDays, api, dateLabel, timeIST, todayIST } from '@/lib/api';
import { can, useSession } from '@/lib/session';
import { INVOICE_STATUS, inr, METHOD_LABEL, type InvoiceStatus, type PaymentMethod } from '@/lib/billing';
import { ErrorNote, Shell } from '@/components/Shell';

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
  { key: '', label: 'All' },
  { key: 'OPEN', label: 'Unpaid' },
  { key: 'PAID', label: 'Paid' },
  { key: 'CANCELLED', label: 'Cancelled' },
];

export default function BillingPage() {
  const { session } = useSession();
  const role = session?.role;
  const [date, setDate] = useState(todayIST());
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['key']>('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [daily, setDaily] = useState<Daily | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    // "Unpaid" spans all dates: it is the list to chase.
    const q = filter === 'OPEN' ? '' : `?date=${date}${filter ? `&status=${filter}` : ''}`;
    api<Row[]>(`/billing/invoices${q}`)
      .then((r) => setRows(filter === 'OPEN' ? r.filter((x) => x.status === 'ISSUED' || x.status === 'PARTIALLY_PAID') : r))
      .catch((e) => setError(e.message));
    if (can(role, 'ACCOUNTANT')) api<Daily>(`/billing/reports/daily?date=${date}`).then(setDaily).catch((e) => setError(e.message));
  }, [date, filter, role]);
  useEffect(() => { if (role) load(); }, [load, role]);

  return (
    <Shell>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h1">Billing</h1>
          <p className="text-sm text-slate-500">{filter === 'OPEN' ? 'All unpaid bills' : dateLabel(date)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {filter !== 'OPEN' && (
            <>
              <button className="btn-secondary" onClick={() => setDate(addDays(date, -1))} aria-label="Previous day">‹</button>
              <input type="date" className="input w-auto" value={date} onChange={(e) => setDate(e.target.value)} />
              <button className="btn-secondary" onClick={() => setDate(addDays(date, 1))} aria-label="Next day">›</button>
            </>
          )}
          <Link href="/billing/new" className="btn-primary">New bill</Link>
        </div>
      </div>
      <ErrorNote error={error} />

      {daily && filter !== 'OPEN' && (
        <section className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Collected (net)" value={inr(daily.netPaise)} note={daily.refundedPaise ? `${inr(daily.receivedPaise)} in, ${inr(daily.refundedPaise)} refunded` : plural(daily.methods.reduce((a, m) => a + m.count, 0), 'payment')} />
          <Stat label="Billed" value={inr(daily.billedPaise)} note={`${daily.invoicesIssued} ${daily.invoicesIssued === 1 ? 'bill' : 'bills'}${daily.gstPaise ? ` · GST ${inr(daily.gstPaise)}` : ''}`} />
          <Stat label="Unpaid, all days" value={inr(daily.outstandingPaise)} note={`${daily.outstandingInvoices} ${daily.outstandingInvoices === 1 ? 'bill' : 'bills'}`} />
          <Stat label="Links waiting" value={inr(daily.pendingLinks.amountPaise)} note={`${daily.pendingLinks.count} sent, not paid yet`} />
          <div className="card sm:col-span-2 lg:col-span-4">
            <h2 className="h2 mb-2">Cash-up by method</h2>
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
              {daily.methods.map((m) => (
                <div key={m.method} className="rounded-lg bg-slate-50 px-3 py-2">
                  <div className="text-xs text-slate-500">{METHOD_LABEL[m.method]}</div>
                  <div className="font-semibold tabular-nums">{inr(m.netPaise)}</div>
                  {m.refundedPaise > 0 && <div className="text-xs text-red-600">−{inr(m.refundedPaise)} refunds</div>}
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <div className="mb-2 flex gap-1">
        {FILTERS.map((f) => (
          <button key={f.key} className={filter === f.key ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => setFilter(f.key)}>{f.label}</button>
        ))}
      </div>
      <div className="card p-0">
        {rows === null ? <p className="p-6 text-sm text-slate-500">Loading…</p>
          : rows.length === 0 ? <p className="p-8 text-center text-sm text-slate-500">No bills here.</p>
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
                      {r.status === 'PARTIALLY_PAID' && <div className="text-xs text-slate-500">{inr(r.totalPaise - r.receivedPaise)} due</div>}
                    </div>
                    <span className={`badge ${INVOICE_STATUS[r.status].style}`}>{INVOICE_STATUS[r.status].label}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
      </div>
    </Shell>
  );
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="card">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      <div className="text-xs text-slate-500">{note}</div>
    </div>
  );
}
