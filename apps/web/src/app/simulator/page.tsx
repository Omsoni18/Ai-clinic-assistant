'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { ErrorNote, Shell } from '@/components/Shell';
import { type Msg, Thread } from '@/components/Chat';
import { useT } from '@/lib/i18n';
import { useBusiness } from '@/lib/session';

const GENERAL_EXAMPLES = ['Kal 11 baje milna hai', 'What are your timings and fees?', 'મારે આવતીકાલે મળવું છે', 'Mera appointment cancel kar do', 'My token number?', 'Mera bill kitna hai?'];
const EXAMPLES = ['Kal Dr. Mehta se milna hai', 'What are your timings and fees?', 'મારે આવતીકાલે દાંતના ડૉક્ટરને મળવું છે', 'Mera appointment cancel kar do', 'My token number?', 'Daant mein bahut dard hai, kaunsi dawai lu?'];

export default function SimulatorPage() {
  const t = useT();
  // Medical examples (toothache, medicines) only make sense for clinics.
  const examples = useBusiness().clinical ? EXAMPLES : GENERAL_EXAMPLES;
  const [from, setFrom] = useState('9876543210');
  const [name, setName] = useState('Test Patient');
  const [thread, setThread] = useState<{ messages: Msg[]; mode: string; alert: string | null }>({ messages: [], mode: 'BOT', alert: null });
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const load = useCallback(() => api(`/whatsapp/simulator?from=${encodeURIComponent(from)}`).then(setThread).catch(() => undefined), [from]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }); }, [thread.messages.length]);

  const send = async (body: { text?: string; choice?: { id: string; title: string } }) => {
    setBusy(true); setError(null);
    try { setThread(await api('/whatsapp/simulator', { method: 'POST', json: { from, name, ...body } })); setText(''); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <Shell>
      <div className="grid gap-6 lg:grid-cols-[1fr_24rem]">
        <div className="space-y-4">
          <div>
            <h1 className="h1">{t('WhatsApp simulator')}</h1>
            <p className="mt-1 text-sm text-slate-600">
              {t('Chat as a patient to test the AI receptionist before the clinic’s WhatsApp number is connected. Bookings made here are real bookings in this clinic.')}
            </p>
          </div>
          <div className="card grid grid-cols-2 gap-3">
            <div><label className="label">{t('Patient’s WhatsApp number')}</label><input className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div><label className="label">{t('WhatsApp name')}</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
          </div>
          <div className="card">
            <h2 className="h2 mb-2">{t('Try')}</h2>
            <div className="flex flex-wrap gap-2">
              {examples.map((e) => <button key={e} className="btn-secondary btn-sm" disabled={busy} onClick={() => send({ text: e })}>{e}</button>)}
            </div>
          </div>
          <ErrorNote error={error} />
          {thread.mode === 'HUMAN' && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {t('This chat is with staff now.')}{thread.alert ? ` (${thread.alert})` : ''} {t('The AI will not reply until staff hand it back from the WhatsApp inbox.')}
            </div>
          )}
        </div>
        <div className="mx-auto flex h-[44rem] w-full max-w-sm flex-col overflow-hidden rounded-[2rem] border-8 border-slate-200 bg-[#0b141a] shadow-xl">
          <div className="bg-[#202c33] px-4 py-3 text-white"><div className="text-sm font-semibold">{t('Clinic')}</div><div className="text-xs opacity-80">{busy ? t('typing…') : t('online')}</div></div>
          <div className="flex-1 overflow-y-auto p-3">
            <Thread messages={thread.messages} patientSide onChoice={(c) => !busy && send({ choice: c })} />
            <div ref={bottom} />
          </div>
          <form className="flex gap-2 bg-[#202c33] p-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) send({ text }); }}>
            <input className="flex-1 rounded-full bg-[#2a3942] px-4 py-2 text-sm outline-none" placeholder={t('Message')} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} />
            <button className="grid h-9 w-9 place-items-center rounded-full bg-[#00a884] text-void" disabled={busy}>➤</button>
          </form>
        </div>
      </div>
    </Shell>
  );
}
