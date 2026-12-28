'use client';

import { useCallback, useEffect, useState } from 'react';
import { isMobile } from '@/lib/mobile';
import { api, dateLabel, rupees, timeIST } from '@/lib/api';
import { CYCLE_LABEL, METHOD_LABEL, SUB_STATUS, type Subscription } from '@/lib/plans';
import { useDebounced, usePaged } from '@/lib/paging';
import { LoadMore } from '@/components/LoadMore';
import { ErrorNote, PlainShell } from '@/components/Shell';
import { tk, useT } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { ContactsReview } from '@/components/admin/ContactsReview';
import { AccessManagement } from '@/components/admin/AccessManagement';
import { EmptyState, LinesSkeleton, RowsSkeleton } from '@/components/States';
import { Reliability } from '@/components/admin/Reliability';

interface ClinicRow {
  id: string; name: string; city: string | null; phone: string | null; plan: string; createdAt: string;
  suspendedAt: string | null; suspendedReason: string | null; whatsappConnected: boolean;
  owner: { name: string | null; mobile: string } | null; staff: number; patients: number; appointments30d: number;
  planName: string; cycle: string; paidUntil: string | null; subscription: { status: string; endsOn: string | null; daysLeft: number };
}
interface DeletedOrg { id: string; clinicId: string; name: string; reason: string; counts: Record<string, number>; deletedAt: string; restoredAt: string | null; deletedBy: { name: string | null; mobile: string } | null }
interface LogRow { id: string; action: string; at: string; meta: Record<string, unknown> | null; user: { name: string | null; mobile: string } | null; clinic: { name: string } | null }

type Tab = 'clinics' | 'access' | 'contacts' | 'security' | 'reliability' | 'support';

export default function AdminPage() {
  const t = useT();
  const { session } = useSession();
  const role = session?.platformRole;
  const [tab, setTab] = useState<Tab>('clinics');
  const tabs: { key: Tab; label: string; show: boolean }[] = [
    { key: 'clinics', label: tk('Clinics'), show: true },
    { key: 'access', label: tk('Access management'), show: has(role, 'SECURITY') },
    { key: 'contacts', label: tk('Contact listings'), show: has(role, 'SECURITY') || has(role, 'SUPPORT') },
    { key: 'security', label: tk('Security'), show: has(role, 'SECURITY') },
    { key: 'reliability', label: tk('Reliability'), show: has(role, 'SECURITY') },
    { key: 'support', label: tk('Support'), show: has(role, 'SUPPORT') },
  ];
  return (
    <PlainShell title={t('Platform admin')}>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <span className="badge border border-ink">{role ?? '—'}</span>
        <nav aria-label={t('Sections')} className="flex max-w-full overflow-x-auto border-[0.8px] border-ink">
          {tabs.filter((x) => x.show).map((x) => (
            <button key={x.key} onClick={() => setTab(x.key)} aria-current={tab === x.key ? 'page' : undefined}
              className={`px-4 py-2 text-[11px] font-bold uppercase tracking-[0.14em] ${tab === x.key ? 'bg-ink text-void' : 'hover:bg-pop/40'}`}>{t(x.label)}</button>
          ))}
        </nav>
        <span className="ml-auto text-xs text-muted">{t('Accounts only. Patient records are not visible here.')}</span>
      </div>
      {tab === 'clinics' && <Clinics role={role} />}
      {tab === 'access' && <AccessManagement isSuper={role === 'SUPER'} />}
      {tab === 'contacts' && <ContactsReview canAct={has(role, 'SECURITY')} />}
      {tab === 'security' && <SecurityTab />}
      {tab === 'reliability' && <Reliability />}
      {tab === 'support' && <SupportTab />}
    </PlainShell>
  );
}

const has = (role: string | null | undefined, r: string) => role === 'SUPER' || role === r;

