import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicShell } from '@/components/public/PublicShell';

export const metadata: Metadata = { title: 'About us' };

export default function About() {
  return (
    <PublicShell>
      <article className="mx-auto max-w-3xl px-4 pb-10 pt-10 sm:px-6">
        <div className="kicker !text-teal">About us</div>
        <h1 className="mt-3 text-5xl font-black tracking-tight">One place to find and reach trusted providers</h1>
        <div className="mt-6 space-y-4 text-lg text-slate-700">
          <p>AI Clinic Assistant connects people with verified doctors, clinics, hospitals, diagnostic centres, companies and finance offices, and gives those organisations one workspace for bookings, a WhatsApp receptionist, reminders, records and billing.</p>
          <p>Visitors search and contact providers without an account. Organisations appear only after our team checks their details, and any change to a listing is checked again before it is shown.</p>
          <h2 className="pt-4 text-2xl font-extrabold">What our assistant will never do</h2>
          <p>Our AI helps you find providers and book appointments. It does not diagnose, recommend medicines, doses, supplements or treatments, or tell anyone to start or stop a medicine. This is enforced by our servers, not only by instructions to the AI. Prescriptions are written and signed by doctors in their own secure workspace.</p>
          <p>In an emergency, call <a href="tel:108" className="font-bold text-teal">108</a> or <a href="tel:112" className="font-bold text-teal">112</a>.</p>
        </div>
        <div className="mt-8 flex gap-3"><Link href="/search" className="pub-btn-primary">Start searching</Link><Link href="/list-your-organization" className="pub-btn-ghost">List your organization</Link></div>
      </article>
    </PublicShell>
  );
}
