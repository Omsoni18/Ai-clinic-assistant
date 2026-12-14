'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { gu } from './gu';
import { hi } from './hi';

export type Lang = 'en' | 'hi' | 'gu';
export const LANGS: { code: Lang; label: string; name: string }[] = [
  { code: 'en', label: 'EN', name: 'English' },
  { code: 'hi', label: 'हि', name: 'हिन्दी' },
  { code: 'gu', label: 'ગુ', name: 'ગુજરાતી' },
];

/** Translations are keyed by the English text, so a missing one simply shows English. */
const DICTS: Record<Exclude<Lang, 'en'>, Record<string, string>> = { hi, gu };

/** Marks an English string for translation where it is defined (e.g. in a constant); translate it with t() where shown. */
export const tk = (s: string) => s;

export type T = (english: string, vars?: Record<string, string | number>) => string;

function translate(lang: Lang, s: string, vars?: Record<string, string | number>): string {
  const out = lang === 'en' ? s : (DICTS[lang][s] ?? s);
  return vars ? out.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : out;
}

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void; t: T }>({
  lang: 'en', setLang: () => undefined, t: (s, v) => translate('en', s, v),
});

export function LangProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>('en');
  useEffect(() => {
    const saved = localStorage.getItem('lang');
    if (saved === 'hi' || saved === 'gu') setLangState(saved);
  }, []);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const setLang = useCallback((l: Lang) => { localStorage.setItem('lang', l); setLangState(l); }, []);
  const t = useCallback<T>((s, v) => translate(lang, s, v), [lang]);
  return <Ctx.Provider value={{ lang, setLang, t }}>{children}</Ctx.Provider>;
}

export const useT = () => useContext(Ctx).t;
export const useLang = () => useContext(Ctx);

/** Small EN / हि / ગુ switch. Use tone="sky" when it sits on the coloured band. */
export function LangSwitch({ className = '', tone = 'light' }: { className?: string; tone?: 'light' | 'sky' }) {
  const { lang, setLang } = useLang();
  const box = tone === 'sky' ? 'glass-dark' : 'border border-[#e4e0f3] bg-white';
  return (
    <div className={`flex gap-0.5 rounded-full p-0.5 text-xs font-bold ${box} ${className}`} role="group" aria-label="Language">
      {LANGS.map((l) => (
        <button key={l.code} title={l.name} aria-pressed={lang === l.code} onClick={() => setLang(l.code)}
          className={`rounded-full px-2.5 py-1 transition ${lang === l.code
            ? (tone === 'sky' ? 'bg-white text-ink shadow-sm' : 'bg-ink text-white')
            : tone === 'sky' ? 'text-white/90 hover:bg-white/15' : 'text-muted hover:bg-brand-50'}`}>
          {l.label}
        </button>
      ))}
    </div>
  );
}
