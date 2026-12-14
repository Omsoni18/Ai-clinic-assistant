'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { api, setToken, type Role } from '@/lib/api';
import { useSession } from '@/lib/session';
import { ErrorNote, ROLE_LABEL } from '@/components/Shell';
import { LangSwitch, useLang, useT } from '@/lib/i18n';
import { InkHelix, Logo } from '@/components/InkHelix';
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
    } else if (session?.clinicId) router.replace('/');
  }, [params, session, router]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const finish = async (token: string) => {
    setToken(token);
    await refresh();
    router.replace('/');
  };

  return (
    <div className="relative min-h-screen overflow-hidden">
      <div aria-hidden className="pointer-events-none fixed inset-0">
        <InkHelix className="absolute inset-0 h-full w-full" x={0.5} top={0.02} bottom={0.62} radius={80} turns={1.5} />
        <div className="absolute inset-0 bg-[linear-gradient(180deg,transparent_25%,rgb(6_6_6_/_0.88)_48%,#060606_65%)]" />
      </div>
      <div className="relative mx-auto flex min-h-screen w-full max-w-sm flex-col px-5 pt-5 pb-8">
        <div className="flex items-center justify-between">
          <Logo />
          <LangSwitch tone="sky" />
        </div>
        <div className="mt-auto pt-[30vh]">
          <h1 className="font-display text-6xl leading-[0.95]">
            {t('Clinic Assistant').split(' ').map((w, i, all) => (
              <span key={i} className={`inline-block animate-blur-in ${i === all.length - 1 && all.length > 1 ? 'text-brand-500 italic' : ''}`} style={{ animationDelay: `${i * 0.15}s` }}>{w}&nbsp;</span>
            ))}
          </h1>
          <p className="mt-3 text-sm text-muted">{t('Bookings, prescriptions and WhatsApp in one place')}</p>
        </div>
      <div className="mt-6 w-full">
        <div className="card animate-rise space-y-4 rounded-3xl p-5 [animation-delay:0.3s] sm:p-6">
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
              <input className="input py-3 text-center font-display text-4xl tracking-[0.5em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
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
  );
}

export default function LoginPage() {
  return <Suspense><Login /></Suspense>;
}
