'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { CodeInput } from '@/components/CodeInput';
import { ErrorNote } from '@/components/Shell';
import { useT } from '@/lib/i18n';

type Step = 'passcode' | 'enrol' | 'codes' | 'mfa';

/**
 * Platform-admin sign-in with the server's admin passcode (instead of an SMS code). The
 * authenticator app is still required: set up here on the first sign-in, asked for after that.
 */
export default function AdminPasscodeLogin() {
  const t = useT();
  const router = useRouter();
  const { refresh } = useSession();
  const [step, setStep] = useState<Step>('passcode');
  const [mobile, setMobile] = useState('');
  const [passcode, setPasscode] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const finish = async () => { await refresh(); router.replace('/admin'); };

  const signIn = () => run(async () => {
    const r = await api<{ mfaRequired: boolean; mfaEnrolmentRequired: boolean }>('/auth/admin/passcode', { method: 'POST', json: { mobile, passcode } });
    setPasscode('');
    if (r.mfaEnrolmentRequired) {
      setSetup(await api('/auth/mfa/setup', { method: 'POST' }));
      setStep('enrol');
    } else setStep('mfa');
  });
  const enable = () => run(async () => {
    const r = await api<{ recoveryCodes: string[] }>('/auth/mfa/enable', { method: 'POST', json: { code } });
    setCode(''); setCodes(r.recoveryCodes); setStep('codes');
  });
  const verify = (value = code) => run(async () => {
    try { await api('/auth/mfa/verify', { method: 'POST', json: { code: value } }); }
    catch (e) { setCode(''); throw e; }
    await finish();
  });

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5 py-10">
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">{t('Platform admin')}</p>
      <h1 className="h1 mt-1">{t('Admin sign-in')}</h1>
      <div className="card mt-5 space-y-4 p-5">
        <ErrorNote error={error} />
        {step === 'passcode' && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); signIn(); }}>
            <label className="block text-sm"><span className="text-xs font-semibold text-slate-500">{t('Mobile number')}</span>
              <input className="input mt-1" inputMode="tel" autoComplete="username" value={mobile} onChange={(e) => setMobile(e.target.value)} />
            </label>
            <label className="block text-sm"><span className="text-xs font-semibold text-slate-500">{t('Admin passcode')}</span>
              <input className="input mt-1" type="password" autoComplete="current-password" value={passcode} onChange={(e) => setPasscode(e.target.value)} />
            </label>
            <button className="btn-primary w-full" disabled={busy || mobile.replace(/\D/g, '').length < 10 || !passcode}>{busy ? t('Checking…') : t('Continue')}</button>
            <p className="text-xs text-slate-500">{t('Only for the platform owner. Too many wrong tries lock this sign-in for an hour.')}</p>
          </form>
        )}
        {step === 'enrol' && setup && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); enable(); }}>
            <p className="text-sm font-semibold">{t('Set up your authenticator app. It is required for platform admins.')}</p>
            <ol className="list-decimal space-y-1 pl-4 text-sm">
              <li>{t('Open Google Authenticator, Microsoft Authenticator or a similar app.')}</li>
              <li>{t('Add an account and enter this key, or tap the link on this phone.')}</li>
            </ol>
            <div className="break-all border-[0.8px] border-dashed border-ink bg-void px-3 py-2 font-mono text-sm tracking-[0.12em]">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</div>
            <a href={setup.otpauthUri} className="text-xs underline">{t('Open in authenticator app')}</a>
            <CodeInput value={code} onChange={setCode} onComplete={() => undefined} disabled={busy} label={t('Then enter the 6-digit code it shows')} />
            <button className="btn-primary w-full" disabled={busy || code.length !== 6}>{t('Turn on')}</button>
          </form>
        )}
        {step === 'codes' && (
          <div className="space-y-3">
            <p className="text-sm font-semibold">{t('Recovery codes')}</p>
            <p className="text-sm text-slate-600">{t('Each works once if you lose your phone. Save them somewhere safe now; they are not shown again.')}</p>
            <ul className="grid grid-cols-2 gap-1 font-mono text-sm">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
            <button className="btn-primary w-full" onClick={() => run(finish)}>{t('I saved them, open admin')}</button>
          </div>
        )}
        {step === 'mfa' && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); verify(); }}>
            <CodeInput value={code} onChange={setCode} onComplete={(v) => verify(v)} disabled={busy} label={t('Code from your authenticator app')} />
            <button className="btn-primary w-full" disabled={busy || code.length !== 6}>{t('Continue')}</button>
          </form>
        )}
      </div>
      <Link href="/login" className="mt-4 text-sm underline">{t('Back to sign-in')}</Link>
    </main>
  );
}
