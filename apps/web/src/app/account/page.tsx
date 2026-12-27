'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, timeIST } from '@/lib/api';
import { ErrorNote, Shell } from '@/components/Shell';
import { EmailSetting } from '@/components/EmailSetting';
import { type T, useT } from '@/lib/i18n';
import { LinesSkeleton } from '@/components/States';

interface Device { id: string; ip: string | null; userAgent: string | null; createdAt: string; lastSeenAt: string; current: boolean }

function describe(ua: string | null, t: T) {
  if (!ua) return t('Unknown device');
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : t('Device');
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : t('browser');
  return t('{browser} on {os}', { browser, os });
}

/** Addresses of this server or the private network say nothing about the device, so they are hidden. */
function publicIp(ip: string | null) {
  const v = ip?.replace(/^::ffff:/, '');
  if (!v || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd]|fe80)/i.test(v)) return null;
  return v;
}

export default function AccountPage() {
  const t = useT();
  const [rows, setRows] = useState<Device[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Device[]>('/auth/sessions').then(setRows).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const revoke = async (id: string) => {
    setError(null);
    try { await api(`/auth/sessions/${id}`, { method: 'DELETE' }); await load(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <Shell>
      <h1 className="h1 mb-1">{t('Your devices')}</h1>
      <p className="mb-4 text-sm text-slate-500">{t('Places where you are signed in. Sessions end after a few hours without use. Lost a phone? Sign it out here.')}</p>
      <ErrorNote error={error} />
      <section className="card mt-3 max-w-2xl">
        {rows === null ? !error && (
          <LinesSkeleton />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {rows.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 py-3">
                <div>
                  <div className="font-medium">{describe(d.userAgent, t)} {d.current && <span className="badge ml-1 bg-brand-50 text-brand-700">{t('this device')}</span>}</div>
                  <div className="text-xs text-slate-500">{t('Last active {when}', { when: `${dateLabel(d.lastSeenAt)}, ${timeIST(d.lastSeenAt)}` })}{publicIp(d.ip) ? ` · ${publicIp(d.ip)}` : ''}</div>
                </div>
                {!d.current && <button className="btn-secondary btn-sm" onClick={() => revoke(d.id)}>{t('Sign out')}</button>}
              </li>
            ))}
          </ul>
        )}
        {rows && rows.length > 1 && (
          <button className="btn-secondary mt-3" onClick={() => revoke('others')}>{t('Sign out all other devices')}</button>
        )}
      </section>
      <EmailSetting />
    </Shell>
  );
}