function Clinics({ role }: { role: string | null | undefined }) {
  const t = useT();
  const [log, setLog] = useState<LogRow[]>([]);
  const [q, setQ] = useState('');
  const [pausing, setPausing] = useState<string | null>(null);
  const [managing, setManaging] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<DeletedOrg[]>([]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const term = useDebounced(q.trim());
  const list = usePaged<ClinicRow>(`/admin/clinics${term ? `?q=${encodeURIComponent(term)}` : ''}`, setError);
  const { rows, refresh } = list;

  const loadLogs = useCallback(async () => {
    try {
      if (has(role, 'SECURITY')) {
        setLog(await api('/admin/log'));
        setDeleted(await api('/admin/deleted-organisations'));
      }
    } catch (e) { setError((e as Error).message); }
  }, [role]);
  useEffect(() => { loadLogs(); }, [loadLogs]);
  // Back to the first page, so a change to any row shows even when it was further down.
  const load = useCallback(async () => { await Promise.all([refresh(false), loadLogs()]); }, [refresh, loadLogs]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await fn(); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h1">{t('Clinics')}</h1>
        </div>
        <input type="search" className="input w-auto" aria-label={t('Search name or city')} placeholder={t('Search name or city')} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <ErrorNote error={error} />
      {rows === null ? !error && <div className="card p-0"><RowsSkeleton rows={6} /></div> : (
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
                    {has(role, 'BILLING') && <button className="mt-1 text-xs font-medium text-brand-700 underline" onClick={() => setManaging(managing === c.id ? null : c.id)}>{managing === c.id ? t('Close') : t('Manage')}</button>}
                  </td>
                  <td className="px-3 py-2">
                    {!has(role, 'SECURITY') ? (
                      <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${c.suspendedAt ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'}`}>{c.suspendedAt ? t('Paused') : t('Active')}</span>
                    ) : c.suspendedAt ? (
                      <div className="space-y-1">
                        <span className="rounded bg-red-50 px-1.5 py-0.5 text-xs font-medium text-red-700">{t('Paused')}</span>
                        <div className="text-xs text-slate-500">{c.suspendedReason}</div>
                        <div className="flex flex-wrap gap-1">
                          <button className="btn-secondary" disabled={busy} onClick={() => act(() => api(`/admin/clinics/${c.id}/reactivate`, { method: 'POST' }))}>{t('Resume')}</button>
                          <button className="btn-danger" disabled={busy} onClick={() => setDeleting(deleting === c.id ? null : c.id)}>{deleting === c.id ? t('Cancel') : t('Delete')}</button>
                        </div>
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
                  <tr key={`${c.id}-manage`}><td colSpan={8} className="bg-slate-50 px-3 py-3"><ManagePlan clinicId={c.id} onChange={load} /></td></tr>
                ),
                deleting === c.id && c.suspendedAt && (
                  <tr key={`${c.id}-delete`}><td colSpan={8} className="bg-red-50 px-3 py-3">
                    <DeleteOrganisation clinic={c} busy={busy} onCancel={() => setDeleting(null)}
                      onDelete={(json) => act(async () => { await api(`/admin/clinics/${c.id}/delete`, { method: 'POST', json }); setDeleting(null); })} />
                  </td></tr>
                ),
              ])}
            </tbody>
          </table>
          <LoadMore list={list} />
        </div>
      )}
      {has(role, 'SECURITY') && deleted.length > 0 && (
        <>
          <h2 className="mb-2 mt-8 text-sm font-semibold text-slate-700">{t('Deleted organisations')}</h2>
          <ul className="card divide-y divide-slate-100 text-sm">
            {deleted.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <span className="font-medium">{d.name}</span>
                  <span className="text-slate-500"> · “{d.reason}” · {d.deletedBy ? (d.deletedBy.name ?? d.deletedBy.mobile.replace(/^91/, '')) : t('command line')} · {dateLabel(d.deletedAt)} {timeIST(d.deletedAt)}</span>
                  <div className="text-xs text-slate-500">{t('Patients')}: {d.counts.patients ?? 0} · {t('Staff')}: {d.counts.memberships ?? 0} · {t('Bills')}: {d.counts.invoices ?? 0}</div>
                </div>
                {d.restoredAt
                  ? <span className="text-xs text-slate-500">{t('Restored')} {dateLabel(d.restoredAt)}</span>
                  : <button className="btn-secondary" disabled={busy} onClick={() => act(() => api(`/admin/deleted-organisations/${d.id}/restore`, { method: 'POST' }))}>{t('Restore')}</button>}
              </li>
            ))}
          </ul>
        </>
      )}
      {has(role, 'SECURITY') && <h2 className="mb-2 mt-8 text-sm font-semibold text-slate-700">{t('Admin activity')}</h2>}
      {!has(role, 'SECURITY') ? null : log.length === 0 ? <p className="text-sm text-slate-500">{t('Nothing yet.')}</p> : (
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
    </>
  );
}

