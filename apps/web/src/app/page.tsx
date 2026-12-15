'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CATEGORY_INFO, pub, type Featured } from '@/lib/directory';
import { DoctorCardView, ProviderCardView, Skeleton } from '@/components/public/Cards';
import { Icon } from '@/components/public/Icons';
import { MapView } from '@/components/public/MapView';
import { PublicShell } from '@/components/public/PublicShell';
import { SearchBar, useLocateMe } from '@/components/public/SearchBar';
import type { ProviderCard } from '@/lib/directory';

const CARDS = [
  { key: 'doctor', icon: 'stethoscope' },
  { key: 'hospital', icon: 'hospital' },
  { key: 'clinic', icon: 'building' },
  { key: 'company', icon: 'briefcase' },
  { key: 'finance', icon: 'wallet' },
  { key: 'nearby', icon: 'pin' },
] as const;

const FAQ = [
  ['Do I need an account to search?', 'No. Anyone can search, read profiles, call, message on WhatsApp and get directions without signing in. You sign in with your mobile number only when you confirm a booking.'],
  ['Are the listings verified?', 'Every listing you see has been checked by the platform team. If an organisation changes its address, phone or other details, its listing is hidden until it is checked again. Doctors’ registration numbers are shown as the clinic provided them; the platform does not yet check them against the medical council register, and each profile says so.'],
  ['Can the assistant tell me which medicine to take?', 'No. The assistant only helps you find and contact doctors, clinics, hospitals and other providers, and book appointments. It never diagnoses, recommends medicines, doses or treatments. Please speak to a qualified doctor. In an emergency call 108 or 112.'],
  ['Is my location shared?', 'Only if you press “use my location”. Your browser asks you first, and we round it to about a kilometre before searching. It is never shown to anyone.'],
  ['How does my organisation get listed?', 'Sign up, open Settings → Public listing, add your details and ask to be listed. The platform team verifies the details before the listing goes live.'],
];

