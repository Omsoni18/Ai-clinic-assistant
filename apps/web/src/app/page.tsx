'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { addDays, api, dateLabel, openPdf, timeIST, todayIST } from '@/lib/api';
import { can, useSession } from '@/lib/session';
import { ErrorNote, Shell, STATUS_LABEL, STATUS_STYLE } from '@/components/Shell';
import { useT } from '@/lib/i18n';
import { WaitlistPanel } from '@/components/WaitlistPanel';

interface Appt {
  id: string; token: number; status: string; source: string; startsAt: string; confirmedAt: string | null;
  patient: { id: string; name: string; mobile: string; ageYears: number | null; gender: string | null };
  doctor: { id: string; name: string };
  visit: { id: string; prescription: { id: string; status: string } | null } | null;
}

export default function TodayPage() {
  const { session } = useSession();
  const router = useRouter();
  const [date, setDate] = useState(todayIST());
  const [doctors, setDoctors] = useState<{ id: string; name: string }[]>([]);
  const [doctorId, setDoctorId] = useState('');
  const [rows, setRows] = useState<Appt[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const role = session?.role;
  const t = useT();

  useEffect(() => {
    if (role === 'ACCOUNTANT') { router.replace('/billing'); return; }
    api('/doctors').then((d) => {
      setDoctors(d);
      // Doctors see their own queue by default
      if (session?.doctorId && role === 'DOCTOR') setDoctorId(session.doctorId);
    }).catch((e) => setError(e.message));
  }, [session?.doctorId, role]);

  const load = useCallback(() => {
    const q = new URLSearchParams({ date, ...(doctorId ? { doctorId } : {}) });
    api(`/appointments/queue?${q}`).then((r) => { setRows(r); setTick((x) => x + 1); }).catch((e) => setError(e.message));
  }, [date, doctorId]);

  useEffect(() => {
    if (role === 'ACCOUNTANT') return;
    load();
    const timer = setInterval(load, 20000);
    return () => clearInterval(timer);
  }, [load, role]);

  const setStatus = async (id: string, status: string) => {
    setError(null);
    try { await api(`/appointments/${id}/status`, { method: 'PATCH', json: { status } }); load(); }
    catch (e) { setError((e as Error).message); }
  };

  const live = rows.filter((r) => r.status !== 'CANCELLED');
  const counts = {
    total: live.length,
    waiting: live.filter((r) => r.status === 'CHECKED_IN').length,
    done: live.filter((r) => r.status === 'DONE').length,
    noShow: live.filter((r) => r.status === 'NO_SHOW').length,
  };

  if (role === 'ACCOUNTANT') return null; // sent to Billing above

  const isToday = date === todayIST();
  const inChair = live.filter((r) => r.status === 'IN_CONSULTATION').length;
  const userName = session?.user.name ?? '';

  const hero = (
    <div className="flex flex-wrap items-end justify-between gap-4 pb-2">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
          {isToday && userName ? <Greeting name={firstName(userName)} /> : dateLabel(date)}
        </h1>
        <p className="mt-1 text-sm text-white/90">
          {isToday ? `${t('Today')} · ${dateLabel(date)}` : t('{total} patients · {waiting} waiting · {done} done · {noShow} no-show', counts)}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="glass-dark flex items-center rounded-xl p-1">
          <button className="grid h-8 w-8 place-items-center rounded-lg text-lg font-bold hover:bg-white/15" aria-label={t('Previous day')} onClick={() => setDate(addDays(date, -1))}>‹</button>
          <input type="date" aria-label={t('Date')} className="rounded-lg bg-transparent px-2 py-1 text-sm font-bold text-white outline-none [color-scheme:dark] focus:bg-white/15" value={date} onChange={(e) => setDate(e.target.value)} />
          <button className="grid h-8 w-8 place-items-center rounded-lg text-lg font-bold hover:bg-white/15" aria-label={t('Next day')} onClick={() => setDate(addDays(date, 1))}>›</button>
        </div>
        {can(role, 'RECEPTIONIST', 'DOCTOR') && (
          <Link href="/book" className="btn shine bg-white px-5 py-2.5 text-brand-600 shadow-[0_12px_24px_-10px_rgb(30_27_58_/_0.5)] hover:bg-brand-50">{t('+ Book / walk-in')}</Link>
        )}
      </div>
    </div>
  );

  return (
    <Shell hero={hero}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('Waiting')} value={counts.waiting} total={counts.total} color="#db2777" bar="bg-pink-500" icon="clock" />
        <Stat label={t('With doctor')} value={inChair} total={counts.total} color="#7c3aed" bar="bg-violet-500" icon="tooth" />
        <Stat label={t('Done')} value={counts.done} total={counts.total} color="#059669" bar="bg-emerald-500" icon="check" />
        <Stat label={t('Patients today')} value={counts.total} total={counts.total} color="#0d9488" bar="bg-teal-500" icon="people" />
      </div>
      <div className="mt-3"><ErrorNote error={error} /></div>
      <div className="mt-3 grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <section className="card animate-rise p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-2 px-1 pb-2">
            <h2 className="text-base font-extrabold text-ink">{t('Queue')}</h2>
            <div className="-mx-1 flex max-w-full gap-1 overflow-x-auto px-1 sm:ml-auto" role="group" aria-label={t('Doctor')}>
              {[{ id: '', name: t('All doctors') }, ...doctors].map((d) => (
                <button key={d.id} onClick={() => setDoctorId(d.id)} aria-pressed={doctorId === d.id}
                  className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-bold transition ${doctorId === d.id ? 'bg-ink text-white' : 'text-muted hover:bg-brand-50'}`}>
                  {d.name}
                </button>
              ))}
            </div>
          </div>
          {rows.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted">{t('No appointments for this day.')}</p>
          ) : (
            <ol className="relative pl-6">
              <span aria-hidden className="absolute top-4 bottom-4 left-[9px] w-[3px] rounded-full bg-[#e4e0f3]" />
              {rows.map((a, i) => (
                <li key={a.id} style={{ animationDelay: `${0.1 + i * 0.05}s` }}
                  className={`relative mb-1 flex animate-rise items-start gap-3 rounded-2xl px-2.5 py-2.5 md:items-center ${a.status === 'IN_CONSULTATION' ? 'bg-brand-100/80' : 'hover:bg-white/80'}`}>
                  <span aria-hidden className={`absolute top-1/2 -left-[22px] h-3.5 w-3.5 -translate-y-1/2 rounded-full border-[3px] ${DOT[a.status] ?? DOT.BOOKED}`} />
                  <div className="w-7 shrink-0 pt-2.5 text-xs font-extrabold tabular-nums text-muted md:pt-0">#{a.token}</div>
                  <div aria-hidden className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-linear-135 text-xs font-extrabold text-white ${AVATAR[i % AVATAR.length]}`}>{initials(a.patient.name)}</div>
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5 md:flex-row md:items-center md:gap-3">
                  <div className="min-w-0 md:w-48 md:shrink-0">
                    <Link href={`/patients/${a.patient.id}`} className="font-extrabold hover:underline">{a.patient.name}</Link>
                    <div className="text-xs text-muted">
                      {[a.patient.ageYears != null ? `${a.patient.ageYears}y` : null, a.patient.gender ? t(a.patient.gender) : null, `+${a.patient.mobile}`].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 md:contents">
                  <div className="text-xs font-semibold text-muted md:w-48 md:shrink-0">
                    <span className="tabular-nums">{a.source === 'WALK_IN' ? t('Walk-in') : timeIST(a.startsAt)}</span> · {a.doctor.name}
                  </div>
                  <div className="flex flex-wrap items-center gap-1 md:w-32 md:shrink-0">
                    <span className={`badge ${STATUS_STYLE[a.status]}`}>
                      <span aria-hidden className={`h-1.5 w-1.5 rounded-full bg-current ${a.status === 'CHECKED_IN' ? 'animate-ping-soft' : ''}`} />
                      {t(STATUS_LABEL[a.status])}
                    </span>
                    {a.source === 'WHATSAPP' && <span className="badge bg-emerald-100 text-emerald-700">{t('WhatsApp')}</span>}
                    {a.confirmedAt && a.status === 'BOOKED' && <span className="badge bg-emerald-100 text-emerald-700" title={t('Patient confirmed on WhatsApp')}>✓ {t('Confirmed')}</span>}
                  </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 empty:hidden md:ml-auto md:justify-end">
                    {a.status === 'BOOKED' && can(role, 'RECEPTIONIST', 'NURSE', 'DOCTOR') && (
                      <>
                        <button className="btn-dark btn-sm" onClick={() => setStatus(a.id, 'CHECKED_IN')}>{t('Check in')}</button>
                        <button className="btn-secondary btn-sm" onClick={() => setStatus(a.id, 'NO_SHOW')}>{t('No-show')}</button>
                        <button className="btn-danger btn-sm" onClick={() => setStatus(a.id, 'CANCELLED')}>{t('Cancel')}</button>
                      </>
                    )}
                    {a.status === 'NO_SHOW' && <button className="btn-secondary btn-sm" onClick={() => setStatus(a.id, 'CHECKED_IN')}>{t('Arrived')}</button>}
                    {['CHECKED_IN', 'IN_CONSULTATION', 'BOOKED'].includes(a.status) && role === 'NURSE' && (
                      <button className="btn-secondary btn-sm" onClick={() => router.push(`/consult/${a.id}`)}>{t('Vitals')}</button>
                    )}
                    {['CHECKED_IN', 'IN_CONSULTATION'].includes(a.status) && can(role, 'DOCTOR') && a.doctor.id === session?.doctorId && (
                      <button className="btn-primary btn-sm shine" onClick={() => router.push(`/consult/${a.id}`)}>
                        {a.status === 'IN_CONSULTATION' ? t('Continue') : t('Start consult')}
                      </button>
                    )}
                    {a.status === 'DONE' && a.visit?.prescription?.status === 'SIGNED' && can(role, 'DOCTOR') && (
                      <button className="btn-secondary btn-sm" onClick={() => openPdf(`/prescriptions/${a.visit!.prescription!.id}/pdf`).catch((e) => setError(e.message))}>
                        {t('Prescription PDF')}
                      </button>
                    )}
                    {['CHECKED_IN', 'IN_CONSULTATION', 'DONE'].includes(a.status) && can(role, 'RECEPTIONIST') && (
                      <Link className="btn-secondary btn-sm"
                        href={`/billing/new?${new URLSearchParams({ appointmentId: a.id, patientId: a.patient.id, name: a.patient.name, mobile: a.patient.mobile, doctorId: a.doctor.id })}`}>
                        {t('Bill')}
                      </Link>
                    )}
                    {a.status === 'DONE' && a.visit?.prescription?.status === 'SIGNED' && role === 'RECEPTIONIST' && (
                      <ResendButton rxId={a.visit.prescription.id} onError={setError} />
                    )}
                  </div>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>
        <aside className="space-y-4">
          <section className="card animate-rise [animation-delay:0.15s]">
            <h2 className="text-base font-extrabold text-ink">{t('Progress')}</h2>
            <div className="mt-2 flex items-center gap-4">
              <Ring value={counts.done} total={counts.total} />
              <div>
                <div className="text-3xl font-extrabold tabular-nums"><CountUp value={counts.done} /></div>
                <div className="text-xs text-muted">{t('{done} of {total} patients done', { done: counts.done, total: counts.total })}</div>
              </div>
            </div>
          </section>
          {isToday && doctors.length > 0 && (
            <section className="card animate-rise [animation-delay:0.25s]">
              <h2 className="text-base font-extrabold text-ink">{t('Doctors on duty')}</h2>
              <ul className="mt-1">
                {doctors.map((d, i) => {
                  const mine = live.filter((r) => r.doctor.id === d.id);
                  const now = mine.find((r) => r.status === 'IN_CONSULTATION');
                  const next = mine.find((r) => r.status === 'CHECKED_IN') ?? mine.find((r) => r.status === 'BOOKED');
                  return (
                    <li key={d.id} className="mt-2.5 flex items-center gap-2.5">
                      <div aria-hidden className={`grid h-9 w-9 shrink-0 place-items-center rounded-full bg-linear-135 text-xs font-extrabold text-white ${AVATAR[(i + 1) % AVATAR.length]}`}>{initials(d.name.replace(/^Dr\.?\s*/i, ''))}</div>
                      <div className="min-w-0 flex-1 leading-tight">
                        <div className="truncate text-sm font-extrabold">{d.name}</div>
                        <div className="truncate text-xs text-muted">
                          {now ? t('With {name}', { name: now.patient.name }) : next ? t('Next: {name}', { name: next.patient.name }) : '\u00a0'}
                        </div>
                      </div>
                      {now
                        ? <span className="badge bg-violet-100 text-violet-700">{t('Busy')}</span>
                        : <span className="badge bg-emerald-100 text-emerald-700">{t('Free')}</span>}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </aside>
      </div>
      <WaitlistPanel date={date} doctorId={doctorId} refresh={tick} onError={setError} />
    </Shell>
  );
}

const DOT: Record<string, string> = {
  BOOKED: 'border-slate-300 bg-white',
  CHECKED_IN: 'border-pink-500 bg-white',
  IN_CONSULTATION: 'border-violet-500 bg-violet-500 shadow-[0_0_0_5px_rgb(139_92_246_/_0.25)]',
  DONE: 'border-emerald-500 bg-white',
  NO_SHOW: 'border-slate-300 bg-slate-200',
  CANCELLED: 'border-slate-200 bg-slate-100',
};
const AVATAR = ['from-teal-500 to-cyan-500', 'from-violet-500 to-fuchsia-500', 'from-pink-400 to-rose-400', 'from-indigo-500 to-violet-500', 'from-cyan-500 to-blue-500'];

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const firstName = (name: string) => {
  const w = name.split(/\s+/);
  return /^dr\.?$/i.test(w[0]) && w[1] ? `${w[0]} ${w[1]}` : w[0];
};

/** "Good morning, Komal" by the clinic's clock (IST); each word fades in. */
function Greeting({ name }: { name: string }) {
  const t = useT();
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(new Date()));
  const text = hour < 12 ? t('Good morning, {name}', { name }) : hour < 17 ? t('Good afternoon, {name}', { name }) : t('Good evening, {name}', { name });
  return <>{text.split(' ').map((w, i) => <span key={i} className="inline-block animate-blur-in" style={{ animationDelay: `${i * 0.12}s` }}>{w}&nbsp;</span>)}</>;
}

/** A number that counts up to its value when it first shows or changes. */
function CountUp({ value }: { value: number }) {
  const [shown, setShown] = useState(value);
  const from = useRef(0);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setShown(value); from.current = value; return; }
    const start = from.current, t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / 1100);
      setShown(Math.round(start + (value - start) * (1 - (1 - p) ** 3)));
      if (p < 1) raf = requestAnimationFrame(step); else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{shown}</>;
}

const ICONS: Record<string, string> = {
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  tooth: 'M7 3c-2.5 0-4 2-4 4.5 0 3 1.5 4.5 2 7 .5 3 1 6.5 2.5 6.5S9 17 10 15.5c.5-.8 1.5-.8 2 0 1 1.5 1.5 5.5 3 5.5s2-3.5 2.5-6.5c.5-2.5 2-4 2-7C21 5 19.5 3 17 3c-2 0-3 1-5 1S9 3 7 3z',
  check: 'M20 6 9 17l-5-5',
  people: 'M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM22 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8',
};

function Stat({ label, value, total, color, bar, icon }: { label: string; value: number; total: number; color: string; bar: string; icon: string }) {
  return (
    <div className="card animate-rise max-sm:p-3">
      <div className="flex items-center gap-1.5 text-xs font-bold" style={{ color }}>
        <svg aria-hidden viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><path d={ICONS[icon]} /></svg>
        {label}
      </div>
      <div className="mt-1 text-2xl font-extrabold tabular-nums tracking-tight sm:text-3xl"><CountUp value={value} /></div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#ede9fe]/70">
        <div className={`h-full rounded-full transition-all duration-700 ${bar}`} style={{ width: `${total ? Math.round((value / total) * 100) : 0}%` }} />
      </div>
    </div>
  );
}

/** Progress ring for patients done out of today's total. */
function Ring({ value, total }: { value: number; total: number }) {
  const len = 2 * Math.PI * 36;
  const off = len * (1 - (total ? value / total : 0));
  return (
    <svg aria-hidden width="76" height="76" viewBox="0 0 84 84" className="shrink-0">
      <defs><linearGradient id="ring" x1="0" x2="1"><stop offset="0" stopColor="#14b8a6" /><stop offset="1" stopColor="#8b5cf6" /></linearGradient></defs>
      <circle cx="42" cy="42" r="36" fill="none" stroke="#ede9fe" strokeWidth="10" />
      <circle cx="42" cy="42" r="36" fill="none" stroke="url(#ring)" strokeWidth="10" strokeLinecap="round"
        strokeDasharray={len} strokeDashoffset={off} transform="rotate(-90 42 42)"
        className="animate-ring transition-[stroke-dashoffset] duration-700" style={{ '--ring-len': `${len}` } as React.CSSProperties} />
    </svg>
  );
}

/** Front desk re-sends a signed prescription to the patient's WhatsApp without opening it. */
function ResendButton({ rxId, onError }: { rxId: string; onError: (m: string) => void }) {
  const t = useT();
  const [state, setState] = useState<'idle' | 'sending' | string>('idle');
  if (state !== 'idle' && state !== 'sending') return <span className="text-xs text-emerald-700">{t('Sent to {to}', { to: state })}</span>;
  return (
    <button
      className="btn-secondary btn-sm"
      disabled={state === 'sending'}
      onClick={async () => {
        setState('sending');
        try {
          const r = await api<{ to: string }>(`/prescriptions/${rxId}/resend`, { method: 'POST' });
          setState(r.to);
        } catch (e) {
          setState('idle');
          onError((e as Error).message);
        }
      }}>
      {state === 'sending' ? t('Sending…') : t('Resend prescription')}
    </button>
  );
}
