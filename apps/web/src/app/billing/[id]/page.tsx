'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, timeIST, type Role } from '@/lib/api';
import { can, useSession } from '@/lib/session';
import { INVOICE_STATUS, inr, METHOD_LABEL, toPaise, type InvoiceStatus, type PaymentMethod } from '@/lib/billing';
import { ErrorNote, Shell } from '@/components/Shell';
import { PACKAGE_STATUS } from '@/components/PatientPackages';
import { tk, useT } from '@/lib/i18n';
import { CardsSkeleton } from '@/components/States';

interface Refund { id: string; amountPaise: number; reason: string; status: 'PENDING' | 'PROCESSED' | 'FAILED'; createdAt: string }
interface Payment {
  id: string; method: PaymentMethod; amountPaise: number; status: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
  reference: string | null; linkUrl: string | null; qr: string | null; createdAt: string; confirmedAt: string | null; refunds: Refund[];
}
interface Invoice {
  id: string; number: string; status: InvoiceStatus; createdAt: string; notes: string | null;
  items: { description: string; qty: number; unitPaise: number; gstRate: number }[];
  subtotalPaise: number; gstPaise: number; totalPaise: number; receivedPaise: number; paidPaise: number; duePaise: number; refundedPaise: number;
  patient: { id: string; name: string; mobile: string };
  appointment: { startsAt: string; doctor: { name: string } } | null;
  clinic: { name: string; address: string | null; city: string | null; phone: string | null; gstin: string | null };
  payments: Payment[];
  patientPackage: { id: string; name: string; sittingsTotal: number; sittingsUsed: number; status: 'ACTIVE' | 'COMPLETED' | 'CANCELLED'; cancelledReason: string | null } | null;
}

