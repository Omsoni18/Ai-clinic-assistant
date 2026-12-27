'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, timeIST } from '@/lib/api';
import { ErrorNote, Shell } from '@/components/Shell';
import { useSession } from '@/lib/session';
import { tk, useT } from '@/lib/i18n';
import { Bone, Waiting } from '@/components/States';

type View = 'day' | 'week' | 'month';
type Status = 'BOOKED' | 'CHECKED_IN' | 'IN_CONSULTATION' | 'DONE' | 'NO_SHOW' | 'CANCELLED';
interface Appt {
  id: string; date: string; startsAt: string; token: number; status: Status; source: string;
  patient: { id: string; name: string }; doctor: { id: string; name: string };
}
interface Data { appointments: Appt[]; holidays: { date: string; reason: string | null; doctor: { name: string } | null }[] }

const STATUS: Record<Status, { label: string; cls: string }> = {
  BOOKED: { label: tk('Booked'), cls: 'border-l-ink bg-white' },
  CHECKED_IN: { label: tk('Waiting'), cls: 'border-l-amber-500 bg-amber-50' },
  IN_CONSULTATION: { label: tk('With doctor'), cls: 'border-l-sky-600 bg-sky-50' },
  DONE: { label: tk('Done'), cls: 'border-l-emerald-600 bg-emerald-50' },
  NO_SHOW: { label: tk('No-show'), cls: 'border-l-slate-400 bg-slate-100 text-slate-500' },
  CANCELLED: { label: tk('Cancelled'), cls: 'border-l-red-400 bg-red-50 text-slate-500 line-through' },
};

/** Date helpers on plain YYYY-MM-DD strings (clinic dates, IST). */
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const shift = (d: string, days: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + days);
  return x.toISOString().slice(0, 10);
};
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
/** Weeks start on Monday. */
const weekStart = (d: string) => shift(d, -((dow(d) + 6) % 7));
const monthGrid = (d: string) => {
  const first = `${d.slice(0, 7)}-01`;
  const start = weekStart(first);
  return Array.from({ length: 42 }, (_, i) => shift(start, i));
};
const fmt = (d: string, opts: Intl.DateTimeFormatOptions, lang: string) =>
  new Intl.DateTimeFormat(lang === 'en' ? 'en-IN' : `${lang}-IN`, { timeZone: 'UTC', ...opts }).format(new Date(`${d}T00:00:00Z`));

function range(view: View, anchor: string): [string, string] {
  if (view === 'day') return [anchor, anchor];
  if (view === 'week') { const s = weekStart(anchor); return [s, shift(s, 6)]; }
  const g = monthGrid(anchor);
  return [g[0], g[41]];
}

