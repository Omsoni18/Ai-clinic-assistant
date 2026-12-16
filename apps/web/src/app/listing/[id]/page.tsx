'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { pub, dateNice, enquiryFor, hoursSummary, phoneNice, time12, addressLine, type ProviderPage, type PublicContact } from '@/lib/directory';
import { Actions, ContactList, Empty, NumberVerified, Skeleton, VerifiedBadge } from '@/components/public/Cards';
import { Icon } from '@/components/public/Icons';
import { MapView } from '@/components/public/MapView';
import { PublicShell } from '@/components/public/PublicShell';
import { useWhatsAppTarget } from '@/components/FloatingWhatsApp';
import { safeHref } from '@/lib/safe-url';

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

/** First verified phone and WhatsApp in a list of contacts (main one first). */
function firstNumbers(list: PublicContact[]) {
  const wa = list.find((c) => c.isPrimary && c.whatsapp) ?? list.find((c) => c.purpose === 'whatsapp_appointments' && c.whatsapp) ?? list.find((c) => c.whatsapp);
  return { phone: list.find((c) => c.phone)?.phone ?? null, whatsapp: wa?.whatsapp?.replace(/\D/g, '') ?? null };
}

function Profile({ p }: { p: ProviderPage }) {
  const healthcare = p.category === 'clinic' || p.category === 'hospital';
  // The visitor picks the organisation or one of its branches; each uses only its own numbers.
  const [branchId, setBranchId] = useState('');
  const branch = p.branches?.find((b) => b.id === branchId) ?? null;
  const contacts = useMemo(() => (branch ? branch.contacts ?? [] : p.contacts ?? []), [branch, p.contacts]);
  const nums = branch ? firstNumbers(contacts) : { phone: p.phone, whatsapp: p.whatsapp };
  const enquiry = enquiryFor({ name: p.name, kind: p.category, branch: branch?.name });
  useWhatsAppTarget(nums.whatsapp, branch ? `${p.name} (${branch.name})` : p.name);
  const staffWord = healthcare ? 'Doctors' : p.category === 'finance' ? 'Professionals' : 'Team';
  return (
    <>
      <nav className="text-xs text-slate-500" aria-label="Breadcrumb"><Link href="/" className="hover:text-teal">Home</Link> / <Link href={`/${p.category === 'finance' ? 'finance' : p.category === 'company' ? 'companies' : p.category === 'hospital' ? 'hospitals' : 'clinics'}`} className="hover:text-teal">{p.category === 'finance' ? 'Finance offices' : p.category === 'company' ? 'Companies' : p.category === 'hospital' ? 'Hospitals' : 'Clinics'}</Link> / {p.name}</nav>
      <header className="mt-4 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <div>
          <div className="flex flex-wrap items-center gap-2"><span className="pub-chip">{p.category === 'hospital' ? p.facilityLabel : p.kind}</span><VerifiedBadge at={p.verifiedAt} /></div>
          <h1 className="mt-3 text-4xl font-black tracking-tight sm:text-5xl">{p.name}</h1>
          {p.description && <p className="mt-3 max-w-2xl text-slate-600">{p.description}</p>}
          <div className="mt-5"><Actions p={{ ...p, ...nums }} bookHref={p.bookable ? `/appointment/${p.id}` : null} enquiry={enquiry} compact /></div>
        </div>
        <dl className="pub-card grid gap-3 p-5 text-sm">
          {(p.address || p.city) && <Row icon="pin" label="Address">{addressLine(p)}</Row>}
          {nums.phone && <Row icon="phone" label={branch ? `Phone (${branch.name})` : 'Phone'}><a href={`tel:${nums.phone}`} className="text-teal hover:underline">{phoneNice(nums.phone)}</a><NumberVerified /></Row>}
          {nums.whatsapp && <Row icon="whatsapp" label={branch ? `WhatsApp (${branch.name})` : 'WhatsApp'}>{phoneNice(nums.whatsapp)}<NumberVerified /></Row>}
          {p.email && <Row icon="mail" label="Email"><a href={`mailto:${p.email}`} className="text-teal hover:underline">{p.email}</a></Row>}
          {p.openingHours && <Row icon="clock" label="Working hours">{p.openingHours}</Row>}
          {safeHref(p.website) && <Row icon="globe" label="Website"><a href={safeHref(p.website)} target="_blank" rel="noopener noreferrer nofollow" className="text-teal hover:underline">{(p.website ?? '').replace(/^https?:\/\//, '')}</a></Row>}
          {p.location && <Row icon="map" label="Map coordinates">{p.location.lat.toFixed(5)}, {p.location.lng.toFixed(5)}</Row>}
        </dl>
      </header>

      <section className="mt-10" aria-labelledby="contact-h">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id="contact-h" className="text-xl font-extrabold">Contact {branch ? branch.name : p.name}</h2>
          {(p.branches?.length ?? 0) > 0 && (
            <label className="text-sm"><span className="mr-2 text-slate-500">Branch</span>
              <select className="pub-input inline-block w-auto" value={branchId} onChange={(e) => setBranchId(e.target.value)} data-testid="branch-select">
                <option value="">Main ({p.city ?? 'head office'})</option>
                {p.branches!.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
          )}
        </div>
        {branch?.address && <p className="mt-1 text-sm text-slate-600">{branch.address}</p>}
        <p className="mt-1 text-xs text-slate-500">These numbers are registered and managed by {p.name}{branch ? ` for its ${branch.name} branch` : ''}. You contact them directly.</p>
        <div className="mt-4"><ContactList contacts={contacts} enquiry={enquiry} empty={branch ? 'This branch has not published its own phone or WhatsApp number yet. Choose "Main" to see the main contacts.' : 'This provider has not published a verified phone or WhatsApp number yet.'} /></div>
      </section>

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
                  {d.contact?.source === 'doctor' && (d.contact.phone || d.contact.whatsapp) && <p className="mt-2 text-xs text-slate-600">Direct: {[d.contact.phone && `phone ${phoneNice(d.contact.phone)}`, d.contact.whatsapp && `WhatsApp ${phoneNice(d.contact.whatsapp)}`].filter(Boolean).join(' · ')}</p>}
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
