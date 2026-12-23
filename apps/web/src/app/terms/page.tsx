import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicShell } from '@/components/public/PublicShell';

/** How the platform works, in plain words. The operator should have it reviewed before launch. */
export const metadata: Metadata = { title: 'Terms' };

export default function Terms() {
  return (
    <PublicShell>
      <article className="mx-auto max-w-3xl px-4 pb-10 pt-10 sm:px-6">
        <div className="kicker !text-teal">Terms of use</div>
        <h1 className="mt-3 text-5xl font-black tracking-tight">Using AI Clinic Assistant</h1>
        <div className="mt-6 space-y-4 text-slate-700">
          <p>AI Clinic Assistant is a directory and booking service. Doctors, clinics, hospitals, diagnostic centres, companies and finance offices listed here provide their own services and are responsible for them.</p>
          <p>Listings appear only after the platform checks the details the organisation gave. A changed listing is hidden until it is checked again. We cannot guarantee that every detail stays correct; please confirm important details with the provider.</p>
          <p>You sign in with a one-time code sent to your mobile number. Book only for yourself or for family who use the same number, and cancel appointments you cannot keep.</p>
          <p>The website assistant helps you find and contact providers. It does not give medical advice, diagnoses, prescriptions or treatment recommendations. In an emergency call <a href="tel:108" className="font-bold text-teal">108</a> or <a href="tel:112" className="font-bold text-teal">112</a>.</p>
          <p>WhatsApp buttons open WhatsApp with a draft message. Nothing is sent until you press send in WhatsApp. Messages you send there are between you and the provider.</p>
          <p>Questions: see <Link href="/contact" className="text-teal underline">Contact</Link>.</p>
        </div>
      </article>
    </PublicShell>
  );
}