/** Typed-name confirmation for deleting a paused organisation. */
function DeleteOrganisation({ clinic, busy, onCancel, onDelete }: {
  clinic: ClinicRow; busy: boolean; onCancel: () => void; onDelete: (json: { confirmName: string; reason: string }) => void;
}) {
  const t = useT();
  const [confirmName, setConfirmName] = useState('');
  const [reason, setReason] = useState('');
  const ready = confirmName.trim() === clinic.name.trim() && reason.trim().length >= 3;
  return (
    <form className="max-w-xl space-y-2 text-sm" onSubmit={(e) => { e.preventDefault(); if (ready) onDelete({ confirmName, reason }); }}>
      <p className="font-medium text-red-800">{t('Delete this organisation and everything in it?')}</p>
      <p className="text-slate-700">
        {t('Its patients, appointments, prescriptions, bills, files, staff access and access codes are removed. People keep their accounts. A full copy is kept, so you can restore it below.')}
        {' '}{t('Patients')}: {clinic.patients} · {t('Staff')}: {clinic.staff}
      </p>
      {clinic.patients > 0 && <p className="text-red-800">{t('If these are real patients or bills, the law may require keeping them (medical records about 3 years, GST bills about 6 years). Keep the copy if so.')}</p>}
      <label className="block">
        <span className="text-xs text-slate-600">{t('Type the name to confirm')}: <b>{clinic.name}</b></span>
        <input className="input mt-1" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} autoFocus />
      </label>
      <label className="block">
        <span className="text-xs text-slate-600">{t('Reason')}</span>
        <input className="input mt-1" value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="flex gap-1">
        <button className="btn-danger" disabled={busy || !ready}>{t('Delete permanently')}</button>
        <button type="button" className="btn" onClick={onCancel}>{t('Cancel')}</button>
      </div>
    </form>
  );
}

interface SecEvent { id: string; type: string; severity: string; at: string; ip: string | null; user: { name?: string | null; mobile: string } | null; clinic: { name: string } | null }
interface Review {
  admins: { id: string; name: string | null; mobile: string; role: string; mfaEnabled: boolean; lastLoginAt: string | null; lastLoginIp: string | null; activeSessions: number }[];
  emergencyAccess30d: { clinic: { id: string; name: string }; count: number }[];
  openSupportGrants: { clinicId: string; expiresAt: string }[];
}

