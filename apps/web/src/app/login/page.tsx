'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { api, setToken, type Role } from '@/lib/api';
import { useSession } from '@/lib/session';
import { ErrorNote, ROLE_LABEL } from '@/components/Shell';
import { LangSwitch, useLang, useT } from '@/lib/i18n';
import { Logo } from '@/components/InkHelix';
import { DotField, ShaderGradient, Spotlight } from '@/components/Paper';
import { BusinessTypeSelect } from '@/components/BusinessTypeSelect';

type Step = 'mobile' | 'code' | 'pick' | 'create';

function Login() {
  const router = useRouter();
  const params = useSearchParams();
  const { refresh, session } = useSession();
  const t = useT();
  const [step, setStep] = useState<Step>('mobile');
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [devCode, setDevCode] = useState<string | null>(null);
  const [clinics, setClinics] = useState<{ id: string; name: string; role: Role; suspended?: boolean }[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [form, setForm] = useState({ clinicName: '', ownerName: '', city: 'Vadodara', specialty: 'general' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // While setting up, the wording follows the chosen kind of business (client instead of patient, and so on).
  const { setKind } = useLang();
  useEffect(() => { setKind(step === 'create' ? form.specialty : null); }, [step, form.specialty, setKind]);

  useEffect(() => {
    if (session && (params.get('switch') || !session.clinicId)) {
      setClinics(session.clinics);
      setIsAdmin(!!session.platformAdmin);
      setStep('pick');
    } else if (session?.clinicId) router.replace('/today');
  }, [params, session, router]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const finish = async (token: string) => {
    setToken(token);
    await refresh();
    router.replace('/today');
  };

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
        <div className="mt-10 grid flex-1 gap-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1fr)] lg:items-start">
          <div className="hidden lg:block">
            <Spotlight label={t('How patients book on WhatsApp')} no="No. 001">
              <ShaderGradient className="h-[22rem]" />
              <WhatsAppDemo />
            </Spotlight>
            <p className="mt-3 max-w-md text-sm text-steel">{t('The AI receptionist answers patients on your WhatsApp number, books them in and sends their token, reminders and prescriptions.')}</p>
          </div>
      <div className="w-full max-w-md lg:justify-self-end">
        <p className="mb-6 font-display text-4xl leading-[1] sm:text-5xl lg:hidden">{t('Bookings, prescriptions and WhatsApp in one place')}</p>
        <div className="card animate-rise space-y-4 p-5 [animation-delay:0.3s] sm:p-7">
          <ErrorNote error={error} />
          {step === 'mobile' && (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(async () => {
              const r = await api('/auth/otp/request', { method: 'POST', json: { mobile } });
              setDevCode(r.devCode ?? null);
              setStep('code');
            }); }}>
              <label className="label">{t('Mobile number')}</label>
              <input className="input py-3 text-base" inputMode="tel" placeholder="98765 43210" value={mobile} onChange={(e) => setMobile(e.target.value)} autoFocus />
              <button className="btn-primary w-full py-3 text-base" disabled={busy}>{t('Send OTP')}</button>
            </form>
          )}
          {step === 'code' && (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(async () => {
              const r = await api('/auth/otp/verify', { method: 'POST', json: { mobile, code } });
              if (r.clinicId) return finish(r.token);
              setToken(r.token);
              await refresh();
              setClinics(r.clinics);
              setIsAdmin(!!r.platformAdmin);
              setStep('pick');
            }); }}>
              <label className="label">{t('Enter the 6-digit code sent to {mobile}', { mobile })}</label>
              <input className="input py-3 text-center font-heavy text-4xl tracking-[0.4em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
              {devCode && <p className="text-xs text-amber-700">{t('Dev mode: your code is')} <b>{devCode}</b></p>}
              <button className="btn-primary w-full py-3 text-base" disabled={busy || code.length !== 6}>{t('Verify')}</button>
              <button type="button" className="btn w-full text-muted" onClick={() => setStep('mobile')}>{t('Change number')}</button>
            </form>
          )}
          {step === 'pick' && (
            <div className="space-y-2">
              {clinics.length > 0 && <p className="text-sm text-slate-600">{t('Choose a clinic')}</p>}
              {clinics.map((c) => (
                <button key={c.id} className="btn-secondary w-full justify-between" disabled={busy || c.suspended}
                  onClick={() => run(async () => finish((await api('/auth/switch', { method: 'POST', json: { clinicId: c.id } })).token))}>
                  <span>{c.name}</span>
                  <span className="text-xs text-slate-400">{c.suspended ? t('Paused') : t(ROLE_LABEL[c.role])}</span>
                </button>
              ))}
              {clinics.length > 0 && <div className="pt-2 text-xs text-slate-400">{t('Or')}</div>}
              <button className={clinics.length ? 'btn-secondary w-full' : 'btn-primary w-full'} onClick={() => router.push('/me')}>
                {t('My appointments and prescriptions')}
              </button>
              {isAdmin && <button className="btn-secondary w-full" onClick={() => router.push('/admin')}>{t('Platform admin')}</button>}
              <button className="btn w-full text-muted" onClick={() => setStep('create')}>{t('Set up a new clinic or business')}</button>
            </div>
          )}
          {step === 'create' && (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(async () => {
              finish((await api('/auth/clinics', { method: 'POST', json: form })).token);
            }); }}>
              <p className="text-sm text-slate-600">{t('Set up your clinic. You can add doctors, staff and timings next.')}</p>
              <div><label className="label" htmlFor="biz-type">{t('Type of business')}</label>
                <BusinessTypeSelect id="biz-type" value={form.specialty} onChange={(specialty) => setForm({ ...form, specialty })} /></div>
              <div><label className="label">{t('Your name')}</label><input className="input" value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} /></div>
              <div><label className="label">{t('Clinic name')}</label><input className="input" value={form.clinicName} onChange={(e) => setForm({ ...form, clinicName: e.target.value })} /></div>
              <div><label className="label">{t('City')}</label><input className="input" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></div>
              <button className="btn-primary w-full" disabled={busy}>{t('Create clinic')}</button>
            </form>
          )}
        </div>
      </div>
        </div>
      </div>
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

export default function LoginPage() {
  return <Suspense><Login /></Suspense>;
}
