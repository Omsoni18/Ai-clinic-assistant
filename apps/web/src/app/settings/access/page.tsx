'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel } from '@/lib/api';
import { ErrorNote, ROLE_LABEL, Shell } from '@/components/Shell';
import { useT } from '@/lib/i18n';
import { CodeStatus, type CodeRow, HistoryTable, type HistoryRow, ShownOnce } from '@/components/admin/AccessManagement';
import { CardsSkeleton } from '@/components/States';

interface Overview { needsCode: boolean; type: 'HOSPITAL' | 'CLINIC' | 'CLIENT'; codes: CodeRow[]; history: HistoryRow[] }
const STAFF_ROLES = ['DOCTOR', 'RECEPTIONIST', 'NURSE', 'ACCOUNTANT'] as const;

/**
 * Owner: the hospital's, clinic's or client business's staff sign-in code (rotate, revoke) and one-time staff
 * invitations. Codes are shown once when made; only their last four characters afterwards.
 */
export default function AccessPage() {
  const t = useT();
  const [o, setO] = useState<Overview | null>(null);
  const [shown, setShown] = useState<{ code: string; type: string; kind?: string } | null>(null);
  const [inv, setInv] = useState({ role: 'RECEPTIONIST', mobile: '', days: 7 });
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Overview>('/organisation/access').then(setO).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const act = (fn: () => Promise<unknown>) => { setError(null); fn().then(load).catch((e) => setError(e.message)); };
  const loginCodes = o?.codes.filter((c) => c.kind === 'LOGIN') ?? [];
  const invites = o?.codes.filter((c) => c.kind === 'INVITE') ?? [];
  const active = loginCodes.find((c) => c.status === 'active');

  return (
    <Shell>
      <Link href="/settings" className="text-sm text-slate-500 hover:text-slate-800">← {t('Clinic settings')}</Link>
      <h1 className="h1 mb-4 mt-2">{t('Access codes')}</h1>
      <ErrorNote error={error} />
      <ShownOnce code={shown} onClose={() => setShown(null)} />
      {!o && !error && <CardsSkeleton n={2} box="h-56" />}
      {o?.needsCode && (
        <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <section className="card space-y-3">
            <h2 className="h2">{o.type === 'HOSPITAL' ? t('Hospital sign-in code') : o.type === 'CLIENT' ? t('Client sign-in code') : t('Clinic sign-in code')}</h2>
            <p className="text-sm text-slate-600">{o.type === 'HOSPITAL' ? t('Your staff enter this code after their SMS code in the Hospital portal.') : o.type === 'CLIENT' ? t('Your team enter this code after their SMS code in the Client portal.') : t('Your staff enter this code after their SMS code in the Clinic portal.')}</p>
            {active ? (
              <p className="text-sm"><span className="font-mono">{active.hint}</span> · <CodeStatus s={active.status} /> · {active.expiresAt ? t('expires {date}', { date: dateLabel(active.expiresAt) }) : t('Never expires')} · {t('{n} sign-ins', { n: active.useCount })}</p>
            ) : <p className="text-sm font-semibold text-red-700">{t('No working code: make one so your staff can sign in.')}</p>}
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary btn-sm" onClick={() => act(async () => setShown(await api('/organisation/access/rotate', { method: 'POST', json: {} })))}>{active ? t('Make a new code') : t('Make a code')}</button>
              {active && <button className="btn-danger btn-sm" onClick={() => act(() => api(`/organisation/access/codes/${active.id}/revoke`, { method: 'POST' }))}>{t('Revoke and sign everyone out')}</button>}
            </div>
            <p className="text-xs text-muted">{t('A new code replaces the old one at once. People already signed in stay signed in; revoking signs them out.')}</p>
          </section>

          <form className="card space-y-3" onSubmit={(e) => { e.preventDefault(); act(async () => {
            const r = await api('/organisation/access/invitations', { method: 'POST', json: {
              role: inv.role, days: Number(inv.days) || 7,
              ...(inv.mobile.replace(/\D/g, '').length >= 10 ? { mobile: `91${inv.mobile.replace(/\D/g, '').slice(-10)}` } : {}),
            } });
            setShown(r);
            setInv({ ...inv, mobile: '' });
          }); }}>
            <h2 className="h2">{t('Invite a staff member')}</h2>
            <div className="flex gap-2">
              <select className="input" aria-label={t('Role')} value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })}>
                {STAFF_ROLES.map((r) => <option key={r} value={r}>{t(ROLE_LABEL[r])}</option>)}
              </select>
              <input className="input w-24" type="number" min={1} max={30} aria-label={t('Days valid')} value={inv.days} onChange={(e) => setInv({ ...inv, days: Number(e.target.value) })} />
            </div>
            <input className="input" inputMode="numeric" placeholder={t('Only for this mobile (optional)')} value={inv.mobile} onChange={(e) => setInv({ ...inv, mobile: e.target.value })} />
            <button className="btn-primary btn-sm">{t('Create invitation')}</button>
            <p className="text-xs text-muted">{t('One use only. Owners and platform administrators cannot be invited here.')}</p>
            {invites.length > 0 && (
              <ul className="divide-y divide-slate-100 text-sm">
                {invites.map((c) => (
                  <li key={c.id} className="flex items-center gap-2 py-1.5">
                    <span className="font-mono text-xs">{c.hint}</span>
                    <span>{c.inviteRole ? t(ROLE_LABEL[c.inviteRole as keyof typeof ROLE_LABEL]) : ''}</span>
                    <CodeStatus s={c.status} />
                    <span className="text-xs text-muted">{c.expiresAt ? dateLabel(c.expiresAt) : ''}</span>
                    {c.status === 'active' && <button type="button" className="ml-auto text-xs underline" onClick={() => act(() => api(`/organisation/access/codes/${c.id}/revoke`, { method: 'POST' }))}>{t('Revoke')}</button>}
                  </li>
                ))}
              </ul>
            )}
          </form>

          <section className="lg:col-span-2">
            <h2 className="h2 mb-2">{t('Access history')}</h2>
            <HistoryTable rows={o.history} />
          </section>
        </div>
      )}
    </Shell>
  );
}
