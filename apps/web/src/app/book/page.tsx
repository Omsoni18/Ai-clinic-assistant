'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { addDays, api, dateLabel, rupees, timeIST, todayIST } from '@/lib/api';
import { ErrorNote, Shell } from '@/components/Shell';
import { PatientPicker, type PatientLite } from '@/components/PatientPicker';
import { useT } from '@/lib/i18n';
import { Bone, EmptyState, Waiting } from '@/components/States';

interface Doctor { id: string; name: string; specialty: string; feePaise: number; active: boolean }
interface Slot { startsAt: string; time: string; available: boolean }

export default function BookPage() {
  const router = useRouter();
  const t = useT();
  const [patient, setPatient] = useState<PatientLite | null>(null);
  const [doctors, setDoctors] = useState<Doctor[] | null>(null);
  const [doctorId, setDoctorId] = useState('');
  const [date, setDate] = useState(todayIST());
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    api('/doctors').then((d: Doctor[]) => {
      const active = d.filter((x) => x.active);
      setDoctors(active);
      if (active.length === 1) setDoctorId(active[0].id);
    }).catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!doctorId) return;
    let asked = true; // false once another doctor or day is picked: this answer is then out of date
    setSlots(null);
    setError(null);
    api(`/appointments/slots?doctorId=${doctorId}&date=${date}`).then((s) => { if (asked) setSlots(s); }).catch((e) => { if (asked) setError(e.message); });
    return () => { asked = false; };
  }, [doctorId, date]);

  const act = async (fn: () => Promise<{ token: number; doctor: { name: string } }>) => {
    setError(null);
    try {
      const a = await fn();
      setDone(t('Booked token {token} with {doctor}', { token: a.token, doctor: a.doctor.name }));
      setTimeout(() => router.push('/today'), 1200);
    } catch (e) { setError((e as Error).message); }
  };

  const joinWaitlist = async () => {
    setError(null);
    try {
      await api('/waitlist', { method: 'POST', json: { patientId: patient!.id, doctorId, date } });
      setDone(t('{name} is on the waitlist for {date}.', { name: patient!.name, date: dateLabel(date) }));
      setTimeout(() => router.push('/today'), 1500);
    } catch (e) { setError((e as Error).message); }
  };

  return (
    <Shell>
      <h1 className="h1 mb-5">{t('Book an appointment')}</h1>
      {done && <div className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{done}</div>}
      <ErrorNote error={error} />
      <div className="mt-3 grid gap-4 lg:grid-cols-[1fr_1.4fr]">
        <section className="card space-y-3">
          <h2 className="h2">{t('1. Patient')}</h2>
          <PatientPicker value={patient} onChange={setPatient} />
        </section>
        <section className="card space-y-4">
          <h2 className="h2">{t('2. Doctor and time')}</h2>
          <div className="flex flex-wrap gap-2">
            {doctors === null && !error && <Waiting className="flex gap-2">{[0, 1].map((i) => <Bone key={i} className="h-[54px] w-40" />)}</Waiting>}
            {doctors?.map((d) => (
              <button key={d.id} onClick={() => setDoctorId(d.id)}
                className={`rounded-lg border px-3 py-2 text-left text-sm ${doctorId === d.id ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:bg-slate-50'}`}>
                <div className="font-medium">{d.name}</div>
                <div className="text-xs text-slate-500">{d.specialty} · {rupees(d.feePaise)}</div>
              </button>
            ))}
          </div>
          {doctors?.length === 0 && <EmptyState icon="people" title={t('No doctors yet')}>{t('The owner adds doctors and their timings in Settings.')}</EmptyState>}
          {doctorId && (
            <>
              <div className="flex gap-1 overflow-x-auto">
                {Array.from({ length: 7 }, (_, i) => addDays(todayIST(), i)).map((d) => (
                  <button key={d} onClick={() => setDate(d)}
                    className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm ${date === d ? 'bg-brand-600 font-semibold text-void' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
                    {dateLabel(d)}
                  </button>
                ))}
              </div>
              {slots === null ? !error && (
                <Waiting className="grid grid-cols-4 gap-2 sm:grid-cols-6">{Array.from({ length: 18 }, (_, i) => <Bone key={i} className="h-[38px]" />)}</Waiting>
              ) : slots.length === 0 ? (
                <EmptyState icon="calendar" framed title={t('The doctor is not available this day.')}>{t('Pick another day above.')}</EmptyState>
              ) : (
                <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                  {slots.map((s) => (
                    <button key={s.startsAt} disabled={!s.available || !patient}
                      onClick={() => act(() => api('/appointments', { method: 'POST', json: { patientId: patient!.id, doctorId, startsAt: s.startsAt } }))}
                      className={`rounded-lg border px-2 py-2 text-sm tabular-nums ${s.available ? 'border-slate-200 hover:border-brand-500 hover:bg-brand-50' : 'border-transparent bg-slate-100 text-slate-400 line-through'} disabled:cursor-not-allowed`}>
                      {timeIST(s.startsAt)}
                    </button>
                  ))}
                </div>
              )}
              {slots && slots.length > 0 && slots.every((s) => !s.available) && (
                <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <p>{t('No free times left this day. Add the patient to the waitlist: if a time opens up, they get a WhatsApp message to book it.')}</p>
                  <button className="btn-secondary btn-sm mt-2" disabled={!patient || !!done} onClick={joinWaitlist}>{t('Add to waitlist')}</button>
                </div>
              )}
              {!patient && <p className="text-xs text-slate-500">{t('Pick a patient first.')}</p>}
              <div className="border-t border-slate-100 pt-3">
                <button className="btn-secondary" disabled={!patient}
                  onClick={() => act(() => api('/appointments/walk-in', { method: 'POST', json: { patientId: patient!.id, doctorId } }))}>
                  {t('Add as walk-in now')}
                </button>
              </div>
            </>
          )}
        </section>
      </div>
    </Shell>
  );
}
