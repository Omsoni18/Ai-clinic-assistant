'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, timeIST } from '@/lib/api';
import { can, useSession } from '@/lib/session';
import { useT } from '@/lib/i18n';

interface Entry {
  id: string; status: 'WAITING' | 'BOOKED' | 'CLOSED'; source: string; note: string | null; closedReason: string | null; createdAt: string;
  patient: { id: string; name: string; mobile: string };
  doctor: { id: string; name: string };
  appointment: { id: string; token: number; startsAt: string } | null;
  openOffer: { startsAt: string; expiresAt: string } | null;
  offersMade: number;
}

/** Patients waiting for a time on a full day. Hidden when nobody is on the list. */
export function WaitlistPanel({ date, doctorId, refresh, onError }: { date: string; doctorId: string; refresh: number; onError: (m: string) => void }) {
  const t = useT();
  const { session } = useSession();
  const [rows, setRows] = useState<Entry[]>([]);

  const load = useCallback(() => {
    const q = new URLSearchParams({ date, ...(doctorId ? { doctorId } : {}) });
    api(`/waitlist?${q}`).then(setRows).catch((e) => onError(e.message));
  }, [date, doctorId, onError]);

  useEffect(() => { load(); }, [load, refresh]);

  if (!rows.length) return null;
  const waiting = rows.filter((r) => r.status === 'WAITING').length;

  const remove = async (id: string) => {
    // Closed on screen at once; the list is read again either way, so a refusal puts it back.
    setRows((r) => r.map((x) => (x.id === id ? { ...x, status: 'CLOSED' } : x)));
    try { await api(`/waitlist/${id}/remove`, { method: 'POST' }); }
    catch (e) { onError((e as Error).message); }
    load();
  };

  return (
    <section className="card mt-4">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="h2">{t('Waitlist')}</h2>
        <span className="text-sm text-slate-500">{t('{n} waiting', { n: waiting })}</span>
      </div>
      <p className="mb-3 text-xs text-slate-500">
        {t('When a time opens up, the first patient in line gets a WhatsApp message and has 30 minutes to tap Book it. Nothing is booked until they tap.')}
      </p>
      <ul className="divide-y divide-slate-100">
        {rows.map((r, i) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <div className="font-medium">
                <span className="mr-2 text-slate-400 tabular-nums">{i + 1}.</span>{r.patient.name}
                <span className="ml-2 text-sm font-normal text-slate-500">+{r.patient.mobile}</span>
              </div>
              <div className="text-xs text-slate-500">
                {r.doctor.name} · {t('added {time}', { time: timeIST(r.createdAt) })} · {r.source === 'WHATSAPP' ? 'WhatsApp' : t('Desk')}
                {r.note ? ` · ${r.note}` : ''}
              </div>
            </div>
            <div className="flex items-center gap-2 text-sm">
              {r.status === 'WAITING' && r.openOffer && (
                <span className="badge bg-amber-100 text-amber-800">
                  {t('Offered {time}, answer by {until}', { time: timeIST(r.openOffer.startsAt), until: timeIST(r.openOffer.expiresAt) })}
                </span>
              )}
              {r.status === 'WAITING' && !r.openOffer && <span className="badge bg-slate-100 text-slate-700">{t('Waiting')}</span>}
              {r.status === 'BOOKED' && r.appointment && (
                <span className="badge bg-emerald-100 text-emerald-800">
                  {t('Booked {time}, token {token}', { time: timeIST(r.appointment.startsAt), token: r.appointment.token })}
                </span>
              )}
              {r.status === 'CLOSED' && <span className="badge bg-slate-100 text-slate-500">{t(r.closedReason ?? 'Closed')}</span>}
              {r.status === 'WAITING' && can(session?.role, 'RECEPTIONIST', 'DOCTOR') && (
                <button className="btn-secondary btn-sm" onClick={() => remove(r.id)}>{t('Remove')}</button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