export default function Home() {
  const [f, setF] = useState<Featured | null>(null);
  const [failed, setFailed] = useState(false);
  const [near, setNear] = useState<{ at: { lat: number; lng: number }; list: ProviderCard[] } | null>(null);
  const { locate, busy, error } = useLocateMe();

  useEffect(() => { pub<Featured>('/directory/featured').then(setF).catch(() => setFailed(true)); }, []);

  const findNearby = async () => {
    const at = await locate();
    if (!at) return;
    const r = await pub<{ results: ProviderCard[] }>(`/directory/search?lat=${at.lat}&lng=${at.lng}&radiusKm=25&pageSize=12`).catch(() => ({ results: [] }));
    setNear({ at, list: r.results });
  };

  return (
    <PublicShell>
      {/* Hero */}
      <section className="relative overflow-hidden">
        <div className="pointer-events-none absolute -right-40 -top-40 h-[34rem] w-[34rem] rounded-full bg-mint blur-3xl" aria-hidden />
        <div className="pointer-events-none absolute -left-32 top-40 h-[22rem] w-[22rem] rounded-full bg-lavender-soft blur-3xl" aria-hidden />
        <div className="relative mx-auto grid max-w-7xl gap-10 px-4 pb-10 pt-12 sm:px-6 lg:grid-cols-[1.25fr_0.75fr] lg:pt-20">
          <div className="animate-rise">
            <span className="pub-chip"><Icon name="shield" className="h-3.5 w-3.5" /> Verified providers · free to search</span>
            <h1 className="mt-5 text-[2.7rem] font-black leading-[0.95] tracking-[-0.045em] sm:text-6xl lg:text-[5.2rem]">
              Your Health.<br />Your Services.<br /><span className="text-teal">All Connected.</span>
            </h1>
            <p className="mt-6 max-w-2xl text-lg text-slate-600">Discover trusted doctors, hospitals, clinics, companies and finance professionals. Explore services, find nearby providers, book appointments and connect directly.</p>
            <div className="mt-6 flex flex-wrap gap-3">
              <a href="#services" className="pub-btn-ghost !py-2.5">Explore Services</a>
              <Link href="/doctors" className="pub-btn-primary !py-2.5"><Icon name="stethoscope" /> Find a Doctor</Link>
            </div>
          </div>
          <HeroArt />
        </div>
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <SearchBar big />
        </div>
      </section>

      {/* Six cards */}
      <section id="services" className="mx-auto max-w-7xl scroll-mt-24 px-4 pt-16 sm:px-6">
        <SectionHead kicker="Explore" title="What are you looking for?" />
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {CARDS.map(({ key, icon }, i) => {
            const c = CATEGORY_INFO[key];
            const count = key === 'nearby' || key === 'doctor' ? null : f?.counts[key];
            return (
              <Link key={key} href={c.href} className="group pub-card relative flex flex-col gap-3 overflow-hidden p-6 transition duration-200 hover:-translate-y-1 hover:border-teal/40 animate-rise" style={{ animationDelay: `${i * 0.05}s` }}>
                <span className="grid h-12 w-12 place-items-center rounded-xl bg-mint text-teal transition group-hover:bg-teal group-hover:text-white"><Icon name={icon} className="h-6 w-6" /></span>
                <h3 className="text-xl font-extrabold tracking-tight">{c.title}</h3>
                <p className="text-sm text-slate-600">{c.blurb}</p>
                <span className="mt-auto inline-flex items-center gap-1 text-sm font-semibold text-teal">{c.cta} <Icon name="arrow" className="h-4 w-4 transition group-hover:translate-x-1" /></span>
                {count != null && count > 0 && <span className="absolute right-5 top-5 text-xs text-slate-500">{count} verified</span>}
              </Link>
            );
          })}
        </div>
      </section>

      {/* Public access */}
      <section className="mx-auto max-w-7xl px-4 pt-16 sm:px-6">
        <div className="grid gap-6 rounded-3xl bg-teal-deep p-8 text-white sm:p-10 lg:grid-cols-[1fr_1.2fr] lg:items-center">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.16em] text-mint-strong"><span className="h-2 w-2 rounded-full bg-mint-strong" /> Public access</span>
            <h2 className="mt-4 text-3xl font-extrabold tracking-tight sm:text-4xl">Explore Without Signing In</h2>
            <p className="mt-3 text-white/75">Browse doctors, clinics, hospitals and professional service providers without creating an account.</p>
          </div>
          <ul className="grid gap-2 sm:grid-cols-2">
            {['Search', 'Browse', 'View public profiles', 'View approved contact information', 'View provider locations', 'Call', 'Open WhatsApp', 'Get directions'].map((x) => (
              <li key={x} className="flex items-center gap-2 rounded-xl bg-white/5 px-3 py-2 text-sm"><Icon name="check" className="h-4 w-4 text-mint-strong" /> {x}</li>
            ))}
          </ul>
        </div>
      </section>

      {/* Featured, only from real verified records */}
      {!f && !failed && <div className="mx-auto max-w-7xl px-4 pt-16 sm:px-6"><Skeleton /></div>}
      {f && (
        <>
          <Featured title="Featured verified doctors" href="/doctors" show={f.doctors.length > 0}>{f.doctors.map((d) => <DoctorCardView key={d.id} d={d} />)}</Featured>
          <Featured title="Featured hospitals" href="/hospitals" show={f.hospitals.length > 0}>{f.hospitals.map((p) => <ProviderCardView key={p.id} p={p} />)}</Featured>
          <Featured title="Featured clinics" href="/clinics" show={f.clinics.length > 0}>{f.clinics.map((p) => <ProviderCardView key={p.id} p={p} />)}</Featured>
          <Featured title="Featured companies" href="/companies" show={f.companies.length > 0}>{f.companies.map((p) => <ProviderCardView key={p.id} p={p} />)}</Featured>
          <Featured title="Featured finance offices" href="/finance" show={f.finance.length > 0}>{f.finance.map((p) => <ProviderCardView key={p.id} p={p} />)}</Featured>
          {[f.doctors, f.hospitals, f.clinics, f.companies, f.finance].every((x) => x.length === 0) && (
            <section className="mx-auto max-w-7xl px-4 pt-16 sm:px-6">
              <div className="pub-card p-8 text-center">
                <h2 className="text-2xl font-extrabold">Verified listings are on their way</h2>
                <p className="mx-auto mt-2 max-w-xl text-slate-600">No organisation has completed verification yet, so there is nothing to feature. We never show sample or made-up providers. Run a clinic, hospital, company or finance office? List it now.</p>
                <Link href="/list-your-organization" className="pub-btn-primary mt-5">List Your Organization</Link>
              </div>
            </section>
          )}
        </>
      )}

      {/* Nearby with map */}
      <section className="mx-auto max-w-7xl px-4 pt-16 sm:px-6">
        <SectionHead kicker="Near you" title="Nearby services" action={<Link href="/nearby" className="pub-btn-ghost">Open nearby search</Link>} />
        {!near ? (
          <div className="pub-card mt-6 grid gap-4 p-6 sm:grid-cols-[1fr_auto] sm:items-center">
            <p className="text-slate-600">See verified providers around you on a map. Your browser asks before sharing your location, and we use it rounded to about a kilometre.</p>
            <button className="pub-btn-primary" onClick={findNearby} disabled={busy}><Icon name="locate" /> {busy ? 'Finding you…' : 'Show providers near me'}</button>
            {error && <p className="text-sm text-red-700 sm:col-span-2">{error}</p>}
          </div>
        ) : near.list.length === 0 ? (
          <div className="pub-card mt-6 p-6 text-slate-600">No verified providers within 25 km yet. Try <Link className="text-teal underline" href="/search">searching by city</Link>.</div>
        ) : (
          <div className="mt-6 grid gap-4 lg:grid-cols-[1.3fr_1fr]">
            <MapView providers={near.list} center={near.at} />
            <div className="grid max-h-[420px] gap-3 overflow-y-auto pr-1">{near.list.map((p) => <ProviderCardView key={p.id} p={p} />)}</div>
          </div>
        )}
      </section>

      {/* How it works */}
      <section className="mx-auto max-w-7xl px-4 pt-20 sm:px-6">
        <SectionHead kicker="How it works" title="Find, connect, book" />
        <ol className="mt-6 grid gap-4 md:grid-cols-4">
          {[
            ['search', 'Search', 'By name, specialty, service, city, area or PIN code.'],
            ['shield', 'Compare verified details', 'Addresses, timings, fees and services checked by our team.'],
            ['phone', 'Connect directly', 'Call, WhatsApp or get directions in one tap.'],
            ['calendar', 'Book a time', 'Pick an open slot and confirm with your mobile number.'],
          ].map(([icon, t, d], i) => (
            <li key={t} className="pub-card p-5">
              <div className="flex items-center gap-3"><span className="text-3xl font-black text-mint-strong">0{i + 1}</span><Icon name={icon} className="h-6 w-6 text-teal" /></div>
              <h3 className="mt-3 font-bold">{t}</h3>
              <p className="mt-1 text-sm text-slate-600">{d}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* Register */}
      <section className="mx-auto max-w-7xl px-4 pt-20 sm:px-6">
        <div className="grid gap-8 rounded-3xl border border-teal/20 bg-mint p-8 sm:p-10 lg:grid-cols-[1.2fr_1fr] lg:items-center">
          <div>
            <div className="kicker !text-teal">For organisations</div>
            <h2 className="mt-3 text-3xl font-extrabold tracking-tight sm:text-4xl">Register your organization</h2>
            <p className="mt-3 text-slate-700">Clinics, hospitals, diagnostic centres, companies and finance offices get a verified public profile, online bookings, a WhatsApp receptionist, reminders and billing in one workspace.</p>
            <div className="mt-5 flex flex-wrap gap-3">
              <Link href="/list-your-organization" className="pub-btn-primary">List Your Organization</Link>
              <Link href="/login?register=1" className="pub-btn-ghost">Create an account</Link>
            </div>
          </div>
          <ul className="grid gap-2 text-sm">
            {['Sign up with your mobile number', 'Add your address, hours, services and team', 'Ask to be listed', 'Our team verifies your details', 'Your profile goes live; edits are re-checked'].map((x, i) => (
              <li key={x} className="flex items-center gap-3 rounded-xl bg-white px-4 py-3"><span className="grid h-6 w-6 place-items-center rounded-full bg-teal text-xs font-bold text-white">{i + 1}</span>{x}</li>
            ))}
          </ul>
        </div>
      </section>

      {/* FAQ */}
      <section className="mx-auto max-w-4xl px-4 pt-20 sm:px-6">
        <SectionHead kicker="FAQ" title="Questions people ask" />
        <div className="mt-6 divide-y divide-ink/10 rounded-2xl border border-ink/10 bg-white">
          {FAQ.map(([q, a]) => (
            <details key={q} className="group p-5">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-semibold">{q}<span className="text-teal transition group-open:rotate-45">+</span></summary>
              <p className="mt-2 text-sm text-slate-600">{a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* Contact */}
      <section id="contact" className="mx-auto max-w-7xl px-4 pt-20 sm:px-6">
        <div className="pub-card grid gap-6 p-8 md:grid-cols-[1fr_auto] md:items-center">
          <div>
            <h2 className="text-2xl font-extrabold tracking-tight">Contact us</h2>
            <p className="mt-1 text-slate-600">Questions about listing your organisation, a listing that looks wrong, or your account.</p>
          </div>
          <Link href="/contact" className="pub-btn-primary">Contact Us</Link>
        </div>
      </section>
    </PublicShell>
  );
}

function SectionHead({ kicker, title, action }: { kicker: string; title: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <div className="kicker !text-teal">{kicker}</div>
        <h2 className="mt-2 text-3xl font-extrabold tracking-tight sm:text-4xl">{title}</h2>
      </div>
      {action}
    </div>
  );
}

function Featured({ title, href, show, children }: { title: string; href: string; show: boolean; children: React.ReactNode }) {
  if (!show) return null;
  return (
    <section className="mx-auto max-w-7xl px-4 pt-16 sm:px-6">
      <SectionHead kicker="Verified" title={title} action={<Link href={href} className="pub-btn-ghost">See all</Link>} />
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
    </section>
  );
}

/** Illustration: an example of the assistant at work. Labelled as an example; shows no real provider. */
function HeroArt() {
  return (
    <div className="relative hidden lg:block" aria-hidden>
      <div className="pub-card absolute right-0 top-2 w-[86%] rotate-[2deg] p-5">
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-full bg-teal text-white"><Icon name="stethoscope" className="h-5 w-5" /></span>
          <div><div className="h-3 w-32 rounded bg-slate-200" /><div className="mt-2 h-2.5 w-20 rounded bg-slate-100" /></div>
          <span className="pub-chip ml-auto">Verified</span>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2">{['10:00', '10:30', '11:00'].map((t) => <span key={t} className="rounded-lg border border-teal/30 py-1.5 text-center text-xs font-semibold text-teal">{t}</span>)}</div>
        <div className="mt-4 flex gap-2"><span className="pub-btn-primary !px-3 !py-1.5 !text-xs">Book</span><span className="pub-action">Call</span><span className="pub-action">WhatsApp</span></div>
      </div>
      <div className="absolute bottom-0 left-0 w-[78%] -rotate-[2deg] rounded-2xl border border-lavender/30 bg-white p-4 shadow-xl">
        <div className="flex items-center gap-2 text-xs font-semibold text-lavender"><Icon name="spark" /> Assistant · example</div>
        <div className="mt-3 ml-auto w-fit rounded-2xl bg-teal px-3 py-2 text-xs text-white">Dentist near me tomorrow?</div>
        <div className="mt-2 w-fit max-w-[90%] rounded-2xl bg-lavender-soft px-3 py-2 text-xs">Here are verified dentists near you with open slots tomorrow. Tap one to book.</div>
      </div>
      <div className="h-[23rem]" />
    </div>
  );
}
