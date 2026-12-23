'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { profileHref, pub, type DoctorResult, type ProviderCard, type SearchResponse } from '@/lib/directory';
import { Icon } from './Icons';
import { safeHref } from '@/lib/safe-url';

interface Answer {
  kind: 'emergency' | 'refused' | 'results' | 'no_match' | 'need_location' | 'help';
  reply: string;
  results?: SearchResponse;
  action?: 'book' | 'contact' | 'directions' | null;
}
interface Turn { from: 'me' | 'ai'; text: string; answer?: Answer }

/**
 * Floating search assistant (lavender = AI). It finds and connects to verified providers. The
 * server refuses medical advice before any AI is involved; this widget only shows what it returns.
 */
export function Assistant() {
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([{ from: 'ai', text: 'Hi! I can find verified doctors, clinics, hospitals, companies and finance offices, share their contact details and directions, and help you book. I cannot give medical advice.' }]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  // Braces matter: newer browsers return a Promise from scrollIntoView, which React would treat as a cleanup.
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }); }, [turns]);

  const send = async (message: string) => {
    if (!message.trim() || busy) return;
    setTurns((t) => [...t, { from: 'me', text: message }]);
    setText('');
    setBusy(true);
    try {
      const a = await pub<Answer>('/directory/assistant', { method: 'POST', body: JSON.stringify({ message }) });
      setTurns((t) => [...t, { from: 'ai', text: a.reply, answer: a }]);
    } catch (e) {
      setTurns((t) => [...t, { from: 'ai', text: (e as Error).message }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="assistant" aria-label={open ? 'Close the assistant' : 'Ask the assistant'}
        className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 rounded-full bg-lavender p-3.5 text-sm font-semibold text-white shadow-lg sm:px-4 sm:py-3 transition hover:brightness-110 print:hidden">
        <Icon name={open ? 'close' : 'spark'} className="h-5 w-5" /> <span className="hidden sm:inline">{open ? 'Close' : 'Ask the assistant'}</span>
      </button>
      {open && (
        <section id="assistant" aria-label="Search assistant" className="fixed bottom-20 right-3 z-40 flex h-[min(560px,75vh)] w-[min(400px,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-lavender/30 bg-white shadow-2xl">
          <header className="flex items-center gap-2 bg-lavender-soft px-4 py-3">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-lavender text-white"><Icon name="spark" /></span>
            <div>
              <div className="text-sm font-bold">Search assistant</div>
              <div className="text-[11px] text-slate-600">Finds providers. No medical advice.</div>
            </div>
          </header>
          <div className="flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite">
            {turns.map((t, i) => (
              <div key={i} className={t.from === 'me' ? 'flex justify-end' : ''}>
                <div className={`max-w-[90%] rounded-2xl px-3 py-2 text-sm ${t.from === 'me' ? 'bg-teal text-white' : t.answer?.kind === 'emergency' ? 'border border-red-300 bg-red-50 text-red-900' : 'bg-lavender-soft text-ink'}`}>
                  {t.text}
                  {t.answer && <Results a={t.answer} />}
                </div>
              </div>
            ))}
            {busy && <div className="text-xs text-slate-500">Searching…</div>}
            <div ref={end} />
          </div>
          <div className="flex flex-wrap gap-1.5 px-4 pb-2">
            {['Find a dentist', 'Hospitals in Vadodara', 'CA office for GST'].map((s) => (
              <button key={s} type="button" className="rounded-full border border-lavender/40 px-2.5 py-1 text-[11px] text-lavender hover:bg-lavender-soft" onClick={() => send(s)}>{s}</button>
            ))}
          </div>
          <form className="flex gap-2 border-t border-ink/10 p-3" onSubmit={(e) => { e.preventDefault(); send(text); }}>
            <label className="sr-only" htmlFor="assistant-input">Message</label>
            <input id="assistant-input" className="pub-input !py-2" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. cardiologist in Ahmedabad" maxLength={1000} />
            <button className="pub-btn-primary !bg-lavender" disabled={busy || !text.trim()}>Send</button>
          </form>
        </section>
      )}
    </>
  );
}

function Results({ a }: { a: Answer }) {
  if (a.kind === 'refused') return <Link href="/doctors" className="mt-2 block font-semibold text-teal underline">Search for a doctor</Link>;
  if (a.kind === 'emergency') return <a href="tel:108" className="mt-2 inline-flex rounded-full bg-red-600 px-3 py-1 text-xs font-bold text-white">Call 108</a>;
  const r = a.results;
  if (!r) return null;
  const doctors: DoctorResult[] = r.doctors ?? [];
  const orgs: ProviderCard[] = r.results ?? [];
  return (
    <ul className="mt-2 space-y-2">
      {doctors.slice(0, 3).map((d) => (
        <li key={d.id} className="rounded-xl bg-white p-2.5 text-xs">
          <Link href={`/doctors/${d.id}`} className="font-bold text-teal">{d.name}</Link>
          <div className="text-slate-600">{d.specialty} · {d.provider.name}</div>
          {d.nextAvailable && <Link href={`/appointment/${d.provider.id}?doctor=${d.id}`} className="mt-1 inline-block font-semibold text-teal underline">Book</Link>}
        </li>
      ))}
      {orgs.slice(0, 3).map((p) => (
        <li key={p.id} className="rounded-xl bg-white p-2.5 text-xs">
          <Link href={profileHref(p)} className="font-bold text-teal">{p.name}</Link>
          <div className="text-slate-600">{[p.address, p.city].filter(Boolean).join(', ')}</div>
          <div className="mt-1 flex flex-wrap gap-2">
            {p.phone && <a className="underline" href={`tel:${p.phone.replace(/[^\d+]/g, '')}`}>Call</a>}
            {safeHref(p.directionsUrl) && <a className="underline" href={safeHref(p.directionsUrl)} target="_blank" rel="noopener noreferrer">Directions</a>}
            {p.bookable && <Link className="underline" href={`/appointment/${p.id}`}>Book</Link>}
          </div>
        </li>
      ))}
    </ul>
  );
}
