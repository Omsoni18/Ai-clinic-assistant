'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { phoneNice } from '@/lib/directory';
import { ErrorNote } from '@/components/Shell';
import { tk, useT } from '@/lib/i18n';

interface Report { id: string; kind: string; reason: string; details?: string | null; status?: string; createdAt: string; resolution?: string | null }
interface Row {
  id: string; purposeLabel: string; label: string | null; phone: string | null; phoneVerifiedAt: string | null; whatsapp: string | null; whatsappVerifiedAt: string | null;
  email: string | null; isPublic: boolean; suspended: { at: string; reason: string | null } | null; updatedAt: string;
  organization: { id: string; name: string; city: string | null }; branch: string | null; doctor: string | null; openReports: Report[];
}
interface Detail extends Row {
  reports: Report[];
  history: { id: string; action: string; actorKind: string; note: string | null; at: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }[];
  verificationAttempts: { channel: string; target: string; createdAt: string; attempts: number; consumedAt: string | null }[];
}

const FILTERS = [
  ['reported', tk('Reported')], ['disputed', tk('Disputed')], ['suspended', tk('Paused')], ['unverified', tk('Not verified')], ['all', tk('All')],
] as const;

/**
 * Platform admin: review contact listings. Admins can pause a listing, show it again, withdraw a
 * verification and resolve reports or disputes. They cannot type over a provider's numbers.
 * Every action asks for a reason and is written to the contact audit history.
 */
