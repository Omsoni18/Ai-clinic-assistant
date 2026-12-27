'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, timeIST } from '@/lib/api';
import { useSession } from '@/lib/session';
import { type T, tk, useT } from '@/lib/i18n';
import { ErrorNote, PlainShell, ROLE_LABEL, Shell } from '@/components/Shell';
import { Spotlight } from '@/components/Paper';
import { CodeInput } from '@/components/CodeInput';
import { LockIcon } from '@/components/StepUp';
import { Dot, Stat } from '@/components/ClientUi';
import { OverviewSkeleton } from '@/components/States';

interface Ev { id: string; type: string; severity: string; at: string; ip: string | null; userAgent: string | null; meta: Record<string, unknown> | null; acknowledgedAt: string | null }
interface Overview {
  account: { mobile: string; mfaEnabled: boolean; mfaEnabledAt: string | null; recoveryCodesLeft: number | null; platformRole: string | null };
  thisSession: { id: string; workspace: string | null; signedInAt: string; otpVerified: boolean; mfaVerifiedAt: string | null; stepUpAt: string | null; expiresAt: string };
  lastLogin: { at: string; ip: string | null; userAgent: string | null } | null;
  failedAttempts30d: number;
  alerts: Ev[];
  activity: Ev[];
  sessions: { id: string; workspace: string | null; clinic: string | null; ip: string | null; userAgent: string | null; createdAt: string; lastSeenAt: string; mfaAt: string | null; current: boolean }[];
}
interface ClinicView {
  events: (Ev & { user: { name: string | null; role: string } | null })[];
  emergencyAccess: { at: string; user: { name: string | null; role: string } | null; reason: string }[];
  activeStaffSessions: { userId: string; lastSeenAt: string; ip: string | null; userAgent: string | null; user: { name: string | null; role: string } | null }[];
}

const EVENT: Record<string, string> = {
  login_success: tk('Signed in'),
  login_failed: tk('Wrong sign-in code'),
  otp_locked: tk('Sign-in locked after wrong codes'),
  new_device: tk('Sign-in from a new device'),
  suspicious_login: tk('Unusual sign-in'),
  workspace_opened: tk('Workspace opened'),
  workspace_denied: tk('Workspace refused'),
  logout: tk('Signed out'),
  mfa_enabled: tk('Authenticator turned on'),
  mfa_disabled: tk('Authenticator turned off'),
  mfa_verified: tk('Authenticator code accepted'),
  mfa_failed: tk('Wrong authenticator code'),
  mfa_recovery_used: tk('Recovery code used'),
  mfa_recovery_failed: tk('Wrong recovery code'),
  mfa_reset: tk('Authenticator reset by the platform'),
  step_up: tk('Identity confirmed'),
  session_revoked: tk('Device signed out'),
  break_glass: tk('Emergency record access'),
  support_access_granted: tk('Support access allowed'),
  portal_linked: tk('Records linked'),
  portal_link_failed: tk('Record linking failed'),
};
const WORKSPACE: Record<string, string> = { CLINIC: tk('Clinic'), PATIENT: tk('Patient portal'), ADMIN: tk('Platform admin') };

function device(ua: string | null, t: T) {
  if (!ua) return t('Unknown device');
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : t('Device');
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : t('browser');
  return t('{browser} on {os}', { browser, os });
}
const when = (iso: string) => `${dateLabel(iso)}, ${timeIST(iso)}`;

/**
 * Security Center: the same page for doctors, staff, owners, patients and admins. Shows how this
 * session was verified, sign-in history, devices, failed attempts and alerts, and turns the
 * authenticator app on or off. Owners also see their clinic's sign-ins and emergency access.
 */
