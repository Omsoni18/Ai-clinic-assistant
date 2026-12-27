'use client';

import { timeIST } from '@/lib/api';
import { tk, useT } from '@/lib/i18n';
import { safeHref } from '@/lib/safe-url';

export interface Msg {
  id: string; direction: 'IN' | 'OUT'; author: 'PATIENT' | 'AI' | 'STAFF' | 'SYSTEM'; kind: string;
  content: string; payload: any; status: string; createdAt: string;
}

const WHO: Record<string, string> = { AI: tk('AI receptionist'), STAFF: tk('Staff'), SYSTEM: tk('Automatic'), PATIENT: tk('Patient') };

/** WhatsApp-style thread. `onChoice` makes buttons tappable (simulator only). */
export function Thread({ messages, onChoice, patientSide = false }: { messages: Msg[]; onChoice?: (c: { id: string; title: string }) => void; patientSide?: boolean }) {
  const t = useT();
  return (
    <div className="space-y-2">
      {messages.map((m) => {
        const mine = patientSide ? m.direction === 'IN' : m.direction === 'OUT';
        return (
          <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-sm ${mine ? 'rounded-br-sm bg-[#d9fdd3]' : 'rounded-bl-sm bg-white'}`}>
              {m.direction === 'OUT' && !patientSide && <div className="mb-0.5 text-[10px] font-semibold uppercase text-slate-400">{t(WHO[m.author])}</div>}
              {m.kind === 'document' ? (
                <a href={safeHref(m.payload?.url)} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-lg bg-slate-100 px-2 py-2 text-slate-700 hover:bg-slate-200">
                  <span className="text-lg">📄</span><span>{m.payload?.filename}</span>
                </a>
              ) : null}
              <div className="whitespace-pre-wrap">{m.kind === 'document' ? m.payload?.caption : m.content}</div>
              {(m.kind === 'interactive' || m.kind === 'template') && m.payload?.choices && (
                <div className="mt-2 flex flex-col gap-1 border-t border-slate-200 pt-2">
                  {m.payload.choices.map((c: { id: string; title: string; description?: string }) => (
                    <button key={c.id} disabled={!onChoice} onClick={() => onChoice?.(c)}
                      className="rounded-lg bg-ink/[0.06] px-2 py-1.5 text-center text-sm font-medium text-sky-700 enabled:hover:bg-ink/10 disabled:cursor-default">
                      {c.title}{c.description ? <span className="block text-xs font-normal text-slate-500">{c.description}</span> : null}
                    </button>
                  ))}
                </div>
              )}
              <div className="mt-0.5 text-right text-[10px] text-slate-400">{timeIST(m.createdAt)}{m.status === 'failed' ? ` · ${t('not sent')}` : m.status === 'sending' ? ` · ${t('Sending…')}` : ''}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
