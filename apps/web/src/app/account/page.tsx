'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, timeIST } from '@/lib/api';
import { ErrorNote, Shell } from '@/components/Shell';

interface Device { id: string; ip: string | null; userAgent: string | null; createdAt: string; lastSeenAt: string; current: boolean }

function describe(ua: string | null) {
  if (!ua) return 'Unknown device';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'browser';
  return `${browser} on ${os}`;
}

export default function AccountPage() {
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
      <h1 className="h1 mb-1">Your devices</h1>
      <p className="mb-4 text-sm text-slate-500">Places where you are signed in. Sessions end after a few hours without use. Lost a phone? Sign it out here.</p>
      <ErrorNote error={error} />
      <section className="card mt-3 max-w-2xl">
        {rows === null ? (
          <p className="text-sm text-slate-500">Loading…</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {rows.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 py-3">
                <div>
                  <div className="font-medium">{describe(d.userAgent)} {d.current && <span className="badge ml-1 bg-brand-50 text-brand-700">this device</span>}</div>
                  <div className="text-xs text-slate-500">Last active {dateLabel(d.lastSeenAt)}, {timeIST(d.lastSeenAt)}{d.ip ? ` · ${d.ip}` : ''}</div>
                </div>
                {!d.current && <button className="btn-secondary btn-sm" onClick={() => revoke(d.id)}>Sign out</button>}
              </li>
            ))}
          </ul>
        )}
        {rows && rows.length > 1 && (
          <button className="btn-secondary mt-3" onClick={() => revoke('others')}>Sign out all other devices</button>
        )}
      </section>
    </Shell>
  );
}
