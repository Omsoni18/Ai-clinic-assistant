import type { Metadata } from 'next';
import { Manrope } from 'next/font/google';
import './globals.css';
import { SessionProvider } from '@/lib/session';
import { LangProvider } from '@/lib/i18n';

// Downloaded at build time and served by this app, so browsers never call Google.
// Hindi and Gujarati letters fall back to the phone's own Noto fonts.
const manrope = Manrope({ subsets: ['latin'], display: 'swap', variable: '--font-manrope' });

export const metadata: Metadata = { title: 'Clinic Assistant', description: 'WhatsApp-first clinic assistant' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={manrope.variable}>
      <body>
        <LangProvider><SessionProvider>{children}</SessionProvider></LangProvider>
      </body>
    </html>
  );
}
