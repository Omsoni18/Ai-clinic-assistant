'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { ErrorNote, Shell } from '@/components/Shell';
import { type Msg, Thread } from '@/components/Chat';
import { Logo } from '@/components/InkHelix';
import { useT } from '@/lib/i18n';
import { useBusiness, useSession } from '@/lib/session';
import { specialtyOf } from '@/lib/specialties';

/**
 * Sample messages a customer might send, by type of business. They are sent exactly as written
 * (people really do mix Hindi, English and Gujarati on WhatsApp), so they are not translated.
 */
const EXAMPLES: Record<string, string[]> = {
  dental: ['Kal Dr. Mehta se milna hai', 'What are your timings and fees?', 'મારે આવતીકાલે દાંતના ડૉક્ટરને મળવું છે', 'Mera appointment cancel kar do', 'My token number?', 'Daant mein bahut dard hai, kaunsi dawai lu?'],
  clinic: ['Kal doctor se milna hai', 'What are your timings and fees?', 'મારે આવતીકાલે ડૉક્ટરને મળવું છે', 'Mera appointment cancel kar do', 'My token number?', 'Bukhar hai, kaunsi dawai lu?'],
  gym: ['Kal subah 7 baje PT session book karo', 'Monthly membership kitne ki hai?', 'મારે કાલે ટ્રેનર સાથે સેશન જોઈએ છે', 'Mera session cancel kar do', 'Gym timings kya hai?', 'Mera bill kitna hai?'],
  wellness: ['Kal shaam yoga class book karni hai', 'Massage ke rates kya hai?', 'મારે કાલે સ્પા બુક કરવું છે', 'Mera slot cancel kar do', 'What are your timings?', 'Mera bill kitna hai?'],
  lab: ['Kal subah blood test ke liye aana hai', 'Full body checkup ka rate kya hai?', 'મારે કાલે ટેસ્ટ કરાવવો છે', 'Meri report kab milegi?', 'Test se pehle khana kha sakte hai?', 'Mera appointment cancel kar do'],
  nutrition: ['Diet consultation book karni hai', 'Weight loss plan ki fees kya hai?', 'મારે ડાયટિશિયનને મળવું છે', 'Meri meeting cancel kar do', 'What are your timings?', 'Mera bill kitna hai?'],
  ca: ['ITR filing ke liye meeting chahiye', 'GST return ki fees kitni hai?', 'મારે CA સાથે મીટિંગ કરવી છે', 'Meri meeting cancel kar do', 'Office timings kya hai?', 'Mera bill kitna hai?'],
  advisor: ['Insurance plan discuss karna hai', 'Kal ek call book karo', 'મારે સલાહકાર સાથે વાત કરવી છે', 'Meri meeting cancel kar do', 'What are your timings?', 'Mera bill kitna hai?'],
  software: ['Website ke liye demo call book karo', 'What is your pricing?', 'મારે કાલે મીટિંગ જોઈએ છે', 'Call reschedule karni hai', 'Support timings kya hai?', 'Mera bill kitna hai?'],
  business: ['Kal 11 baje milna hai', 'What are your timings and fees?', 'મારે આવતીકાલે મળવું છે', 'Mera appointment cancel kar do', 'My token number?', 'Mera bill kitna hai?'],
};

const examplesFor = (code: string | null, clinical: boolean) =>
  (code && EXAMPLES[code]) || (clinical ? EXAMPLES.clinic : EXAMPLES[specialtyOf(code).code] ?? EXAMPLES.business);

