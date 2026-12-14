import type { Metadata } from 'next';
import { Inter, Instrument_Serif } from 'next/font/google';
import './globals.css';
import { SessionProvider } from '@/lib/session';
import { LangProvider } from '@/lib/i18n';

// Downloaded at build time and served by this app, so browsers never call Google.
// Hindi and Gujarati letters fall back to the phone's own Noto fonts.
const inter = Inter({ subsets: ['latin'], display: 'swap', variable: '--font-inter' });
// Elegant serif for big headings only.
const serif = Instrument_Serif({ subsets: ['latin'], weight: '400', style: ['normal', 'italic'], display: 'swap', variable: '--font-serif-display' });

export const metadata: Metadata = { title: 'Clinic Assistant', description: 'WhatsApp-first clinic assistant' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${serif.variable}`}>
      <body>
        <LangProvider><SessionProvider>{children}</SessionProvider></LangProvider>
      </body>
    </html>
  );
}
