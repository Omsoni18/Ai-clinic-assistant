'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { pub, dateNice, hoursSummary, time12, addressLine, type ProviderPage } from '@/lib/directory';
import { Actions, Empty, Skeleton, VerifiedBadge } from '@/components/public/Cards';
import { Icon } from '@/components/public/Icons';
import { MapView } from '@/components/public/MapView';
import { PublicShell } from '@/components/public/PublicShell';
import { useWhatsAppTarget } from '@/components/FloatingWhatsApp';

/** Public profile of a verified clinic, hospital, company or finance office. */
export default function ListingPage() {
  const { id } = useParams<{ id: string }>();
  const [p, setP] = useState<ProviderPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { pub<ProviderPage>(`/directory/providers/${id}`).then(setP).catch((e) => setError(e.message)); }, [id]);

  return (
    <PublicShell>
      <div className="mx-auto max-w-6xl px-4 pb-10 pt-8 sm:px-6">
        {error ? <Empty title="Listing not found">This provider is not listed or is waiting for verification. <Link className="text-teal underline" href="/search">Search all providers</Link></Empty>
          : !p ? <Skeleton n={2} /> : <Profile p={p} />}
      </div>
    </PublicShell>
  );
}

function Profile({ p }: { p: ProviderPage }) {
  useWhatsAppTarget(p.whatsapp, p.name);
  const healthcare = p.category === 'clinic' || p.category === 'hospital';
  const staffWord = healthcare ? 'Doctors' : p.category === 'finance' ? 'Professionals' : 'Team';
  return (
    <>
      <nav className="text-xs text-slate-500" aria-label="Breadcrumb"><Link href="/" className="hover:text-teal">Home</Link> / <Link href={`/${p.category === 'finance' ? 'finance' : p.category === 'company' ? 'companies' : p.category === 'hospital' ? 'hospitals' : 'clinics'}`} className="hover:text-teal">{p.category === 'finance' ? 'Finance offices' : p.category === 'company' ? 'Companies' : p.category === 'hospital' ? 'Hospitals' : 'Clinics'}</Link> / {p.name}</nav>
      <header className="mt-4 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <div>
          <div className="flex flex-wrap items-center gap-2"><span className="pub-chip">{p.category === 'hospital' ? p.facilityLabel : p.kind}</span><VerifiedBadge at={p.verifiedAt} /></div>
          <h1 className="mt-3 text-4xl font-black tracking-tight sm:text-5xl">{p.name}</h1>
          {p.description && <p className="mt-3 max-w-2xl text-slate-600">{p.description}</p>}
          <div className="mt-5"><Actions p={p} bookHref={p.bookable ? `/appointment/${p.id}` : null} compact /></div>
        </div>
        <dl className="pub-card grid gap-3 p-5 text-sm">
          {(p.address || p.city) && <Row icon="pin" label="Address">{addressLine(p)}</Row>}
          {p.phone && <Row icon="phone" label="Phone"><a href={`tel:${p.phone.replace(/[^\d+]/g, '')}`} className="text-teal hover:underline">{p.phone}</a></Row>}
          {p.whatsapp && <Row icon="whatsapp" label="WhatsApp">+{p.whatsapp}</Row>}
          {p.email && <Row icon="mail" label="Email"><a href={`mailto:${p.email}`} className="text-teal hover:underline">{p.email}</a></Row>}
          {p.openingHours && <Row icon="clock" label="Working hours">{p.openingHours}</Row>}
          {p.website && <Row icon="globe" label="Website"><a href={p.website} target="_blank" rel="noopener noreferrer nofollow" className="text-teal hover:underline">{p.website.replace(/^https?:\/\//, '')}</a></Row>}
          {p.location && <Row icon="map" label="Map coordinates">{p.location.lat.toFixed(5)}, {p.location.lng.toFixed(5)}</Row>}
        </dl>
      </header>

      {p.services.length > 0 && (
        <section className="mt-10">
          <h2 className="text-xl font-extrabold">Services</h2>
          <ul className="mt-3 flex flex-wrap gap-2">{p.services.map((s) => <li key={s} className="rounded-full border border-teal/20 bg-white px-3 py-1 text-sm">{s}</li>)}</ul>
        </section>
      )}

      <section className="mt-10">
        <h2 className="text-xl font-extrabold">{staffWord} and availability</h2>
        {p.doctors.length === 0 ? <p className="mt-2 text-sm text-slate-600">No team members listed yet.</p> : (
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {p.doctors.map((d) => {
              const days = p.slots[d.id] ?? [];
              return (
                <article key={d.id} className="pub-card p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="font-bold">{healthcare ? <Link href={`/doctors/${d.id}`} className="hover:text-teal">{d.name}</Link> : d.name}</h3>
                      <div className="text-xs text-slate-500">{d.role} · {d.specialty}{d.qualification ? ` · ${d.qualification}` : ''}</div>
                    </div>
                    {d.feeRupees > 0 && <div className="text-right text-sm"><div className="font-bold">₹{d.feeRupees.toLocaleString('en-IN')}</div><div className="text-[11px] text-slate-500">fee set by {healthcare ? 'clinic' : 'office'}</div></div>}
                  </div>
                  {d.registration && <p className="mt-2 text-xs text-slate-500">Reg. {d.registration.number}, {d.registration.council}: as provided by the clinic, not yet checked against the council register.</p>}
                  {(p.hours[d.id] ?? []).length > 0 && <p className="mt-2 text-xs text-slate-600">Hours: {hoursSummary(p.hours[d.id] ?? [])}</p>}
                  <div className="mt-3 text-sm">{days.length ? `Next: ${dateNice(days[0].date)}, ${time12(days[0].slots[0].time)} · ${days.reduce((n, x) => n + x.slots.length, 0)} open slots this week` : 'No open slots in the next 7 days'}</div>
                  {days.length > 0 && <Link href={`/appointment/${p.id}?doctor=${d.id}`} className="pub-btn-primary mt-3 !px-3 !py-1.5 !text-xs"><Icon name="calendar" /> Book Appointment</Link>}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {p.location && (
        <section className="mt-10">
          <h2 className="text-xl font-extrabold">Location</h2>
          <div className="mt-4"><MapView providers={[p]} className="h-[320px]" /></div>
        </section>
      )}
    </>
  );
}

function Row({ icon, label, children }: { icon: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3"><Icon name={icon} className="mt-0.5 h-4 w-4 shrink-0 text-teal" /><div><dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500">{label}</dt><dd>{children}</dd></div></div>
  );
}
