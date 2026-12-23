import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicShell } from '@/components/public/PublicShell';

/** What the platform does with personal data, as the app actually works. */
export const metadata: Metadata = { title: 'Privacy' };

export default function Privacy() {
  return (
    <PublicShell>
      <article className="mx-auto max-w-3xl px-4 pb-10 pt-10 sm:px-6">
        <div className="kicker !text-teal">Privacy</div>
        <h1 className="mt-3 text-5xl font-black tracking-tight">Your information</h1>
        <div className="mt-6 space-y-4 text-slate-700">
          <p>Browsing and searching need no account. When you book, we keep your mobile number and the name you give, and share them only with the provider you booked.</p>
          <p>Records a provider already holds for your number stay hidden in your dashboard until you confirm they are yours. You can unlink them at any time, and you can see who opened them.</p>
          <p>Sign-in uses one-time codes. Sessions end after a period without use, and every sign-in and record view is logged to protect you.</p>
          <p>Where a provider answers WhatsApp through this platform, the messages with your number since you joined are shown in your dashboard. Messages in your own WhatsApp app are not read by us.</p>
          <p>For a copy or removal of your data, ask the provider that holds it, or <Link href="/contact" className="text-teal underline">contact us</Link>.</p>
        </div>
      </article>
    </PublicShell>
  );
}