export default function CalendarPage() {
  const t = useT();
  const { session } = useSession();
  const [view, setView] = useState<View>('week');
  const [anchor, setAnchor] = useState(todayIST());
  const [doctors, setDoctors] = useState<{ id: string; name: string }[]>([]);
  const [doctorId, setDoctorId] = useState('');
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState(false); // the calendar itself could not be read
  const lang = typeof document !== 'undefined' ? document.documentElement.lang || 'en' : 'en';
  const [from, to] = useMemo(() => range(view, anchor), [view, anchor]);

  useEffect(() => {
    api<{ id: string; name: string }[]>('/doctors').then((d) => {
      setDoctors(d);
      if (session?.role === 'DOCTOR' && session.doctorId) setDoctorId(session.doctorId);
    }).catch((e) => setError(e.message));
  }, [session?.role, session?.doctorId]);

  const load = useCallback(() => {
    const q = new URLSearchParams({ from, to, ...(doctorId ? { doctorId } : {}) });
    api<Data>(`/appointments/calendar?${q}`).then((d) => { setData(d); setError(null); }).catch((e) => { setError(e.message); setFailed(true); });
  }, [from, to, doctorId]);
  useEffect(() => { load(); const id = setInterval(load, 60_000); return () => clearInterval(id); }, [load]);

  const byDay = useMemo(() => {
    const m = new Map<string, Appt[]>();
    for (const a of data?.appointments ?? []) m.set(a.date, [...(m.get(a.date) ?? []), a]);
    return m;
  }, [data]);
  const holidayOn = (d: string) => data?.holidays.filter((h) => h.date === d) ?? [];
  const step = (n: number) => setAnchor((a) => view === 'day' ? shift(a, n) : view === 'week' ? shift(a, 7 * n) : (() => {
    const x = new Date(`${a.slice(0, 7)}-01T00:00:00Z`);
    x.setUTCMonth(x.getUTCMonth() + n);
    return x.toISOString().slice(0, 10);
  })());
  const today = todayIST();
  const title = view === 'day' ? fmt(anchor, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }, lang)
    : view === 'week' ? `${fmt(from, { day: 'numeric', month: 'short' }, lang)} – ${fmt(to, { day: 'numeric', month: 'short', year: 'numeric' }, lang)}`
    : fmt(anchor, { month: 'long', year: 'numeric' }, lang);
  const active = (data?.appointments ?? []).filter((a) => a.status !== 'CANCELLED');

  return (
    <Shell>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h1">{t('Calendar')}</h1>
          <p className="text-sm text-slate-500">{title} · {t('{n} appointments', { n: active.length })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1" role="tablist" aria-label={t('View')}>
            {(['day', 'week', 'month'] as View[]).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => setView(v)}>
                {v === 'day' ? t('Day') : v === 'week' ? t('Week') : t('Month')}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <button className="btn-secondary btn-sm" onClick={() => step(-1)} aria-label={t('Previous')}>‹</button>
            <button className="btn-secondary btn-sm" onClick={() => setAnchor(today)}>{t('Today')}</button>
            <button className="btn-secondary btn-sm" onClick={() => step(1)} aria-label={t('Next')}>›</button>
          </div>
          <label className="sr-only" htmlFor="cal-doctor">{t('Doctor')}</label>
          <select id="cal-doctor" className="input !w-48 !py-1.5 text-sm" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
            <option value="">{t('All doctors')}</option>
            {doctors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
      </div>
      <ErrorNote error={error} />
      {data === null && !failed ? <CalendarSkeleton view={view} /> : view === 'month' ? (
        <div className="card overflow-x-auto p-0">
          <div className="grid min-w-[700px] grid-cols-7 border-b border-ink/10 text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500">
            {monthGrid(anchor).slice(0, 7).map((d) => <div key={d} className="px-2 py-2">{fmt(d, { weekday: 'short' }, lang)}</div>)}
          </div>
          <div className="grid min-w-[700px] grid-cols-7">
            {monthGrid(anchor).map((d) => {
              const list = (byDay.get(d) ?? []).filter((a) => a.status !== 'CANCELLED');
              const off = holidayOn(d);
              const inMonth = d.slice(0, 7) === anchor.slice(0, 7);
              return (
                <button key={d} type="button" onClick={() => { setAnchor(d); setView('day'); }}
                  className={`min-h-24 border-b border-r border-ink/10 p-2 text-left align-top transition hover:bg-black/[0.03] ${inMonth ? '' : 'text-slate-400'} ${d === today ? 'bg-amber-50' : ''}`}>
                  <div className="text-sm font-bold">{Number(d.slice(8))}</div>
                  {off.length > 0 && <div className="mt-1 truncate text-[11px] text-red-700">{off[0].doctor ? `${off[0].doctor.name} ${t('off')}` : t('Closed')}</div>}
                  {list.length > 0 && <div className="mt-1 text-xs font-semibold">{t('{n} appointments', { n: list.length })}</div>}
                  {list.slice(0, 2).map((a) => <div key={a.id} className="truncate text-[11px] text-slate-600">{timeIST(a.startsAt)} {a.patient.name}</div>)}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className={`grid gap-3 ${view === 'week' ? 'md:grid-cols-7' : ''}`}>
          {(view === 'day' ? [anchor] : Array.from({ length: 7 }, (_, i) => shift(from, i))).map((d) => {
            const list = byDay.get(d) ?? [];
            const off = holidayOn(d);
            return (
              <section key={d} className={`card p-3 ${d === today ? 'ring-2 ring-amber-400' : ''}`} aria-label={fmt(d, { weekday: 'long', day: 'numeric', month: 'long' }, lang)}>
                <button type="button" className="mb-2 block text-left" onClick={() => { setAnchor(d); setView('day'); }}>
                  <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500">{fmt(d, { weekday: 'short' }, lang)}</div>
                  <div className="text-lg font-black">{fmt(d, { day: 'numeric', month: 'short' }, lang)}</div>
                </button>
                {off.map((h, i) => <p key={i} className="mb-2 rounded bg-red-50 px-2 py-1 text-xs text-red-700">{h.doctor ? `${h.doctor.name} ${t('off')}` : t('Closed')}{h.reason ? ` · ${h.reason}` : ''}</p>)}
                {list.length === 0 ? <p className="text-xs text-slate-400">{t('No appointments')}</p> : (
                  <ul className="space-y-1.5">
                    {list.map((a) => (
                      <li key={a.id} className={`rounded border-l-4 px-2 py-1.5 text-xs ${STATUS[a.status].cls}`}>
                        <div className="flex justify-between gap-2"><b>{timeIST(a.startsAt)}</b>{view === 'week' && <span className="sr-only">{t(STATUS[a.status].label)}</span>}<span className="text-slate-500">#{a.token}</span></div>
                        <Link href={`/patients/${a.patient.id}`} className="block truncate font-semibold hover:underline pointer-coarse:py-2">{a.patient.name}</Link>
                        {!doctorId && <div className="truncate text-slate-500">{a.doctor.name}</div>}
                        {view === 'day' && <div className="text-slate-500">{t(STATUS[a.status].label)}</div>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
      {view === 'week' && (
        <ul aria-label={t('What the colours mean')} className="mt-4 flex flex-wrap gap-2 text-xs">
          {Object.values(STATUS).map((s) => <li key={s.label} className={`rounded border-l-4 px-2 py-1 ${s.cls}`}>{t(s.label)}</li>)}
        </ul>
      )}
      <p className="mt-4 text-xs text-slate-500">{t('To check in, move or cancel an appointment, open it from Today on that date.')} <Link href="/today" className="underline">{t('Open Today')}</Link></p>
    </Shell>
  );
}

/** Empty day columns (or month squares) in the calendar's own grid. */
function CalendarSkeleton({ view }: { view: View }) {
  if (view === 'month') return <Waiting className="card p-0"><Bone className="h-[36rem] w-full" /></Waiting>;
  return (
    <Waiting className={`grid gap-3 ${view === 'week' ? 'md:grid-cols-7' : ''}`}>
      {Array.from({ length: view === 'week' ? 7 : 1 }, (_, i) => (
        <div key={i} className="card space-y-3 p-3"><Bone className="h-3 w-10" /><Bone className="h-5 w-16" /><Bone className="h-10 w-full" /></div>
      ))}
    </Waiting>
  );
}
