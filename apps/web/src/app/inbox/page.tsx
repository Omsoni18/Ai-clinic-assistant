'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, timeIST } from '@/lib/api';
import { usePaged } from '@/lib/paging';
import { LoadMore } from '@/components/LoadMore';
import { ErrorNote, Shell } from '@/components/Shell';
import { type Msg, Thread } from '@/components/Chat';
import { useT } from '@/lib/i18n';

interface Conv {
  id: string; waId: string; mode: 'BOT' | 'HUMAN'; alert: string | null; lastMessageAt: string;
  patient: { id: string; name: string } | null; messages: Msg[];
}

export default function InboxPage() {
  const t = useT();
  const [open, setOpen] = useState<Conv | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const chats = usePaged<Conv>('/whatsapp/conversations', setError);
  const { rows: list, refresh: loadList } = chats;
  const loadOpen = useCallback((id: string) => api(`/whatsapp/conversations/${id}`).then(setOpen).catch((e) => setError(e.message)), []);

  useEffect(() => {
    const timer = setInterval(() => { loadList(); if (open) loadOpen(open.id); }, 8000);
    return () => clearInterval(timer);
  }, [loadList, loadOpen, open]);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); if (open) await loadOpen(open.id); await loadList(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <Shell>
      <h1 className="h1 mb-4">{t('WhatsApp')}</h1>
      <ErrorNote error={error} />
      <div className="mt-3 grid h-[calc(100vh-12rem)] gap-4 lg:grid-cols-[22rem_1fr]">
        {/* Phones show either the list or the open chat; larger screens show both. */}
        <div className={`card overflow-y-auto p-0 ${open ? 'max-lg:hidden' : ''}`}>
          {list === null && !error && <p role="status" className="p-6 text-sm text-slate-500">{t('Loading…')}</p>}
          {list?.length === 0 && <p className="p-6 text-sm text-slate-500">{t('No chats yet. Try the Simulator.')}</p>}
          {list?.map((c) => (
            <button key={c.id} onClick={() => loadOpen(c.id)}
              className={`block w-full border-b border-slate-100 px-4 py-3 text-left hover:bg-slate-50 ${open?.id === c.id ? 'bg-brand-50' : ''}`}>
              <div className="flex items-center justify-between">
                <span className="font-medium">{c.patient?.name ?? `+${c.waId}`}</span>
                <span className="text-xs text-slate-400">{dateLabel(c.lastMessageAt)} {timeIST(c.lastMessageAt)}</span>
              </div>
              {c.alert && <div className={`mt-1 text-xs font-semibold ${/^(EMERGENCY|URGENT)/.test(c.alert) ? 'text-red-600' : 'text-amber-700'}`}>{c.alert}</div>}
              <div className="mt-0.5 truncate text-xs text-slate-500">{c.mode === 'HUMAN' ? `${t('Staff')} · ` : `${t('AI')} · `}{c.messages[0]?.content}</div>
            </button>
          ))}
          <LoadMore list={chats} />
        </div>
        <div className={`card flex min-h-0 flex-col p-0 ${open ? '' : 'max-lg:hidden'}`}>
          {!open ? <p className="m-auto text-sm text-slate-500">{t('Pick a chat')}</p> : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
                <button className="text-sm text-brand-700 lg:hidden" onClick={() => setOpen(null)}>← {t('All chats')}</button>
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{open.patient?.name ?? `+${open.waId}`}</div>
                  <div className="text-xs text-slate-500">+{open.waId} · {open.mode === 'BOT' ? t('AI is replying') : t('Staff is handling this chat')}</div>
                </div>
                <div className="flex gap-2">
                  {open.alert && <button className="btn-secondary btn-sm" onClick={() => act(() => api(`/whatsapp/conversations/${open.id}/clear-alert`, { method: 'POST' }))}>{t('Mark handled')}</button>}
                  {open.mode === 'HUMAN' && <button className="btn-secondary btn-sm" onClick={() => act(() => api(`/whatsapp/conversations/${open.id}/release`, { method: 'POST' }))}>{t('Hand back to AI')}</button>}
                </div>
              </div>
              {open.alert && <div className={`px-4 py-2 text-sm ${/^(EMERGENCY|URGENT)/.test(open.alert) ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'}`}>{open.alert}</div>}
              <div className="flex-1 overflow-y-auto bg-[#efeae2] p-4"><Thread messages={open.messages} /></div>
              <form className="flex gap-2 border-t border-slate-100 p-3" onSubmit={(e) => {
                e.preventDefault();
                if (!text.trim()) return;
                act(() => api(`/whatsapp/conversations/${open.id}/reply`, { method: 'POST', json: { text } })).then(() => setText(''));
              }}>
                <input className="input" placeholder={t('Reply as clinic staff (the AI pauses for this chat)')} value={text} onChange={(e) => setText(e.target.value)} />
                <button className="btn-primary">{t('Send')}</button>
              </form>
            </>
          )}
        </div>
      </div>
    </Shell>
  );
}
