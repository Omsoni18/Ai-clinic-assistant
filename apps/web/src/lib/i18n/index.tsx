'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { gu } from './gu';
import { hi } from './hi';
import { specialtyOf, type Terms } from '../specialties';
import { tk } from './keys';

export { tk };

export type Lang = 'en' | 'hi' | 'gu';
export const LANGS: { code: Lang; label: string; name: string }[] = [
  { code: 'en', label: 'EN', name: 'English' },
  { code: 'hi', label: 'हि', name: 'हिन्दी' },
  { code: 'gu', label: 'ગુ', name: 'ગુજરાતી' },
];

/** Translations are keyed by the English text, so a missing one simply shows English. */
const DICTS: Record<Exclude<Lang, 'en'>, Record<string, string>> = { hi, gu };


export type T = (english: string, vars?: Record<string, string | number>) => string;

/**
 * Whole sentences that read wrongly outside a clinic, replaced before translation. The
 * replacements are English keys with their own Hindi and Gujarati entries.
 */
const NON_CLINIC: Record<string, string> = {
  'Bookings, prescriptions and WhatsApp in one place': 'Bookings, billing and WhatsApp in one place',
  'Clinical treatment is usually GST-exempt. To charge GST on products, add the clinic GSTIN in Settings.': 'To charge GST, add the clinic GSTIN in Settings.',
  'Treatment or item': 'Service or item',
  'Treatment package': 'Package',
  'Treatment packages': 'Packages',
  'Clinical profile': 'Notes',
  "Offers and health camps (only with the patient's agreement)": "Offers and updates (only with the patient's agreement)",
  'Offers and health camps': 'Offers and updates',
  'Health records': 'Records',
  'X-rays and reports': 'Documents',
  'Lab report': 'Report',
  'Removes name, mobile number, date of birth, ABHA id and notes': 'Removes name, mobile number, date of birth and notes',
  'Deletes WhatsApp chats, reminders, X-rays, reports and prescription PDFs': 'Deletes WhatsApp chats, reminders and documents',
  'Keeps visits, prescriptions and bills without name or number, as medical and tax law require': 'Keeps visits and bills without name or number, as tax law requires',
  'For treatments done over several sittings or sessions, such as a course of physiotherapy, laser sessions or a root canal. The patient gets one bill and staff tick off each sitting.':
    'For services given over several sessions, such as a training plan, a set of meetings or a project. The patient gets one bill and staff tick off each sitting.',
};

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
const like = (src: string, w: string) => (src.charAt(0) === src.charAt(0).toUpperCase() ? cap(w) : w);
const plural = (w: string) => (w.endsWith('s') ? `${w}es` : `${w}s`);

/** Swaps clinic words (patient, doctor, clinic, nurse, sitting) for this business's own words. */
function reword(lang: Lang, s: string, terms: Terms): string {
  if (lang === 'en') {
    const c = terms.client.en;
    const st = terms.staff.en;
    return s
      .replace(/\b([Pp])atient(s?)\b/g, (m, _p, pl) => like(m, pl ? plural(c) : c))
      .replace(/\b([Dd])octor(s?)\b/g, (m, _p, pl) => like(m, pl ? plural(st) : st))
      .replace(/\b([Cc])linic(s?)\b/g, (m, _p, pl) => like(m, pl ? 'businesses' : 'business'))
      .replace(/\b([Nn])urse(s?)\b/g, (m, _p, pl) => like(m, pl ? 'assistants' : 'assistant'))
      .replace(/\b([Ss])itting(s?)\b/g, (m, _p, pl) => like(m, pl ? 'sessions' : 'session'))
      .replace(/\b([Aa]) (?=(advisor|assistant)\b)/g, '$1n ');
  }
  if (lang === 'hi') {
    return s
      .replace(/मरीज़/g, terms.client.hi)
      .replace(/डॉक्टर/g, terms.staff.hi)
      .replace(/क्लिनिक/g, 'बिज़नेस')
      .replace(/नर्स/g, 'सहायक')
      .replace(/सिटिंग/g, 'सेशन');
  }
  return s
    .replace(/દર્દીઓ/g, terms.client.guPlural)
    .replace(/દર્દી/g, terms.client.gu)
    .replace(/ડૉક્ટર/g, terms.staff.gu)
    .replace(/ક્લિનિક/g, 'બિઝનેસ')
    .replace(/નર્સ/g, 'સહાયક')
    .replace(/સિટિંગ/g, 'સેશન');
}

function translate(lang: Lang, s: string, vars?: Record<string, string | number>, terms?: Terms): string {
  const key = terms ? (NON_CLINIC[s] ?? s) : s;
  let out = lang === 'en' ? key : (DICTS[lang][key] ?? key);
  if (terms) out = reword(lang, out, terms);
  // Values (names, numbers) go in after rewording so a name like "Clinic Plus" stays as typed.
  return vars ? out.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : out;
}

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void; t: T; setKind: (code: string | null) => void }>({
  lang: 'en', setLang: () => undefined, t: (s, v) => translate('en', s, v), setKind: () => undefined,
});

export function LangProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>('en');
  useEffect(() => {
    const saved = localStorage.getItem('lang');
    if (saved === 'hi' || saved === 'gu') setLangState(saved);
  }, []);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const setLang = useCallback((l: Lang) => { localStorage.setItem('lang', l); setLangState(l); }, []);
  // The kind of business picks the wording: clinics keep patient and doctor, others get their own words.
  const [kind, setKind] = useState<string | null>(null);
  const terms = kind ? specialtyOf(kind).terms : undefined;
  const t = useCallback<T>((s, v) => translate(lang, s, v, terms), [lang, terms]);
  return <Ctx.Provider value={{ lang, setLang, t, setKind }}>{children}</Ctx.Provider>;
}

export const useT = () => useContext(Ctx).t;
export const useLang = () => useContext(Ctx);

/** Small EN / हि / ગુ switch. Use tone="sky" when it sits on the coloured band. */
export function LangSwitch({ className = '', tone = 'light' }: { className?: string; tone?: 'light' | 'sky' }) {
  const { lang, setLang } = useLang();
  const box = tone === 'sky' ? 'glass-dark' : 'border border-ink/12 bg-ink/[0.03]';
  return (
    <div className={`flex gap-0.5 rounded-full p-0.5 text-xs font-semibold ${box} ${className}`} role="group" aria-label="Language">
      {LANGS.map((l) => (
        <button key={l.code} title={l.name} aria-pressed={lang === l.code} onClick={() => setLang(l.code)}
          className={`tap rounded-full px-2.5 py-1 transition ${lang === l.code
            ? 'bg-ink text-void'
            : 'text-muted hover:text-ink'}`}>
          {l.label}
        </button>
      ))}
    </div>
  );
}
