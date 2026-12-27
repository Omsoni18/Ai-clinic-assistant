'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { addDays, api, dateLabel, openPdf, timeIST, todayIST } from '@/lib/api';
import { can, useBusiness, useSession } from '@/lib/session';
import { ErrorNote, Shell, STATUS_LABEL, STATUS_STYLE } from '@/components/Shell';
import { useT } from '@/lib/i18n';
import { WaitlistPanel } from '@/components/WaitlistPanel';
import { ShaderGradient, Spotlight } from '@/components/Paper';
import { Bone, EmptyState, Waiting } from '@/components/States';
import { useFreshReads } from '@/lib/fresh';

interface Appt {
  id: string; token: number; status: string; source: string; startsAt: string; confirmedAt: string | null;
  patient: { id: string; name: string; mobile: string; ageYears: number | null; gender: string | null };
  doctor: { id: string; name: string };
  visit: { id: string; prescription: { id: string; status: string } | null } | null;
}

const STAGE: Record<string, number> = { IN_CONSULTATION: 0, CHECKED_IN: 1, BOOKED: 2, DONE: 3, NO_SHOW: 4, CANCELLED: 5 };

/** Browser's online/offline state. */
function useOnline() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  return online;
}

export default function TodayPage() {
  const { session } = useSession();
  const router = useRouter();
  const [date, setDate] = useState(todayIST());
  const [doctors, setDoctors] = useState<{ id: string; name: string }[]>([]);
  const [doctorId, setDoctorId] = useState('');
  const [saved, setSaved] = useState<Appt[] | null>(null);
  // Status changes still on their way to the server, by appointment. The queue shows them at once;
  // a refused one is dropped, which puts the row back as it was.
  const [pending, setPending] = useState<Record<string, string>>({});
  const rows = saved && saved.map((a) => (pending[a.id] ? { ...a, status: pending[a.id] } : a));
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState(false); // the queue itself could not be read
  const [tick, setTick] = useState(0);
  // Cancelling cannot be undone, so the row asks first.
  const [cancelling, setCancelling] = useState<string | null>(null);
  const role = session?.role;
  const t = useT();
  // Clinics open the consultation screen (vitals, prescription). Other businesses just start and finish.
  const { clinical } = useBusiness();

  useEffect(() => {
    if (role === 'ACCOUNTANT') { router.replace('/billing'); return; }
    api('/doctors').then((d) => {
      setDoctors(d);
      // Doctors see their own queue by default
      if (session?.doctorId && role === 'DOCTOR') setDoctorId(session.doctorId);
    }).catch((e) => setError(e.message));
  }, [session?.doctorId, role]);

  const online = useOnline();
  // Last queue seen, kept only for this browser tab (sessionStorage) so a shared desk computer
  // does not keep patient names after the tab is closed.
  const [savedAt, setSavedAt] = useState<string | null>(null);
  // A slow, older answer must not bring back what was just changed, or another day's queue.
  const reads = useFreshReads();
  const showing = useRef('');
  showing.current = `${date} ${doctorId}`;
  const load = useCallback(() => {
    const read = reads.ask();
    const counts = () => showing.current === `${date} ${doctorId}` && reads.counts(read);
    const q = new URLSearchParams({ date, ...(doctorId ? { doctorId } : {}) });
    const key = `today-queue:${session?.clinicId}:${q}`;
    api(`/appointments/queue?${q}`).then((r) => {
      if (!counts()) return;
      reads.show(read);
      setSaved(r); setTick((x) => x + 1); setSavedAt(null); setError(null);
      try { sessionStorage.setItem(key, JSON.stringify({ at: new Date().toISOString(), rows: r })); } catch { /* storage full or blocked */ }
    }).catch((e) => {
      if (!counts()) return;
      setFailed(true);
      const cached = (() => { try { return JSON.parse(sessionStorage.getItem(key) ?? 'null'); } catch { return null; } })();
      if (cached && !navigator.onLine) { setSaved(cached.rows); setSavedAt(cached.at); return; }
      setError(e.message);
    });
  }, [date, doctorId, session?.clinicId, reads]);
  // For use after a save: by then another day or doctor may have been picked.
  const reload = useRef(load);
  reload.current = load;

  useEffect(() => {
    if (role === 'ACCOUNTANT') return;
    load(); // also reloads as soon as the connection comes back
    const timer = setInterval(load, 20000);
    return () => clearInterval(timer);
  }, [load, role, online]);

  const setStatus = async (id: string, status: string) => {
    if (pending[id]) return; // its last change is still being saved
    setError(null);
    if (!navigator.onLine) { setError(t('Changes are paused until you are back online.')); return; }
    setPending((p) => ({ ...p, [id]: status }));
    try {
      await api(`/appointments/${id}/status`, { method: 'PATCH', json: { status } });
      reads.drop();
      setSaved((r) => r && r.map((a) => (a.id === id ? { ...a, status } : a)));
      reload.current();
    } catch (e) { setError((e as Error).message); }
    finally { setPending(({ [id]: _done, ...rest }) => rest); }
  };

  const all = rows ?? [];
  const live = all.filter((r) => r.status !== 'CANCELLED');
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

  const current = live.find((r) => r.status === 'IN_CONSULTATION');

  // People still to be seen come first (with the doctor, waiting, booked), finished ones after them.
  // Inside each group the server's token order is kept.
  const ordered = [...all].sort((a, b) => STAGE[a.status] - STAGE[b.status]);
  const firstClosed = ordered.findIndex((a) => STAGE[a.status] >= STAGE.DONE);

  const hero = (
    <div className="grid gap-6 sm:gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.95fr)] lg:items-start">
      <div>
        <div className="kicker">{dateLabel(date)}</div>
        <h1 className="mt-3 font-display text-[2.6rem] leading-[0.95] sm:mt-5 sm:text-7xl lg:text-[5.6rem]">
          {isToday && userName ? <Greeting name={firstName(userName)} /> : <span className="animate-blur-in inline-block">{dateLabel(date)}</span>}
        </h1>
        <p className="mt-3 max-w-md text-[15px] sm:mt-6 leading-relaxed text-steel sm:text-base">
          {/* No zeros before the queue is known: they would read as an empty day. */}
          {rows || failed ? t('{total} patients · {waiting} waiting · {done} done · {noShow} no-show', counts) : <Bone className="my-1 h-4 w-72 max-w-full" />}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3 sm:mt-7">
          {can(role, 'RECEPTIONIST', 'DOCTOR') && (
            <Link href="/book" className="btn-primary py-2.5 pr-2 pl-5">
              {t('+ Book / walk-in')}
              <span aria-hidden className="ml-1 grid h-6 w-6 place-items-center rounded-full bg-pop text-ink">
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 animate-nudge" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
              </span>
            </Link>
          )}
          <div className="flex items-center rounded-full border border-ink/70 bg-surface/80 p-0.5">
            <button className="grid h-8 w-8 place-items-center pointer-coarse:h-11 pointer-coarse:w-11 rounded-full text-lg hover:bg-ink hover:text-void" aria-label={t('Previous day')} onClick={() => setDate(addDays(date, -1))}>‹</button>
            <input type="date" aria-label={t('Date')} className="bg-transparent px-2 py-1 text-xs font-semibold uppercase tracking-[0.08em] text-ink outline-none" value={date} onChange={(e) => setDate(e.target.value)} />
            <button className="grid h-8 w-8 place-items-center pointer-coarse:h-11 pointer-coarse:w-11 rounded-full text-lg hover:bg-ink hover:text-void" aria-label={t('Next day')} onClick={() => setDate(addDays(date, 1))}>›</button>
          </div>
        </div>
      </div>
      {current ? (
        clinical
          ? <NowServing a={current} canOpen={can(role, 'DOCTOR') && current.doctor.id === session?.doctorId} onOpen={() => router.push(`/consult/${current.id}`)} />
          : <NowServing a={current} canOpen openLabel={t('Mark done')} onOpen={() => setStatus(current.id, 'DONE')} />
      ) : (
        <Spotlight label={t('Progress')} no={`${String(counts.done).padStart(2, '0')}/${String(counts.total).padStart(2, '0')}`} className="animate-rise">
          <ShaderGradient className="h-36 sm:h-72" />
          <div className="absolute inset-0 flex items-end justify-between gap-4 p-5">
            <div>
              <div className="font-heavy text-7xl leading-[0.85] tabular-nums sm:text-8xl"><CountUp value={counts.done} /></div>
              <div className="mt-2 text-[11px] font-semibold uppercase tracking-[0.14em]">{t('{done} of {total} patients done', { done: counts.done, total: counts.total })}</div>
            </div>
            <Ring value={counts.done} total={counts.total} />
          </div>
        </Spotlight>
      )}
    </div>
  );

  return (
    <Shell hero={hero}>
      {/* On phones the queue comes before the doctors' cards: it is what the desk works from. */}
      <div className="flex flex-col">
      <div className="max-sm:order-last max-sm:mt-8">
      <Rail label={t('Queue at a glance')}>
        <Stat no="01" label={t('Waiting')} value={counts.waiting} total={counts.total} color="#f6c343" live />
        <Stat no="02" label={t('With doctor')} value={inChair} total={counts.total} color="#0a0a0a" />
        <Stat no="03" label={t('Done')} value={counts.done} total={counts.total} color="#b1fc47" />
        <Stat no="04" label={t('Patients today')} value={counts.total} total={counts.total} color="#374151" />
        {current && (
          <div className="glass hidden w-56 shrink-0 snap-start items-center gap-4 rounded-sm p-4 sm:flex">
            <Ring value={counts.done} total={counts.total} />
            <div className="text-xs text-muted">{t('{done} of {total} patients done', { done: counts.done, total: counts.total })}</div>
          </div>
        )}
        {isToday && doctors.map((d) => {
          const mine = live.filter((r) => r.doctor.id === d.id);
          const now = mine.find((r) => r.status === 'IN_CONSULTATION');
          const next = mine.find((r) => r.status === 'CHECKED_IN') ?? mine.find((r) => r.status === 'BOOKED');
          return (
            <div key={d.id} className="glass flex w-60 shrink-0 snap-start flex-col justify-between gap-4 rounded-sm p-4">
              <div className="flex items-center gap-3">
                <Avatar name={d.name.replace(/^Dr\.?\s*/i, '')} />
                <div className="min-w-0 leading-tight">
                  <div className="truncate text-sm font-semibold">{d.name}</div>
                  <div className="truncate text-xs text-muted">{t('Doctors on duty')}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span aria-hidden className={`h-2 w-2 shrink-0 ${now ? 'bg-ink' : 'bg-lime outline outline-1 outline-ink/40'}`} />
                <span className="font-bold uppercase tracking-[0.1em]">{now ? t('Busy') : t('Free')}</span>
                <span className="truncate text-muted">{now ? t('With {name}', { name: now.patient.name }) : next ? t('Next: {name}', { name: next.patient.name }) : ''}</span>
              </div>
            </div>
          );
        })}
      </Rail>
      </div>
      {(!online || savedAt) && (
        <p role="status" className="mt-3 border border-ink bg-pop px-3 py-2 text-sm font-semibold">
          {t('You are offline.')} {savedAt ? t('Showing the queue saved at {time}. Changes are paused until you are back online.', { time: timeIST(savedAt) }) : t('Changes are paused until you are back online.')}
        </p>
      )}
      <div className="mt-3"><ErrorNote error={error} /></div>
      <section className="mt-2 sm:mt-12">
        <div className="flex flex-wrap items-center gap-3 border-b-[0.8px] border-ink pb-3">
          <h2 className="font-heavy text-3xl leading-none sm:text-4xl">{t('Queue')}</h2>
          <span className="font-mono text-[11px] text-muted">[{String(live.length).padStart(2, '0')}]</span>
          <div className="-mx-1 flex max-w-full gap-1 overflow-x-auto px-1 sm:ml-auto" role="group" aria-label={t('Doctor')}>
            {[{ id: '', name: t('All doctors') }, ...doctors].map((d) => (
              <button key={d.id} onClick={() => setDoctorId(d.id)} aria-pressed={doctorId === d.id}
                className={`shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] transition pointer-coarse:min-h-11 ${doctorId === d.id ? 'border-ink bg-ink text-void' : 'border-ink/30 text-ink/70 hover:border-ink hover:text-ink'}`}>
                {d.name}
              </button>
            ))}
          </div>
        </div>
        {rows === null ? (
          !failed && <QueueSkeleton />
        ) : rows.length === 0 ? (
          <EmptyState icon="calendar" title={t('No appointments for this day.')}
            action={doctorId && role !== 'DOCTOR' ? <button className="btn-secondary" onClick={() => setDoctorId('')}>{t('All doctors')}</button>
              : can(role, 'RECEPTIONIST', 'DOCTOR') && <Link href="/book" className="btn-primary">{t('+ Book / walk-in')}</Link>}>
            {t('People you book or add as walk-ins show here with their token.')}
          </EmptyState>
        ) : (
          <ol>
            {ordered.map((a, i) => (
              <Fragment key={a.id}>
              {i === firstClosed && (
                <li className="flex items-baseline gap-3 border-b-[0.8px] border-ink pt-8 pb-2">
                  <h3 className="h2">{t('Finished')}</h3>
                  <span className="font-mono text-[11px] text-muted">[{String(ordered.length - firstClosed).padStart(2, '0')}]</span>
                </li>
              )}
              <li style={{ animationDelay: `${0.1 + i * 0.05}s` }}
                className={`relative flex animate-ride items-start gap-3 border-b-[0.8px] border-ink/20 px-2 py-4 transition-colors sm:gap-5 sm:px-3 md:items-center ${
                  a.status === 'IN_CONSULTATION' ? 'bg-pop/90' : 'hover:bg-surface/80'}`}>
                <div className="w-12 shrink-0 pt-0.5 font-heavy text-3xl leading-none tabular-nums text-ink md:pt-0">{String(a.token).padStart(2, '0')}</div>
                <div className="flex min-w-0 flex-1 flex-col gap-2 md:flex-row md:items-center md:gap-4">
                  <div className="min-w-0 md:w-52 md:shrink-0">
                    <Link href={`/patients/${a.patient.id}`} className="font-semibold underline-offset-4 hover:underline">{a.patient.name}</Link>
                    <div className={`text-xs ${a.status === 'IN_CONSULTATION' ? 'text-ink/80' : 'text-muted'}`}>
                      {[a.patient.ageYears != null ? `${a.patient.ageYears}y` : null, a.patient.gender ? t(a.patient.gender) : null, `+${a.patient.mobile}`].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 md:contents">
                    <div className="text-xs text-slate-600 md:w-48 md:shrink-0">
                      <span className="tabular-nums">{a.source === 'WALK_IN' ? t('Walk-in') : timeIST(a.startsAt)}</span> · {a.doctor.name}
                    </div>
                    <div className="flex flex-wrap items-center gap-1 md:w-36 md:shrink-0">
                      <span className={`badge ${STATUS_STYLE[a.status]}`}>
                        <span aria-hidden className={`h-1.5 w-1.5 rounded-full bg-current ${a.status === 'CHECKED_IN' ? 'animate-ping-lime' : ''}`} />
                        {t(STATUS_LABEL[a.status])}
                      </span>
                      {a.source === 'WHATSAPP' && <span className="badge border border-ink/25 text-ink/70">{t('WhatsApp')}</span>}
                      {a.confirmedAt && a.status === 'BOOKED' && <span className="badge border border-ink/25 text-ink/70" title={t('Patient confirmed on WhatsApp')}>✓ {t('Confirmed')}</span>}
                    </div>
                  </div>
                  {/* Buttons wait while this row's last change is being saved. */}
                  <fieldset disabled={!!pending[a.id]} className="flex min-w-0 flex-wrap gap-1.5 empty:hidden md:ml-auto md:justify-end">
                    {a.status === 'BOOKED' && cancelling === a.id && (
                      <div role="group" aria-label={t('Cancel this appointment?')} className="flex flex-wrap items-center gap-1.5">
                        <span className="mr-1 text-sm font-semibold">{t('Cancel this appointment?')}</span>
                        <button className="btn-danger btn-sm" onClick={() => { setCancelling(null); setStatus(a.id, 'CANCELLED'); }}>{t('Yes, cancel it')}</button>
                        <button autoFocus className="btn-secondary btn-sm" onClick={() => setCancelling(null)}>{t('Keep it')}</button>
                      </div>
                    )}
                    {a.status === 'BOOKED' && cancelling !== a.id && can(role, 'RECEPTIONIST', 'NURSE', 'DOCTOR') && (
                      <>
                        <button className="btn-dark btn-sm" onClick={() => setStatus(a.id, 'CHECKED_IN')}>{t('Check in')}</button>
                        <button className="btn-secondary btn-sm" onClick={() => setStatus(a.id, 'NO_SHOW')}>{t('No-show')}</button>
                        <button className="btn-danger btn-sm" onClick={() => setCancelling(a.id)}>{t('Cancel')}</button>
                      </>
                    )}
                    {a.status === 'NO_SHOW' && <button className="btn-secondary btn-sm" onClick={() => setStatus(a.id, 'CHECKED_IN')}>{t('Arrived')}</button>}
                    {!clinical && a.status === 'CHECKED_IN' && (
                      <button className="btn-primary btn-sm" onClick={() => setStatus(a.id, 'IN_CONSULTATION')}>{t('Start')}</button>
                    )}
                    {!clinical && a.status === 'IN_CONSULTATION' && (
                      <button className="btn-primary btn-sm" onClick={() => setStatus(a.id, 'DONE')}>{t('Mark done')}</button>
                    )}
                    {clinical && ['CHECKED_IN', 'IN_CONSULTATION', 'BOOKED'].includes(a.status) && role === 'NURSE' && (
                      <button className="btn-secondary btn-sm" onClick={() => router.push(`/consult/${a.id}`)}>{t('Vitals')}</button>
                    )}
                    {clinical && ['CHECKED_IN', 'IN_CONSULTATION'].includes(a.status) && can(role, 'DOCTOR') && a.doctor.id === session?.doctorId && (
                      <button className="btn-primary btn-sm" onClick={() => router.push(`/consult/${a.id}`)}>
                        {a.status === 'IN_CONSULTATION' ? t('Continue') : t('Start consult')}
                      </button>
                    )}
                    {a.status === 'DONE' && a.visit?.prescription?.status === 'SIGNED' && can(role, 'DOCTOR') && (
                      <button className="btn-secondary btn-sm" onClick={() => openPdf(`/prescriptions/${a.visit!.prescription!.id}/pdf`).catch((e) => setError(e.message))}>
                        {t('Prescription PDF')}
                      </button>
                    )}
                    {['CHECKED_IN', 'IN_CONSULTATION', 'DONE'].includes(a.status) && can(role, 'RECEPTIONIST') && (
                      // No bill until the server has accepted the check-in: a bill cannot be undone here.
                      pending[a.id] ? <button className="btn-secondary btn-sm">{t('Bill')}</button> : <Link className="btn-secondary btn-sm"
                        href={`/billing/new?${new URLSearchParams({ appointmentId: a.id, patientId: a.patient.id, name: a.patient.name, mobile: a.patient.mobile, doctorId: a.doctor.id })}`}>
                        {t('Bill')}
                      </Link>
                    )}
                    {a.status === 'DONE' && a.visit?.prescription?.status === 'SIGNED' && role === 'RECEPTIONIST' && (
                      <ResendButton rxId={a.visit.prescription.id} onError={setError} />
                    )}
                  </fieldset>
                </div>
              </li>
              </Fragment>
            ))}
          </ol>
        )}
      </section>
      <WaitlistPanel date={date} doctorId={doctorId} refresh={tick} onError={setError} />
      </div>
    </Shell>
  );
}

/** Queue rows before the queue arrives: token, name and buttons. */
function QueueSkeleton() {
  return (
    <Waiting>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex items-start gap-3 border-b-[0.8px] border-ink/20 px-2 py-4 sm:gap-5 sm:px-3 md:items-center">
          <Bone className="h-8 w-10 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-2 md:flex-row md:items-center md:gap-4">
            <div className="space-y-2 md:w-52"><Bone className="h-4 w-36" /><Bone className="h-3 w-44 max-w-full" /></div>
            <Bone className="h-4 w-40 md:w-48" />
            <Bone className="h-8 w-48 max-w-full !rounded-full md:ml-auto" />
          </div>
        </div>
      ))}
    </Waiting>
  );
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const firstName = (name: string) => {
  const w = name.split(/\s+/);
  return /^dr\.?$/i.test(w[0]) && w[1] ? `${w[0]} ${w[1]}` : w[0];
};

