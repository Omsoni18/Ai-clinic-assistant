import type { Metadata } from 'next';
import './globals.css';
import { SessionProvider } from '@/lib/session';
import { LangProvider } from '@/lib/i18n';

export const metadata: Metadata = { title: 'Clinic Assistant', description: 'WhatsApp-first clinic assistant' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <LangProvider><SessionProvider>{children}</SessionProvider></LangProvider>
      </body>
    </html>
  );
}
