'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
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

  return (
    <Shell>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h1">{date === todayIST() ? t('Today') : dateLabel(date)}</h1>
          <p className="text-sm text-slate-500">{t('{total} patients · {waiting} waiting · {done} done · {noShow} no-show', counts)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-secondary" onClick={() => setDate(addDays(date, -1))}>‹</button>
          <input type="date" className="input w-auto" value={date} onChange={(e) => setDate(e.target.value)} />
          <button className="btn-secondary" onClick={() => setDate(addDays(date, 1))}>›</button>
          <select className="input w-auto" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
            <option value="">{t('All doctors')}</option>
            {doctors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          {can(role, 'RECEPTIONIST', 'DOCTOR') && <Link href="/book" className="btn-primary">{t('+ Book / walk-in')}</Link>}
        </div>
      </div>
      <ErrorNote error={error} />
      <div className="card mt-3 overflow-hidden p-0">
        {rows.length === 0 ? (
          <p className="p-8 text-center text-sm text-slate-500">{t('No appointments for this day.')}</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 max-md:hidden">
              <tr><th className="px-4 py-2">{t('Token')}</th><th className="px-4 py-2">{t('Time')}</th><th className="px-4 py-2">{t('Patient')}</th><th className="px-4 py-2">{t('Doctor')}</th><th className="px-4 py-2">{t('Status')}</th><th className="px-4 py-2 text-right">{t('Actions')}</th></tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id} className="border-t border-slate-100 max-md:grid max-md:grid-cols-[2.5rem_1fr_auto] max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:px-4 max-md:py-3">
                  <td className="px-4 py-3 text-lg font-semibold tabular-nums max-md:row-span-3 max-md:self-start max-md:p-0">{a.token}</td>
                  <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-600 max-md:col-start-2 max-md:row-start-2 max-md:p-0 max-md:text-xs">{a.source === 'WALK_IN' ? t('Walk-in') : timeIST(a.startsAt)}</td>
                  <td className="px-4 py-3 max-md:col-start-2 max-md:row-start-1 max-md:p-0">
                    <Link href={`/patients/${a.patient.id}`} className="font-medium hover:underline">{a.patient.name}</Link>
                    <div className="text-xs text-slate-500">
                      {[a.patient.ageYears != null ? `${a.patient.ageYears}y` : null, a.patient.gender ? t(a.patient.gender) : null, `+${a.patient.mobile}`].filter(Boolean).join(' · ')}
                      {a.source === 'WHATSAPP' && <span className="badge ml-2 bg-emerald-50 text-emerald-700">{t('WhatsApp')}</span>}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-600 max-md:col-start-2 max-md:row-start-3 max-md:p-0 max-md:text-xs">{a.doctor.name}</td>
                  <td className="px-4 py-3 max-md:col-start-3 max-md:row-start-1 max-md:p-0"><span className={`badge ${STATUS_STYLE[a.status]}`}>{t(STATUS_LABEL[a.status])}</span>
                    {a.confirmedAt && a.status === 'BOOKED' && <span className="badge ml-1 bg-emerald-50 text-emerald-700" title={t('Patient confirmed on WhatsApp')}>✓ {t('Confirmed')}</span>}</td>
                  <td className="px-4 py-3 max-md:col-span-2 max-md:col-start-2 max-md:p-0 max-md:pt-1 max-md:empty:hidden">
                    <div className="flex flex-wrap justify-end gap-1.5 max-md:justify-start">
                      {a.status === 'BOOKED' && can(role, 'RECEPTIONIST', 'NURSE', 'DOCTOR') && (
                        <>
                          <button className="btn-secondary btn-sm" onClick={() => setStatus(a.id, 'CHECKED_IN')}>{t('Check in')}</button>
                          <button className="btn-secondary btn-sm" onClick={() => setStatus(a.id, 'NO_SHOW')}>{t('No-show')}</button>
                          <button className="btn-danger btn-sm" onClick={() => setStatus(a.id, 'CANCELLED')}>{t('Cancel')}</button>
                        </>
                      )}
                      {a.status === 'NO_SHOW' && <button className="btn-secondary btn-sm" onClick={() => setStatus(a.id, 'CHECKED_IN')}>{t('Arrived')}</button>}
                      {['CHECKED_IN', 'IN_CONSULTATION', 'BOOKED'].includes(a.status) && role === 'NURSE' && (
                        <button className="btn-secondary btn-sm" onClick={() => router.push(`/consult/${a.id}`)}>{t('Vitals')}</button>
                      )}
                      {['CHECKED_IN', 'IN_CONSULTATION'].includes(a.status) && can(role, 'DOCTOR') && a.doctor.id === session?.doctorId && (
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
                        <Link className="btn-secondary btn-sm"
                          href={`/billing/new?${new URLSearchParams({ appointmentId: a.id, patientId: a.patient.id, name: a.patient.name, mobile: a.patient.mobile, doctorId: a.doctor.id })}`}>
                          {t('Bill')}
                        </Link>
                      )}
                      {a.status === 'DONE' && a.visit?.prescription?.status === 'SIGNED' && role === 'RECEPTIONIST' && (
                        <ResendButton rxId={a.visit.prescription.id} onError={setError} />
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <WaitlistPanel date={date} doctorId={doctorId} refresh={tick} onError={setError} />
    </Shell>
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
