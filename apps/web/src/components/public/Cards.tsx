'use client';

import Link from 'next/link';
import { useState } from 'react';
import { addressLine, dateNice, ENQUIRY, profileHref, telLink, time12, waLink, type DoctorResult, type ProviderCard } from '@/lib/directory';
import { Icon } from './Icons';

/** Verified badge: only ever shown for listings the API returned, which are verified by definition. */
export function VerifiedBadge({ at }: { at: string }) {
  return (
    <span className="pub-chip" title={`Verified by the platform on ${new Date(at).toLocaleDateString('en-IN')}`}>
      <Icon name="shield" className="h-3.5 w-3.5" /> Verified listing
    </span>
  );
}

const CAT_ICON: Record<string, string> = { clinic: 'building', hospital: 'hospital', company: 'briefcase', finance: 'wallet' };

/**
 * Call, WhatsApp, Directions, Book and Details. An action is only shown when the verified record
 * has what it needs (a phone number, a WhatsApp number, an address or coordinates, open slots).
 */
export function Actions({ p, bookHref, compact = false }: { p: Pick<ProviderCard, 'id' | 'phone' | 'whatsapp' | 'directionsUrl'> & { bookable?: boolean }; bookHref?: string | null; compact?: boolean }) {
  const [wa, setWa] = useState(false);
  const tel = telLink(p.phone);
  return (
    <div className="flex flex-wrap gap-2">
      {bookHref && <Link href={bookHref} className="pub-btn-primary !px-3 !py-1.5 !text-xs"><Icon name="calendar" /> Book Appointment</Link>}
      {tel && <a href={tel} className="pub-action"><Icon name="phone" /> Call Now</a>}
      {p.whatsapp && <button type="button" onClick={() => setWa(true)} className="pub-action"><Icon name="whatsapp" /> WhatsApp</button>}
      {p.directionsUrl && <a href={p.directionsUrl} target="_blank" rel="noopener noreferrer" className="pub-action"><Icon name="directions" /> Get Directions</a>}
      {!compact && <Link href={profileHref(p)} className="pub-action"><Icon name="arrow" /> View Details</Link>}
      {wa && p.whatsapp && <WhatsAppDialog number={p.whatsapp} onClose={() => setWa(false)} />}
    </div>
  );
}

/** The visitor reads and edits the message, then opens WhatsApp themselves. Nothing is sent from here. */
export function WhatsAppDialog({ number, onClose }: { number: string; onClose: () => void }) {
  const [text, setText] = useState(ENQUIRY);
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="wa-title" className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" onClick={onClose}>
      <div className="pub-card w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <h2 id="wa-title" className="text-lg font-bold">Message on WhatsApp</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-1 hover:bg-mint"><Icon name="close" /></button>
        </div>
        <p className="mt-1 text-sm text-slate-600">To +{number}. Edit the message if you like; it is only sent when you press send in WhatsApp.</p>
        <label htmlFor="wa-text" className="sr-only">Message</label>
        <textarea id="wa-text" className="pub-input mt-3 h-28" value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} />
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="pub-btn-ghost" onClick={onClose}>Cancel</button>
          <a className="pub-btn-primary" href={waLink(number, text) ?? '#'} target="_blank" rel="noopener noreferrer" onClick={onClose}><Icon name="whatsapp" /> Open WhatsApp</a>
        </div>
      </div>
    </div>
  );
}

