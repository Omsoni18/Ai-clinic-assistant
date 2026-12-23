import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';
import { SessionProvider } from '@/lib/session';
import { LangProvider } from '@/lib/i18n';

// Downloaded at build time and served by this app, so browsers never call Google.
// Hindi and Gujarati letters fall back to the phone's own Noto fonts.
const inter = Inter({ subsets: ['latin'], display: 'swap', variable: '--font-inter' });

export const metadata: Metadata = { title: { default: 'AI Clinic Assistant', template: '%s · AI Clinic Assistant' }, description: 'Discover trusted doctors, hospitals, clinics, companies and finance professionals. Explore services, find nearby providers, book appointments and connect directly.' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body>
        <LangProvider><SessionProvider>{children}</SessionProvider></LangProvider>
      </body>
    </html>
  );
}