/** Security monitoring, access review and session revocation (SECURITY role). */
function SecurityTab() {
  const t = useT();
  const [severity, setSeverity] = useState('');
  const [ev, setEv] = useState<{ last24h: Record<string, number>; events: SecEvent[] } | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [revoke, setRevoke] = useState({ mobile: '', reason: '' });
  const [mail, setMail] = useState({ mobile: '', email: '', reason: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api(`/admin/security/events${severity ? `?severity=${severity}` : ''}`).then(setEv).catch((e) => setError(e.message));
  }, [severity]);
  useEffect(() => { api<Review>('/admin/security/access-review').then(setReview).catch((e) => setError(e.message)); }, []);
  return (
    <div className="space-y-6">
      <ErrorNote error={error} />
      {ev && (
        <section>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h2 className="h1">{t('Security events')}</h2>
            <select className="input ml-auto w-auto" aria-label={t('Severity')} value={severity} onChange={(e) => setSeverity(e.target.value)}>
              <option value="">{t('All')}</option><option value="warn">warn</option><option value="critical">critical</option><option value="info">info</option>
            </select>
          </div>
          <div className="mb-3 flex flex-wrap gap-2 text-xs">
            {Object.entries(ev.last24h).map(([k, n]) => <span key={k} className="border-[0.8px] border-ink/60 px-2 py-1">{k} · <b>{n}</b></span>)}
            {Object.keys(ev.last24h).length === 0 && <span className="text-muted">{t('Nothing in the last 24 hours.')}</span>}
          </div>
          <div className="card overflow-x-auto p-0">
            <table className="w-full min-w-[640px] text-sm">
              <tbody className="divide-y divide-slate-100">
                {ev.events.map((e) => (
                  <tr key={e.id} className={e.severity === 'info' ? '' : e.severity === 'critical' ? 'bg-red-50' : 'bg-pop/30'}>
                    <td className="px-3 py-1.5 font-medium">{e.type}</td>
                    <td className="px-3 py-1.5">{e.user ? `${e.user.name ?? ''} ${e.user.mobile}` : '—'}</td>
                    <td className="px-3 py-1.5">{e.clinic?.name ?? ''}</td>
                    <td className="px-3 py-1.5 text-xs text-muted">{e.ip ?? ''}</td>
                    <td className="px-3 py-1.5 text-xs text-muted">{dateLabel(e.at)} {timeIST(e.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {review && (
        <section className="grid gap-4 lg:grid-cols-2">
          <div className="card">
            <h2 className="h2 mb-2">{t('Access review')}</h2>
            <ul className="divide-y divide-slate-100 text-sm">
              {review.admins.map((a) => (
                <li key={a.id} className="py-2">
                  <div className="font-medium">{a.name ?? a.mobile} <span className="badge ml-1 border border-ink/60">{a.role}</span> {!a.mfaEnabled && <span className="badge ml-1 bg-red-50 text-red-700">{t('No authenticator')}</span>}</div>
                  <div className="text-xs text-muted">{a.mobile} · {a.lastLoginAt ? `${t('Last sign-in')} ${dateLabel(a.lastLoginAt)} ${timeIST(a.lastLoginAt)}` : t('Never signed in')} · {t('{n} active sessions', { n: a.activeSessions })}</div>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-muted">{t('Roles are granted and removed from the server command line only.')}</p>
          </div>
          <div className="space-y-4">
            <div className="card">
              <h2 className="h2 mb-2">{t('Emergency record access, 30 days')}</h2>
              {review.emergencyAccess30d.length === 0 ? <p className="text-sm text-slate-500">{t('None.')}</p> : (
                <ul className="text-sm">{review.emergencyAccess30d.map((x) => <li key={x.clinic.id}>{x.clinic.name} · <b>{x.count}</b></li>)}</ul>
              )}
              <p className="mt-2 text-xs text-muted">{t('Counts only. Reasons are visible to each clinic’s owner.')}</p>
            </div>
            <form className="card space-y-2" onSubmit={(e) => { e.preventDefault(); setError(null); setMsg(null);
              api('/admin/security/revoke-sessions', { method: 'POST', json: { ...(revoke.mobile.includes('@') ? { email: revoke.mobile.trim() } : { mobile: `91${revoke.mobile.replace(/\D/g, '').slice(-10)}` }), reason: revoke.reason } })
                .then((r) => { setMsg(t('Signed out of {n} sessions', { n: r.signedOut })); setRevoke({ mobile: '', reason: '' }); })
                .catch((e) => setError(e.message)); }}>
              <h2 className="h2">{t('Sign a person out everywhere')}</h2>
              <input className="input" placeholder={t('Mobile number or email')} aria-label={t('Mobile number or email')} value={revoke.mobile} onChange={(e) => setRevoke({ ...revoke, mobile: e.target.value })} />
              <input className="input" placeholder={t('Reason')} value={revoke.reason} onChange={(e) => setRevoke({ ...revoke, reason: e.target.value })} />
              <button className="btn-danger btn-sm" disabled={(!/^\S+@\S+\.\S+$/.test(revoke.mobile.trim()) && !isMobile(revoke.mobile.replace(/^\s*0+/, ''))) || revoke.reason.trim().length < 3}>{t('Sign out everywhere')}</button>
              {msg && <p className="text-sm text-emerald-700">{msg}</p>}
            </form>
            <form className="card space-y-2" data-testid="admin-set-email" onSubmit={(e) => { e.preventDefault(); setError(null); setMsg(null);
              api('/admin/users/email', { method: 'POST', json: { mobile: `91${mail.mobile.replace(/\D/g, '').slice(-10)}`, email: mail.email.trim(), reason: mail.reason } })
                .then((r) => { setMsg(r.replaced ? t('Email replaced. They were signed out of {n} sessions.', { n: r.signedOut }) : t('Email saved. Sign-in codes now go there.')); setMail({ mobile: '', email: '', reason: '' }); })
                .catch((e) => setError(e.message)); }}>
              <h2 className="h2">{t('Set a sign-in email')}</h2>
              <p className="text-xs text-muted">{t('For someone who cannot sign in because no email is saved for their number. Check who they are first.')}</p>
              <input className="input" inputMode="numeric" placeholder={t('Mobile number')} value={mail.mobile} onChange={(e) => setMail({ ...mail, mobile: e.target.value })} />
              <input className="input" type="email" placeholder={t('Email address')} value={mail.email} onChange={(e) => setMail({ ...mail, email: e.target.value })} />
              <input className="input" placeholder={t('Reason')} value={mail.reason} onChange={(e) => setMail({ ...mail, reason: e.target.value })} />
              <button className="btn-secondary btn-sm" disabled={mail.mobile.replace(/\D/g, '').length < 10 || !/^\S+@\S+\.\S+$/.test(mail.email.trim()) || mail.reason.trim().length < 3}>{t('Save email')}</button>
            </form>
          </div>
        </section>
      )}
    </div>
  );
}

interface Ticket { id: string; kind: string; subject: string; body: string; status: string; reply: string | null; createdAt: string; clinicId: string; clinic: { id: string; name: string } | null }

/** Clinic help requests, and the setup view a clinic owner allowed (SUPPORT role). */
function SupportTab() {
  const t = useT();
  const [rows, setRows] = useState<Ticket[] | null>(null);
  const [replying, setReplying] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const [view, setView] = useState<{ clinicId: string; data: any } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Ticket[]>('/admin/tickets').then(setRows).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const send = async (id: string, close: boolean) => {
    setError(null);
    try { await api(`/admin/tickets/${id}/reply`, { method: 'POST', json: { reply, close } }); setReplying(null); setReply(''); await load(); }
    catch (e) { setError((e as Error).message); }
  };
  const openView = async (clinicId: string) => {
    setError(null);
    try { setView({ clinicId, data: await api(`/admin/clinics/${clinicId}/support-view`) }); } catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="space-y-4">
      <h2 className="h1">{t('Support tickets')}</h2>
      <ErrorNote error={error} />
      {rows === null ? !error && <div className="card p-0"><RowsSkeleton rows={3} /></div> : rows.length === 0 ? <EmptyState icon="chat" framed title={t('Nothing yet.')} /> : (
        <ul className="card divide-y divide-slate-100 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="badge border border-ink/60">{r.kind}</span>
                <b>{r.subject}</b>
                <span className="text-muted">· {r.clinic?.name}</span>
                <span className="ml-auto text-xs text-muted">{r.status} · {dateLabel(r.createdAt)}</span>
              </div>
              <p className="whitespace-pre-line text-slate-700">{r.body}</p>
              {r.reply && <p className="border-l-2 border-ink pl-3">{r.reply}</p>}
              <div className="flex flex-wrap gap-2">
                <button className="btn-secondary btn-sm" onClick={() => { setReplying(replying === r.id ? null : r.id); setReply(''); }}>{t('Reply')}</button>
                <button className="btn btn-sm" onClick={() => openView(r.clinicId)}>{t('View setup')}</button>
              </div>
              {replying === r.id && (
                <div className="space-y-2">
                  <textarea className="input" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} />
                  <div className="flex gap-2">
                    <button className="btn-primary btn-sm" disabled={reply.trim().length < 2} onClick={() => send(r.id, false)}>{t('Send')}</button>
                    <button className="btn-secondary btn-sm" disabled={reply.trim().length < 2} onClick={() => send(r.id, true)}>{t('Send and close')}</button>
                  </div>
                </div>
              )}
              {view?.clinicId === r.clinicId && (
                <div className="border-[0.8px] border-ink bg-surface p-3 text-xs">
                  <div className="mb-1 font-semibold">{t('Allowed by the owner until {when}', { when: `${dateLabel(view.data.accessUntil)} ${timeIST(view.data.accessUntil)}` })}</div>
                  <div>{t('Staff')}: {view.data.staff.map((m: any) => `${m.name ?? '—'} (${m.role}${m.active ? '' : ', off'})`).join(', ')}</div>
                  <div>{t('Doctors')}: {view.data.doctors.map((d: any) => d.name).join(', ')}</div>
                  <div>WhatsApp: {view.data.clinic.whatsappConnected ? t('Connected') : t('Not connected')} · Razorpay: {view.data.clinic.razorpayConnected ? t('Connected') : t('Not connected')}</div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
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
  if (!s) return error ? <p className="text-sm text-slate-500">{error}</p> : <LinesSkeleton />;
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