export function ProviderCardView({ p }: { p: ProviderCard }) {
  const healthcare = p.category === 'clinic' || p.category === 'hospital';
  const firstSlot = p.doctors.find((d) => d.nextAvailable);
  return (
    <article className="pub-card flex flex-col gap-4 p-5 transition hover:-translate-y-0.5">
      <div className="flex items-start gap-3">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-mint text-teal"><Icon name={CAT_ICON[p.category]} className="h-6 w-6" /></span>
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-bold leading-tight"><Link href={profileHref(p)} className="hover:text-teal">{p.name}</Link></h3>
          <div className="mt-0.5 text-xs text-slate-500">{p.category === 'hospital' ? 'Hospital' : p.kind}{p.distanceKm != null && ` · ${p.distanceKm} km away`}</div>
        </div>
        <VerifiedBadge at={p.verifiedAt} />
      </div>
      {p.description && <p className="line-clamp-2 text-sm text-slate-600">{p.description}</p>}
      <dl className="grid gap-1.5 text-sm text-slate-700">
        {(p.address || p.city) && <div className="flex gap-2"><Icon name="pin" className="mt-0.5 h-4 w-4 shrink-0 text-teal" /><span>{addressLine(p)}</span></div>}
        {p.openingHours && <div className="flex gap-2"><Icon name="clock" className="mt-0.5 h-4 w-4 shrink-0 text-teal" /><span>{p.openingHours}</span></div>}
        {firstSlot?.nextAvailable && <div className="flex gap-2"><Icon name="calendar" className="mt-0.5 h-4 w-4 shrink-0 text-teal" /><span>Next free: {dateNice(firstSlot.nextAvailable.date)}, {time12(firstSlot.nextAvailable.time)}</span></div>}
      </dl>
      {(p.services.length > 0 || (healthcare && p.specialties.length > 0)) && (
        <div className="flex flex-wrap gap-1.5">
          {(p.services.length ? p.services : p.specialties).slice(0, 5).map((s) => <span key={s} className="rounded-full border border-ink/10 px-2 py-0.5 text-[11px] text-slate-600">{s}</span>)}
        </div>
      )}
      <div className="mt-auto"><Actions p={p} bookHref={p.bookable ? `/appointment/${p.id}` : null} /></div>
    </article>
  );
}

export function DoctorCardView({ d }: { d: DoctorResult }) {
  const initials = d.name.replace(/^Dr\.?\s*/i, '').split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase();
  return (
    <article className="pub-card flex flex-col gap-4 p-5 transition hover:-translate-y-0.5">
      <div className="flex items-start gap-3">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-teal text-sm font-bold text-white" aria-hidden>{initials}</span>
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-bold leading-tight"><Link href={`/doctors/${d.id}`} className="hover:text-teal">{d.name}</Link></h3>
          <div className="mt-0.5 text-xs text-slate-500">{d.specialty} · {d.qualification}</div>
          <div className="mt-0.5 text-xs text-slate-500">{d.provider.name}{d.provider.city ? `, ${d.provider.city}` : ''}{d.provider.distanceKm != null && ` · ${d.provider.distanceKm} km`}</div>
        </div>
      </div>
      <dl className="grid gap-1.5 text-sm text-slate-700">
        {d.feeRupees > 0 && <div className="flex justify-between"><dt className="text-slate-500">Consultation fee (set by the clinic)</dt><dd className="font-semibold">₹{d.feeRupees.toLocaleString('en-IN')}</dd></div>}
        <div className="flex justify-between gap-2"><dt className="text-slate-500">Next available</dt><dd className="text-right font-semibold">{d.nextAvailable ? `${dateNice(d.nextAvailable.date)}, ${time12(d.nextAvailable.time)}` : 'No open slots this week'}</dd></div>
        {d.registration && <div className="text-xs text-slate-500">Reg. {d.registration.number}, {d.registration.council} <span className="text-amber-700">(as provided by the clinic; not checked against the council register)</span></div>}
      </dl>
      <div className="mt-auto">
        <Actions p={{ ...d.provider }} bookHref={d.nextAvailable ? `/appointment/${d.provider.id}?doctor=${d.id}` : null} compact />
        <Link href={`/doctors/${d.id}`} className="mt-2 inline-flex text-xs font-semibold text-teal hover:underline">View full profile →</Link>
      </div>
    </article>
  );
}

export function Skeleton({ n = 3 }: { n?: number }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: n }).map((_, i) => (
        <div key={i} className="pub-card animate-pulse space-y-3 p-5">
          <div className="flex gap-3"><div className="h-12 w-12 rounded-xl bg-mint" /><div className="flex-1 space-y-2"><div className="h-4 w-2/3 rounded bg-slate-100" /><div className="h-3 w-1/3 rounded bg-slate-100" /></div></div>
          <div className="h-3 w-full rounded bg-slate-100" /><div className="h-3 w-4/5 rounded bg-slate-100" /><div className="h-8 w-1/2 rounded-full bg-slate-100" />
        </div>
      ))}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="pub-card grid place-items-center gap-2 px-6 py-12 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-full bg-mint text-teal"><Icon name="search" className="h-6 w-6" /></span>
      <h3 className="text-lg font-bold">{title}</h3>
      <div className="max-w-md text-sm text-slate-600">{children}</div>
    </div>
  );
}
