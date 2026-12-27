'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel } from '@/lib/api';
import { useSession } from '@/lib/session';
import { tk, useT } from '@/lib/i18n';
import { ErrorNote, Shell, STATUS_LABEL } from '@/components/Shell';
import { AreaHeader, Dot, Stat } from '@/components/ClientUi';
import { LinesSkeleton, OverviewSkeleton } from '@/components/States';

interface Health {
  doctors: {
    id: string; name: string; specialty: string | null; qualification: string | null; active: boolean; hasAccount: boolean; isMe: boolean; today: number;
    registration: { number: string | null; council: string | null; verifiedAt: string | null };
  }[];
  branches: { id: string; name: string; address: string | null }[];
  today: { date: string; byStatus: Record<string, number>; total: number };
  followUpsNext7Days: number;
  myClinicalAccess: 'treating_patients_only' | 'vitals' | 'none';
}
interface DoctorProfile {
  doctor: { name: string; qualification: string | null; specialty: string | null };
  checks: { accountLinked: boolean; mobileVerified: boolean; registrationOnFile: boolean; registrationVerifiedAt: string | null; authenticatorOn: boolean };
  todayAppointments: number;
}

const ACCESS: Record<Health['myClinicalAccess'], string> = {
  treating_patients_only: tk('You can open the records of patients you treat. Others need emergency access with a reason.'),
  vitals: tk('You can record vitals and see visit history for patients in this clinic.'),
  none: tk('You see counts and contact details only. Patient records open for the treating doctor.'),
};

export default function HealthArea() {
  const t = useT();
  const { session } = useSession();
  const [d, setD] = useState<Health | null>(null);
  const [me, setMe] = useState<DoctorProfile | null | undefined>(undefined); // undefined until known
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => api<Health>('/client/health').then(setD).catch((e) => setError(e.message)), []);
  const doctorId = session?.doctorId;
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (doctorId) api<DoctorProfile>('/client/doctor-profile').then(setMe).catch(() => setMe(null)); }, [doctorId]);

  const verify = async (id: string) => {
    setBusy(id); setError(null);
    try { await api(`/client/health/doctors/${id}/verify-registration`, { method: 'POST' }); await load(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  };

  return (
    <Shell>
      <AreaHeader no="03" title={t('Health')} note={t('Doctors, branches and today’s work as counts. Patient records open only through the care relationship, never because of this page.')} />
      <ErrorNote error={error} />
      {!d ? !error && <OverviewSkeleton /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat label={t('Appointments today')} value={d.today.total} />
            <Stat label={t('Waiting')} value={d.today.byStatus.CHECKED_IN ?? 0} tone={(d.today.byStatus.CHECKED_IN ?? 0) > 0 ? 'bg-pop/50' : ''} />
            <Stat label={t('Done')} value={d.today.byStatus.DONE ?? 0} tone="bg-lime/40" />
            <Stat label={t('Follow-ups, next 7 days')} value={d.followUpsNext7Days} />
          </div>

          <div className="border-[0.8px] border-ink bg-surface px-4 py-2 text-sm">{t(ACCESS[d.myClinicalAccess])}</div>

          {/* Keeps the card's place above the table while it loads. */}
          {doctorId && me === undefined && <section className="card h-48 sm:h-[152px]"><LinesSkeleton lines={4} /></section>}
          {me && (
            <section className="card space-y-3">
              <h2 className="h2">{t('Your doctor profile')}</h2>
              <p className="text-sm">{me.doctor.name}{me.doctor.qualification ? ` · ${me.doctor.qualification}` : ''}{me.doctor.specialty ? ` · ${me.doctor.specialty}` : ''}</p>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                <Dot on={me.checks.mobileVerified} label={t('Mobile verified')} />
                <Dot on={me.checks.registrationOnFile} label={t('Registration on file')} />
                <Dot on={!!me.checks.registrationVerifiedAt} label={me.checks.registrationVerifiedAt ? t('Registration checked {date}', { date: dateLabel(me.checks.registrationVerifiedAt) }) : t('Registration not checked yet')} />
                <Dot on={me.checks.authenticatorOn} label={me.checks.authenticatorOn ? t('Authenticator on') : t('Authenticator off')} />
              </div>
              {!me.checks.authenticatorOn && <Link href="/security" className="btn-secondary btn-sm">{t('Turn on the authenticator app')}</Link>}
            </section>
          )}

          <section className="card overflow-x-auto p-0">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2">{t('Doctor')}</th>
                  <th className="px-3 py-2">{t('Registration')}</th>
                  <th className="px-3 py-2">{t('Account')}</th>
                  <th className="px-3 py-2 text-right">{t('Today')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {d.doctors.map((doc) => (
                  <tr key={doc.id} className={doc.active ? '' : 'opacity-50'}>
                    <td className="px-3 py-2">
                      <div className="font-medium">{doc.name} {doc.isMe && <span className="badge ml-1 bg-pop text-ink">{t('you')}</span>}</div>
                      <div className="text-xs text-muted">{[doc.qualification, doc.specialty].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="px-3 py-2">
                      {doc.registration.number ? (
                        <div className="space-y-1">
                          <div className="text-xs">{doc.registration.number} · {doc.registration.council}</div>
                          {doc.registration.verifiedAt ? <Dot on label={t('Checked {date}', { date: dateLabel(doc.registration.verifiedAt) })} />
                            : session?.role === 'OWNER' ? <button className="btn-secondary btn-sm" disabled={busy === doc.id} onClick={() => verify(doc.id)}>{t('Mark as checked')}</button>
                            : <Dot on={false} label={t('Not checked')} />}
                        </div>
                      ) : <span className="text-xs text-muted">{t('Not on file')}</span>}
                    </td>
                    <td className="px-3 py-2"><Dot on={doc.hasAccount} label={doc.hasAccount ? t('Signs in') : t('No sign-in')} /></td>
                    <td className="px-3 py-2 text-right tabular-nums">{doc.today}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          {session?.role === 'OWNER' && <p className="text-xs text-muted">{t('Check the number on the state medical council or NMC register before marking it checked. You are asked to confirm it is you.')}</p>}

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="card space-y-2">
              <h2 className="h2">{t('Branches')}</h2>
              {d.branches.length === 0 ? <p className="text-sm text-slate-500">{t('One location.')}</p> : (
                <ul className="divide-y divide-slate-100 text-sm">{d.branches.map((b) => <li key={b.id} className="py-1.5"><span className="font-medium">{b.name}</span>{b.address ? <span className="text-muted"> · {b.address}</span> : null}</li>)}</ul>
              )}
            </section>
            <section className="card space-y-2">
              <h2 className="h2">{t('Today by status')}</h2>
              <ul className="space-y-1 text-sm">
                {Object.entries(d.today.byStatus).map(([s, n]) => <li key={s} className="flex justify-between"><span>{t(STATUS_LABEL[s] ?? s)}</span><span className="tabular-nums">{n}</span></li>)}
                {Object.keys(d.today.byStatus).length === 0 && <li className="text-slate-500">{t('None booked.')}</li>}
              </ul>
              <Link href="/today" className="text-sm underline">{t('Open today’s queue')}</Link>
            </section>
          </div>
        </div>
      )}
    </Shell>
  );
}
