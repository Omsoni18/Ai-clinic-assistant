'use client';

import Link from 'next/link';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, errorCode } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useT } from '@/lib/i18n';
import { ErrorNote } from '@/components/Shell';

/**
 * Google sends the browser back here with a one-time code. The code goes to our server, which
 * checks it with Google; nothing in this address is trusted by itself. A Google email with no
 * account yet is asked for its mobile number once.
 */
function GoogleReturn() {
  const t = useT();
  const router = useRouter();
  const params = useSearchParams();
  const { refresh } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ ticket: string; email: string } | null>(null);
  const [unregistered, setUnregistered] = useState(false);
  const [mobile, setMobile] = useState('');
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  const done = async (r: { portal?: string | null; register?: boolean; registered?: boolean }) => {
    await refresh();
    router.replace(`/${r.register ? 'register' : 'login'}?after=google${r.registered ? '&new=1' : ''}${r.portal ? `&portal=${encodeURIComponent(r.portal)}` : ''}`);
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const code = params.get('code');
    const state = params.get('state');
    if (params.get('error') || !code || !state) { setError(t('Google sign-in was cancelled or did not complete.')); return; }
    // The code is single-use; remove it from the address bar and history.
    window.history.replaceState(null, '', '/login/google');
    api('/auth/google/verify', { method: 'POST', json: { code, state } })
      .then(done)
      .catch((e) => {
        const body = (e as { body?: { ticket?: string; email?: string } }).body;
        if (errorCode(e) === 'MOBILE_REQUIRED' && body?.ticket) { setAsk({ ticket: body.ticket, email: body.email ?? '' }); return; }
        if (errorCode(e) === 'NOT_REGISTERED') setUnregistered(true);
        // A bad or reused return address is a plain 400; say it simply instead of showing field checks.
        setError((e as { status?: number }).status === 400 && !errorCode(e) ? t('Google sign-in was cancelled or did not complete.') : (e as Error).message);
      });
  }, []);

  const finish = async () => {
    if (!ask) return;
    setBusy(true); setError(null);
    try { await done(await api('/auth/google/verify', { method: 'POST', json: { ticket: ask.ticket, mobile } })); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <main className="mx-auto max-w-md p-6">
      <section className="card space-y-4">
        <h1 className="h1">{t('Sign in with Google')}</h1>
        <ErrorNote error={error} />
        {unregistered && <Link href="/register" className="btn-primary w-full">{t('Register')}</Link>}
        {!error && !ask && <p className="text-sm text-slate-600">{t('Checking with Google…')}</p>}
        {ask && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); finish(); }}>
            <p className="text-sm text-slate-600">{t('Finish setting up your account for {email}. Enter your mobile number once.', { email: ask.email })}</p>
            <div className="flex items-stretch">
              <span className="flex items-center border border-r-0 border-ink/25 bg-surface-2 px-3 text-base font-semibold">+91</span>
              <input className="input rounded-none py-3 text-base tracking-wider" inputMode="tel" autoComplete="tel-national" placeholder={t('Phone number')}
                aria-label={t('Mobile number')} value={mobile} onChange={(e) => setMobile(e.target.value)} autoFocus />
            </div>
            <button className="btn-primary w-full py-3" disabled={busy || mobile.replace(/\D/g, '').length < 10}>{t('Continue')}</button>
          </form>
        )}
        {(error || ask) && <Link className="block text-center text-[11px] font-semibold uppercase tracking-[0.1em] hover:underline" href="/login">{t('Back to sign-in')}</Link>}
      </section>
    </main>
  );
}

export default function GoogleReturnPage() {
  return <Suspense><GoogleReturn /></Suspense>;
}
