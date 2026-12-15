'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, errorCode } from '@/lib/api';
import { homeFor, type Session, useSession, type WorkspaceOption } from '@/lib/session';
import { ErrorNote, ROLE_LABEL } from '@/components/Shell';
import { LangSwitch, tk, useLang, useT } from '@/lib/i18n';
import { Logo } from '@/components/InkHelix';
import { DotField, ShaderGradient, Spotlight } from '@/components/Paper';
import { BusinessTypeSelect } from '@/components/BusinessTypeSelect';
import { CodeInput } from '@/components/CodeInput';
import { LockIcon } from '@/components/StepUp';

type Step = 'portal' | 'mobile' | 'code' | 'mfa' | 'pick' | 'create';
type Portal = 'client' | 'doctor' | 'patient' | 'admin';

/**
 * The four doors. Picking one only tells the server which workspace to open if the account
 * has it; it grants nothing. After the code is checked, the server lists what the account may open.
 */
const PORTALS: { id: Portal; no: string; title: string; text: string; icon: React.ReactNode }[] = [
  { id: 'client', no: '01', title: tk('Clinic / Client'), text: tk('Owners and staff: software, finance and health'), icon: <BuildingIcon /> },
  { id: 'doctor', no: '02', title: tk('Doctor'), text: tk('Your queue, patients you treat and prescriptions'), icon: <StethIcon /> },
  { id: 'patient', no: '03', title: tk('Patient'), text: tk('Your appointments, prescriptions and bills'), icon: <PersonIcon /> },
  { id: 'admin', no: '04', title: tk('Platform admin'), text: tk('Platform team only, with an authenticator app'), icon: <ShieldIcon /> },
];

const STEPS: { id: Step[]; label: string }[] = [
  { id: ['portal'], label: tk('Portal') },
  { id: ['mobile'], label: tk('Mobile') },
  { id: ['code', 'mfa'], label: tk('Verify') },
  { id: ['pick', 'create'], label: tk('Workspace') },
];

