'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, dateLabel, timeIST } from '@/lib/api';
import { ErrorNote } from '@/components/Shell';
import { useT } from '@/lib/i18n';
import { useDebounced } from '@/lib/paging';

export interface CodeRow {
  id: string; type: 'HOSPITAL' | 'CLINIC' | 'CLIENT' | 'ADMIN'; kind: 'LOGIN' | 'INVITE'; hint: string; clinicId: string | null;
  inviteMobile: string | null; inviteRole: string | null; label: string | null; expiresAt: string | null; useCount: number;
  failedCount: number; lastUsedAt: string | null; createdAt: string; status: 'active' | 'expired' | 'revoked' | 'rotated' | 'used';
  organisation?: { id: string; name: string; city: string | null } | null;
}
export interface HistoryRow {
  id: string; codeId: string | null; type: string | null; action: string; at: string; ip: string | null; meta: Record<string, unknown> | null;
  user: { name: string | null; mobile: string } | null; actor: { name: string | null; mobile: string } | null;
}
interface Org { id: string; name: string; city: string | null; portal: 'hospital' | 'clinic' | 'client'; hasLoginCode: boolean | null; suspendedAt: string | null }

const ROLES = ['OWNER', 'DOCTOR', 'RECEPTIONIST', 'NURSE', 'ACCOUNTANT'] as const;
const mobile91 = (m: string) => `91${m.replace(/\D/g, '').slice(-10)}`;
const when = (iso: string | null) => (iso ? `${dateLabel(iso)} ${timeIST(iso)}` : '—');

/** A code just made: shown here once, never again. */
export function ShownOnce({ code, onClose }: { code: { code: string; type: string; kind?: string } | null; onClose: () => void }) {
  const t = useT();
  if (!code) return null;
  return (
    <div role="alert" className="card space-y-2 border-ink bg-pop/30">
      <p className="text-sm font-semibold">{code.kind === 'INVITE' ? t('New one-time invitation code') : t('New access code')} · {code.type}</p>
      <div className="break-all border-[0.8px] border-dashed border-ink bg-void px-3 py-2 text-center font-mono text-lg tracking-[0.12em]" data-testid="shown-once-code">{code.code}</div>
      <p className="text-xs text-red-800">{t('It is shown only now and stored only as a hash. Copy it and hand it over directly.')}</p>
      <button className="btn btn-sm" onClick={onClose}>{t('Done')}</button>
    </div>
  );
}

export function CodeStatus({ s }: { s: CodeRow['status'] }) {
  const t = useT();
  const style = s === 'active' ? 'bg-emerald-50 text-emerald-800 border-emerald-700' : 'border-ink/40 text-muted';
  const label = { active: t('Active'), expired: t('Expired'), revoked: t('Revoked'), rotated: t('Replaced'), used: t('Used') }[s];
  return <span className={`badge border ${style}`}>{label}</span>;
}

