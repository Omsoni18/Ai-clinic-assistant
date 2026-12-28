'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, errorCode } from '@/lib/api';
import { announceSignIn, homeFor, type Portal, type Session, useSession, type WorkspaceOption } from '@/lib/session';
import { pageAllows, safeNext, workspacesFor } from '@/lib/routes';
import { ErrorNote, ROLE_LABEL } from '@/components/Shell';
import { LangSwitch, useLang, useT } from '@/lib/i18n';
import { tk } from '@/lib/i18n/keys';
import { Logo } from '@/components/InkHelix';
import { DotField } from '@/components/Paper';
import { BusinessTypeSelect } from '@/components/BusinessTypeSelect';
import { CodeInput } from '@/components/CodeInput';
import { LockIcon } from '@/components/StepUp';

type Step = 'portal' | 'mobile' | 'code' | 'mfa' | 'access' | 'choose' | 'portal-denied' | 'savecode' | 'create' | 'denied'
  | 'unregistered' | 'already' | 'how' | 'joined';
type OrgPortal = 'client' | 'hospital' | 'clinic';
const isOrg = (p: Portal | null): p is OrgPortal => p === 'client' || p === 'hospital' || p === 'clinic';
type ClinicOption = Extract<WorkspaceOption, { kind: 'CLINIC' }>;

/** The five portals. Each has its own sign-in; client, hospital and clinic also ask for their own access code. */
const PORTALS: { key: Portal; no: string; title: string; text: string; code?: string; prefix?: string }[] = [
  { key: 'patient', no: '01', title: tk('Patient or customer'), text: tk('Book and manage your appointments, records and messages.') },
  { key: 'client', no: '02', title: tk('Client'), text: tk('Companies, finance and other businesses: services, appointments, finance and subscriptions.'), code: tk('Needs your client access code'), prefix: 'CLT' },
  { key: 'hospital', no: '03', title: tk('Hospital'), text: tk('Hospital staff.'), code: tk('Needs your hospital access code'), prefix: 'HSP' },
  { key: 'clinic', no: '04', title: tk('Clinic'), text: tk('Clinic staff.'), code: tk('Needs your clinic access code'), prefix: 'CLN' },
  { key: 'admin', no: '05', title: tk('Administrator'), text: tk('Platform administrators only.'), code: tk('Passcode, administrator access code and authenticator') },
];
/** What each choice says on the Register page. Administrators are never registered here. */
const REGISTER_TEXT: Partial<Record<Portal, string>> = {
  patient: tk('Anyone can register, with a phone number or an email. No organisation has to approve you.'),
  client: tk('Register a company, finance office or other business and get its client access code.'),
  hospital: tk('Register your hospital and get its hospital access code.'),
  clinic: tk('Register your clinic and get its clinic access code.'),
};
const isPortal = (p: string | null): p is Portal => !!p && PORTALS.some((x) => x.key === p);
const DENIED = tk('You do not have permission to access this portal. Please select an authorized account or contact your organization administrator.');

/**
 * The Log in and Register pages. Both check the mobile number with a one-time code first. A
 * patient or customer may use an email address instead of a number, whichever they prefer.
 *
 * Register is for the first time: it makes the account, and a client, hospital or clinic is then
 * set up (or joined with an invitation) and gets its access code. Log in only opens accounts that
 * exist: the server refuses a number that never registered, and this page offers to register it.
 *
 * The portal chosen here is only a request. After the mobile number is verified (and the
 * authenticator, when the account has one), the server opens that portal only if this account
 * really has it: hospital and clinic also need the organisation's access code. When it may not,
 * the person is told so and chooses again; they are never moved into another portal instead.
 * Nothing stored in the browser (a last portal, a role) decides anything here.
 */