function Login() {
  const router = useRouter();
  const params = useSearchParams();
  const { refresh, session } = useSession();
  const t = useT();
  const [step, setStep] = useState<Step>('portal');
  const [portal, setPortal] = useState<Portal | null>(null);
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [codeBad, setCodeBad] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const [workspaces, setWorkspaces] = useState<WorkspaceOption[]>([]);
  const [mfaMode, setMfaMode] = useState<'code' | 'recovery'>('code');
  const [recovery, setRecovery] = useState('');
  const [form, setForm] = useState({ clinicName: '', ownerName: '', city: 'Vadodara', specialty: 'general' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // While setting up, the wording follows the chosen kind of business (client instead of patient, and so on).
  const { setKind } = useLang();
  useEffect(() => { setKind(step === 'create' ? form.specialty : null); }, [step, form.specialty, setKind]);

  // Coming back signed in: finish MFA, or pick another workspace.
  useEffect(() => {
    if (!session) return;
    if (session.mfa.required) { setStep('mfa'); return; }
    if (params.get('switch') || !(session.clinicId || session.workspace)) {
      setWorkspaces(session.workspaces);
      setStep('pick');
    } else router.replace(homeFor(session));
  }, [params, session, router]);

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
    if (s) router.replace(homeFor(s));
  }, [refresh, router]);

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

  const afterSignIn = async (r: { workspace: string | null; workspaces: WorkspaceOption[] }) => {
    if (r.workspace) return land();
    await refresh();
    setWorkspaces(r.workspaces);
    setStep('pick');
  };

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
    await api('/auth/workspace', { method: 'POST', json: w.kind === 'CLINIC' ? { kind: w.kind, clinicId: w.clinicId } : { kind: w.kind } });
    await land();
  });

  const stepIndex = STEPS.findIndex((s) => s.id.includes(step));
  const chosen = PORTALS.find((p) => p.id === portal);

  return (
    <div className="relative min-h-screen overflow-hidden">
      <DotField className="fixed inset-0 h-full w-full" />
      <div className="relative mx-auto flex min-h-screen w-full max-w-6xl flex-col px-5 pt-5 pb-10 sm:px-8">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Logo />
            <span className="hidden text-[11px] font-semibold uppercase tracking-[0.16em] sm:inline">{t('Bookings, prescriptions and WhatsApp in one place')}</span>
          </div>
          <LangSwitch tone="sky" />
        </div>
        <div className="rule-plus mt-5" />
        <h1 className="mt-6 flex flex-wrap gap-x-[0.22em] font-heavy text-[12.5vw] leading-[0.84] sm:text-[9vw] lg:text-[7rem]">
          {BRAND.split(' ').map((w, i) => (
            <span key={i} className="halftone inline-block animate-blur-in" data-text={w} style={{ animationDelay: `${i * 0.15}s` }}>{w}</span>
          ))}
        </h1>
        <div className="mt-8 h-px bg-ink" />

        {/* Progress: where the person is in signing in. */}
        <ol className="mt-5 grid grid-cols-4 border-[0.8px] border-ink text-[10px] font-bold uppercase tracking-[0.14em] sm:text-[11px]" aria-label={t('Sign-in steps')}>
          {STEPS.map((s, i) => (
            <li key={s.label} aria-current={i === stepIndex ? 'step' : undefined}
              className={`flex items-center gap-2 px-2 py-2.5 transition-colors sm:px-4 ${i > 0 ? 'border-l-[0.8px] border-ink' : ''} ${i === stepIndex ? 'bg-ink text-void' : i < stepIndex ? 'bg-pop text-ink' : 'text-ink/60'}`}>
              <span className="font-mono">{String(i + 1).padStart(2, '0')}</span>
              <span className="truncate">{t(s.label)}</span>
              {i < stepIndex && <span aria-hidden className="ml-auto hidden sm:inline">✓</span>}
            </li>
          ))}
        </ol>

        <div className="mt-8 grid flex-1 gap-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1fr)] lg:items-start">
          <div className="hidden lg:block">
            <Spotlight label={t('How patients book on WhatsApp')} no="No. 001">
              <ShaderGradient className="h-[22rem]" />
              <WhatsAppDemo />
            </Spotlight>
            <p className="mt-3 max-w-md text-sm text-steel">{t('The AI receptionist answers patients on your WhatsApp number, books them in and sends their token, reminders and prescriptions.')}</p>
            <div className="mt-6 max-w-md space-y-2 border-t-[0.8px] border-ink pt-4 text-[12px]">
              <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em]"><LockIcon className="h-3 w-3" />{t('Secure sign-in')}</p>
              <SecureLine>{t('Codes are checked on our server and expire in 5 minutes')}</SecureLine>
              <SecureLine>{t('You only see the workspaces your account is allowed to open')}</SecureLine>
              <SecureLine>{t('Your session is stored so page scripts cannot read it')}</SecureLine>
            </div>
          </div>

          <div className="w-full lg:justify-self-end lg:max-w-md">
            <div key={step} className="card animate-rise space-y-5 p-5 sm:p-7">
              <ErrorNote error={error} />

              {step === 'portal' && (
                <div className="space-y-3">
                  <div>
                    <p className="kicker">{t('Sign in')}</p>
                    <h2 className="mt-2 font-display text-3xl leading-none sm:text-4xl">{t('Who are you signing in as?')}</h2>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t('Portal')}>
                    {PORTALS.map((p) => (
                      <button key={p.id} type="button" role="radio" aria-checked={portal === p.id}
                        onClick={() => { setPortal(p.id); setStep('mobile'); }}
                        className={`group relative flex flex-col gap-3 border-[0.8px] p-3.5 text-left transition duration-200 hover:-translate-y-0.5 hover:shadow-[4px_4px_0_0_#0a0a0a] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink ${portal === p.id ? 'border-ink bg-pop' : 'border-ink/60 bg-surface hover:border-ink'}`}>
                        <span className="flex items-center justify-between">
                          <span className="flex h-9 w-9 items-center justify-center border-[0.8px] border-ink bg-void transition group-hover:bg-ink group-hover:text-void">{p.icon}</span>
                          <span className="font-mono text-[10px] text-ink/60">[{p.no}]</span>
                        </span>
                        <span>
                          <span className="block font-heavy text-lg leading-none">{t(p.title)}</span>
                          <span className="mt-1 block text-[12px] leading-snug text-slate-600">{t(p.text)}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                  <p className="flex items-start gap-2 text-[11px] text-muted"><LockIcon className="mt-0.5 h-3 w-3 shrink-0" />{t('Choosing a portal does not give access. We check what your account is allowed after you verify your number.')}</p>
                </div>
              )}

              {step === 'mobile' && (
                <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); sendCode(); }}>
                  <PortalChip portal={chosen} onChange={() => setStep('portal')} />
                  <div>
                    <label className="label" htmlFor="mobile">{t('Mobile number')}</label>
                    <div className="flex items-stretch focus-within:shadow-[3px_3px_0_0_#f6c343]">
                      <span className="flex items-center border border-r-0 border-ink/25 bg-surface-2 px-3 text-base font-semibold">+91</span>
                      <input id="mobile" className="input rounded-none py-3 text-base tracking-wider focus:shadow-none" inputMode="tel" autoComplete="tel-national" placeholder="98765 43210"
                        value={mobile} onChange={(e) => setMobile(e.target.value)} autoFocus aria-describedby="mobile-help" />
                    </div>
                    <p id="mobile-help" className="mt-1.5 text-[11px] text-muted">{t('We send a 6-digit code by SMS. We never call to ask for it.')}</p>
                  </div>
                  <button className="btn-primary w-full py-3 text-base" disabled={busy || mobile.replace(/\D/g, '').length < 10}>
                    {busy ? <Spinner /> : null}{busy ? t('Sending…') : t('Send OTP')}
                  </button>
                  {portal === 'admin' && <Link href="/login/admin" className="block text-center text-xs underline">{t('Sign in with the admin passcode instead')}</Link>}
                </form>
              )}

              {step === 'code' && (
                <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (code.length === 6) verify(); }}>
                  <PortalChip portal={chosen} onChange={() => setStep('portal')} />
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
                  <div>
                    <p className="kicker">{t('Two-step check')}</p>
                    <h2 className="mt-2 font-display text-3xl leading-none">{t('Authenticator code')}</h2>
                    <p className="mt-2 text-sm text-slate-600">{mfaMode === 'code' ? t('Open your authenticator app and enter the 6-digit code for AI Client Assistance.') : t('Enter one of the recovery codes you saved when you set up the app. Each works once.')}</p>
                  </div>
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
                  <div>
                    <p className="kicker flex items-center"><span className="flex items-center gap-1.5 text-emerald-700"><LockIcon className="h-3 w-3" />{t('Number verified')}</span></p>
                    <h2 className="mt-2 font-display text-3xl leading-none">{t('Choose a workspace')}</h2>
                    <p className="mt-2 text-[12px] text-slate-600">{t('Only the workspaces your account is allowed to open are shown.')}</p>
                  </div>
                  {workspaces.length === 0 && (
                    <p className="border-[0.8px] border-dashed border-ink/50 p-3 text-sm text-slate-600">
                      {portal === 'patient' ? t('No clinic has records for this number yet. Ask your clinic to register this mobile number.') : t('This number is not part of any clinic yet. Ask your clinic owner to add you, or set up your own clinic below.')}
                    </p>
                  )}
                  <div className="space-y-2">
                    {workspaces.map((w) => <WorkspaceCard key={w.kind === 'CLINIC' ? w.clinicId : w.kind} w={w} highlight={matches(w, portal)} busy={busy} onOpen={() => open(w)} />)}
                  </div>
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
                  <button type="button" className="btn w-full text-muted" onClick={() => setStep('pick')}>{t('Back')}</button>
                </form>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Does this workspace match the portal tapped on the first screen (only to highlight it)? */