/** "Good morning, Komal." by the clinic's clock (IST). The name sits on a yellow marker stripe; each part fades in. */
function Greeting({ name }: { name: string }) {
  const t = useT();
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(new Date()));
  const mark = '\u0000';
  const text = hour < 12 ? t('Good morning, {name}', { name: mark }) : hour < 17 ? t('Good afternoon, {name}', { name: mark }) : t('Good evening, {name}', { name: mark });
  const [before, after = ''] = text.split(mark);
  return (
    <>
      <span className="inline-block animate-blur-in">{before.trim()}</span>{' '}
      <em className="inline-block animate-blur-in bg-[linear-gradient(transparent_62%,#f6c343_62%,#f6c343_90%,transparent_90%)] font-semibold not-italic [animation-delay:0.2s]">{name}{after.trim() ? ` ${after.trim()}` : '.'}</em>
    </>
  );
}

/** The patient now with a doctor, in a spotlight frame with a huge token number over a moving grey field. */
function NowServing({ a, canOpen, onOpen, openLabel }: { a: Appt; canOpen: boolean; onOpen: () => void; openLabel?: string }) {
  const t = useT();
  return (
    <Spotlight label={<span className="inline-flex items-center gap-2"><span aria-hidden className="h-2 w-2 rounded-full bg-ink animate-ping-soft" />{t('With doctor')}</span>} no={`No. ${String(a.token).padStart(3, '0')}`} className="animate-rise">
      <ShaderGradient className="h-40 sm:h-72" />
      <div className="absolute inset-0 flex flex-col justify-between p-4 sm:p-5">
        <div className="halftone font-heavy text-[4.5rem] leading-[0.8] tabular-nums sm:text-[9rem]" data-text={String(a.token).padStart(2, '0')}>{String(a.token).padStart(2, '0')}</div>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="bg-void/85 px-3 py-2 backdrop-blur-sm">
            <Link href={`/patients/${a.patient.id}`} className="block text-base font-semibold hover:underline">{a.patient.name}</Link>
            <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">{a.doctor.name} · {a.source === 'WALK_IN' ? t('Walk-in') : timeIST(a.startsAt)}</div>
          </div>
          {canOpen && <button className="btn-primary" onClick={onOpen}>{openLabel ?? t('Continue')}</button>}
        </div>
      </div>
    </Spotlight>
  );
}

