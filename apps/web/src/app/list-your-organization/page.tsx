import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicShell } from '@/components/public/PublicShell';
import { Icon } from '@/components/public/Icons';

const KINDS = [
  ['stethoscope', 'Clinics and doctors', 'General, dental, skin, child, women’s health, eye, ENT, bones and joints, physiotherapy, Ayush and more.'],
  ['hospital', 'Hospitals', 'Multispeciality, general and specialty hospitals and their doctors.'],
  ['building', 'Diagnostic centres', 'Labs and scan centres.'],
  ['briefcase', 'Companies', 'Software, technology and professional services.'],
  ['wallet', 'Finance offices', 'Chartered accountants, tax consultants, accounting and advisory firms.'],
];

export const metadata: Metadata = { title: 'List your organization' };

export default function ListYourOrganization() {
  return (
    <PublicShell>
      <div className="mx-auto max-w-5xl px-4 pb-10 pt-10 sm:px-6">
        <div className="kicker !text-teal">For organisations</div>
        <h1 className="mt-3 text-5xl font-black tracking-tight">List your organization</h1>
        <p className="mt-3 max-w-2xl text-lg text-slate-600">Get a verified public profile with Call, WhatsApp, Directions and online booking, plus a workspace for appointments, a WhatsApp receptionist, reminders and billing.</p>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {KINDS.map(([i, t, d]) => <div key={t} className="pub-card p-5"><Icon name={i} className="h-6 w-6 text-teal" /><h2 className="mt-2 font-bold">{t}</h2><p className="mt-1 text-sm text-slate-600">{d}</p></div>)}
        </div>
        <h2 className="mt-12 text-2xl font-extrabold">How it works</h2>
        <ol className="mt-4 grid gap-3 md:grid-cols-2">
          {[
            ['Create your account', 'Sign up with your mobile number and choose your kind of organisation. You become its owner.'],
            ['Fill in your profile', 'In Settings → Public listing add your address, PIN code, map location, hours, services, description and public email. Add doctors or team members and their hours.'],
            ['Ask to be listed', 'Turn the listing on. It stays hidden while it waits for verification.'],
            ['We verify', 'Our team checks your address, phone and registration details. Healthcare providers need valid registration details for each doctor; companies and finance offices need their business details.'],
            ['You go live', 'Your profile appears in search. If you change any listed detail, it is hidden until we check it again, so visitors only see verified information.'],
            ['Manage bookings', 'Online bookings arrive in your workspace queue like any other appointment.'],
          ].map(([t, d], i) => (
            <li key={t} className="pub-card flex gap-3 p-4"><span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-teal text-xs font-bold text-white">{i + 1}</span><div><div className="font-bold">{t}</div><p className="text-sm text-slate-600">{d}</p></div></li>
          ))}
        </ol>
        <div className="mt-8 flex flex-wrap gap-3"><Link href="/login?register=1&as=business" className="pub-btn-primary">Create your account</Link><Link href="/login" className="pub-btn-ghost">I already have an account</Link></div>
        <p className="mt-4 text-xs text-slate-500">Only the owner of an organisation can publish its profile. Nobody can claim a doctor, clinic or company profile they do not run.</p>
      </div>
    </PublicShell>
  );
}
