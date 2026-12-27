'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, rupees, timeIST } from '@/lib/api';
import { SUB_STATUS, CYCLE_LABEL } from '@/lib/plans';
import { tk, useT } from '@/lib/i18n';
import { ErrorNote, ROLE_LABEL, Shell } from '@/components/Shell';
import { AreaHeader, Dot, Stat } from '@/components/ClientUi';
import { CardsSkeleton } from '@/components/States';

interface Ticket { id: string; kind: string; subject: string; body: string; status: string; reply: string | null; requestedPlan: string | null; createdAt: string }
interface Software {
  subscription: {
    plan: { code: string; name: string; doctors: number; branches: number }; status: string; endsOn: string | null; daysLeft: number; cycle: string;
    usage: { doctors: number; branches: number }; catalogue: { code: string; name: string; monthlyPaise: number }[];
  };
  usage30d: { appointments: number; whatsappMessages: number; prescriptionsSigned: number };
  staff: Record<string, number>;
  integrations: Record<string, { connected: boolean; provider?: string; mode?: string; note?: string }>;
  tickets: Ticket[];
  supportAccess: { id: string; expiresAt: string }[];
}

const KIND: Record<string, string> = { support: tk('Help'), plan_change: tk('Plan change'), integration: tk('Integration'), billing: tk('Subscription billing') };
const TICKET_STATUS: Record<string, string> = { OPEN: tk('Open'), ANSWERED: tk('Answered'), CLOSED: tk('Closed') };
const INTEGRATION: Record<string, string> = { whatsapp: 'WhatsApp', payments: tk('Online payments'), ai: tk('AI assistant'), sms: tk('SMS sign-in codes') };

