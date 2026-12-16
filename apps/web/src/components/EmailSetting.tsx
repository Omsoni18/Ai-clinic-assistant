'use client';

import { useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useT } from '@/lib/i18n';
import { CodeInput } from './CodeInput';
import { ErrorNote } from './Shell';

/**
 * The email this account's sign-in codes go to (while codes are sent by email). A new email is
 * saved only after the code sent to it is entered; replacing an existing one first asks the
 * person to confirm it is them (the API answers STEP_UP_REQUIRED and the step-up dialog opens).
 */
export function EmailSetting() {
  const t = useT();
  const { session, refresh } = useSession();
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const current = session?.user.email ?? null;

  const send = async () => {
    setBusy(true); setError(null); setDone(false);
    try {
      const r = await api('/auth/email/request', { method: 'POST', json: { email: email.trim() } });
      setSentTo(r.sentTo ?? email.trim()); setDevCode(r.devCode ?? null); setCode('');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const confirm = async (v = code) => {
    setBusy(true); setError(null);
    try {
      await api('/auth/email/verify', { method: 'POST', json: { code: v } });
      setSentTo(null); setEmail(''); setDone(true); await refresh();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <section className="card mt-6 max-w-2xl" data-testid="email-setting">
      <h2 className="h2 mb-1">{t('Sign-in email')}</h2>
      <p className="mb-3 text-sm text-slate-500">
        {current ? t('Sign-in codes are sent to {email} when they go by email.', { email: current }) : t('No email yet. Add one so you can get sign-in codes by email.')}
      </p>
      <ErrorNote error={error} />
      {done && <p className="mb-2 text-sm text-emerald-700">{t('Email saved.')}</p>}
      {!sentTo ? (
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <input type="email" className="input min-w-[16rem] flex-1" autoComplete="email" placeholder="you@example.com" aria-label={t('Email address')}
            value={email} onChange={(e) => setEmail(e.target.value)} />
          <button className="btn-secondary" disabled={busy || !/^\S+@\S+\.\S+$/.test(email.trim())}>{current ? t('Change email') : t('Add email')}</button>
        </form>
      ) : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (code.length === 6) confirm(); }}>
          <CodeInput value={code} onChange={setCode} onComplete={(v) => confirm(v)} disabled={busy} label={t('Enter the 6-digit code sent to {email}', { email: sentTo })} />
          {devCode && <p className="text-xs text-amber-700">{t('Dev mode: your code is')} <b>{devCode}</b></p>}
          <div className="flex gap-2">
            <button className="btn-primary" disabled={busy || code.length !== 6}>{t('Verify')}</button>
            <button type="button" className="btn-secondary" onClick={() => { setSentTo(null); setCode(''); }}>{t('Cancel')}</button>
          </div>
        </form>
      )}
    </section>
  );
}