function matches(w: WorkspaceOption, portal: Portal | null) {
  if (!portal) return false;
  if (portal === 'patient') return w.kind === 'PATIENT';
  if (portal === 'admin') return w.kind === 'ADMIN';
  if (portal === 'doctor') return w.kind === 'CLINIC' && (w.isDoctor || w.role === 'DOCTOR');
  return w.kind === 'CLINIC';
}

function WorkspaceCard({ w, highlight, busy, onOpen }: { w: WorkspaceOption; highlight: boolean; busy: boolean; onOpen: () => void }) {
  const t = useT();
  const disabled = busy || (w.kind === 'CLINIC' && w.suspended) || (w.kind === 'ADMIN' && !w.mfaEnrolled);
  const title = w.kind === 'CLINIC' ? w.name : w.kind === 'PATIENT' ? t('My appointments and prescriptions') : t('Platform admin');
  const sub = w.kind === 'CLINIC'
    ? (w.suspended ? t('Paused') : [t(ROLE_LABEL[w.role]), w.isDoctor && w.role !== 'DOCTOR' ? t(ROLE_LABEL.DOCTOR) : null].filter(Boolean).join(' · '))
    : w.kind === 'PATIENT' ? t('Patient portal · {n} clinics', { n: w.clinics })
    : w.mfaEnrolled ? t('{role} · authenticator required', { role: w.role }) : t('Authenticator not set up. Ask the platform owner.');
  return (
    <button onClick={onOpen} disabled={disabled}
      className={`group flex w-full items-center gap-3 border-[0.8px] p-3 text-left transition hover:-translate-y-0.5 hover:shadow-[4px_4px_0_0_#0a0a0a] disabled:pointer-events-none disabled:opacity-50 ${highlight ? 'border-ink bg-pop/60' : 'border-ink/60 bg-surface'}`}>
      <span className="flex h-9 w-9 shrink-0 items-center justify-center border-[0.8px] border-ink bg-void">
        {w.kind === 'CLINIC' ? (w.isDoctor || w.role === 'DOCTOR' ? <StethIcon /> : <BuildingIcon />) : w.kind === 'PATIENT' ? <PersonIcon /> : <ShieldIcon />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{title}</span>
        <span className="block truncate text-[11px] uppercase tracking-[0.08em] text-muted">{sub}</span>
      </span>
      <span aria-hidden className="text-lg transition group-hover:translate-x-0.5">→</span>
    </button>
  );
}

function PortalChip({ portal, onChange }: { portal?: (typeof PORTALS)[number]; onChange: () => void }) {
  const t = useT();
  if (!portal) return null;
  return (
    <div className="flex items-center justify-between gap-2 border-[0.8px] border-ink/60 bg-void px-3 py-2">
      <span className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em]">
        <span className="flex h-6 w-6 items-center justify-center border-[0.8px] border-ink [&_svg]:h-3.5 [&_svg]:w-3.5">{portal.icon}</span>
        {t(portal.title)}
      </span>
      <button type="button" onClick={onChange} className="text-[11px] font-semibold uppercase tracking-[0.1em] underline-offset-2 hover:underline">{t('Change')}</button>
    </div>
  );
}