export default function SoftwareArea() {
  const t = useT();
  const [d, setD] = useState<Software | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ kind: 'support', subject: '', body: '', requestedPlan: '' });
  const [hours, setHours] = useState(4);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(() => api<Software>('/client/software').then(setD).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setError(null); setDone(null);
    try { setDone(await fn()); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const sub = d?.subscription;
  return (
    <Shell>
      <AreaHeader no="01" title={t('Software')} note={t('Your clinic’s account with us. Nothing here shows patient records or patient bills.')} />
      <ErrorNote error={error} />
      {done && <p role="status" className="mb-3 text-sm font-medium text-emerald-700">{done}</p>}
      {!d || !sub ? !error && <CardsSkeleton n={4} box="h-60" /> : (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="card space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="h2">{t('Plan')}</h2>
              <span className={`badge ${SUB_STATUS[sub.status]?.style ?? ''}`}>{t(SUB_STATUS[sub.status]?.label ?? sub.status)}</span>
            </div>
            <div className="font-heavy text-3xl leading-none">{t(sub.plan.name)} <span className="text-base font-normal text-muted">· {t(CYCLE_LABEL[sub.cycle] ?? sub.cycle)}</span></div>
            {sub.endsOn && <p className="text-sm text-slate-600">{t('until')} {dateLabel(sub.endsOn)}</p>}
            <div className="grid grid-cols-2 gap-2">
              <Stat label={t('Doctors')} value={`${sub.usage.doctors}/${sub.plan.doctors}`} />
              <Stat label={t('Branches')} value={`${sub.usage.branches}/${sub.plan.branches}`} />
            </div>
            <Link href="/settings/plan" className="btn-secondary btn-sm">{t('Plan and billing')}</Link>
          </section>

          <section className="card space-y-3">
            <h2 className="h2">{t('Usage, last 30 days')}</h2>
            <div className="grid grid-cols-3 gap-2">
              <Stat label={t('Appointments')} value={d.usage30d.appointments} />
              <Stat label={t('WhatsApp messages')} value={d.usage30d.whatsappMessages} />
              <Stat label={t('Prescriptions')} value={d.usage30d.prescriptionsSigned} />
            </div>
            <h3 className="pt-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted">{t('Staff')}</h3>
            <div className="flex flex-wrap gap-2 text-sm">
              {Object.entries(d.staff).map(([role, n]) => <span key={role} className="border-[0.8px] border-ink/60 px-2 py-1">{t(ROLE_LABEL[role] ?? role)} · <b className="tabular-nums">{n}</b></span>)}
              <Link href="/settings" className="px-2 py-1 underline">{t('Manage staff')}</Link>
            </div>
          </section>

          <section className="card space-y-3">
            <h2 className="h2">{t('Integrations')}</h2>
            <ul className="divide-y divide-slate-100 text-sm">
              {Object.entries(d.integrations).map(([k, v]) => (
                <li key={k} className="flex items-center justify-between gap-2 py-2">
                  <span className="font-medium">{t(INTEGRATION[k] ?? k)}{v.provider ? <span className="text-muted"> · {v.provider}</span> : null}</span>
                  <Dot on={v.connected} label={v.connected ? t('Connected') : t('Not connected')} />
                </li>
              ))}
            </ul>
            <Link href="/settings" className="btn-secondary btn-sm">{t('Configure')}</Link>
          </section>

          <section className="card space-y-3">
            <h2 className="h2">{t('Support access')}</h2>
            <p className="text-sm text-slate-600">{t('Let our support team see your setup (staff, doctors, timings, integrations) for a few hours. They never see patients or bills, and every view is logged.')}</p>
            {d.supportAccess.length > 0 ? (
              <div className="flex flex-wrap items-center gap-3 border-[0.8px] border-ink bg-pop/50 px-3 py-2 text-sm">
                <span>{t('Support can see your setup until {when}', { when: `${dateLabel(d.supportAccess[0].expiresAt)} ${timeIST(d.supportAccess[0].expiresAt)}` })}</span>
                <button className="btn-secondary btn-sm ml-auto" disabled={busy} onClick={() => act(async () => { await api('/client/support-access', { method: 'DELETE' }); return t('Support access ended'); })}>{t('End now')}</button>
              </div>
            ) : (
              <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); act(async () => { await api('/client/support-access', { method: 'POST', json: { hours } }); return t('Support access allowed'); }); }}>
                <label className="text-sm" htmlFor="hours">{t('For')}</label>
                <select id="hours" className="input w-auto" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                  {[1, 4, 24, 72].map((h) => <option key={h} value={h}>{t('{n} hours', { n: h })}</option>)}
                </select>
                <button className="btn-primary btn-sm" disabled={busy}>{t('Allow support access')}</button>
              </form>
            )}
          </section>

          <section className="card space-y-3 lg:col-span-2">
            <h2 className="h2">{t('Help and upgrade requests')}</h2>
            <form className="grid gap-2 md:grid-cols-[180px_1fr]" onSubmit={(e) => {
              e.preventDefault();
              act(async () => {
                await api('/client/tickets', { method: 'POST', json: { kind: form.kind, subject: form.subject, body: form.body, ...(form.kind === 'plan_change' ? { requestedPlan: form.requestedPlan } : {}) } });
                setForm({ kind: 'support', subject: '', body: '', requestedPlan: '' });
                return t('Request sent. We reply here.');
              });
            }}>
              <select className="input" aria-label={t('Type')} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
              </select>
              <input className="input" placeholder={t('Subject')} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} maxLength={120} />
              {form.kind === 'plan_change' && (
                <select className="input md:col-start-2" aria-label={t('Plan')} value={form.requestedPlan} onChange={(e) => setForm({ ...form, requestedPlan: e.target.value })}>
                  <option value="">{t('Pick the plan you want')}</option>
                  {sub.catalogue.map((p) => <option key={p.code} value={p.code}>{t(p.name)} · {rupees(p.monthlyPaise)}</option>)}
                </select>
              )}
              <textarea className="input md:col-start-2" rows={3} placeholder={t('What do you need?')} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} maxLength={4000} />
              <div className="md:col-start-2">
                <button className="btn-primary btn-sm" disabled={busy || form.subject.trim().length < 3 || form.body.trim().length < 5 || (form.kind === 'plan_change' && !form.requestedPlan)}>{t('Send request')}</button>
              </div>
            </form>
            {d.tickets.length === 0 ? <p className="text-sm text-slate-500">{t('No requests yet.')}</p> : (
              <ul className="divide-y divide-slate-100 text-sm">
                {d.tickets.map((tk_) => (
                  <li key={tk_.id} className="space-y-1 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="badge border border-ink/60">{t(KIND[tk_.kind] ?? tk_.kind)}</span>
                      <span className="font-medium">{tk_.subject}</span>
                      <span className="ml-auto text-xs text-muted">{dateLabel(tk_.createdAt)} · {t(TICKET_STATUS[tk_.status] ?? tk_.status)}</span>
                    </div>
                    {tk_.reply && <p className="border-l-2 border-ink pl-3 text-slate-700">{tk_.reply}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Shell>
  );
}