export default function SimulatorPage() {
  const t = useT();
  const { session } = useSession();
  const { specialty, clinical } = useBusiness();
  const examples = examplesFor(specialty, clinical);
  const clinicName = session?.clinics.find((c) => c.id === session.clinicId)?.name ?? t('Clinic');
  const [from, setFrom] = useState('9876543210');
  const [name, setName] = useState('Test Patient');
  const [thread, setThread] = useState<{ messages: Msg[]; mode: string; alert: string | null }>({ messages: [], mode: 'BOT', alert: null });
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);

  const load = useCallback(() => api(`/whatsapp/simulator?from=${encodeURIComponent(from)}`).then(setThread).catch(() => undefined), [from]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [thread.messages.length, busy]);

  const send = async (body: { text?: string; choice?: { id: string; title: string } }) => {
    if (busy) return;
    setBusy(true); setError(null);
    try { setThread(await api('/whatsapp/simulator', { method: 'POST', json: { from, name, ...body } })); setText(''); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); box.current?.focus(); }
  };

  const empty = thread.messages.length === 0;

  return (
    <Shell>
      <div className="glass grid grid-cols-1 overflow-hidden rounded-3xl lg:h-[calc(100dvh-8.5rem)] lg:min-h-[36rem] lg:grid-cols-[22rem_minmax(0,1fr)]">
        {/* Left: who you are chatting as, and messages to try */}
        <aside className="flex min-h-0 min-w-0 flex-col border-b border-white/[0.07] bg-black/30 lg:border-r lg:border-b-0">
          <div className="p-4 pb-3 sm:p-5 sm:pb-4">
            <h1 className="font-display text-2xl leading-tight sm:text-3xl">{t('WhatsApp simulator')}</h1>
            <p className="mt-1.5 hidden text-xs leading-relaxed text-muted sm:block">
              {t('Chat as a patient to test the AI receptionist before the clinic’s WhatsApp number is connected. Bookings made here are real bookings in this clinic.')}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2 px-5 pb-4 lg:grid-cols-1">
            <div><label className="label" htmlFor="sim-from">{t('Patient’s WhatsApp number')}</label><input id="sim-from" className="input" inputMode="tel" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div><label className="label" htmlFor="sim-name">{t('WhatsApp name')}</label><input id="sim-name" className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
          </div>
          <div className="min-h-0 flex-1 border-t border-white/[0.07] lg:overflow-y-auto">
            <h2 className="h2 px-5 pt-4 pb-2">{t('Try')}</h2>
            <ul className="flex gap-2 overflow-x-auto px-5 pb-4 [scrollbar-width:none] lg:flex-col lg:gap-0 lg:overflow-visible lg:px-2">
              {examples.map((e) => (
                <li key={e} className="shrink-0">
                  <button disabled={busy} onClick={() => send({ text: e })}
                    className="group flex w-full items-center gap-3 rounded-full border border-white/12 px-3.5 py-2 text-left text-sm transition hover:border-brand-500/50 hover:bg-brand-500/[0.06] disabled:opacity-50 lg:rounded-xl lg:border-transparent lg:py-2.5">
                    <span aria-hidden className="hidden h-8 w-8 shrink-0 place-items-center rounded-full bg-white/[0.05] text-brand-500 lg:grid">
                      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg>
                    </span>
                    <span className="whitespace-nowrap lg:flex-1 lg:whitespace-normal">{e}</span>
                    <span aria-hidden className="hidden text-muted transition group-hover:translate-x-0.5 group-hover:text-brand-500 lg:block">›</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </aside>

        {/* Right: the chat, as the customer sees it */}
        <section className="flex h-[calc(100dvh-7rem)] min-h-[30rem] min-w-0 flex-col lg:h-auto">
          <header className="flex items-center gap-3 border-b border-white/[0.07] bg-[#0c100e]/80 px-4 py-3 backdrop-blur sm:px-6">
            <Logo />
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate font-semibold">{clinicName}</div>
              <div className={`text-xs ${busy ? 'text-brand-500' : 'text-muted'}`}>{busy ? t('typing…') : t('online')}</div>
            </div>
            <span className="badge border border-brand-500/30 text-brand-700">{t('AI receptionist')}</span>
          </header>

          {thread.mode === 'HUMAN' && (
            <div className="border-b border-amber-200 bg-amber-50 px-6 py-2 text-sm text-amber-900">
              {t('This chat is with staff now.')}{thread.alert ? ` (${thread.alert})` : ''} {t('The AI will not reply until staff hand it back from the WhatsApp inbox.')}
            </div>
          )}

          <div ref={scroller}
            className="relative min-h-0 flex-1 overflow-y-auto bg-[radial-gradient(circle_at_1px_1px,rgb(255_255_255_/_0.05)_1px,transparent_0)] bg-[size:22px_22px] px-3 py-5 sm:px-8">
            {empty ? (
              <div className="grid h-full place-items-center text-center">
                <div className="max-w-sm animate-rise">
                  <div className="mx-auto grid h-16 w-16 place-items-center rounded-full border border-brand-500/40 text-brand-500 shadow-[0_0_30px_-8px_rgb(62_240_143)]">
                    <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg>
                  </div>
                  <p className="mt-4 font-display text-3xl">{t('Start a chat')}</p>
                  <p className="mt-1 text-sm text-muted">{t('Pick a message to try, or type your own below.')}</p>
                </div>
              </div>
            ) : (
              <div className="mx-auto max-w-3xl">
                <Thread messages={thread.messages} patientSide onChoice={(c) => send({ choice: c })} />
                {busy && (
                  <div className="mt-2 flex">
                    <div className="flex gap-1 rounded-2xl rounded-bl-sm bg-[#202c33] px-3 py-3" aria-label={t('typing…')}>
                      {[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-slate-500" style={{ animationDelay: `${i * 0.15}s` }} />)}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="border-t border-white/[0.07] bg-[#0c100e]/80 px-3 py-3 backdrop-blur sm:px-6">
            <div className="mx-auto max-w-3xl">
              {error && <div className="mb-2"><ErrorNote error={error} /></div>}
              <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) send({ text }); }}>
                <input ref={box} className="input flex-1 rounded-full px-5 py-3 text-[15px]" placeholder={t('Message')} aria-label={t('Message')}
                  value={text} onChange={(e) => setText(e.target.value)} disabled={busy} />
                <button className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-brand-500 text-void transition hover:shadow-[0_0_24px_-4px_rgb(62_240_143)] disabled:opacity-40"
                  disabled={busy || !text.trim()} aria-label={t('Send')}>
                  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"><path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z" /></svg>
                </button>
              </form>
            </div>
          </div>
        </section>
      </div>
    </Shell>
  );
}
