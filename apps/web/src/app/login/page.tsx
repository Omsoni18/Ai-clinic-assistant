'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, errorCode } from '@/lib/api';
import { announceSignIn, homeFor, type Session, useSession, type WorkspaceOption } from '@/lib/session';
import { pageAllows, safeNext, workspacesFor } from '@/lib/routes';
import { ErrorNote, ROLE_LABEL } from '@/components/Shell';
import { LangSwitch, useLang, useT } from '@/lib/i18n';
import { Logo } from '@/components/InkHelix';
import { DotField } from '@/components/Paper';
import { BusinessTypeSelect } from '@/components/BusinessTypeSelect';
import { CodeInput } from '@/components/CodeInput';
import { LockIcon } from '@/components/StepUp';

type Step = 'mobile' | 'code' | 'mfa' | 'pick' | 'create' | 'denied';

/**
 * Sign in: mobile number, one-time code, the authenticator code when the account has one, and the
 * workspace when the account has several. Asked for only when a private page or action needs it;
 * `next` brings the person back there. Plain and quiet on purpose: no promotion here.
 *
 * Opening /login while signed out always shows this form: nothing stored in the browser (an old
 * role, a last workspace) decides anything. Where a person goes afterwards comes only from the
 * session the server returns: their workspaces, roles and the page they asked for, if one of
 * their workspaces may open it. Otherwise they are told so and offered their own workspace.
 */