export function HistoryTable({ rows }: { rows: HistoryRow[] }) {
  const t = useT();
  if (!rows.length) return <p className="text-sm text-muted">{t('No access history yet.')}</p>;
  return (
    <div className="card overflow-x-auto p-0">
      <table className="w-full min-w-[640px] text-sm">
        <tbody className="divide-y divide-slate-100">
          {rows.map((h) => (
            <tr key={h.id} className={h.action === 'verify_failed' ? 'bg-pop/30' : ''}>
              <td className="px-3 py-1.5 font-medium">{h.action}{h.meta && typeof h.meta.reason === 'string' ? ` · ${h.meta.reason}` : ''}</td>
              <td className="px-3 py-1.5">{h.type ?? ''}</td>
              <td className="px-3 py-1.5">{h.user ? `${h.user.name ?? ''} ${h.user.mobile}` : ''}</td>
              <td className="px-3 py-1.5 text-xs text-muted">{h.actor ? `${t('by')} ${h.actor.name ?? h.actor.mobile}` : ''}</td>
              <td className="px-3 py-1.5 text-xs text-muted">{h.ip ?? ''}</td>
              <td className="px-3 py-1.5 text-xs text-muted">{when(h.at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface Issued { clinicId: string; name: string; city: string | null; portal: string; type: string; code: string; expiresAt: string | null }

/** Codes just given to many organisations at once: shown here once, to copy or download and hand over. */
function ShownMany({ rows, onClose }: { rows: Issued[] | null; onClose: () => void }) {
  const t = useT();
  if (!rows) return null;
  const csv = ['organisation,city,portal,access code,expires', ...rows.map((r) =>
    [r.name, r.city ?? '', r.portal, r.code, r.expiresAt ? r.expiresAt.slice(0, 10) : ''].map((v) => `"${v.replace(/"/g, '""')}"`).join(','))].join('\n');
  return (
    <div role="alert" className="card space-y-2 border-ink bg-pop/30">
      <p className="text-sm font-semibold">{rows.length ? t('New sign-in codes') : t('Every organisation already has a sign-in code.')}</p>
      {rows.length > 0 && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm" data-testid="issued-codes">
              <tbody className="divide-y divide-slate-200">
                {rows.map((r) => (
                  <tr key={r.clinicId}>
                    <td className="px-2 py-1 font-medium">{r.name}<span className="text-xs text-muted"> {r.city ?? ''}</span></td>
                    <td className="px-2 py-1 capitalize">{r.portal}</td>
                    <td className="px-2 py-1 font-mono tracking-[0.08em]">{r.code}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-red-800">{t('They are shown only now and stored only as a hash. Download or copy them and hand each one to that organisation\'s owner directly.')}</p>
          <div className="flex gap-2">
            <a className="btn btn-sm" download="access-codes.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`}>{t('Download CSV')}</a>
            <button type="button" className="btn btn-sm" onClick={() => navigator.clipboard?.writeText(rows.map((r) => `${r.name} (${r.portal}): ${r.code}`).join('\n'))}>{t('Copy all')}</button>
          </div>
        </>
      )}
      <button className="btn btn-sm" onClick={onClose}>{t('Done')}</button>
    </div>
  );
}

/**
 * Platform admin → Access management: hospital, clinic and client invitations, organisation sign-in
 * codes (one at a time, or for every organisation without one), membership, revoke and regenerate,
 * status, expiry and history, and the admin's own code.
 */
export function AccessManagement({ isSuper }: { isSuper: boolean }) {
  const t = useT();
  const [codes, setCodes] = useState<CodeRow[]>([]);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [orgs, setOrgs] = useState<Org[]>([]);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState({ type: '', status: '' });
  const [shown, setShown] = useState<{ code: string; type: string; kind?: string } | null>(null);
  const [many, setMany] = useState<Issued[] | null>(null);
  const [inv, setInv] = useState({ type: 'HOSPITAL', clinicId: '', newName: '', newCity: '', role: 'OWNER', mobile: '', days: 7 });
  const [mem, setMem] = useState({ clinicId: '', mobile: '', role: 'DOCTOR' });
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Typing in the search box reads only the organisations, and only once the typing pauses.
  const term = useDebounced(q.trim());
  const newest = useRef(0);
  const loadOrgs = useCallback(async () => {
    const mine = ++newest.current;
    const o = await api<Org[]>(`/admin/access/organisations${term ? `?q=${encodeURIComponent(term)}` : ''}`);
    if (mine === newest.current) setOrgs(o); // a slow answer to an earlier search is dropped
  }, [term]);
  const loadCodes = useCallback(async () => {
    const qs = new URLSearchParams(Object.entries(filter).filter(([, v]) => v)).toString();
    const [c, h] = await Promise.all([
      api<CodeRow[]>(`/admin/access/codes${qs ? `?${qs}` : ''}`),
      api<HistoryRow[]>('/admin/access/history'),
    ]);
    setCodes(c); setHistory(h);
  }, [filter]);
  useEffect(() => { loadOrgs().catch((e) => setError(e.message)); }, [loadOrgs]);
  useEffect(() => { loadCodes().catch((e) => setError(e.message)); }, [loadCodes]);
  const load = () => Promise.all([loadOrgs(), loadCodes()]);

  const act = (fn: () => Promise<unknown>) => {
    setError(null); setMsg(null);
    fn().then(() => load()).catch((e) => setError(e.message));
  };
  const coded = orgs;
  const missing = orgs.filter((o) => !o.hasLoginCode).length;

  return (
    <div className="space-y-6">
      <ErrorNote error={error} />
      <ShownOnce code={shown} onClose={() => setShown(null)} />
      <ShownMany rows={many} onClose={() => setMany(null)} />
      {msg && <p className="text-sm text-emerald-700">{msg}</p>}

      <section className="grid gap-4 lg:grid-cols-2">
        <form className="card space-y-2" onSubmit={(e) => { e.preventDefault(); act(async () => {
          const body = {
            type: inv.type, role: inv.role, days: Number(inv.days) || 7,
            ...(inv.clinicId ? { clinicId: inv.clinicId } : { organisation: { name: inv.newName, city: inv.newCity || undefined } }),
            ...(inv.mobile.replace(/\D/g, '').length >= 10 ? { mobile: mobile91(inv.mobile) } : {}),
          };
          const r = await api('/admin/access/invitations', { method: 'POST', json: body });
          setShown(r);
          setInv({ ...inv, newName: '', newCity: '', mobile: '' });
        }); }}>
          <h2 className="h2">{t('Create an invitation')}</h2>
          <div className="flex gap-2">
            <select className="input" aria-label={t('Portal')} value={inv.type} onChange={(e) => setInv({ ...inv, type: e.target.value, clinicId: '' })}>
              <option value="HOSPITAL">{t('Hospital')}</option><option value="CLINIC">{t('Clinic')}</option><option value="CLIENT">{t('Client')}</option>
            </select>
            <select className="input" aria-label={t('Role')} value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })}>
              {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
          <select className="input" aria-label={t('Organisation')} value={inv.clinicId} onChange={(e) => setInv({ ...inv, clinicId: e.target.value })}>
            <option value="">{t('New organisation…')}</option>
            {coded.filter((o) => o.portal === inv.type.toLowerCase()).map((o) => <option key={o.id} value={o.id}>{o.name}{o.city ? `, ${o.city}` : ''}</option>)}
          </select>
          {!inv.clinicId && (
            <div className="flex gap-2">
              <input className="input" placeholder={t('Organisation name')} value={inv.newName} onChange={(e) => setInv({ ...inv, newName: e.target.value })} />
              <input className="input" placeholder={t('City')} value={inv.newCity} onChange={(e) => setInv({ ...inv, newCity: e.target.value })} />
            </div>
          )}
          <div className="flex gap-2">
            <input className="input" inputMode="numeric" placeholder={t('Only for this mobile (optional)')} value={inv.mobile} onChange={(e) => setInv({ ...inv, mobile: e.target.value })} />
            <input className="input w-24" type="number" min={1} max={30} aria-label={t('Days valid')} value={inv.days} onChange={(e) => setInv({ ...inv, days: Number(e.target.value) })} />
          </div>
          <button className="btn-primary btn-sm" disabled={!inv.clinicId && inv.newName.trim().length < 2}>{t('Create invitation')}</button>
          <p className="text-xs text-muted">{t('One use only. The person signs in to the chosen portal and enters it as the access code.')}</p>
        </form>

        <form className="card space-y-2" onSubmit={(e) => { e.preventDefault(); act(async () => {
          await api('/admin/access/memberships', { method: 'POST', json: { clinicId: mem.clinicId, mobile: mobile91(mem.mobile), role: mem.role } });
          setMsg(t('Membership saved. Their other roles are unchanged.'));
          setMem({ ...mem, mobile: '' });
        }); }}>
          <h2 className="h2">{t('Assign organisation membership')}</h2>
          <select className="input" aria-label={t('Organisation')} value={mem.clinicId} onChange={(e) => setMem({ ...mem, clinicId: e.target.value })}>
            <option value="">{t('Choose…')}</option>
            {orgs.map((o) => <option key={o.id} value={o.id}>{o.name} · {o.portal}</option>)}
          </select>
          <div className="flex gap-2">
            <input className="input" inputMode="numeric" placeholder={t('Mobile number')} value={mem.mobile} onChange={(e) => setMem({ ...mem, mobile: e.target.value })} />
            <select className="input w-auto" aria-label={t('Role')} value={mem.role} onChange={(e) => setMem({ ...mem, role: e.target.value })}>
              {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
          <button className="btn-primary btn-sm" disabled={!mem.clinicId || mem.mobile.replace(/\D/g, '').length < 10}>{t('Save membership')}</button>
          <p className="text-xs text-muted">{t('Platform admin is never granted here; only from the server command line.')}</p>
          {isSuper && (
            <div className="border-t-[0.8px] border-ink/30 pt-3">
              <h3 className="text-sm font-semibold">{t('My administrator access code')}</h3>
              <button type="button" className="btn btn-sm mt-1" onClick={() => act(async () => setShown(await api('/admin/access/admin-code/rotate', { method: 'POST' })))}>{t('Rotate my code')}</button>
            </div>
          )}
        </form>
      </section>

      <section>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="h1">{t('Hospitals, clinics and client businesses')}</h2>
          <input className="input ml-auto w-56" placeholder={t('Search')} value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn-primary btn-sm" data-testid="issue-missing" onClick={() => act(async () => setMany((await api<{ issued: Issued[] }>('/admin/access/login-codes/missing', { method: 'POST' })).issued))}>
            {t('Issue codes to all without one')}{missing ? ` (${missing})` : ''}
          </button>
        </div>
        <div className="card overflow-x-auto p-0">
          <table className="w-full min-w-[560px] text-sm">
            <tbody className="divide-y divide-slate-100">
              {coded.map((o) => (
                <tr key={o.id}>
                  <td className="px-3 py-1.5 font-medium">{o.name}<span className="text-xs text-muted"> {o.city ?? ''}</span></td>
                  <td className="px-3 py-1.5 capitalize">{o.portal}</td>
                  <td className="px-3 py-1.5">{o.hasLoginCode ? <span className="badge border border-emerald-700 bg-emerald-50 text-emerald-800">{t('Has sign-in code')}</span> : <span className="badge border border-red-700 bg-red-50 text-red-700">{t('No sign-in code: staff cannot sign in')}</span>}</td>
                  <td className="px-3 py-1.5 text-right">
                    <button className="btn btn-sm" onClick={() => act(async () => setShown(await api('/admin/access/login-codes', { method: 'POST', json: { clinicId: o.id } })))}>
                      {o.hasLoginCode ? t('Rotate sign-in code') : t('Issue sign-in code')}
                    </button>
                  </td>
                </tr>
              ))}
              {coded.length === 0 && <tr><td className="px-3 py-2 text-muted">{t('None.')}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="h1">{t('Access codes')}</h2>
          <select className="input ml-auto w-auto" aria-label={t('Portal')} value={filter.type} onChange={(e) => setFilter({ ...filter, type: e.target.value })}>
            <option value="">{t('All')}</option><option value="HOSPITAL">{t('Hospital')}</option><option value="CLINIC">{t('Clinic')}</option><option value="CLIENT">{t('Client')}</option><option value="ADMIN">{t('Administrator')}</option>
          </select>
          <select className="input w-auto" aria-label={t('Status')} value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
            <option value="">{t('All')}</option><option value="active">{t('Active')}</option><option value="expired">{t('Expired')}</option><option value="revoked">{t('Revoked')}</option><option value="used">{t('Used')}</option>
          </select>
        </div>
        <div className="card overflow-x-auto p-0">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="text-left text-[11px] uppercase tracking-[0.1em] text-muted">
              <tr><th className="px-3 py-2">{t('Code')}</th><th className="px-3 py-2">{t('Organisation')}</th><th className="px-3 py-2">{t('Status')}</th><th className="px-3 py-2">{t('Expires')}</th><th className="px-3 py-2">{t('Uses')}</th><th className="px-3 py-2">{t('Failed')}</th><th className="px-3 py-2">{t('Last used')}</th><th /></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {codes.map((c) => (
                <tr key={c.id}>
                  <td className="px-3 py-1.5 font-mono text-xs">{c.type} {c.kind === 'INVITE' ? `· ${t('invite')} ${c.inviteRole ?? ''}` : ''} {c.hint}{c.inviteMobile ? ` · ${c.inviteMobile}` : ''}</td>
                  <td className="px-3 py-1.5">{c.organisation?.name ?? (c.type === 'ADMIN' ? t('Administrator') : '—')}</td>
                  <td className="px-3 py-1.5"><CodeStatus s={c.status} /></td>
                  <td className="px-3 py-1.5 text-xs">{c.expiresAt ? dateLabel(c.expiresAt) : t('Never')}</td>
                  <td className="px-3 py-1.5 tabular-nums">{c.useCount}</td>
                  <td className="px-3 py-1.5 tabular-nums">{c.failedCount}</td>
                  <td className="px-3 py-1.5 text-xs text-muted">{when(c.lastUsedAt)}</td>
                  <td className="whitespace-nowrap px-3 py-1.5 text-right">
                    {c.status === 'active' && c.type !== 'ADMIN' && <button className="btn btn-sm" onClick={() => act(async () => setShown(await api(`/admin/access/codes/${c.id}/regenerate`, { method: 'POST' })))}>{t('Regenerate')}</button>}
                    {c.status === 'active' && <button className="btn-danger btn-sm ml-1" onClick={() => act(() => api(`/admin/access/codes/${c.id}/revoke`, { method: 'POST', json: {} }))}>{t('Revoke')}</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-muted">{t('Revoking signs out everyone who opened a portal with that code. Regenerating replaces it; sessions stay open.')}</p>
      </section>

      <section>
        <h2 className="h1 mb-2">{t('Access history')}</h2>
        <HistoryTable rows={history} />
      </section>
    </div>
  );
}
