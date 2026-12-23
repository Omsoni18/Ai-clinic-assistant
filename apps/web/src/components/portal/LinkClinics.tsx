'use client';

import { useState } from 'react';
import { api } from '@/lib/api';
import { useT } from '@/lib/i18n';

export interface Links {
  linked: { clinicId: string; name: string; city: string | null }[];
  available: { clinicId: string; name: string | null; city: string | null; records: number; needsDob: boolean }[];
}

/**
 * Records found for this number at clinics not yet linked. No patient names are shown before
 * linking (a recycled number must not reveal who had it). Linking needs consent, and the date
 * of birth when the clinic has one.
 */
export function LinkClinics({ available, onLinked }: { available: Links['available']; onLinked: () => Promise<unknown> }) {
  const t = useT();
  const [open, setOpen] = useState<string | null>(available.length === 1 ? available[0].clinicId : null);
  const [dob, setDob] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (c: Links['available'][number]) => {
    setBusy(true); setError(null);
    try {
      await api(`/portal/links/${c.clinicId}`, { method: 'POST', json: { consent: true, ...(c.needsDob ? { dob } : {}) } });
      setOpen(null); setDob(''); setConsent(false);
      await onLinked();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="mb-6 border-[0.8px] border-ink bg-pop/40 p-4">
      <h2 className="font-heavy text-2xl leading-none">{t('Records found for your number')}</h2>
      <p className="mt-1 mb-3 text-sm text-slate-700">{t('Confirm they are yours to see them here. Nothing is shown until you do.')}</p>
      <ul className="space-y-2">
        {available.map((c) => (
          <li key={c.clinicId} className="border-[0.8px] border-ink/60 bg-void p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><div className="font-semibold">{c.name ?? t('A clinic (name shown after you confirm your date of birth)')}</div><div className="text-xs text-muted">{[c.city, c.records === 1 ? t('1 record') : t('{n} records', { n: c.records })].filter(Boolean).join(' · ')}</div></div>
              {open !== c.clinicId && <button className="btn-secondary btn-sm" onClick={() => { setOpen(c.clinicId); setError(null); }}>{t('Link')}</button>}
            </div>
            {open === c.clinicId && (
              <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); submit(c); }}>
                {c.needsDob && (
                  <label className="block text-sm">{t('Date of birth of the patient, as the clinic has it')}
                    <input type="date" required className="input mt-1 max-w-xs" value={dob} onChange={(e) => setDob(e.target.value)} />
                  </label>
                )}
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                  <span>{t('These are my records, or my family’s. I agree to see them online, and the clinic is told I linked them. I can unlink at any time.')}</span>
                </label>
                {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
                <div className="flex gap-2">
                  <button className="btn-primary btn-sm" disabled={busy || !consent || (c.needsDob && !dob)}>{busy ? t('Checking…') : t('Link records')}</button>
                  <button type="button" className="btn btn-sm" onClick={() => setOpen(null)}>{t('Cancel')}</button>
                </div>
              </form>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