function Login() {
  const router = useRouter();
  const params = useSearchParams();
  const { refresh, session } = useSession();
  const t = useT();
  const register = params.get('register') === '1';
  const business = params.get('as') === 'business';
  const next = safeNext(params.get('next'));
  const expired = params.get('expired') === '1';
  const [remember, setRemember] = useState(false);
  const [denied, setDenied] = useState<{ home: string } | null>(null);
  const [step, setStep] = useState<Step>('mobile');
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [codeBad, setCodeBad] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const [workspaces, setWorkspaces] = useState<WorkspaceOption[]>([]);
  const [mfaMode, setMfaMode] = useState<'code' | 'recovery'>('code');
  const [recovery, setRecovery] = useState('');
  const [help, setHelp] = useState(false);
  const [form, setForm] = useState({ clinicName: '', ownerName: '', city: 'Vadodara', specialty: 'general' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { setKind } = useLang();
  useEffect(() => { setKind(step === 'create' ? form.specialty : null); }, [step, form.specialty, setKind]);

  /**
   * Once a workspace is open: back to the page that asked when this workspace may open it, else
   * the workspace's own home. Null means the page asked for is not allowed: say so instead.
   */
  const destination = useCallback((s: Pick<Session, 'workspace' | 'role' | 'doctorId'>): string | null => {
    if (next && !pageAllows(next.split(/[?#]/)[0], s.workspace)) return null;
    return next ?? homeFor(s);
  }, [next]);

  const go = useCallback((s: Session) => {
    const to = destination(s);
    if (to) { router.replace(to); return; }
    setWorkspaces(s.workspaces);
    setDenied({ home: homeFor(s) });
    setStep('denied');
  }, [destination, router]);

  // Coming back signed in: finish MFA, pick another workspace, or carry on.
  useEffect(() => {
    if (!session) return;
    if (session.mfa.required) { setStep('mfa'); return; }
    if (params.get('switch') || !(session.clinicId || session.workspace)) {
      setWorkspaces(session.workspaces);
      setStep(business && !session.workspaces.some((w) => w.kind === 'CLINIC') ? 'create' : 'pick');
    } else go(session);
  }, [params, session, business, go]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const id = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [resendIn]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const land = useCallback(async () => {
    const s = await refresh();
    if (!s) return;
    announceSignIn();
    go(s);
  }, [refresh, go]);

  // Which workspace the page asked for suggests which to open when the account has several. It
  // grants nothing: the server only opens one this account really has.
  const nextPath = next?.split(/[?#]/)[0] ?? null;
  const wants = nextPath ? workspacesFor(nextPath) : null;
  const portal = business ? 'client'
    : nextPath?.startsWith('/appointment') || (wants?.length === 1 && wants[0] === 'PATIENT') ? 'patient'
      : wants?.length === 1 && wants[0] === 'CLINIC' ? 'client' : undefined;

  const sendCode = () => run(async () => {
    try {
      const r = await api('/auth/otp/request', { method: 'POST', json: { mobile, portal } });
      setDevCode(r.devCode ?? null);
      setResendIn(r.resendAfterSeconds ?? 30);
      setCode('');
      setCodeBad(false);
      setStep('code');
    } catch (e) {
      const retry = ((e as { body?: { retryAfter?: number } }).body?.retryAfter) ?? 0;
      if (errorCode(e) === 'RESEND_COOLDOWN' && step === 'code') { setResendIn(retry); return; }
      throw e;
    }
  });

  const afterSignIn = async (r: { workspace: string | null; workspaces: WorkspaceOption[] }) => {
    if (r.workspace && !(business && r.workspace !== 'CLINIC')) return land();
    await refresh();
    setWorkspaces(r.workspaces);
    setStep(business && !r.workspaces.some((w) => w.kind === 'CLINIC') ? 'create' : 'pick');
  };

  const verify = (value = code) => run(async () => {
    try {
      const r = await api('/auth/otp/verify', { method: 'POST', json: { mobile, code: value, portal } });
      if (r.mfaRequired) { await refresh(); setStep('mfa'); return; }
      await afterSignIn(r);
    } catch (e) {
      setCodeBad(true);
      setCode('');
      throw e;
    }
  });

  const verifyMfa = (value = code) => run(async () => {
    try {
      if (mfaMode === 'code') await api('/auth/mfa/verify', { method: 'POST', json: { code: value } });
      else await api('/auth/mfa/recover', { method: 'POST', json: { recoveryCode: recovery } });
    } catch (e) { setCode(''); setCodeBad(true); throw e; }
    const s = (await refresh()) as Session | null;
    if (s?.workspace || s?.clinicId) return land();
    setWorkspaces(s?.workspaces ?? []);
    setStep('pick');
  });

  const open = (w: WorkspaceOption) => run(async () => {
    await api('/auth/workspace', { method: 'POST', json: { ...(w.kind === 'CLINIC' ? { kind: w.kind, clinicId: w.clinicId } : { kind: w.kind }), remember } });
    await land();
  });

  const heading = step === 'denied' ? t('No access to that page') : step === 'mfa' ? t('Two-step check') : step === 'pick' ? t('Choose where to go') : step === 'create' ? t('Set up your organisation') : register ? t('Create your account') : t('Log in');

  return (
    <div className="relative min-h-screen">
      <DotField className="fixed inset-0 h-full w-full opacity-60" />
      <div className="relative mx-auto flex min-h-screen w-full max-w-md flex-col px-5 pt-6 pb-10">
        <div className="flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-3" aria-label={t('AI Clinic Assistant home')}>
            <Logo />
            <span className="font-heavy text-lg leading-none">AI Clinic Assistant</span>
          </Link>
          <LangSwitch tone="sky" />
        </div>
        <div className="rule-plus mt-5" />

        <main className="mt-10 flex-1">
          <div key={step} className="card animate-rise space-y-5 p-6 sm:p-7">
            <div>
              <p className="kicker flex items-center gap-1.5"><LockIcon className="h-3 w-3" />{t('Secure sign-in')}</p>
              <h1 className="mt-2 font-heavy text-4xl leading-none tracking-tight">{heading}</h1>
            </div>
            <ErrorNote error={error} />
            {expired && !session && (step === 'mobile' || step === 'code') && (
              <p role="status" className="border-[0.8px] border-ink/40 bg-surface-2 p-3 text-sm">{t('Your session has ended. Please log in again.')}</p>
            )}

            {step === 'denied' && denied && (
              <div className="space-y-3">
                <p role="alert" className="text-sm text-slate-700">{t('Your account cannot open the page you asked for. Go to your own workspace, or choose another one you have access to.')}</p>
                <button className="btn-primary w-full py-3 text-base" onClick={() => router.replace(denied.home)}>{t('Go to my workspace')}</button>
                {workspaces.length > 1 && <button className="btn w-full" onClick={() => setStep('pick')}>{t('Choose another workspace')}</button>}
              </div>
            )}

            {step === 'mobile' && (
              <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); sendCode(); }}>
                <div>
                  <label className="label" htmlFor="mobile">{t('Mobile number')}</label>
                  <div className="flex items-stretch">
                    <span className="flex items-center border border-r-0 border-ink/25 bg-surface-2 px-3 text-base font-semibold">+91</span>
                    <input id="mobile" className="input rounded-none py-3 text-base tracking-wider" inputMode="tel" autoComplete="tel-national" placeholder="98765 43210"
                      value={mobile} onChange={(e) => setMobile(e.target.value)} autoFocus aria-describedby="mobile-help" />
                  </div>
                  <p id="mobile-help" className="mt-1.5 text-[11px] text-muted">{t('We send a 6-digit code by SMS. We never call to ask for it.')}</p>
                </div>
                <button className="btn-primary w-full py-3 text-base" disabled={busy || mobile.replace(/\D/g, '').length < 10}>
                  {busy ? <Spinner /> : null}{busy ? t('Sending…') : t('Send OTP')}
                </button>
              </form>
            )}

            {step === 'code' && (
              <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (code.length === 6) verify(); }}>
                <div>
                  <p className="label">{t('Enter the 6-digit code sent to {mobile}', { mobile: `+91 ${mobile.replace(/\D/g, '').slice(-10)}` })}</p>
                  <CodeInput value={code} onChange={(v) => { setCode(v); setCodeBad(false); }} onComplete={(v) => verify(v)} disabled={busy} invalid={codeBad} label={t('Verification code')} />
                </div>
                {devCode && <p className="text-xs text-amber-700">{t('Dev mode: your code is')} <b>{devCode}</b></p>}
                <button className="btn-primary w-full py-3 text-base" disabled={busy || code.length !== 6}>{busy ? <Spinner /> : <LockIcon />}{busy ? t('Checking…') : t('Verify')}</button>
                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.1em]">
                  <button type="button" className="hover:underline" onClick={() => { setStep('mobile'); setCode(''); }}>{t('Change number')}</button>
                  <button type="button" className="hover:underline disabled:text-muted disabled:no-underline" disabled={busy || resendIn > 0} onClick={sendCode}>
                    {resendIn > 0 ? t('Resend in {s}s', { s: resendIn }) : t('Resend code')}
                  </button>
                </div>
              </form>
            )}

            {step === 'mfa' && (
              <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); verifyMfa(); }}>
                <p className="text-sm text-slate-600">{mfaMode === 'code' ? t('Open your authenticator app and enter the 6-digit code for AI Client Assistance.') : t('Enter one of the recovery codes you saved when you set up the app. Each works once.')}</p>
                {mfaMode === 'code'
                  ? <CodeInput value={code} onChange={(v) => { setCode(v); setCodeBad(false); }} onComplete={(v) => verifyMfa(v)} disabled={busy} invalid={codeBad} label={t('Authenticator code')} />
                  : <input className="input py-3 font-mono text-base" placeholder="xxxx-xxxx-xxxx-xxxx" value={recovery} onChange={(e) => setRecovery(e.target.value)} autoFocus aria-label={t('Recovery code')} />}
                <button className="btn-primary w-full py-3 text-base" disabled={busy || (mfaMode === 'code' ? code.length !== 6 : recovery.length < 8)}>{busy ? <Spinner /> : <LockIcon />}{t('Verify')}</button>
                <button type="button" className="w-full text-[11px] font-semibold uppercase tracking-[0.1em] hover:underline" onClick={() => { setMfaMode(mfaMode === 'code' ? 'recovery' : 'code'); setError(null); }}>
                  {mfaMode === 'code' ? t('Lost your phone? Use a recovery code') : t('Use the authenticator app instead')}
                </button>
              </form>
            )}

            {step === 'pick' && (
              <div className="space-y-3">
                <p className="flex items-center gap-1.5 text-[12px] text-emerald-800"><LockIcon className="h-3 w-3" />{t('Number verified')}</p>
                {workspaces.length === 0 && <p className="border-[0.8px] border-dashed border-ink/50 p-3 text-sm text-slate-600">{t('This number is not part of any clinic yet. Ask your clinic owner to add you, or set up your own clinic below.')}</p>}
                <div className="space-y-2">
                  {workspaces.map((w) => <WorkspaceCard key={w.kind === 'CLINIC' ? w.clinicId : w.kind} w={w} busy={busy} onOpen={() => open(w)} />)}
                </div>
                {workspaces.length > 1 && (
                  <label className="flex items-center gap-2 text-[13px]">
                    <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                    {t('Always open the one I choose when I log in')}
                  </label>
                )}
                <button className="btn w-full text-muted" onClick={() => setStep('create')}>{t('Set up a new clinic or business')}</button>
              </div>
            )}

            {step === 'create' && (
              <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(async () => {
                await api('/auth/clinics', { method: 'POST', json: form });
                await land();
              }); }}>
                <p className="text-sm text-slate-600">{t('Set up your clinic. You can add doctors, staff and timings next.')}</p>
                <div><label className="label" htmlFor="biz-type">{t('Type of business')}</label>
                  <BusinessTypeSelect id="biz-type" value={form.specialty} onChange={(specialty) => setForm({ ...form, specialty })} /></div>
                <div><label className="label" htmlFor="owner-name">{t('Your name')}</label><input id="owner-name" className="input" value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} /></div>
                <div><label className="label" htmlFor="clinic-name">{t('Clinic name')}</label><input id="clinic-name" className="input" value={form.clinicName} onChange={(e) => setForm({ ...form, clinicName: e.target.value })} /></div>
                <div><label className="label" htmlFor="city">{t('City')}</label><input id="city" className="input" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></div>
                <button className="btn-primary w-full" disabled={busy}>{t('Create clinic')}</button>
                {workspaces.length > 0 && <button type="button" className="btn w-full text-muted" onClick={() => setStep('pick')}>{t('Back')}</button>}
              </form>
            )}

            {(step === 'mobile' || step === 'code') && (
              <div className="space-y-2 border-t-[0.8px] border-ink/30 pt-4 text-sm">
                <p>
                  {register
                    ? <>{t('Already have an account?')} <Link className="font-semibold underline" href={`/login${next ? `?next=${encodeURIComponent(next)}` : ''}`}>{t('Log in')}</Link></>
                    : <>{t('New here?')} <Link className="font-semibold underline" href={`/login?register=1${next ? `&next=${encodeURIComponent(next)}` : ''}`}>{t('Register')}</Link></>}
                </p>
                <button type="button" className="text-left underline-offset-2 hover:underline" aria-expanded={help} onClick={() => setHelp(!help)}>{t('Forgot password or can’t sign in?')}</button>
                {help && (
                  <div className="space-y-1.5 border-[0.8px] border-ink/40 bg-surface p-3 text-[13px] text-slate-700">
                    <p>{t('There is no password to forget: each sign-in uses a new code sent to your mobile.')}</p>
                    <p>{t('No code arriving? Wait for the timer and tap Resend code, and check the number.')}</p>
                    <p>{t('Lost your authenticator app? Use one of your recovery codes at the next step.')}</p>
                    <p>{t('Changed your mobile number? Ask your provider to update it, or')} <Link className="underline" href="/contact">{t('contact us')}</Link>.</p>
                  </div>
                )}
              </div>
            )}
          </div>
          {register && step === 'mobile' && <p className="mt-3 text-[12px] text-muted">{business ? t('After verifying your number you set up your organisation.') : t('Verifying your number creates your account. No password needed.')}</p>}
        </main>

        <footer className="mt-8 flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
          <Link href="/terms" className="hover:underline">{t('Terms')}</Link>
          <Link href="/privacy" className="hover:underline">{t('Privacy')}</Link>
          <Link href="/" className="hover:underline">{t('Back to home')}</Link>
        </footer>
      </div>
    </div>
  );
}