export default function SecurityCenter() {
  const t = useT();
  const { session, refresh } = useSession();
  const [d, setD] = useState<Overview | null>(null);
  const [clinic, setClinic] = useState<ClinicView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => (session?.workspace === 'PATIENT' ? Promise.resolve() : api<Overview>('/security/overview').then(setD).catch((e) => setError(e.message))), [session?.workspace]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (session?.workspace === 'CLINIC' && session.role === 'OWNER') api<ClinicView>('/security/clinic').then(setClinic).catch(() => undefined);
  }, [session?.workspace, session?.role]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); await load(); } catch (e) { setError((e as Error).message); }
  };

  const body = (
    <>
      <div className="mb-6 space-y-2">
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-muted"><LockIcon /> {d?.account.mobile ?? '\u00a0'}</div>
        <h1 className="font-heavy text-[clamp(2.5rem,11vw,4.5rem)] leading-[0.9] tracking-tight">{t('Security Center')}</h1>
        <p className="max-w-xl text-sm text-slate-600">{t('How you signed in, where you are signed in, and anything unusual. Nothing here shows codes: we never store or show them.')}</p>
      </div>
      <ErrorNote error={error} />
      {!d ? !error && <OverviewSkeleton /> : (
        <div className="space-y-5">
          {d.alerts.length > 0 && (
            <section aria-label={t('Alerts')} className="space-y-2">
              {d.alerts.map((a) => (
                <div key={a.id} role="alert" className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-[0.8px] border-ink px-4 py-2 text-sm ${a.severity === 'critical' ? 'bg-red-50' : 'bg-pop/60'}`}>
                  <b>{t(EVENT[a.type] ?? a.type)}</b>
                  <span>{when(a.at)}{a.ip ? ` · ${a.ip}` : ''} · {device(a.userAgent, t)}</span>
                  <span className="ml-auto flex gap-2">
                    <button className="btn-secondary btn-sm" onClick={() => run(() => api(`/security/alerts/${a.id}/ack`, { method: 'POST' }))}>{t('This was me')}</button>
                    <button className="btn-danger btn-sm" onClick={() => run(() => api('/auth/sessions/others', { method: 'DELETE' }))}>{t('Not me: sign out other devices')}</button>
                  </span>
                </div>
              ))}
            </section>
          )}

          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat label={t('This session')} value={t(WORKSPACE[d.thisSession.workspace ?? ''] ?? '—')} />
            <Stat label={t('Signed-in devices')} value={d.sessions.length} />
            <Stat label={t('Failed attempts, 30 days')} value={d.failedAttempts30d} tone={d.failedAttempts30d > 0 ? 'bg-pop/50' : ''} />
            <Stat label={t('Last sign-in before this')} value={<span className="text-base">{d.lastLogin ? when(d.lastLogin.at) : '—'}</span>} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Spotlight label={t('This session')} no="01" inner="p-4 space-y-3">
              <ul className="space-y-2 text-sm">
                <li><Dot on={d.thisSession.otpVerified} label={t('Mobile code verified')} /></li>
                <li><Dot on={!!d.thisSession.mfaVerifiedAt} label={d.thisSession.mfaVerifiedAt ? t('Authenticator verified {when}', { when: when(d.thisSession.mfaVerifiedAt) }) : t('Authenticator not used')} /></li>
                <li><Dot on={!!d.thisSession.stepUpAt} label={d.thisSession.stepUpAt ? t('Identity confirmed {when}', { when: when(d.thisSession.stepUpAt) }) : t('No sensitive action confirmed yet')} /></li>
              </ul>
              <p className="text-xs text-muted">{t('Signed in {when}. Ends {end} or after a few hours without use.', { when: when(d.thisSession.signedInAt), end: when(d.thisSession.expiresAt) })}</p>
            </Spotlight>

            <Spotlight label={t('Authenticator app')} no="02" inner="p-4">
              <Authenticator account={d.account} onChange={async () => { await load(); await refresh(); }} onError={setError} />
            </Spotlight>
          </div>

          <section className="card">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="h2">{t('Your devices')}</h2>
              {d.sessions.length > 1 && <button className="btn-secondary btn-sm" onClick={() => run(() => api('/auth/sessions/others', { method: 'DELETE' }))}>{t('Sign out all other devices')}</button>}
            </div>
            <ul className="divide-y divide-slate-100 text-sm">
              {d.sessions.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div>
                    <div className="font-medium">{device(s.userAgent, t)} {s.current && <span className="badge ml-1 bg-pop text-ink">{t('this device')}</span>}</div>
                    <div className="text-xs text-muted">{t(WORKSPACE[s.workspace ?? ''] ?? '—')}{s.clinic ? ` · ${s.clinic}` : ''} · {t('Last active {when}', { when: when(s.lastSeenAt) })}{s.ip ? ` · ${s.ip}` : ''}</div>
                  </div>
                  {!s.current && <button className="btn-secondary btn-sm" onClick={() => run(() => api(`/auth/sessions/${s.id}`, { method: 'DELETE' }))}>{t('Sign out')}</button>}
                </li>
              ))}
            </ul>
          </section>

          <section className="card">
            <h2 className="h2 mb-2">{t('Sign-in history')}</h2>
            {d.activity.length === 0 ? <p className="text-sm text-slate-500">{t('Nothing yet.')}</p> : (
              <ol className="relative space-y-0 border-l border-ink/30 pl-4 text-sm">
                {d.activity.slice(0, 30).map((e) => (
                  <li key={e.id} className="relative py-1.5">
                    <span aria-hidden className={`absolute top-3 -left-[21px] h-2 w-2 ${e.severity === 'info' ? 'bg-ink/40' : 'bg-pop ring-1 ring-ink'}`} />
                    <span className="font-medium">{t(EVENT[e.type] ?? e.type)}</span>
                    <span className="text-muted"> · {when(e.at)}{e.ip ? ` · ${e.ip}` : ''} · {device(e.userAgent, t)}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          {clinic && (
            <section className="border-[0.8px] border-ink bg-surface p-4">
              <h2 className="h2 mb-1">{t('Your clinic')}</h2>
              <p className="mb-3 text-xs text-muted">{t('Staff sign-ins in this clinic and every emergency opening of patient records.')}</p>
              <div className="grid gap-4 lg:grid-cols-2">
                <div>
                  <h3 className="mb-1 text-xs font-semibold uppercase tracking-[0.12em] text-muted">{t('Emergency record access')}</h3>
                  {clinic.emergencyAccess.length === 0 ? <p className="text-sm text-slate-500">{t('None.')}</p> : (
                    <ul className="divide-y divide-slate-200 text-sm">
                      {clinic.emergencyAccess.map((x, i) => (
                        <li key={i} className="py-1.5"><b>{x.user?.name ?? '—'}</b> · {when(x.at)}<div className="text-xs text-muted">“{x.reason}”</div></li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <h3 className="mb-1 text-xs font-semibold uppercase tracking-[0.12em] text-muted">{t('Staff signed in now')}</h3>
                  <ul className="divide-y divide-slate-200 text-sm">
                    {clinic.activeStaffSessions.slice(0, 15).map((s, i) => (
                      <li key={i} className="py-1.5">{s.user?.name ?? '—'} <span className="text-muted">· {s.user ? t(ROLE_LABEL[s.user.role] ?? s.user.role) : ''} · {device(s.userAgent, t)} · {when(s.lastSeenAt)}</span></li>
                    ))}
                  </ul>
                </div>
              </div>
              <h3 className="mt-4 mb-1 text-xs font-semibold uppercase tracking-[0.12em] text-muted">{t('Recent security events')}</h3>
              <ul className="divide-y divide-slate-200 text-sm">
                {clinic.events.slice(0, 20).map((e) => (
                  <li key={e.id} className="py-1.5"><span className={e.severity === 'info' ? '' : 'font-semibold'}>{t(EVENT[e.type] ?? e.type)}</span> <span className="text-muted">· {e.user?.name ?? '—'} · {when(e.at)}</span></li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </>
  );

  // Not part of the patient/client portal: those sessions are sent to their dashboard.
  if (!session || session.workspace === 'PATIENT') return null;
  return session.clinicId && session.workspace === 'CLINIC' ? <Shell>{body}</Shell> : <PlainShell title={t('Security Center')}>{body}</PlainShell>;
}

/** Turn the authenticator on (scan, confirm a code, save recovery codes) or off. */
function Authenticator({ account, onChange, onError }: { account: Overview['account']; onChange: () => Promise<void>; onError: (m: string) => void }) {
  const t = useT();
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  const [busy, setBusy] = useState(false);

  const go = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { onError((e as Error).message); setCode(''); } finally { setBusy(false); }
  };

  if (codes) {
    return (
      <div className="space-y-3">
        <p className="text-sm font-semibold">{t('Save these recovery codes now')}</p>
        <p className="text-xs text-slate-600">{t('Each works once if you lose your phone. They are not shown again.')}</p>
        <ul className="grid grid-cols-2 gap-1 font-mono text-sm">{codes.map((c) => <li key={c} className="border-[0.8px] border-ink/50 bg-void px-2 py-1">{c}</li>)}</ul>
        <div className="flex gap-2">
          <button className="btn-secondary btn-sm" onClick={() => navigator.clipboard?.writeText(codes.join('\n'))}>{t('Copy')}</button>
          <button className="btn-primary btn-sm" onClick={() => setCodes(null)}>{t('I saved them')}</button>
        </div>
      </div>
    );
  }
  if (account.mfaEnabled) {
    return (
      <div className="space-y-3">
        <Dot on label={t('On since {date}', { date: dateLabel(account.mfaEnabledAt!) })} />
        <p className="text-sm text-slate-600">{t('{n} recovery codes left.', { n: account.recoveryCodesLeft ?? 0 })}</p>
        {account.platformRole ? <p className="text-xs text-muted">{t('Platform admin authenticators are managed from the server.')}</p> : turningOff ? (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); go(async () => { await api('/auth/mfa/disable', { method: 'POST', json: { code } }); setTurningOff(false); setCode(''); await onChange(); }); }}>
            <CodeInput value={code} onChange={setCode} onComplete={() => undefined} disabled={busy} label={t('Code from your authenticator app')} />
            <div className="flex gap-2">
              <button className="btn-danger btn-sm" disabled={busy || code.length !== 6}>{t('Turn off')}</button>
              <button type="button" className="btn btn-sm" onClick={() => setTurningOff(false)}>{t('Cancel')}</button>
            </div>
          </form>
        ) : <button className="btn-secondary btn-sm" onClick={() => setTurningOff(true)}>{t('Turn off')}</button>}
      </div>
    );
  }
  if (setup) {
    return (
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); go(async () => { const r = await api('/auth/mfa/enable', { method: 'POST', json: { code } }); setSetup(null); setCode(''); setCodes(r.recoveryCodes); await onChange(); }); }}>
        <ol className="list-decimal space-y-1 pl-4 text-sm">
          <li>{t('Open Google Authenticator, Microsoft Authenticator or a similar app.')}</li>
          <li>{t('Add an account and enter this key, or tap the link on this phone.')}</li>
        </ol>
        <div className="break-all border-[0.8px] border-dashed border-ink bg-void px-3 py-2 font-mono text-sm tracking-[0.12em]">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</div>
        <a href={setup.otpauthUri} className="text-xs underline">{t('Open in authenticator app')}</a>
        <CodeInput value={code} onChange={setCode} onComplete={() => undefined} disabled={busy} label={t('Then enter the 6-digit code it shows')} />
        <div className="flex gap-2">
          <button className="btn-primary btn-sm" disabled={busy || code.length !== 6}>{t('Turn on')}</button>
          <button type="button" className="btn btn-sm" onClick={() => setSetup(null)}>{t('Cancel')}</button>
        </div>
      </form>
    );
  }
  return (
    <div className="space-y-3">
      <Dot on={false} label={t('Off')} />
      <p className="text-sm text-slate-600">{t('A second check at sign-in with a code from an app on your phone. Recommended for doctors and clinic owners.')}</p>
      <button className="btn-primary btn-sm" disabled={busy} onClick={() => go(async () => setSetup(await api('/auth/mfa/setup', { method: 'POST' })))}>{t('Set up authenticator')}</button>
    </div>
  );
}
