'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { api, setToken, type Role } from '@/lib/api';
import { useSession } from '@/lib/session';
import { ErrorNote, ROLE_LABEL } from '@/components/Shell';
import { LangSwitch, useT } from '@/lib/i18n';
import { Logo, Sky } from '@/components/Sky';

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
  const [form, setForm] = useState({ clinicName: '', ownerName: '', city: 'Vadodara' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    <div className="min-h-screen pb-10">
      <Sky className="px-4 pt-4 pb-36 text-center text-white sm:pb-44">
        <div className="mx-auto flex max-w-sm justify-end"><LangSwitch tone="sky" /></div>
        <div className="mx-auto mt-8 flex max-w-sm flex-col items-center sm:mt-12">
          <Logo size="lg" />
          <h1 className="mt-5 text-3xl font-extrabold tracking-tight">
            {t('Clinic Assistant').split(' ').map((w, i) => <span key={i} className="inline-block animate-blur-in" style={{ animationDelay: `${i * 0.12}s` }}>{w}&nbsp;</span>)}
          </h1>
          <p className="mt-2 text-sm text-white/90">{t('Bookings, prescriptions and WhatsApp in one place')}</p>
        </div>
      </Sky>
      <div className="relative mx-auto -mt-28 w-full max-w-sm px-4 sm:-mt-32">
        <div className="card animate-rise space-y-4 p-5 sm:p-6">
          <ErrorNote error={error} />
          {step === 'mobile' && (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(async () => {
              const r = await api('/auth/otp/request', { method: 'POST', json: { mobile } });
              setDevCode(r.devCode ?? null);
              setStep('code');
            }); }}>
              <label className="label">{t('Mobile number')}</label>
              <input className="input py-3 text-base" inputMode="tel" placeholder="98765 43210" value={mobile} onChange={(e) => setMobile(e.target.value)} autoFocus />
              <button className="btn-primary shine w-full py-3 text-base" disabled={busy}>{t('Send OTP')}</button>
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
              <input className="input py-3 text-center text-2xl font-extrabold tracking-[0.5em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
              {devCode && <p className="text-xs text-amber-700">{t('Dev mode: your code is')} <b>{devCode}</b></p>}
              <button className="btn-primary shine w-full py-3 text-base" disabled={busy || code.length !== 6}>{t('Verify')}</button>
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
              <button className="btn w-full text-muted" onClick={() => setStep('create')}>{t('Set up a new clinic')}</button>
            </div>
          )}
          {step === 'create' && (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(async () => {
              finish((await api('/auth/clinics', { method: 'POST', json: form })).token);
            }); }}>
              <p className="text-sm text-slate-600">{t('Set up your clinic. You can add doctors, staff and timings next.')}</p>
              <div><label className="label">{t('Your name')}</label><input className="input" value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} /></div>
              <div><label className="label">{t('Clinic name')}</label><input className="input" value={form.clinicName} onChange={(e) => setForm({ ...form, clinicName: e.target.value })} /></div>
              <div><label className="label">{t('City')}</label><input className="input" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></div>
              <button className="btn-primary w-full" disabled={busy}>{t('Create clinic')}</button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return <Suspense><Login /></Suspense>;
}
