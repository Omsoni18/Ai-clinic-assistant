import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicShell } from '@/components/public/PublicShell';
import { Icon } from '@/components/public/Icons';

/** Platform contact. The address is set with NEXT_PUBLIC_SUPPORT_EMAIL; nothing is shown until it is. */
export const metadata: Metadata = { title: 'Contact us' };

export default function Contact() {
  const email = process.env.NEXT_PUBLIC_SUPPORT_EMAIL;
  const phone = process.env.NEXT_PUBLIC_SUPPORT_PHONE;
  return (
    <PublicShell>
      <div className="mx-auto max-w-3xl px-4 pb-10 pt-10 sm:px-6">
        <div className="kicker !text-teal">Contact us</div>
        <h1 className="mt-3 text-5xl font-black tracking-tight">How can we help?</h1>
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <div className="pub-card p-5">
            <h2 className="font-bold">Questions about a provider or an appointment</h2>
            <p className="mt-1 text-sm text-slate-600">Contact the provider directly from their profile: Call, WhatsApp or Directions. We do not handle their bookings or payments.</p>
            <Link href="/search" className="pub-btn-ghost mt-3">Find the provider</Link>
          </div>
          <div className="pub-card p-5">
            <h2 className="font-bold">Platform support, listings and accounts</h2>
            {email || phone ? (
              <ul className="mt-2 space-y-1 text-sm">
                {email && <li className="flex items-center gap-2"><Icon name="mail" className="h-4 w-4 text-teal" /><a className="text-teal underline" href={`mailto:${email}`}>{email}</a></li>}
                {phone && <li className="flex items-center gap-2"><Icon name="phone" className="h-4 w-4 text-teal" /><a className="text-teal underline" href={`tel:${phone.replace(/[^\d+]/g, '')}`}>{phone}</a></li>}
              </ul>
            ) : <p className="mt-1 text-sm text-slate-600">Signed-in organisations can raise a support ticket from their workspace.</p>}
          </div>
        </div>
        <p className="mt-8 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-900">Medical emergency? Call <a href="tel:108" className="font-bold underline">108</a> or <a href="tel:112" className="font-bold underline">112</a> now.</p>
      </div>
    </PublicShell>
  );
}
