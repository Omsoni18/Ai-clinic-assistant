'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { pub, dateNice, hoursSummary, time12, type DoctorCard, type ProviderCard } from '@/lib/directory';
import { Actions, Empty, Skeleton, VerifiedBadge } from '@/components/public/Cards';
import { Icon } from '@/components/public/Icons';
import { PublicShell } from '@/components/public/PublicShell';

type Doctor = DoctorCard & { provider: ProviderCard; slots: { date: string; slots: { startsAt: string; time: string }[] }[]; workingHours: { weekday: number; start: string; end: string }[] };

/** Public doctor profile. Only what the verified listing holds; registration shown with its true status. */
export default function DoctorPage() {
  const { id } = useParams<{ id: string }>();
  const [d, setD] = useState<Doctor | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { pub<Doctor>(`/directory/doctors/${id}`).then(setD).catch((e) => setError(e.message)); }, [id]);
  const initials = d?.name.replace(/^Dr\.?\s*/i, '').split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase();

  return (
    <PublicShell>
      <div className="mx-auto max-w-5xl px-4 pb-10 pt-8 sm:px-6">
        {error ? <Empty title="Doctor not found">This doctor is not listed or their clinic is waiting for verification. <Link href="/doctors" className="text-teal underline">Find doctors</Link></Empty>
          : !d ? <Skeleton n={2} /> : (
            <>
              <nav className="text-xs text-slate-500" aria-label="Breadcrumb"><Link href="/" className="hover:text-teal">Home</Link> / <Link href="/doctors" className="hover:text-teal">Doctors</Link> / {d.name}</nav>
              <div className="mt-5 grid gap-6 md:grid-cols-[auto_1fr]">
                <span className="grid h-24 w-24 place-items-center rounded-full bg-teal text-2xl font-black text-white" aria-hidden>{initials}</span>
                <div>
                  <h1 className="text-4xl font-black tracking-tight">{d.name}</h1>
                  <p className="mt-1 text-lg text-slate-600">{d.specialty}</p>
                  <p className="text-sm text-slate-600">{d.qualification} <span className="text-slate-400">(qualifications as listed by the clinic)</span></p>
                  <div className="mt-3 flex flex-wrap gap-2"><VerifiedBadge at={d.provider.verifiedAt} /></div>
                </div>
              </div>
              <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_1fr]">
                <dl className="pub-card grid gap-3 p-5 text-sm">
                  <div><dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500">Practises at</dt><dd><Link className="font-semibold text-teal hover:underline" href={`/listing/${d.provider.id}`}>{d.provider.name}</Link><div>{[d.provider.address, d.provider.area, d.provider.city, d.provider.pincode].filter(Boolean).join(', ')}</div></dd></div>
                  {d.feeRupees > 0 && <div><dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500">Consultation fee</dt><dd>₹{d.feeRupees.toLocaleString('en-IN')} (set by the clinic)</dd></div>}
                  {d.workingHours.length > 0 && <div><dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500">Working hours</dt><dd>{hoursSummary(d.workingHours)}</dd></div>}
                  <div><dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500">Medical registration</dt><dd>{d.registration ? <>{d.registration.number}, {d.registration.council}<div className="text-xs text-amber-700">Provided by the clinic. Not yet checked against the medical council register.</div></> : 'Not provided'}</dd></div>
                  <div className="pt-2"><Actions p={d.provider} compact /></div>
                </dl>
                <div className="pub-card p-5">
                  <h2 className="font-bold">Open slots</h2>
                  {d.slots.length === 0 ? <p className="mt-2 text-sm text-slate-600">No open slots in the next 7 days. Call the clinic to ask.</p> : (
                    <ul className="mt-3 space-y-3">
                      {d.slots.slice(0, 4).map((day) => (
                        <li key={day.date}><div className="text-xs font-semibold text-slate-500">{dateNice(day.date)}</div>
                          <div className="mt-1 flex flex-wrap gap-1.5">{day.slots.slice(0, 8).map((s) => <Link key={s.startsAt} href={`/appointment/${d.provider.id}?doctor=${d.id}&at=${encodeURIComponent(s.startsAt)}`} className="rounded-lg border border-teal/30 px-2.5 py-1 text-xs font-semibold text-teal hover:bg-mint">{time12(s.time)}</Link>)}</div>
                        </li>
                      ))}
                    </ul>
                  )}
                  {d.slots.length > 0 && <Link href={`/appointment/${d.provider.id}?doctor=${d.id}`} className="pub-btn-primary mt-4"><Icon name="calendar" /> Book Appointment</Link>}
                </div>
              </div>
            </>
          )}
      </div>
    </PublicShell>
  );
}
