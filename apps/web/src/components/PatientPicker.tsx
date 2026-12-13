'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useT } from '@/lib/i18n';

export interface PatientLite { id: string; name: string; mobile: string; ageYears: number | null; gender: string | null }

/** Search by name or mobile, or add a new patient inline. */
export function PatientPicker({ value, onChange }: { value: PatientLite | null; onChange: (p: PatientLite | null) => void }) {
  const t = useT();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<PatientLite[]>([]);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', mobile: '', ageYears: '', gender: '', language: 'gu' });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => api(`/patients?q=${encodeURIComponent(q)}`).then(setResults).catch(() => undefined), 250);
    return () => clearTimeout(t);
  }, [q]);

  if (value) {
    return (
      <div className="flex items-center justify-between rounded-lg border border-brand-500 bg-brand-50 px-3 py-2">
        <div>
          <div className="font-medium">{value.name}</div>
          <div className="text-xs text-slate-600">+{value.mobile}{value.ageYears != null ? ` · ${value.ageYears}y` : ''}</div>
        </div>
        <button className="text-sm text-slate-500 hover:text-slate-800" onClick={() => onChange(null)}>{t('Change')}</button>
      </div>
    );
  }

  if (adding) {
    return (
      <form className="grid grid-cols-2 gap-2" onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        try {
          const p = await api('/patients', { method: 'POST', json: {
            name: form.name, mobile: form.mobile, language: form.language,
            ...(form.ageYears ? { ageYears: Number(form.ageYears) } : {}),
            ...(form.gender ? { gender: form.gender } : {}),
          } });
          onChange(p);
          setAdding(false);
        } catch (err) { setError((err as Error).message); }
      }}>
        <div className="col-span-2"><label className="label">{t('Name')}</label><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus /></div>
        <div><label className="label">{t('Mobile (WhatsApp)')}</label><input className="input" inputMode="tel" value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value })} /></div>
        <div><label className="label">{t('Age')}</label><input className="input" inputMode="numeric" value={form.ageYears} onChange={(e) => setForm({ ...form, ageYears: e.target.value })} /></div>
        <div><label className="label">{t('Gender')}</label>
          <select className="input" value={form.gender} onChange={(e) => setForm({ ...form, gender: e.target.value })}>
            <option value="">—</option><option value="female">{t('Female')}</option><option value="male">{t('Male')}</option><option value="other">{t('Other')}</option>
          </select></div>
        <div><label className="label">{t('Language')}</label>
          <select className="input" value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })}>
            <option value="gu">{t('Gujarati')}</option><option value="hi">{t('Hindi')}</option><option value="en">{t('English')}</option>
          </select></div>
        {error && <p className="col-span-2 text-sm text-red-600">{error}</p>}
        <div className="col-span-2 flex gap-2"><button className="btn-primary">{t('Add patient')}</button><button type="button" className="btn-secondary" onClick={() => setAdding(false)}>{t('Back')}</button></div>
      </form>
    );
  }

  return (
    <div>
      <input className="input" placeholder={t('Search name or mobile')} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="mt-2 max-h-64 space-y-1 overflow-y-auto">
        {results.map((p) => (
          <button key={p.id} className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-100" onClick={() => onChange(p)}>
            <span className="font-medium">{p.name}</span>
            <span className="text-xs text-slate-500">+{p.mobile}{p.ageYears != null ? ` · ${p.ageYears}y` : ''}</span>
          </button>
        ))}
      </div>
      <button className="mt-2 text-sm font-medium text-brand-700 hover:underline" onClick={() => { setAdding(true); setForm((f) => ({ ...f, name: /\d/.test(q) ? '' : q, mobile: /\d/.test(q) ? q : '' })); }}>
        {t('+ New patient')}
      </button>
    </div>
  );
}
