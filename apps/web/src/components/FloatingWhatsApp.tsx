'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { SUPPORT_WHATSAPP, waHref } from '@/lib/portal';

/**
 * A page that shows one provider (its profile, its booking page) names that provider here, so the
 * floating button opens a chat with the provider's registered WhatsApp number instead of support.
 */
interface Target { number: string | null; name: string }
const Ctx = createContext<{ target: Target | null; setTarget: (t: Target | null) => void }>({ target: null, setTarget: () => {} });

export function WhatsAppTargetProvider({ children }: { children: React.ReactNode }) {
  const [target, setTarget] = useState<Target | null>(null);
  return <Ctx.Provider value={{ target, setTarget }}>{children}</Ctx.Provider>;
}

/** Sets the provider for the floating button while this page is open. */
export function useWhatsAppTarget(number: string | null | undefined, name: string | null | undefined) {
  const { setTarget } = useContext(Ctx);
  useEffect(() => {
    // On a provider's page the button belongs to that provider: with no verified WhatsApp of its
    // own, the button is hidden rather than pointing at the platform's support number.
    setTarget(name ? { number: number || null, name } : null);
    return () => setTarget(null);
  }, [number, name, setTarget]);
}

/**
 * Floating WhatsApp button: on a provider's page, that provider's own verified number (or no
 * button when it has none); on general pages, the platform's support number
 * (NEXT_PUBLIC_SUPPORT_WHATSAPP). The support number is never used for a provider.
 * It only opens WhatsApp with a message the person can edit; nothing is sent for them.
 */
export function FloatingWhatsApp({ label, providerText, supportText, side = 'left' }: {
  label: (target: Target | null) => string;
  providerText: (name: string) => string;
  supportText: string;
  side?: 'left' | 'right';
}) {
  const { target } = useContext(Ctx);
  const number = target ? target.number : SUPPORT_WHATSAPP;
  const href = waHref(number, target ? providerText(target.name) : supportText);
  if (!href) return null;
  const text = label(target);
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={text} title={text} data-testid="floating-whatsapp"
      className={`fixed bottom-5 ${side === 'left' ? 'left-5' : 'right-5'} z-40 inline-flex items-center gap-2 rounded-full border-[0.8px] border-ink bg-[#25D366] px-4 py-3 text-sm font-semibold text-ink shadow-[3px_3px_0_0_#0a0a0a] transition hover:-translate-y-0.5 print:hidden`}>
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M3.5 20.5l1.3-4.3A8.5 8.5 0 1 1 8 19.3z" /><path d="M9 8.5c0 3.5 3 6.5 6.5 6.5l1-1.6-2-1-1 .8a5 5 0 0 1-2.2-2.2l.8-1-1-2z" />
      </svg>
      <span className="hidden sm:inline">{text}</span>
    </a>
  );
}