function Flow({ page }: { page: 'login' | 'register' }) {
  const router = useRouter();
  const params = useSearchParams();
  const { refresh, session, signOut } = useSession();
  const t = useT();
  const codeLabel = (p: Portal | null) => (p === 'hospital' ? t('Hospital access code') : p === 'client' ? t('Client access code') : t('Clinic access code'));
  // Starts as the page opened; changes in place when a number turns out to be new, or already registered.
  const [register, setRegister] = useState(page === 'register');
  const business = params.get('as') === 'business';
  const next = safeNext(params.get('next'));
  const expired = params.get('expired') === '1';
  const asked = params.get('portal');
  // A page that asked for sign-in may suggest the patient portal; nothing else is preselected.
  const nextPath = next?.split(/[?#]/)[0] ?? null;
  const wants = nextPath ? workspacesFor(nextPath) : null;
  const suggested: Portal | null = isPortal(asked) && !(page === 'register' && asked === 'admin') ? asked
    : nextPath?.startsWith('/appointment') || (wants?.length === 1 && wants[0] === 'PATIENT') ? 'patient' : null;

  const [portal, setPortal] = useState<Portal | null>(suggested);
  const [step, setStep] = useState<Step>(suggested ? 'mobile' : 'portal');
  /** The code that proved a new number at Log in: it still works once, to register that number. */
  const [provedCode, setProvedCode] = useState<string | null>(null);
  const [denied, setDenied] = useState<{ home: string } | null>(null);
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [codeBad, setCodeBad] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);
  // While sign-in codes go by email: a brand-new number gives its email, and the code step says where it went.
  const [email, setEmail] = useState('');
  const [needEmail, setNeedEmail] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  // What this server offers: Google sign-in, and how codes are sent ('none' until SMS or email is set up).
  const [options, setOptions] = useState<{ google: boolean; codes: 'sms' | 'email' | 'dev' | 'none'; email?: boolean } | null>(null);
  // Phone or email, for a patient or customer. Until they choose: email where codes for a new number would need an email anyway.
  const [method, setMethod] = useState<'phone' | 'email' | null>(null);
  const canUseEmail = portal === 'patient' && !!options?.email;
  const byEmail = canUseEmail && (method ?? (register && options?.codes === 'email' ? 'email' : 'phone')) === 'email';
  const contact = () => (byEmail ? { email: email.trim() } : { mobile });
  useEffect(() => { api('/auth/options').then(setOptions).catch(() => setOptions(null)); }, []);
  const afterGoogle = params.get('after') === 'google';
  const [resendIn, setResendIn] = useState(0);
  const [accessCode, setAccessCode] = useState('');
  const [choices, setChoices] = useState<ClinicOption[]>([]);
  const [newCode, setNewCode] = useState<{ code: string; type: string } | null>(null);
  const [mfaMode, setMfaMode] = useState<'code' | 'recovery'>('code');
  const [recovery, setRecovery] = useState('');
  const [help, setHelp] = useState(false);
  const [form, setForm] = useState({ clinicName: '', ownerName: '', city: 'Vadodara', specialty: 'general' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { setKind } = useLang();
  useEffect(() => { setKind(step === 'create' ? form.specialty : null); }, [step, form.specialty, setKind]);

  // Administrator has its own sign-in page (passcode, administrator code, authenticator).
  useEffect(() => { if (portal === 'admin') router.push('/login/admin'); }, [portal, router]);

  /** After a workspace opens: the page that asked, if this workspace may open it, else its own home. */
  const go = useCallback((s: Session) => {
    if (next && !pageAllows(next.split(/[?#]/)[0], s.workspace)) {
      setDenied({ home: homeFor(s) });
      setStep('denied');
      return;
    }
    router.replace(next ?? homeFor(s));
  }, [next, router]);

  // Coming back signed in: finish the authenticator, or choose a portal when none is open.
  // Back from Google, signed in: continue exactly as after an SMS code (authenticator, portal, access code).
  useEffect(() => {
    if (!afterGoogle || !session || session.mfa.required || session.workspace) return;
    if (portal) run(() => (register ? afterRegister(portal, params.get('new') === '1') : openChosen(portal)));
  }, [afterGoogle, session]);

  useEffect(() => {
    if (!session) return;
    if (session.mfa.required) { setStep('mfa'); return; }
    if (register) {
      // Already signed in and registering something more (a clinic of their own, say): no new code needed.
      if (step === 'mobile' && portal && !afterGoogle) run(() => afterRegister(portal, false));
      return;
    }
    if (params.get('switch') || params.get('denied') || !session.workspace) {
      setStep((s) => (s === 'mobile' || s === 'code' ? 'portal' : s));
    } else if (step === 'mobile' || step === 'portal') go(session);
  }, [session]);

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

  /**
   * Asks the server to open the chosen portal for this signed-in person. Patient opens straight
   * away when the account has it; client, hospital and clinic go on to their own access code.
   */
  const openChosen = async (p: Portal, extra: { clinicId?: string; accessCode?: string } = {}) => {
    if (p === 'admin') { router.push('/login/admin'); return; }
    if ((p === 'client' || p === 'hospital' || p === 'clinic') && !extra.accessCode) { setAccessCode(''); setStep('access'); return; }
    try {
      const r = await api<{ workspace: string | null; choices?: ClinicOption[]; redeemed?: boolean; accessCode?: { code: string; type: string } | null }>(
        '/auth/portal', { method: 'POST', json: { portal: p, ...extra } });
      if (!r.workspace && r.choices?.length) { setChoices(r.choices); setStep('choose'); return; }
      await refresh();
      if (r.accessCode) { setNewCode(r.accessCode); setStep('savecode'); return; }
      if (r.redeemed) { setStep('joined'); return; }
      await land();
    } catch (e) {
      if (errorCode(e) === 'PORTAL_DENIED') { await refresh(); setStep('portal-denied'); return; }
      throw e;
    }
  };

  /** Number verified on Register: open the patient portal, or go on to setting up the organisation. */
  const afterRegister = async (p: Portal, isNew: boolean) => {
    const s = await refresh();
    if (!s) return;
    if (p === 'patient') {
      if (!isNew) { setStep('already'); return; }
      return openChosen(p);
    }
    setStep(s.workspaces.some((w) => w.kind === 'CLINIC' && w.portal === p) ? 'already' : 'how');
  };

  /** Changes between Log in and Register without losing the number already proved. */
  const switchTo = (to: 'login' | 'register') => {
    setRegister(to === 'register');
    setError(null);
    const q = new URLSearchParams({ ...(portal ? { portal } : {}), ...(next ? { next } : {}) }).toString();
    window.history.replaceState(null, '', `/${to}${q ? `?${q}` : ''}`);
  };

  const registerNow = () => {
    switchTo('register');
    // The code just typed still proves this number, so nobody waits for a second one.
    if (provedCode) { verify(provedCode, true); return; }
    setNeedEmail(options?.codes === 'email');
    setStep('mobile');
  };

  const setUp = () => {
    setForm((f) => ({ ...f, specialty: portal === 'client' ? 'software' : portal === 'hospital' ? 'multispeciality' : 'general' }));
    setStep('create');
  };

  const choosePortal = (p: Portal) => {
    setError(null);
    setPortal(p);
    if (p === 'admin') return; // the effect above opens the administrator page
    // Already signed in (switching portal): no new OTP, straight to that portal's own check.
    if (session && !session.mfa.required) { run(() => (register ? afterRegister(p, false) : openChosen(p))); return; }
    setStep('mobile');
  };

  /** "Continue with Google": the server keeps the one-time secrets in a cookie and returns Google's address. */
  const googleSignIn = () => run(async () => {
    const r = await api<{ url: string }>('/auth/google/start', { method: 'POST', json: { portal: portal ?? undefined, register } });
    window.location.assign(r.url);
  });

  const sendCode = () => run(async () => {
    // Fixed from here on: options that load late must not change which contact the code is checked against.
    if (portal === 'patient') setMethod(byEmail ? 'email' : 'phone');
    try {
      const r = await api('/auth/otp/request', { method: 'POST', json: { register, portal: portal ?? undefined, ...(needEmail && email.trim() ? { email: email.trim() } : {}), ...contact() } });
      setDevCode(r.devCode ?? null);
      setSentTo(r.sentTo ?? null);
      setResendIn(r.resendAfterSeconds ?? 30);
      setCode('');
      setCodeBad(false);
      setStep('code');
    } catch (e) {
      const retry = ((e as { body?: { retryAfter?: number } }).body?.retryAfter) ?? 0;
      if (errorCode(e) === 'RESEND_COOLDOWN' && step === 'code') { setResendIn(retry); return; }
      if (errorCode(e) === 'NOT_REGISTERED') { setProvedCode(null); setStep('unregistered'); return; }
      // A new number while codes go by email: ask for the email and send again.
      if (errorCode(e) === 'EMAIL_REQUIRED' && !needEmail) { setNeedEmail(true); return; }
      throw e;
    }
  });

  /** Number (and authenticator) verified: on to the chosen portal, or to setting up a business. */
  const afterVerified = async (r?: { registered?: boolean; workspace: string | null; workspaces: WorkspaceOption[]; portalDenied?: { message: string } | null; choices?: ClinicOption[] }) => {
    if (register && portal) return afterRegister(portal, !!r?.registered);
    if (r?.workspace) return land();
    await refresh();
    if (r?.portalDenied) { setStep('portal-denied'); return; }
    if (r?.choices?.length) { setChoices(r.choices); setStep('choose'); return; }
    if (portal) return openChosen(portal);
    setStep('portal');
  };

  const verify = (value = code, registering = register) => run(async () => {
    try {
      const r = await api('/auth/otp/verify', { method: 'POST', json: { ...contact(), code: value, register: registering, portal: portal ?? undefined } });
      setProvedCode(null);
      if (r.mfaRequired) { await refresh(); setStep('mfa'); return; }
      if (registering && portal) return await afterRegister(portal, !!r.registered);
      await afterVerified(r);
    } catch (e) {
      if (errorCode(e) === 'NOT_REGISTERED') { setProvedCode(value); setCode(''); setStep('unregistered'); return; }
      // The kept code ran out while they decided: start again with a new one.
      if (step === 'unregistered') { setProvedCode(null); setStep('mobile'); }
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
    const s = await refresh();
    if (s?.workspace && !register) return land();
    await afterVerified();
  });

  const submitAccess = () => run(async () => {
    if (!portal) return;
    // The code says which portal it is for; a wrong choice here is the easiest mistake to make.
    const meant = PORTALS.find((p) => p.prefix === accessCode.trim().slice(0, 3).toUpperCase());
    if (meant && meant.key !== portal) throw new Error(t('This code is for {portal}. Go back and choose {portal}.', { portal: t(meant.title) }));
    await openChosen(portal, { accessCode: accessCode.trim() });
  });

  const heading = step === 'denied' ? t('No access to that page')
    : step === 'unregistered' ? t('Not registered yet')
    : step === 'already' ? t('Already registered')
    : step === 'how' ? t('Register your organisation')
    : step === 'joined' ? t('You have joined')
    : step === 'portal-denied' ? t('No access to this portal')
      : step === 'mfa' ? t('Two-step check')
        : step === 'access' ? (register ? t('Invitation code') : codeLabel(portal))
          : step === 'choose' ? t('Choose where to go')
            : step === 'savecode' ? t('Save your access code')
              : step === 'create' ? t('Set up your organisation')
                : step === 'portal' ? (register ? t('Who is registering?') : t('Log in as'))
                  : register ? t('Create your account') : t('Log in');
  const chosen = PORTALS.find((p) => p.key === portal);

  return (
    <div className="relative min-h-screen">
      <DotField className="fixed inset-0 h-full w-full opacity-60" />
      <div className="relative mx-auto flex min-h-screen w-full max-w-md flex-col px-5 pt-6 pb-10">
        <header className="flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-3" aria-label={t('AI Clinic Assistant home')}>
            <Logo />
            <span className="font-heavy text-lg leading-none">AI Clinic Assistant</span>
          </Link>
          <LangSwitch tone="sky" />
        </header>
        <div className="rule-plus mt-5" />

        <main className="mt-10 flex-1">
          <div key={step} className="card animate-rise space-y-5 p-6 sm:p-7">
            <div>
              <p className="kicker flex items-center gap-1.5"><LockIcon className="h-3 w-3" />{chosen && step !== 'portal' ? t(chosen.title) : (register ? t('Register: first time only') : t('Secure sign-in'))}</p>
              <h1 className="mt-2 font-heavy text-4xl leading-none tracking-tight">{heading}</h1>
            </div>
            <ErrorNote error={error} />
            {expired && !session && (step === 'mobile' || step === 'code' || step === 'portal') && (
              <p role="status" className="border-[0.8px] border-ink/40 bg-surface-2 p-3 text-sm">{t('Your session has ended. Please log in again.')}</p>
            )}

            {step === 'portal' && (
              <div className="space-y-2" role="group" aria-label={t('Portals')}>
                {session && <p className="flex items-center gap-1.5 text-[12px] text-emerald-800"><LockIcon className="h-3 w-3" />{t('Signed in as {mobile}. Choose the portal to open.', { mobile: session.user.mobile ? `+91 ••••••${session.user.mobile.slice(-4)}` : session.user.email ?? '' })}</p>}
                {(register ? PORTALS.filter((p) => p.key !== 'admin' && !(business && p.key === 'patient')) : PORTALS).map((p) => (
                  <button key={p.key} onClick={() => choosePortal(p.key)} disabled={busy} data-portal={p.key}
                    className="group flex w-full items-start gap-3 border-[0.8px] border-ink/60 bg-surface p-3 text-left transition hover:-translate-y-0.5 hover:border-ink hover:shadow-[4px_4px_0_0_#0a0a0a] disabled:opacity-50">
                    <span className="mt-0.5 font-mono text-[11px] text-muted">{p.no}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{t(p.title)}</span>
                      <span className="block text-[12px] text-slate-600">{t((register && REGISTER_TEXT[p.key]) || p.text)}</span>
                      {p.code && !register && <span className="mt-1 flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted"><LockIcon className="h-3 w-3" />{t(p.code)}</span>}
                    </span>
                    <span aria-hidden className="text-lg transition group-hover:translate-x-0.5">→</span>
                  </button>
                ))}
                {session && <button type="button" className="btn w-full text-muted" onClick={signOut}>{t('Sign out')}</button>}
              </div>
            )}

            {step === 'denied' && denied && (
              <div className="space-y-3">
                <p role="alert" className="text-sm text-slate-700">{t('Your account cannot open the page you asked for. Go to your own workspace, or choose another one you have access to.')}</p>
                <button className="btn-primary w-full py-3 text-base" onClick={() => router.replace(denied.home)}>{t('Go to my workspace')}</button>
                <button className="btn w-full" onClick={() => setStep('portal')}>{t('Choose another portal')}</button>
              </div>
            )}

            {step === 'portal-denied' && (
              <div className="space-y-3">
                <p role="alert" className="border-[0.8px] border-red-700 bg-red-50 p-3 text-sm font-medium text-red-800">{t(DENIED)}</p>
                <button className="btn-primary w-full py-3 text-base" onClick={() => { setError(null); setStep('portal'); }}>{t('Choose another portal')}</button>
                <button className="btn w-full text-muted" onClick={signOut}>{t('Sign out')}</button>
              </div>
            )}

            {step === 'unregistered' && (
              <div className="space-y-3">
                <p role="alert" className="text-sm text-slate-700">{t('You need to register once before you can log in. After that you only log in.')}</p>
                <button className="btn-primary w-full py-3 text-base" disabled={busy} onClick={registerNow}>{busy ? <Spinner /> : null}{t('Register now')}</button>
                <button className="btn w-full" onClick={() => { setProvedCode(null); setCode(''); setStep('mobile'); }}>{byEmail ? t('Use another email') : t('Use another number')}</button>
              </div>
            )}

            {step === 'already' && (
              <div className="space-y-3">
                <p role="status" className="text-sm text-slate-700">{isOrg(portal) ? t('This number already belongs to an organisation here. Log in with your access code.') : byEmail ? t('This email is already registered. Next time, use Log in.') : t('This number is already registered. Next time, use Log in.')}</p>
                <button className="btn-primary w-full py-3 text-base" disabled={busy} onClick={() => { switchTo('login'); if (portal) run(() => openChosen(portal)); }}>{isOrg(portal) ? t('Log in') : t('Continue to my account')}</button>
                {isOrg(portal) && <button className="btn w-full" onClick={() => { setError(null); setStep('how'); }}>{t('Register another organisation')}</button>}
              </div>
            )}

            {step === 'how' && (
              <div className="space-y-2">
                <p className="flex items-center gap-1.5 text-[12px] text-emerald-800"><LockIcon className="h-3 w-3" />{t('Number verified')}</p>
                {([
                  [portal === 'hospital' ? t('Register a new hospital') : portal === 'client' ? t('Register a new business') : t('Register a new clinic'), t('You become its owner and get its access code.'), setUp],
                  [t('I have an invitation code'), t('Join an organisation that is already here.'), () => { setAccessCode(''); setStep('access'); }],
                ] as [string, string, () => void][]).map(([title, text, go]) => (
                  <button key={title} type="button" onClick={() => { setError(null); go(); }}
                    className="group flex w-full items-start gap-3 border-[0.8px] border-ink/60 bg-surface p-3 text-left transition hover:-translate-y-0.5 hover:border-ink hover:shadow-[4px_4px_0_0_#0a0a0a]">
                    <span className="min-w-0 flex-1"><span className="block font-semibold">{title}</span><span className="block text-[12px] text-slate-600">{text}</span></span>
                    <span aria-hidden className="text-lg transition group-hover:translate-x-0.5">→</span>
                  </button>
                ))}
                <button type="button" className="btn w-full text-muted" onClick={() => setStep('portal')}>{t('Back')}</button>
              </div>
            )}

            {step === 'joined' && (
              <div className="space-y-3">
                <p role="status" className="text-sm text-slate-700">{t('Your invitation worked and is now used up. Next time you log in, enter the organisation’s own access code. Ask the owner or the platform team for it if you do not have it.')}</p>
                <button className="btn-primary w-full" disabled={busy} onClick={() => run(land)}>{t('Continue')}</button>
              </div>
            )}

            {step === 'mobile' && options?.google && (
              <div className="mb-4 space-y-3">
                <button type="button" className="btn-secondary w-full justify-center gap-2 py-3 text-base" onClick={googleSignIn} disabled={busy} data-testid="google-signin">
                  <GoogleIcon />{t('Continue with Google')}
                </button>
                {options.codes !== 'none' && <p className="text-center text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">{canUseEmail ? t('or use your phone number or email') : t('or use your mobile number')}</p>}
              </div>
            )}
            {step === 'mobile' && options?.codes === 'none' && !options.google && (
              <p role="alert" className="border-[0.8px] border-amber-700 bg-amber-50 p-3 text-sm text-amber-900">{t('Sign-in is not set up on this server yet. Please contact support.')}</p>
            )}
            {step === 'mobile' && options?.codes !== 'none' && (
              <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); sendCode(); }}>
                {canUseEmail && (
                  <div className="grid grid-cols-2 border-[0.8px] border-ink" role="radiogroup" aria-label={register ? t('Register with') : t('Log in with')}>
                    {([['phone', t('Phone number')], ['email', t('Email address')]] as const).map(([key, label]) => (
                      <button key={key} type="button" role="radio" aria-checked={byEmail === (key === 'email')} data-method={key} disabled={busy}
                        onClick={() => { setError(null); setNeedEmail(false); setMethod(key); }}
                        className={`px-3 py-2.5 text-sm font-semibold ${byEmail === (key === 'email') ? 'bg-ink text-void' : 'bg-surface hover:bg-surface-2'}`}>{label}</button>
                    ))}
                  </div>
                )}
                {!byEmail && <div>
                  <label className="label" htmlFor="mobile">{t('Mobile number')}</label>
                  <div className="flex items-stretch">
                    <span className="flex items-center border border-r-0 border-ink/25 bg-surface-2 px-3 text-base font-semibold">+91</span>
                    <input id="mobile" className="input rounded-none py-3 text-base tracking-wider" inputMode="tel" autoComplete="tel-national" placeholder={t('Phone number')}
                      value={mobile} onChange={(e) => setMobile(e.target.value)} readOnly={busy} autoFocus aria-describedby="mobile-help" />
                  </div>
                  <p id="mobile-help" className="mt-1.5 text-[11px] text-muted">{t('We send a 6-digit code by SMS or email. We never call to ask for it.')}</p>
                  {!register && isOrg(portal) && <p className="mt-1.5 text-[11px] text-muted">{t('After the sign-in code you enter your organisation access code.')}</p>}
                </div>}
                {(needEmail || byEmail) && (
                  <div>
                    <label className="label" htmlFor="email">{t('Email address')}</label>
                    <input id="email" type="email" className="input py-3 text-base" autoComplete="email" placeholder="you@example.com"
                      value={email} onChange={(e) => setEmail(e.target.value)} readOnly={busy} autoFocus aria-describedby="email-help" />
                    <p id="email-help" className="mt-1.5 text-[11px] text-muted">{byEmail ? t('We send a 6-digit code to this email. You do not need a phone number.') : t('This number is new here. We send your sign-in code to this email.')}</p>
                  </div>
                )}
                <button className="btn-primary w-full py-3 text-base" disabled={busy || (!byEmail && mobile.replace(/\D/g, '').length < 10) || ((needEmail || byEmail) && !/^\S+@\S+\.\S+$/.test(email.trim()))}>
                  {busy ? <Spinner /> : null}{busy ? t('Sending…') : t('Send OTP')}
                </button>
                <button type="button" className="w-full text-[11px] font-semibold uppercase tracking-[0.1em] hover:underline" onClick={() => setStep('portal')}>{register ? t('Back') : t('Change portal')}</button>
              </form>
            )}

            {step === 'code' && (
              <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (code.length === 6) verify(); }}>
                <div>
                  <p className="label">{sentTo
                    ? t('Enter the 6-digit code sent to {email}', { email: sentTo })
                    : t('Enter the 6-digit code sent to {mobile}', { mobile: `+91 ${mobile.replace(/\D/g, '').slice(-10)}` })}</p>
                  <CodeInput value={code} onChange={(v) => { setCode(v); setCodeBad(false); }} onComplete={(v) => verify(v)} disabled={busy} invalid={codeBad} label={t('Verification code')} />
                </div>
                {devCode && <p className="text-xs text-amber-700">{t('Dev mode: your code is')} <b>{devCode}</b></p>}
                <button className="btn-primary w-full py-3 text-base" disabled={busy || code.length !== 6}>{busy ? <Spinner /> : <LockIcon />}{busy ? t('Checking…') : t('Verify')}</button>
                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.1em]">
                  <button type="button" className="hover:underline" onClick={() => { setStep('mobile'); setCode(''); setNeedEmail(false); setSentTo(null); }}>{byEmail ? t('Change email') : t('Change number')}</button>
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

            {step === 'access' && (
              <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submitAccess(); }}>
                <p className="flex items-center gap-1.5 text-[12px] text-emerald-800"><LockIcon className="h-3 w-3" />{t('Number verified')}</p>
                <div>
                  <label className="label" htmlFor="access-code">{register ? t('Invitation code') : codeLabel(portal)}</label>
                  <input id="access-code" className="input py-3 font-mono text-base uppercase tracking-[0.12em]" autoComplete="off" spellCheck={false} autoFocus
                    placeholder={`${portal === 'hospital' ? 'HSP' : portal === 'client' ? 'CLT' : 'CLN'}-XXXX-XXXX-XXXX-XXXX`} value={accessCode} onChange={(e) => setAccessCode(e.target.value)} aria-describedby="access-help" />
                  <p id="access-help" className="mt-1.5 text-[11px] text-muted">{register ? t('The organisation owner or the platform team gives you this one-time code.') : t('Your organisation owner or the platform team gives you this code, or a one-time invitation code. It works only for this portal.')}</p>
                </div>
                <button className="btn-primary w-full py-3 text-base" disabled={busy || accessCode.replace(/[^0-9a-z]/gi, '').length < 16}>{busy ? <Spinner /> : <LockIcon />}{busy ? t('Checking…') : t('Open')}</button>
                <button type="button" className="w-full text-[11px] font-semibold uppercase tracking-[0.1em] hover:underline" onClick={() => { setError(null); setStep(register ? 'how' : 'portal'); }}>{register ? t('Back') : t('Choose another portal')}</button>
              </form>
            )}

            {step === 'choose' && (
              <div className="space-y-2">
                <p className="text-sm text-slate-600">{t('Your account has more than one business here. Choose one.')}</p>
                {choices.map((w) => (
                  <button key={w.clinicId} disabled={busy || w.suspended} onClick={() => run(() => openChosen(portal ?? 'client', { clinicId: w.clinicId }))}
                    className="group flex w-full items-center gap-3 border-[0.8px] border-ink/60 bg-surface p-3 text-left transition hover:-translate-y-0.5 hover:border-ink hover:shadow-[4px_4px_0_0_#0a0a0a] disabled:pointer-events-none disabled:opacity-50">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{w.name}</span>
                      <span className="block truncate text-[11px] uppercase tracking-[0.08em] text-muted">{w.suspended ? t('Paused') : t(ROLE_LABEL[w.role])}</span>
                    </span>
                    <span aria-hidden className="text-lg">→</span>
                  </button>
                ))}
              </div>
            )}

            {step === 'savecode' && newCode && (
              <div className="space-y-3">
                <p className="text-sm text-slate-700">{newCode.type === 'HOSPITAL' ? t('This is your hospital access code. You and your staff need it to sign in to the Hospital portal.') : newCode.type === 'CLIENT' ? t('This is your client access code. You and your team need it to sign in to the Client portal.') : t('This is your clinic access code. You and your staff need it to sign in to the Clinic portal.')}</p>
                <div className="break-all border-[0.8px] border-dashed border-ink bg-void px-3 py-3 text-center font-mono text-lg tracking-[0.12em]" data-testid="new-access-code">{newCode.code}</div>
                <p className="text-[12px] text-red-800">{t('It is shown only now. Save it somewhere safe. You can make a new one later from Settings.')}</p>
                <button className="btn-primary w-full" onClick={() => run(land)}>{t('I saved it, continue')}</button>
              </div>
            )}

            {step === 'create' && (
              <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(async () => {
                const r = await api<{ accessCode?: { code: string; type: string } | null }>('/auth/clinics', { method: 'POST', json: { ...form, ...(isOrg(portal) ? { portal } : {}) } });
                await refresh();
                if (r.accessCode) { setNewCode(r.accessCode); setStep('savecode'); return; }
                await land();
              }); }}>
                <p className="text-sm text-slate-600">{t('Tell us about your organisation. You can add your team and timings next.')}</p>
                <div><label className="label" htmlFor="biz-type">{t('Type of organisation')}</label>
                  <BusinessTypeSelect only={portal === 'client' ? 'client' : 'healthcare'} id="biz-type" value={form.specialty} onChange={(specialty) => setForm({ ...form, specialty })} /></div>
                <div><label className="label" htmlFor="owner-name">{t('Your name')}</label><input id="owner-name" className="input" value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} /></div>
                <div><label className="label" htmlFor="clinic-name">{portal === 'hospital' ? t('Hospital name') : portal === 'client' ? t('Business name') : t('Clinic name')}</label><input id="clinic-name" className="input" value={form.clinicName} onChange={(e) => setForm({ ...form, clinicName: e.target.value })} /></div>
                <div><label className="label" htmlFor="city">{t('City')}</label><input id="city" className="input" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></div>
                <button className="btn-primary w-full" disabled={busy || form.clinicName.trim().length < 2 || form.ownerName.trim().length < 2}>{t('Register')}</button>
                <button type="button" className="btn w-full text-muted" onClick={() => setStep('how')}>{t('Back')}</button>
              </form>
            )}

            {(step === 'mobile' || step === 'code' || step === 'portal') && !session && (
              <div className="space-y-2 border-t-[0.8px] border-ink/30 pt-4 text-sm">
                <p>
                  {register
                    ? <>{t('Already have an account?')} <Link className="font-semibold underline" href={`/login${next ? `?next=${encodeURIComponent(next)}` : ''}`}>{t('Log in')}</Link></>
                    : <>{t('New here?')} <Link className="font-semibold underline" href={`/register${next ? `?next=${encodeURIComponent(next)}` : ''}`}>{t('Register')}</Link></>}
                </p>
                <button type="button" className="text-left underline-offset-2 hover:underline" aria-expanded={help} onClick={() => setHelp(!help)}>{t('Forgot password or can’t sign in?')}</button>
                {help && (
                  <div className="space-y-1.5 border-[0.8px] border-ink/40 bg-surface p-3 text-[13px] text-slate-700">
                    <p>{t('There is no password to forget: each sign-in uses a new code sent to your mobile.')}</p>
                    <p>{t('No code arriving? Wait for the timer and tap Resend code, and check the number.')}</p>
                    <p>{t('Lost your authenticator app? Use one of your recovery codes at the next step.')}</p>
                    <p>{t('Lost your hospital or clinic access code? Ask your organisation owner for the current one.')}</p>
                    <p>{t('Changed your mobile number? Ask your provider to update it, or')} <Link className="underline" href="/contact">{t('contact us')}</Link>.</p>
                  </div>
                )}
              </div>
            )}
          </div>
          {register && step === 'mobile' && <p className="mt-3 text-[12px] text-muted">{isOrg(portal) ? t('After verifying your number you set up your organisation.') : (byEmail ? t('Verifying your email creates your account. No password needed.') : t('Verifying your number creates your account. No password needed.'))}</p>}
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

function Spinner() {
  return <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />;
}

/** Google's "G" mark, drawn inline (no external image, so the page's content policy stays strict). */
function GoogleIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" className="h-5 w-5">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

export function AuthFlow({ page }: { page: 'login' | 'register' }) {
  return <Suspense><Flow page={page} /></Suspense>;
}