/** The product name. A brand, so it is the same in every language. */
const BRAND = 'AI Client Assistance';

/** A sample chat (sent exactly as patients write) that plays out on a loop, to show what the WhatsApp bot does. */
const DEMO: { me: boolean; text: string }[] = [
  { me: false, text: 'Kal doctor se milna hai' },
  { me: true, text: 'Sure! Dr. Shah has these times tomorrow: 10:30, 11:00, 5:15 pm' },
  { me: false, text: '11:00' },
  { me: true, text: 'Booked ✓ Tomorrow 11:00 with Dr. Shah. Your token is 07. We will remind you 2 hours before.' },
];

function WhatsAppDemo() {
  const [shown, setShown] = useState(DEMO.length);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    setShown(0);
    let n = 0;
    const timer = setInterval(() => { n = (n + 1) % (DEMO.length + 3); setShown(Math.min(n, DEMO.length)); }, 1600);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="absolute inset-0 flex flex-col justify-end gap-2 p-4" aria-hidden>
      {DEMO.slice(0, shown).map((m, i) => (
        <div key={i} className={`max-w-[78%] animate-rise border-[0.8px] border-ink px-3 py-2 text-[13px] leading-snug shadow-[2px_2px_0_0_#0a0a0a] ${m.me ? 'self-end bg-pop' : 'self-start bg-void'}`}>
          {m.text}
        </div>
      ))}
      {shown < DEMO.length && shown % 2 === 1 && (
        <div className="flex gap-1 self-end border-[0.8px] border-ink bg-pop px-3 py-2.5">
          {[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-pulse rounded-full bg-ink" style={{ animationDelay: `${i * 0.2}s` }} />)}
        </div>
      )}
    </div>
  );
}

function SecureLine({ children }: { children: React.ReactNode }) {
  return <p className="flex items-start gap-2"><span aria-hidden className="mt-1.5 h-1.5 w-1.5 shrink-0 bg-ink" />{children}</p>;
}

function Spinner() {
  return <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />;
}

function Svg({ children }: { children: React.ReactNode }) {
  return <svg aria-hidden viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
}
function BuildingIcon() { return <Svg><path d="M4 20V6l8-3 8 3v14M4 20h16M9 20v-4h6v4M8 9h.01M12 9h.01M16 9h.01M8 13h.01M12 13h.01M16 13h.01" /></Svg>; }
function StethIcon() { return <Svg><path d="M6 3v5a4 4 0 0 0 8 0V3M10 12v3a5 5 0 0 0 10 0v-2" /><circle cx="20" cy="11" r="2" /></Svg>; }
function PersonIcon() { return <Svg><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></Svg>; }
function ShieldIcon() { return <Svg><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /><path d="M9 12l2 2 4-4" /></Svg>; }

export default function LoginPage() {
  return <Suspense><Login /></Suspense>;
}