/** A row of cards that scrolls sideways. On a computer it also slides along as the page is scrolled. */
function Rail({ label, children }: { label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !window.matchMedia('(pointer: fine)').matches || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const onScroll = () => {
      const max = el.scrollWidth - el.clientWidth;
      if (max > 0) el.scrollLeft = Math.min(1, window.scrollY / 420) * max;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  return (
    <div ref={ref} role="group" aria-label={label} tabIndex={0} className="-mx-4 flex scroll-px-4 pointer-coarse:snap-x sm:scroll-px-6 [mask-image:linear-gradient(90deg,black_88%,transparent)] gap-3 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {children}
    </div>
  );
}

function Avatar({ name }: { name: string }) {
  return <div aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-ink text-xs font-bold text-void">{initials(name)}</div>;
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

function Stat({ no, label, value, total, color, live }: { no: string; label: string; value: number; total: number; color: string; live?: boolean }) {
  // Phones already show these numbers in the line under the greeting; there the queue matters more.
  return (
    <div className="glass relative hidden w-56 shrink-0 snap-start overflow-hidden rounded-sm p-4 sm:block">
      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-[0.14em]">
        <span className="flex items-center gap-2">
          {label}
          {live && <span aria-hidden className="h-2 w-2 rounded-full animate-ping-lime" style={{ background: color }} />}
        </span>
        <span className="font-mono text-[10px] text-muted">{no}</span>
      </div>
      <div className="mt-5 font-heavy text-6xl leading-none tabular-nums"><CountUp value={value} /></div>
      <div aria-hidden className="mt-4 h-1.5 border-[0.8px] border-ink/60">
        <div className="h-full animate-grow transition-[width] duration-700" style={{ width: `${total ? Math.round((value / total) * 100) : 0}%`, background: color }} />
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
      <circle cx="42" cy="42" r="36" fill="rgb(235 233 228 / 0.85)" stroke="#0a0a0a" strokeWidth="0.8" />
      <circle cx="42" cy="42" r="36" fill="none" stroke="#0a0a0a" strokeWidth="6"
        strokeDasharray={len} strokeDashoffset={off} transform="rotate(-90 42 42)"
        className="animate-ring transition-[stroke-dashoffset] duration-700" style={{ '--ring-len': `${len}` } as React.CSSProperties} />
      <circle cx="42" cy="42" r="4" fill="#f6c343" stroke="#0a0a0a" strokeWidth="0.8" />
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