export function ContactsReview({ canAct }: { canAct: boolean }) {
  const t = useT();
  const [filter, setFilter] = useState<string>('reported');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [open, setOpen] = useState<Detail | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    const qs = new URLSearchParams({ filter, ...(q.trim() ? { q: q.trim() } : {}) });
    return api<Row[]>(`/admin/contacts?${qs}`).then(setRows).catch((e) => setError(e.message));
  }, [filter, q]);
  useEffect(() => { load(); }, [load]);
  const show = async (id: string) => { setError(null); try { setOpen(await api<Detail>(`/admin/contacts/${id}`)); } catch (e) { setError((e as Error).message); } };
  const act = async (path: string, json: Record<string, unknown>) => {
    setError(null);
    try { await api(path, { method: 'POST', json }); setReason(''); if (open) await show(open.id); await load(); } catch (e) { setError((e as Error).message); }
  };
  const ok = reason.trim().length >= 3;

  return (
    <div>
      <h1 className="h1">{t('Contact listings')}</h1>
      <p className="mt-1 max-w-3xl text-sm text-slate-600">{t('Each provider registers and verifies its own numbers. Review reports and disputes here. You can pause a listing or withdraw a verification, but you cannot change a provider’s numbers.')}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {FILTERS.map(([k, label]) => <button key={k} className={filter === k ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => setFilter(k)}>{t(label)}</button>)}
        <input className="input !w-56" placeholder={t('Organisation or number')} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <ErrorNote error={error} />
      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_1fr]">
        <ul className="space-y-2">
          {rows?.length === 0 && <li className="text-sm text-muted">{t('Nothing here.')}</li>}
          {rows?.map((r) => (
            <li key={r.id}>
              <button className={`card w-full text-left text-sm ${open?.id === r.id ? 'ring-2 ring-ink' : ''}`} onClick={() => show(r.id)}>
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{r.organization.name}</strong>
                  <span className="text-xs text-muted">{[r.branch, r.doctor, r.label || r.purposeLabel].filter(Boolean).join(' · ')}</span>
                  {r.suspended && <span className="badge bg-red-100 text-red-800">{t('Paused')}</span>}
                  {r.openReports.length > 0 && <span className="badge bg-amber-100 text-amber-800">{t('{n} open', { n: String(r.openReports.length) })}</span>}
                </div>
                <div className="mt-1 text-xs">
                  {r.phone && <span className="mr-3">{phoneNice(r.phone)} {r.phoneVerifiedAt ? '✓' : `(${t('not verified')})`}</span>}
                  {r.whatsapp && <span>WhatsApp {phoneNice(r.whatsapp)} {r.whatsappVerifiedAt ? '✓' : `(${t('not verified')})`}</span>}
                </div>
              </button>
            </li>
          ))}
        </ul>
        {open && (
          <div className="card space-y-3 self-start text-sm">
            <div className="h2">{open.organization.name}</div>
            <div>{[open.branch, open.doctor, open.label || open.purposeLabel].filter(Boolean).join(' · ')}</div>
            <div>{open.phone && <>{t('Phone')} {phoneNice(open.phone)} {open.phoneVerifiedAt ? `✓ ${new Date(open.phoneVerifiedAt).toLocaleString('en-IN')}` : t('not verified')}<br /></>}
              {open.whatsapp && <>WhatsApp {phoneNice(open.whatsapp)} {open.whatsappVerifiedAt ? `✓ ${new Date(open.whatsappVerifiedAt).toLocaleString('en-IN')}` : t('not verified')}</>}</div>
            {open.suspended && <p className="text-red-800">{t('Paused: {reason}', { reason: open.suspended.reason ?? '' })}</p>}

            <div>
              <div className="label">{t('Reports and disputes')}</div>
              {open.reports.length === 0 ? <p className="text-muted">{t('None')}</p> : (
                <ul className="space-y-2">{open.reports.map((r) => (
                  <li key={r.id} className="rounded-lg border border-slate-200 p-2">
                    <div><strong>{r.kind === 'dispute' ? t('Dispute') : t('Report')}</strong> · {r.reason} · {r.status} · {new Date(r.createdAt).toLocaleDateString('en-IN')}</div>
                    {r.details && <div className="text-slate-600">{r.details}</div>}
                    {r.resolution && <div className="text-xs text-muted">{r.resolution}</div>}
                    {r.status === 'open' && (
                      <div className="mt-1 flex gap-2">
                        <button className="btn-secondary btn-sm" disabled={!ok} onClick={() => act(`/admin/contacts/reports/${r.id}/resolve`, { outcome: 'actioned', note: reason })}>{t('Mark actioned')}</button>
                        <button className="btn-secondary btn-sm" disabled={!ok} onClick={() => act(`/admin/contacts/reports/${r.id}/resolve`, { outcome: 'dismissed', note: reason })}>{t('Dismiss')}</button>
                      </div>
                    )}
                  </li>
                ))}</ul>
              )}
            </div>

            <label className="block"><span className="label">{t('Reason (goes to the audit history)')}</span><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
            {canAct && (
              <div className="flex flex-wrap gap-2">
                {open.suspended
                  ? <button className="btn-primary btn-sm" disabled={!ok} onClick={() => act(`/admin/contacts/${open.id}/reinstate`, { reason })}>{t('Show again')}</button>
                  : <button className="btn-danger btn-sm" disabled={!ok} onClick={() => act(`/admin/contacts/${open.id}/suspend`, { reason })}>{t('Pause listing')}</button>}
                {open.phoneVerifiedAt && <button className="btn-secondary btn-sm" disabled={!ok} onClick={() => act(`/admin/contacts/${open.id}/revoke-verification`, { channel: 'phone', reason })}>{t('Withdraw phone verification')}</button>}
                {open.whatsappVerifiedAt && <button className="btn-secondary btn-sm" disabled={!ok} onClick={() => act(`/admin/contacts/${open.id}/revoke-verification`, { channel: 'whatsapp', reason })}>{t('Withdraw WhatsApp verification')}</button>}
              </div>
            )}

            <div>
              <div className="label">{t('Change history')}</div>
              <ul className="max-h-72 space-y-1 overflow-auto text-xs">
                {open.history.map((h) => (
                  <li key={h.id}><span className="tabular-nums">{new Date(h.at).toLocaleString('en-IN')}</span> · {h.actorKind === 'platform_admin' ? t('Platform admin') : t('Provider')} · {h.action}{h.note ? ` · ${h.note}` : ''}</li>
                ))}
              </ul>
            </div>
            <div>
              <div className="label">{t('Codes sent')}</div>
              <ul className="text-xs">{open.verificationAttempts.map((v, i) => <li key={i}>{new Date(v.createdAt).toLocaleString('en-IN')} · {v.channel} · {v.target} · {v.consumedAt ? t('used or replaced') : t('unused')} · {t('{n} tries', { n: String(v.attempts) })}</li>)}</ul>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
