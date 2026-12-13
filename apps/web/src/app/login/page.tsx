'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { api, setToken, type Role } from '@/lib/api';
import { useSession } from '@/lib/session';
import { ErrorNote, ROLE_LABEL } from '@/components/Shell';
import { LangSwitch, useT } from '@/lib/i18n';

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
    <div className="grid min-h-screen place-items-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2">
          <LangSwitch className="order-last ml-auto self-start" />
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-brand-600 text-lg font-bold text-white">C</div>
          <div>
            <div className="font-semibold">{t('Clinic Assistant')}</div>
            <div className="text-xs text-slate-500">{t('Bookings, prescriptions and WhatsApp in one place')}</div>
          </div>
        </div>
        <div className="card space-y-4">
          <ErrorNote error={error} />
          {step === 'mobile' && (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(async () => {
              const r = await api('/auth/otp/request', { method: 'POST', json: { mobile } });
              setDevCode(r.devCode ?? null);
              setStep('code');
            }); }}>
              <label className="label">{t('Mobile number')}</label>
              <input className="input" inputMode="tel" placeholder="98765 43210" value={mobile} onChange={(e) => setMobile(e.target.value)} autoFocus />
              <button className="btn-primary w-full" disabled={busy}>{t('Send OTP')}</button>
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
              <input className="input tracking-[0.4em]" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
              {devCode && <p className="text-xs text-amber-700">{t('Dev mode: your code is')} <b>{devCode}</b></p>}
              <button className="btn-primary w-full" disabled={busy || code.length !== 6}>{t('Verify')}</button>
              <button type="button" className="btn w-full text-slate-500" onClick={() => setStep('mobile')}>{t('Change number')}</button>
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
              <button className="btn w-full text-slate-500" onClick={() => setStep('create')}>{t('Set up a new clinic')}</button>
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