function WorkspaceCard({ w, busy, onOpen }: { w: WorkspaceOption; busy: boolean; onOpen: () => void }) {
  const t = useT();
  const disabled = busy || (w.kind === 'CLINIC' && w.suspended) || (w.kind === 'ADMIN' && !w.mfaEnrolled);
  const title = w.kind === 'CLINIC' ? w.name : w.kind === 'PATIENT' ? t('My dashboard') : t('Platform admin');
  const sub = w.kind === 'CLINIC'
    ? (w.suspended ? t('Paused') : [t(ROLE_LABEL[w.role]), w.isDoctor && w.role !== 'DOCTOR' ? t(ROLE_LABEL.DOCTOR) : null].filter(Boolean).join(' · '))
    : w.kind === 'PATIENT' ? t('Appointments, providers and WhatsApp')
    : w.mfaEnrolled ? t('{role} · authenticator required', { role: w.role }) : t('Authenticator not set up. Ask the platform owner.');
  return (
    <button onClick={onOpen} disabled={disabled}
      className="group flex w-full items-center gap-3 border-[0.8px] border-ink/60 bg-surface p-3 text-left transition hover:-translate-y-0.5 hover:border-ink hover:shadow-[4px_4px_0_0_#0a0a0a] disabled:pointer-events-none disabled:opacity-50">
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{title}</span>
        <span className="block truncate text-[11px] uppercase tracking-[0.08em] text-muted">{sub}</span>
      </span>
      <span aria-hidden className="text-lg transition group-hover:translate-x-0.5">→</span>
    </button>
  );
}

function Spinner() {
  return <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />;
}

export default function LoginPage() {
  return <Suspense><Login /></Suspense>;
}