const PAY_STATUS: Record<Payment['status'], string> = {
  PENDING: tk('Waiting for payment'),
  SUCCEEDED: tk('Received'),
  FAILED: tk('Could not create link'),
  CANCELLED: tk('Withdrawn'),
};

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const { session } = useSession();
  const role = session?.role;
  const t = useT();
  const [inv, setInv] = useState<Invoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<Invoice>(`/billing/invoices/${id}`).then(setInv).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  // While a link is out, check every 10 seconds for Razorpay's confirmation.
  const waiting = inv?.payments.some((p) => p.status === 'PENDING');
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, [waiting, load]);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true); setError(null); setNote(null);
    // Reloads after a failure too: a payment link can be ready although WhatsApp did not get it.
    try { await fn(); await load(); if (done) setNote(done); } catch (e) { await load(); setError((e as Error).message); } finally { setBusy(false); }
  };

  if (!inv) return <Shell><ErrorNote error={error} />{!error && <CardsSkeleton box="h-80" />}</Shell>;
  const cgst = Math.floor(inv.gstPaise / 2);
  const open = inv.status === 'ISSUED' || inv.status === 'PARTIALLY_PAID';
  const front = can(role, 'RECEPTIONIST', 'ACCOUNTANT');

  return (
    <Shell>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Link href="/billing" className="text-sm text-slate-500 hover:text-slate-800">← {t('Billing')}</Link>
        <button className="btn-secondary" onClick={() => window.print()}>{t('Print')}</button>
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        {/* The bill itself: this is what prints. */}
        <article className="card print:border-0 print:shadow-none">
          <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <div className="text-lg font-semibold">{inv.clinic.name}</div>
              <div className="text-xs text-slate-600">{[inv.clinic.address, inv.clinic.city].filter(Boolean).join(', ')}</div>
              {inv.clinic.phone && <div className="text-xs text-slate-600">{inv.clinic.phone}</div>}
              {inv.clinic.gstin && <div className="text-xs text-slate-600">GSTIN {inv.clinic.gstin}</div>}
            </div>
            <div className="text-right">
              <div className="text-sm font-semibold">{inv.gstPaise > 0 ? t('Tax invoice') : t('Bill of supply')}</div>
              <div className="text-sm tabular-nums">{inv.number}</div>
              <div className="text-xs text-slate-600">{dateLabel(inv.createdAt)}, {timeIST(inv.createdAt)}</div>
              <span className={`badge mt-1 ${INVOICE_STATUS[inv.status].style}`}>{t(INVOICE_STATUS[inv.status].label)}</span>
            </div>
          </header>
          <div className="py-3 text-sm">
            <div className="text-xs text-slate-500">{t('Billed to')}</div>
            <div className="font-medium">{inv.patient.name}</div>
            <div className="text-xs text-slate-600">+{inv.patient.mobile}{inv.appointment ? ` · ${inv.appointment.doctor.name}, ${dateLabel(inv.appointment.startsAt)}` : ''}</div>
          </div>
          <table className="w-full text-sm">
            <thead className="border-y border-slate-200 text-left text-xs text-slate-500">
              <tr><th className="py-2">{t('Item')}</th><th className="py-2 pl-3 text-right">{t('Qty')}</th><th className="py-2 pl-3 text-right">{t('Rate')}</th>{inv.gstPaise > 0 && <th className="py-2 pl-3 text-right">GST</th>}<th className="py-2 pl-3 text-right">{t('Amount')}</th></tr>
            </thead>
            <tbody>
              {inv.items.map((it, i) => (
                <tr key={i} className="border-b border-slate-100">
                  <td className="py-2 pr-2">{it.description}</td>
                  <td className="py-2 pl-3 text-right tabular-nums whitespace-nowrap">{it.qty}</td>
                  <td className="py-2 pl-3 text-right tabular-nums whitespace-nowrap">{inr(it.unitPaise)}</td>
                  {inv.gstPaise > 0 && <td className="py-2 pl-3 text-right tabular-nums whitespace-nowrap">{it.gstRate}%</td>}
                  <td className="py-2 pl-3 text-right tabular-nums whitespace-nowrap">{inr(it.qty * it.unitPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="ml-auto mt-3 w-full max-w-xs space-y-1 text-sm">
            <Line label={t('Subtotal')} value={inr(inv.subtotalPaise)} />
            {inv.gstPaise > 0 && <Line label="CGST" value={inr(cgst)} />}
            {inv.gstPaise > 0 && <Line label="SGST" value={inr(inv.gstPaise - cgst)} />}
            <Line label={t('Total')} value={inr(inv.totalPaise)} bold />
            <Line label={t('Received')} value={inr(inv.receivedPaise)} />
            {inv.refundedPaise > 0 && <Line label={t('Refunded')} value={`−${inr(inv.refundedPaise)}`} />}
            {inv.status !== 'CANCELLED' && <Line label={t('Due')} value={inr(inv.duePaise)} bold />}
          </dl>
          {inv.paidPaise > inv.totalPaise && (
            <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 print:hidden">
              {t('Overpaid by {amount} (for example a withdrawn link that was paid anyway). Refund the difference.', { amount: inr(inv.paidPaise - inv.totalPaise) })}
            </p>
          )}
          {inv.notes && <p className="mt-3 text-xs text-slate-600">{inv.notes}</p>}
          {inv.payments.some((p) => p.status === 'SUCCEEDED') && (
            <div className="mt-4 border-t border-slate-200 pt-2 text-xs text-slate-600">
              {inv.payments.filter((p) => p.status === 'SUCCEEDED').map((p) => (
                <div key={p.id}>{t(METHOD_LABEL[p.method])} {inr(p.amountPaise)} · {dateLabel(p.confirmedAt ?? p.createdAt)}{p.reference ? ` (${t('ref')} ${p.reference})` : ''}</div>
              ))}
            </div>
          )}
        </article>

        <aside className="space-y-4 print:hidden">
          <ErrorNote error={error} />
          {note && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{note}</div>}
          {open && front && inv.duePaise > 0 && <TakePayment inv={inv} busy={busy} act={act} />}
          {inv.payments.length > 0 && (
            <section className="card space-y-3">
              <h2 className="h2">{t('Payments')}</h2>
              {inv.payments.map((p) => (
                <PaymentRow key={p.id} p={p} role={role} busy={busy} act={act} />
              ))}
            </section>
          )}
          {inv.patientPackage && <PackageOnBill pp={inv.patientPackage} patientId={inv.patient.id} role={role} busy={busy} act={act} />}
          {open && can(role, 'ACCOUNTANT') && inv.paidPaise === 0 && <CancelInvoice id={inv.id} busy={busy} act={act} />}
        </aside>
      </div>
    </Shell>
  );
}

type Act = (fn: () => Promise<unknown>, done?: string) => Promise<void>;

function TakePayment({ inv, busy, act }: { inv: Invoice; busy: boolean; act: Act }) {
  const t = useT();
  const [method, setMethod] = useState<'CASH' | 'CARD' | 'UPI' | 'OTHER'>('CASH');
  const [amount, setAmount] = useState(String(inv.duePaise / 100));
  const [reference, setReference] = useState('');
  useEffect(() => setAmount(String(inv.duePaise / 100)), [inv.duePaise]);
  const pending = inv.payments.find((p) => p.status === 'PENDING');
  return (
    <section className="card space-y-3">
      <h2 className="h2">{t('Take payment')} · {t('{amount} due', { amount: inr(inv.duePaise) })}</h2>
      <div className="flex flex-wrap gap-1">
        {(['CASH', 'CARD', 'UPI', 'OTHER'] as const).map((m) => (
          <button key={m} className={method === m ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => setMethod(m)}>{t(METHOD_LABEL[m])}</button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="amt">{t('Amount ₹')}</label>
          <input id="amt" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="ref">{method === 'CARD' ? t('Slip no.') : method === 'UPI' ? t('UPI ref') : t('Reference')}</label>
          <input id="ref" className="input" value={reference} onChange={(e) => setReference(e.target.value)} placeholder={t('Optional')} />
        </div>
      </div>
      <button className="btn-primary w-full" disabled={busy} onClick={() => act(async () => {
        const amountPaise = toPaise(amount);
        if (!Number.isFinite(amountPaise) || amountPaise <= 0) throw new Error(t('Enter the amount received.'));
        await api(`/billing/invoices/${inv.id}/payments`, { method: 'POST', json: { method, amountPaise, reference: reference.trim() || undefined } });
      }, t('Payment recorded.'))}>
        {t('Record {method} received', { method: t(METHOD_LABEL[method]) })}
      </button>
      <div className="border-t border-slate-100 pt-3">
        <button className="btn-secondary w-full" disabled={busy} onClick={() => act(async () => {
          const r = await api(`/billing/invoices/${inv.id}/payment-link`, { method: 'POST', json: { send: true } });
          if (r.numberTyped) throw new Error(t('Not sent: this number was only typed in an online booking. Show the QR or share the link yourself: {url}', { url: r.url }));
          if (!r.sent) throw new Error(t('Link ready, but WhatsApp could not deliver it. Show the QR or share: {url}', { url: r.url }));
        }, t('Payment link sent on WhatsApp. It will show as paid once Razorpay confirms.'))}>
          {pending ? t('Send the payment link again') : t('Send payment link on WhatsApp')}
        </button>
        <p className="mt-1 text-xs text-slate-500">{t("UPI or card through the clinic's Razorpay account. Counted only after Razorpay confirms.")}</p>
      </div>
    </section>
  );
}

function PaymentRow({ p, role, busy, act }: { p: Payment; role: string | null | undefined; busy: boolean; act: Act }) {
  const t = useT();
  const [refunding, setRefunding] = useState(false);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const refundable = p.amountPaise - p.refunds.filter((r) => r.status !== 'FAILED').reduce((a, r) => a + r.amountPaise, 0);
  return (
    <div className="rounded-lg border border-slate-200 p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="font-medium">{t(METHOD_LABEL[p.method])} · {inr(p.amountPaise)}</div>
          <div className="text-xs text-slate-500">{t(PAY_STATUS[p.status])} · {dateLabel(p.confirmedAt ?? p.createdAt)} {timeIST(p.confirmedAt ?? p.createdAt)}{p.reference ? ` · ${p.reference}` : ''}</div>
        </div>
        {p.status === 'PENDING' && <span className="badge bg-amber-50 text-amber-700">{t('Unpaid link')}</span>}
      </div>
      {p.status === 'PENDING' && p.linkUrl && (
        <div className="mt-2 flex items-center gap-3">
          {p.qr && <img src={p.qr} alt={t('QR code of the payment link')} className="h-28 w-28 rounded border border-slate-200" />}
          <div className="min-w-0 space-y-1">
            <a href={p.linkUrl} target="_blank" rel="noreferrer" className="block truncate text-xs text-brand-700 underline">{p.linkUrl}</a>
            <p className="text-xs text-slate-500">{t('Patient can scan this at the desk.')}</p>
            {(role === 'OWNER' || role === 'RECEPTIONIST' || role === 'ACCOUNTANT') && (
              <button className="btn-secondary btn-sm" disabled={busy} onClick={() => act(() => api(`/billing/payments/${p.id}/cancel-link`, { method: 'POST' }), t('Link withdrawn.'))}>{t('Withdraw link')}</button>
            )}
          </div>
        </div>
      )}
      {p.refunds.map((r) => (
        <div key={r.id} className="mt-1 text-xs text-red-700">
          {t('Refund')} {inr(r.amountPaise)} · {r.status === 'PENDING' ? t('waiting for Razorpay') : r.status === 'FAILED' ? t('failed') : t('done')} · {r.reason}
          {r.status === 'PENDING' && (role === 'OWNER' || role === 'ACCOUNTANT') && (
            <button className="btn-secondary btn-sm ml-2" disabled={busy} onClick={() => act(() => api(`/billing/refunds/${r.id}/check`, { method: 'POST' }), t('Refund checked with Razorpay.'))}>{t('Check now')}</button>
          )}
        </div>
      ))}
      {p.status === 'SUCCEEDED' && refundable > 0 && (role === 'OWNER' || role === 'ACCOUNTANT') && (
        refunding ? (
          <div className="mt-2 space-y-2">
            <input className="input" inputMode="decimal" placeholder={t('Up to {amount}', { amount: inr(refundable) })} value={amount} onChange={(e) => setAmount(e.target.value)} aria-label={t('Refund amount in rupees')} />
            <input className="input" placeholder={t('Reason')} value={reason} onChange={(e) => setReason(e.target.value)} aria-label={t('Refund reason')} />
            <div className="flex gap-2">
              <button className="btn-danger btn-sm" disabled={busy} onClick={() => act(async () => {
                const r = await api(`/billing/payments/${p.id}/refund`, { method: 'POST', json: { amountPaise: toPaise(amount), reason } });
                setRefunding(false);
                return r;
              }, p.method === 'UPI_LINK' ? t('Refund requested from Razorpay.') : t('Refund recorded. Hand the money back to the patient.'))}>{t('Refund')}</button>
              <button className="btn-secondary btn-sm" onClick={() => setRefunding(false)}>{t('Back')}</button>
            </div>
          </div>
        ) : (
          <button className="btn-secondary btn-sm mt-2" onClick={() => { setAmount(String(refundable / 100)); setRefunding(true); }}>{t('Refund…')}</button>
        )
      )}
    </div>
  );
}

/** The treatment package this bill paid for. Only the accountant can stop a package (for a refund, say). */
function PackageOnBill({ pp, patientId, role, busy, act }: { pp: NonNullable<Invoice['patientPackage']>; patientId: string; role: Role | null | undefined; busy: boolean; act: Act }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  return (
    <section className="card space-y-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="h2">{t('Treatment package')}</h2>
        <span className={`badge ${PACKAGE_STATUS[pp.status].style}`}>{t(PACKAGE_STATUS[pp.status].label)}</span>
      </div>
      <p>{pp.name} · {t('{used} of {total} sittings done', { used: pp.sittingsUsed, total: pp.sittingsTotal })}</p>
      {pp.cancelledReason && <p className="text-xs text-slate-500">{pp.cancelledReason}</p>}
      {can(role, 'RECEPTIONIST', 'DOCTOR') && <Link className="text-brand-700 hover:underline" href={`/patients/${patientId}`}>{t('Open patient')}</Link>}
      {pp.status === 'ACTIVE' && can(role, 'ACCOUNTANT') && (open ? (
        <div className="space-y-2">
          <input className="input" placeholder={t('Why is this package stopped?')} value={reason} onChange={(e) => setReason(e.target.value)} aria-label={t('Reason')} />
          <div className="flex gap-2">
            <button className="btn-danger btn-sm" disabled={busy || reason.trim().length < 3} onClick={() => act(() => api(`/patient-packages/${pp.id}/cancel`, { method: 'POST', json: { reason } }), t('Package stopped.'))}>{t('Stop package')}</button>
            <button className="btn-secondary btn-sm" onClick={() => setOpen(false)}>{t('Keep it')}</button>
          </div>
          <p className="text-xs text-slate-500">{t('The bill stays as it is. Refund any unused sittings from the payment above.')}</p>
        </div>
      ) : (
        <button className="btn-secondary btn-sm" onClick={() => setOpen(true)}>{t('Stop this package…')}</button>
      ))}
    </section>
  );
}

function CancelInvoice({ id, busy, act }: { id: string; busy: boolean; act: Act }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  return (
    <section className="card">
      {open ? (
        <div className="space-y-2">
          <input className="input" placeholder={t('Why is this bill cancelled?')} value={reason} onChange={(e) => setReason(e.target.value)} aria-label={t('Cancel reason')} />
          <div className="flex gap-2">
            <button className="btn-danger btn-sm" disabled={busy} onClick={() => act(() => api(`/billing/invoices/${id}/cancel`, { method: 'POST', json: { reason } }), t('Bill cancelled.'))}>{t('Cancel bill')}</button>
            <button className="btn-secondary btn-sm" onClick={() => setOpen(false)}>{t('Keep it')}</button>
          </div>
        </div>
      ) : (
        <button className="btn-danger btn-sm" onClick={() => setOpen(true)}>{t('Cancel this bill…')}</button>
      )}
    </section>
  );
}

function Line({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className={`flex justify-between ${bold ? 'font-semibold' : 'text-slate-600'}`}>
      <dt>{label}</dt><dd className="tabular-nums">{value}</dd>
    </div>
  );
}
