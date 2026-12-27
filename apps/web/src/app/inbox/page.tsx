'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, dateLabel, timeIST } from '@/lib/api';
import { ErrorNote, Shell } from '@/components/Shell';
import { type Msg, Thread } from '@/components/Chat';
import { useT } from '@/lib/i18n';
import { Bone, EmptyState, RowsSkeleton, Waiting } from '@/components/States';
import { useFreshReads } from '@/lib/fresh';

interface Conv {
  id: string; waId: string; mode: 'BOT' | 'HUMAN'; alert: string | null; lastMessageAt: string;
  patient: { id: string; name: string } | null; messages: Msg[];
}

export default function InboxPage() {
  const t = useT();
  const [saved, setSaved] = useState<Conv[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Conv | null>(null);
  // Changes still on their way to the server. They are laid over what the server last said, so a
  // refused one is simply taken away and the chat is as it was, even without a connection.
  const [changes, setChanges] = useState<{ key: number; chat: string; now: Partial<Conv> }[]>([]);
  const withChanges = (c: Conv): Conv => changes.reduce((x, ch) => (ch.chat === c.id ? { ...x, ...ch.now } : x), c);
  const list = saved && saved.map(withChanges);
  // Replies shown in the chat before the server has confirmed them.
  const [sending, setSending] = useState<(Msg & { chat: string })[]>([]);
  // One draft per chat, so words meant for one patient can never end up in another's box.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const text = (openId && drafts[openId]) || '';
  const [error, setError] = useState<string | null>(null);

  const onScreen = useRef(openId);
  onScreen.current = openId;

  // A late answer must not undo a newer one, or replace a chat opened since.
  const lists = useFreshReads();
  const chats = useFreshReads();
  const loadList = useCallback(() => {
    const read = lists.ask();
    return api('/whatsapp/conversations').then((l) => { if (lists.counts(read)) { lists.show(read); setSaved(l); } }).catch((e) => setError(e.message));
  }, [lists]);
  const loadOpen = useCallback((id: string) => {
    const read = chats.ask();
    return api(`/whatsapp/conversations/${id}`).then((c) => { if (onScreen.current === id && chats.counts(read)) { chats.show(read); setLoaded(c); } }).catch((e) => setError(e.message));
  }, [chats]);

  useEffect(() => {
    loadList();
    if (openId) loadOpen(openId);
    const timer = setInterval(() => { loadList(); if (openId) loadOpen(openId); }, 8000);
    return () => clearInterval(timer);
  }, [loadList, loadOpen, openId]);

  const open = loaded?.id === openId ? withChanges(loaded) : null;
  const saving = !!open && changes.some((c) => c.chat === open.id);

  /** Shows the change at once and sends it. A refused change is taken back; either way the chat is then read again. */
  const act = async (now: Partial<Conv>, send: () => Promise<Msg | null>) => {
    if (!open) return;
    const chat = open.id;
    const key = Date.now() + Math.random();
    setError(null);
    setChanges((c) => [...c, { key, chat, now }]);
    try {
      const sent = await send();
      // Accepted: keep it here too, so it stays on screen even if reading the chat again fails.
      chats.drop(); lists.drop();
      setLoaded((c) => (c?.id === chat ? { ...c, ...now, messages: sent && !c.messages.some((m) => m.id === sent.id) ? [...c.messages, sent] : c.messages } : c));
      setSaved((l) => l && l.map((c) => (c.id === chat ? { ...c, ...now, messages: sent ? [sent] : c.messages } : c)));
    } catch (e) { setError((e as Error).message); }
    setChanges((c) => c.filter((x) => x.key !== key));
    if (onScreen.current) loadOpen(onScreen.current); // perhaps another chat by now
    loadList();
  };

  const reply = async () => {
    // One at a time per chat: a reply also takes the chat from the AI, so it must not cross "Hand back to AI".
    if (!open || saving || !text.trim()) return;
    const msg = { id: `sending-${Date.now()}`, chat: open.id, direction: 'OUT', author: 'STAFF', kind: 'text', content: text, payload: null, status: 'sending', createdAt: new Date().toISOString() } as const;
    setDrafts((d) => ({ ...d, [msg.chat]: '' }));
    setSending((s) => [...s, msg]);
    const settled = () => setSending((s) => s.filter((m) => m.id !== msg.id));
    await act({ mode: 'HUMAN', alert: null }, async () => {
      try { const sent = await api<Msg>(`/whatsapp/conversations/${msg.chat}/reply`, { method: 'POST', json: { text: msg.content } }); settled(); return sent; }
      // Not sent: the words go back in the box, unless something new is being typed.
      catch (e) { setDrafts((d) => ({ ...d, [msg.chat]: d[msg.chat] || msg.content })); settled(); throw e; }
    });
  };

  return (
    <Shell>
      <h1 className="h1 mb-4">{t('WhatsApp')}</h1>
      <ErrorNote error={error} />
      <div className="mt-3 grid h-[calc(100vh-12rem)] gap-4 lg:grid-cols-[22rem_1fr]">
        {/* Phones show either the list or the open chat; larger screens show both. */}
        <div className={`card overflow-y-auto p-0 ${openId ? 'max-lg:hidden' : ''}`}>
          {list === null && !error && <RowsSkeleton />}
          {list?.length === 0 && (
            <EmptyState icon="chat" title={t('No chats yet')} action={<Link href="/simulator" className="btn-secondary">{t('Try the simulator')}</Link>}>
              {t('When a patient messages the clinic on WhatsApp, the chat opens here.')}
            </EmptyState>
          )}
          {list?.map((c) => (
            <button key={c.id} onClick={() => setOpenId(c.id)}
              className={`block w-full border-b border-slate-100 px-4 py-3 text-left hover:bg-slate-50 ${openId === c.id ? 'bg-brand-50' : ''}`}>
              <div className="flex items-center justify-between">
                <span className="font-medium">{c.patient?.name ?? `+${c.waId}`}</span>
                <span className="text-xs text-slate-400">{dateLabel(c.lastMessageAt)} {timeIST(c.lastMessageAt)}</span>
              </div>
              {c.alert && <div className={`mt-1 text-xs font-semibold ${/^(EMERGENCY|URGENT)/.test(c.alert) ? 'text-red-600' : 'text-amber-700'}`}>{c.alert}</div>}
              <div className="mt-0.5 truncate text-xs text-slate-500">{c.mode === 'HUMAN' ? `${t('Staff')} · ` : `${t('AI')} · `}{c.messages[0]?.content}</div>
            </button>
          ))}
        </div>
        <div className={`card flex min-h-0 flex-col p-0 ${openId ? '' : 'max-lg:hidden'}`}>
          {!openId ? (
            !!list?.length && <div className="m-auto"><EmptyState icon="chat" title={t('Pick a chat')}>{t('Choose someone from the list to read and reply.')}</EmptyState></div>
          ) : !open ? (
            <Waiting className="space-y-3 p-4">
              <button className="text-sm text-brand-700 lg:hidden" onClick={() => setOpenId(null)}>← {t('All chats')}</button>
              <Bone className="h-12 w-3/5" /><Bone className="ml-auto h-16 w-2/3" /><Bone className="h-10 w-1/2" />
            </Waiting>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
                <button className="text-sm text-brand-700 lg:hidden" onClick={() => setOpenId(null)}>← {t('All chats')}</button>
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{open.patient?.name ?? `+${open.waId}`}</div>
                  <div className="text-xs text-slate-500">+{open.waId} · {open.mode === 'BOT' ? t('AI is replying') : t('Staff is handling this chat')}</div>
                </div>
                <div className="flex gap-2">
                  {open.alert && <button className="btn-secondary btn-sm" disabled={saving} onClick={() => act({ alert: null }, () => api(`/whatsapp/conversations/${open.id}/clear-alert`, { method: 'POST' }).then(() => null))}>{t('Mark handled')}</button>}
                  {open.mode === 'HUMAN' && <button className="btn-secondary btn-sm" disabled={saving} onClick={() => act({ mode: 'BOT', alert: null }, () => api(`/whatsapp/conversations/${open.id}/release`, { method: 'POST' }).then(() => null))}>{t('Hand back to AI')}</button>}
                </div>
              </div>
              {open.alert && <div className={`px-4 py-2 text-sm ${/^(EMERGENCY|URGENT)/.test(open.alert) ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'}`}>{open.alert}</div>}
              <div className="flex-1 overflow-y-auto bg-[#efeae2] p-4"><Thread messages={[...open.messages, ...sending.filter((m) => m.chat === open.id)]} /></div>
              <form className="flex gap-2 border-t border-slate-100 p-3" onSubmit={(e) => { e.preventDefault(); reply(); }}>
                <input className="input" placeholder={t('Reply as clinic staff (the AI pauses for this chat)')} value={text} onChange={(e) => setDrafts({ ...drafts, [open.id]: e.target.value })} />
                <button className="btn-primary" disabled={saving}>{t('Send')}</button>
              </form>
            </>
          )}
        </div>
      </div>
    </Shell>
  );
}
