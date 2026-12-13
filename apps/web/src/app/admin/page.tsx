'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, rupees, timeIST } from '@/lib/api';
import { CYCLE_LABEL, METHOD_LABEL, SUB_STATUS, type Subscription } from '@/lib/plans';
import { ErrorNote, PlainShell } from '@/components/Shell';
import { useT } from '@/lib/i18n';

interface ClinicRow {
  id: string; name: string; city: string | null; phone: string | null; plan: string; createdAt: string;
  suspendedAt: string | null; suspendedReason: string | null; whatsappConnected: boolean;
  owner: { name: string | null; mobile: string } | null; staff: number; patients: number; appointments30d: number;
  planName: string; cycle: string; paidUntil: string | null; subscription: { status: string; endsOn: string | null; daysLeft: number };
}
interface LogRow { id: string; action: string; at: string; meta: Record<string, unknown> | null; user: { name: string | null; mobile: string } | null; clinic: { name: string } | null }

export default function AdminPage() {
  const t = useT();
  const [rows, setRows] = useState<ClinicRow[] | null>(null);
  const [log, setLog] = useState<LogRow[]>([]);
  const [q, setQ] = useState('');
  const [pausing, setPausing] = useState<string | null>(null);
  const [managing, setManaging] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (query = '') => {
    try {
      setRows(await api(`/admin/clinics${query ? `?q=${encodeURIComponent(query)}` : ''}`));
      setLog(await api('/admin/log'));
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await fn(); await load(q); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <PlainShell title={t('Platform admin')}>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h1">{t('Clinics')}</h1>
          <p className="text-sm text-slate-500">{t('Accounts only. Patient records are not visible here.')}</p>
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); load(q); }}>
          <input className="input" placeholder={t('Search name or city')} value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn-secondary">{t('Search')}</button>
        </form>
      </div>
      <ErrorNote error={error} />
      {rows === null ? <p className="text-sm text-slate-500">{t('Loading…')}</p> : (
        <div className="card overflow-x-auto p-0">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="px-3 py-2">{t('Clinic')}</th>
                <th className="px-3 py-2">{t('Owner')}</th>
                <th className="px-3 py-2 text-right">{t('Staff')}</th>
                <th className="px-3 py-2 text-right">{t('Patients')}</th>
                <th className="px-3 py-2 text-right">{t('Visits, 30 days')}</th>
                <th className="px-3 py-2">{t('WhatsApp')}</th>
                <th className="px-3 py-2">{t('Plan')}</th>
                <th className="px-3 py-2">{t('Status')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((c) => [
                <tr key={c.id} className="align-top">
                  <td className="px-3 py-2">
                    <div className="font-medium">{c.name}</div>
                    <div className="text-xs text-slate-500">{c.city ?? ''} · {t('since')} {dateLabel(c.createdAt)} · {c.plan}</div>
                  </td>
                  <td className="px-3 py-2">
                    <div>{c.owner?.name ?? '—'}</div>
                    <div className="text-xs text-slate-500">{c.owner?.mobile.replace(/^91/, '') ?? ''}</div>
                  </td>
                  <td className="px-3 py-2 text-right">{c.staff}</td>
                  <td className="px-3 py-2 text-right">{c.patients}</td>
                  <td className="px-3 py-2 text-right">{c.appointments30d}</td>
                  <td className="px-3 py-2">{c.whatsappConnected ? t('Connected') : t('Not connected')}</td>
                  <td className="px-3 py-2">
                    <div>{t(c.planName)} · {t(CYCLE_LABEL[c.cycle])}</div>
                    <span className={`badge ${SUB_STATUS[c.subscription.status].style}`}>{t(SUB_STATUS[c.subscription.status].label)}</span>
                    {c.subscription.endsOn && <div className="text-xs text-slate-500">{t('until')} {dateLabel(c.subscription.endsOn)}</div>}
                    <button className="mt-1 text-xs font-medium text-brand-700 underline" onClick={() => setManaging(managing === c.id ? null : c.id)}>{managing === c.id ? t('Close') : t('Manage')}</button>
                  </td>
                  <td className="px-3 py-2">
                    {c.suspendedAt ? (
                      <div className="space-y-1">
                        <span className="rounded bg-red-50 px-1.5 py-0.5 text-xs font-medium text-red-700">{t('Paused')}</span>
                        <div className="text-xs text-slate-500">{c.suspendedReason}</div>
                        <button className="btn-secondary" disabled={busy} onClick={() => act(() => api(`/admin/clinics/${c.id}/reactivate`, { method: 'POST' }))}>{t('Resume')}</button>
                      </div>
                    ) : pausing === c.id ? (
                      <form className="space-y-1" onSubmit={(e) => { e.preventDefault(); act(async () => { await api(`/admin/clinics/${c.id}/suspend`, { method: 'POST', json: { reason } }); setPausing(null); setReason(''); }); }}>
                        <input className="input" placeholder={t('Reason')} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
                        <div className="flex gap-1">
                          <button className="btn-danger" disabled={busy || reason.trim().length < 3}>{t('Pause')}</button>
                          <button type="button" className="btn" onClick={() => setPausing(null)}>{t('Cancel')}</button>
                        </div>
                      </form>
                    ) : (
                      <div className="space-y-1">
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-xs font-medium text-emerald-700">{t('Active')}</span>
                        <div><button className="btn-secondary" onClick={() => { setPausing(c.id); setReason(''); }}>{t('Pause')}</button></div>
                      </div>
                    )}
                  </td>
                </tr>,
                managing === c.id && (
                  <tr key={`${c.id}-manage`}><td colSpan={8} className="bg-slate-50 px-3 py-3"><ManagePlan clinicId={c.id} onChange={() => load(q)} /></td></tr>
                ),
              ])}
            </tbody>
          </table>
        </div>
      )}
      <h2 className="mb-2 mt-8 text-sm font-semibold text-slate-700">{t('Admin activity')}</h2>
      {log.length === 0 ? <p className="text-sm text-slate-500">{t('Nothing yet.')}</p> : (
        <ul className="card divide-y divide-slate-100 text-sm">
          {log.map((l) => (
            <li key={l.id} className="py-2">
              <span className="font-medium">{l.action}</span>
              {l.clinic ? ` · ${l.clinic.name}` : ''}
              {typeof l.meta?.reason === 'string' ? ` · “${l.meta.reason}”` : ''}
              <span className="text-slate-500"> · {l.user ? (l.user.name ?? l.user.mobile.replace(/^91/, '')) : t('command line')} · {dateLabel(l.at)} {timeIST(l.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </PlainShell>
  );
}

function ManagePlan({ clinicId, onChange }: { clinicId: string; onChange: () => void }) {
  const t = useT();
  const [s, setS] = useState<Subscription | null>(null);
  const [form, setForm] = useState({ plan: '', cycle: 'MONTHLY', trialEndsOn: '' });
  const [pay, setPay] = useState({ method: 'upi', reference: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api<Subscription>(`/admin/clinics/${clinicId}/subscription`);
    setS(r);
    setForm({ plan: r.plan.code, cycle: r.cycle, trialEndsOn: r.trialEndsAt ? r.trialEndsAt.slice(0, 10) : '' });
  }, [clinicId]);
  useEffect(() => { load().catch((e) => setError(e.message)); }, [load]);

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(null); setDone(null);
    try { setDone(await fn()); await load(); onChange(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  if (!s) return <p className="text-sm text-slate-500">{error ?? t('Loading…')}</p>;
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); act(async () => {
        await api(`/admin/clinics/${clinicId}/plan`, { method: 'POST', json: { plan: form.plan, cycle: form.cycle, ...(s.paidUntil ? {} : { trialEndsOn: form.trialEndsOn || null }) } });
        return t('Saved');
      }); }}>
        <div className="text-xs font-semibold uppercase text-slate-500">{t('Plan')}</div>
        <select className="input" value={form.plan} onChange={(e) => setForm({ ...form, plan: e.target.value })}>
          {s.catalogue.map((p) => <option key={p.code} value={p.code}>{t(p.name)} · {rupees(p.monthlyPaise)} · {p.doctors} {t('Doctors').toLowerCase()}</option>)}
        </select>
        <select className="input" value={form.cycle} onChange={(e) => setForm({ ...form, cycle: e.target.value })}>
          <option value="MONTHLY">{t('Monthly')}</option><option value="YEARLY">{t('Yearly')}</option>
        </select>
        {!s.paidUntil && (
          <label className="block text-xs text-slate-500">{t('Trial ends on')}
            <input type="date" className="input mt-1" value={form.trialEndsOn} onChange={(e) => setForm({ ...form, trialEndsOn: e.target.value })} />
          </label>
        )}
        <button className="btn-secondary" disabled={busy}>{t('Save plan')}</button>
      </form>
      <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); act(async () => {
        const p = await api(`/admin/clinics/${clinicId}/payments`, { method: 'POST', json: { method: pay.method, reference: pay.reference || undefined } });
        setPay({ method: 'upi', reference: '' });
        return t('Recorded {number}, paid until {date}', { number: p.number, date: dateLabel(p.periodEnd) });
      }); }}>
        <div className="text-xs font-semibold uppercase text-slate-500">{t('Record payment received')}</div>
        <p className="text-sm">
          <span className="font-semibold tabular-nums">{rupees(s.nextPayment.totalPaise)}</span>
          <span className="block text-xs text-slate-500">{t(s.plan.name)} · {t(CYCLE_LABEL[s.cycle])}{s.nextPayment.setupFeePaise ? ` · ${t('incl. set-up fee')}` : ''} · {t('incl. GST')}</span>
        </p>
        <select className="input" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
          {Object.entries(METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
        </select>
        <input className="input" placeholder={t('UTR or reference')} value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} />
        <button className="btn-primary" disabled={busy}>{t('Record payment')}</button>
        <p className="text-xs text-slate-500">{t('Only record money that has reached the bank. The plan and cycle are saved first.')}</p>
      </form>
      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase text-slate-500">{t('Payments')}</div>
        {s.payments.length === 0 ? <p className="text-sm text-slate-500">{t('No payments yet.')}</p> : (
          <ul className="space-y-1 text-sm">
            {s.payments.map((p) => (
              <li key={p.id}><span className="tabular-nums">{p.number}</span> · {rupees(p.totalPaise)} · {t('until')} {dateLabel(p.periodEnd)}</li>
            ))}
          </ul>
        )}
        {done && <p className="text-sm text-emerald-700">{done}</p>}
        <ErrorNote error={error} />
      </div>
    </div>
  );
}
