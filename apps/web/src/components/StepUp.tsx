'use client';

import { useEffect, useRef, useState } from 'react';
import { api, onStepUp } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { CodeInput } from './CodeInput';

/**
 * "Confirm it is you": shown when the server asks for a fresh check before a sensitive action
 * (refund, cancelling a bill, payment keys, patient data export). Uses the authenticator app when
 * the person has one, otherwise a new SMS code. The action is retried once it passes.
 */
export function StepUpDialog() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<'otp' | 'authenticator'>('otp');
  const [code, setCode] = useState('');
  const [devCode, setDevCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = useRef<((ok: boolean) => void) | null>(null);

  useEffect(() => {
    onStepUp(() => new Promise<boolean>((resolve) => {
      done.current = resolve;
      setCode(''); setError(null); setDevCode(null); setOpen(true);
      api('/auth/step-up/request', { method: 'POST' })
        .then((r) => { setMethod(r.method); setDevCode(r.devCode ?? null); })
        .catch((e) => setError((e as Error).message));
    }));
    return () => onStepUp(null);
  }, []);

  const close = (ok: boolean) => { setOpen(false); done.current?.(ok); done.current = null; };
  const submit = async () => {
    setBusy(true); setError(null);
    try {
      await api('/auth/step-up/verify', { method: 'POST', json: { code } });
      close(true);
    } catch (e) { setError((e as Error).message); setCode(''); } finally { setBusy(false); }
  };

  if (!open) return null;
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="stepup-title" className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 p-4 backdrop-blur-[2px] sm:items-center">
      <form className="card w-full max-w-sm animate-rise space-y-4 p-6" onSubmit={(e) => { e.preventDefault(); if (code.length === 6) submit(); }}>
        <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-muted"><LockIcon /> {t('Security check')}</div>
        <h2 id="stepup-title" className="font-heavy text-3xl leading-none">{t('Confirm it is you')}</h2>
        <p className="text-sm text-slate-600">
          {method === 'authenticator' ? t('Enter the 6-digit code from your authenticator app.') : t('We sent a 6-digit code to your mobile. This keeps money and patient data safe if someone else picks up this device.')}
        </p>
        <CodeInput value={code} onChange={setCode} onComplete={() => undefined} disabled={busy} label={t('Verification code')} />
        {devCode && <p className="text-xs text-amber-700">{t('Dev mode: your code is')} <b>{devCode}</b></p>}
        {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
        <div className="flex gap-2">
          <button type="button" className="btn-secondary flex-1" onClick={() => close(false)}>{t('Cancel')}</button>
          <button className="btn-primary flex-1" disabled={busy || code.length !== 6}>{busy ? t('Checking…') : t('Confirm')}</button>
        </div>
      </form>
    </div>
  );
}

export function LockIcon({ className = 'h-3.5 w-3.5' }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <rect x="4.5" y="10.5" width="15" height="10" rx="1.5" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    </svg>
  );
}
