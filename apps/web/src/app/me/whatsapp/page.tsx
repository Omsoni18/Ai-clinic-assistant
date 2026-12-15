'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, dateLabel, timeIST } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { CATEGORY_LABEL, SUPPORT_WHATSAPP, telHref, waHref, type WhatsAppThread } from '@/lib/portal';
import { ErrorNote } from '@/components/Shell';
import { PageTitle, PortalShell } from '@/components/portal/PortalShell';

/**
 * WhatsApp with my providers. Buttons open WhatsApp (official click-to-chat) with a message the
 * person can change before sending; nothing is sent for them. Messages are shown only where the
 * provider answers through this platform's WhatsApp Business integration, which keeps them.
 */
export default function WhatsAppPage() {
  return <PortalShell><Body /></PortalShell>;
}

function Body() {
  const t = useT();
  const [list, setList] = useState<WhatsAppThread[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<{ conversations: WhatsAppThread[] }>('/portal/whatsapp').then((r) => setList(r.conversations)).catch((e) => setError(e.message)); }, []);

  const purposes = (name: string) => [
    { label: t('Appointment enquiry'), text: t('Hello {name}, I would like to book an appointment. Which times are free?', { name }) },
    { label: t('Confirm my appointment'), text: t('Hello {name}, I am confirming my appointment.', { name }) },
    { label: t('Reschedule enquiry'), text: t('Hello {name}, I would like to move my appointment to another time.', { name }) },
    { label: t('Other question'), text: t('Hello {name}, ', { name }) },
  ];

  return (
    <div className="space-y-6">
      <PageTitle title={t('WhatsApp Conversations')} note={t('Message your doctors, clinics, companies and finance offices on WhatsApp, at the number they registered. WhatsApp opens with a draft you can change; nothing is sent until you press send there.')} />
      <ErrorNote error={error} />
      {list === null ? <p className="text-sm text-slate-500">{t('Loading…')}</p> : list.length === 0 ? (
        <div className="border-[0.8px] border-dashed border-ink/60 p-5 text-sm">
          <p className="font-semibold">{t('No providers yet.')}</p>
          <p className="mt-1 text-slate-600">{t('Providers you book with, or link on Health Records, appear here.')}</p>
          <Link href="/me/book" className="btn-primary mt-3">+ {t('Add New Appointment')}</Link>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {list.map((c) => (
            <section key={c.provider.id} className="flex flex-col border-[0.8px] border-ink bg-void/95">
              <header className="flex flex-wrap items-start justify-between gap-2 border-b-[0.8px] border-ink/30 p-4">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">{t(CATEGORY_LABEL[c.provider.category])}</div>
                  <h2 className="font-heavy text-xl leading-tight">{c.provider.name}</h2>
                  <p className="text-xs text-muted">{c.provider.whatsapp ? `WhatsApp +${c.provider.whatsapp}` : t('No WhatsApp number registered')}</p>
                </div>
                {telHref(c.provider.phone) && <a className="btn-secondary btn-sm" href={telHref(c.provider.phone)!}>{t('Call')}</a>}
              </header>
              <div className="flex-1 space-y-2 p-4" aria-label={t('Messages')}>
                {c.messages.length === 0 ? (
                  <p className="text-xs text-muted">{c.integrated ? t('No messages with this number yet.') : t('This provider’s WhatsApp messages are not connected to this app, so they stay only in your WhatsApp.')}</p>
                ) : c.messages.map((m) => (
                  <div key={m.id} className={`max-w-[85%] border-[0.8px] border-ink px-3 py-2 text-[13px] leading-snug ${m.fromMe ? 'ml-auto bg-pop' : 'bg-surface'}`}>
                    <div className="whitespace-pre-wrap">{m.text}</div>
                    <div className="mt-1 text-[10px] text-muted">{dateLabel(m.at)} {timeIST(m.at)}{!m.fromMe && m.status ? ` · ${m.status}` : ''}</div>
                  </div>
                ))}
                {c.messages.length > 0 && <p className="pt-1 text-[11px] text-muted">{t('Messages from this provider’s WhatsApp Business line since you joined. Messages in your own WhatsApp app are not shown here.')}</p>}
              </div>
              {c.provider.whatsapp && (
                <div className="flex flex-wrap gap-2 border-t-[0.8px] border-ink/30 p-4">
                  {purposes(c.provider.name).map((p) => (
                    <a key={p.label} className="btn-secondary btn-sm" href={waHref(c.provider.whatsapp, p.text)!} target="_blank" rel="noopener noreferrer">{p.label}</a>
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>
      )}
      {SUPPORT_WHATSAPP && (
        <p className="text-sm">{t('Need help with this app?')} <a className="underline" href={waHref(SUPPORT_WHATSAPP, t('Hello, I need help with AI Clinic Assistant.'))!} target="_blank" rel="noopener noreferrer">{t('WhatsApp support')}</a></p>
      )}
    </div>
  );
}
