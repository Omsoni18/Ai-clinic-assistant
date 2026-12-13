'use client';

import { useState } from 'react';
import { api, dateLabel } from '@/lib/api';
import { useT } from '@/lib/i18n';

/**
 * The patient's data rights (DPDP): a full copy, or erasure. Owners only; both are audited.
 * Erasure keeps treatment records and bills (law requires them) without name, number or files.
 */
export function PatientPrivacy({ p, onDone, onError }: { p: { id: string; name: string; erasedAt: string | null }; onDone: () => void; onError: (m: string | null) => void }) {
  const t = useT();
  const [busy, setBusy] = useState<'export' | 'erase' | null>(null);
  const [asking, setAsking] = useState(false);
  const [confirm, setConfirm] = useState('');

  const download = async () => {
    setBusy('export');
    onError(null);
    try {
      const blob = await api<Blob>(`/patients/${p.id}/export`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `patient-data-${p.name.replace(/\s+/g, '-')}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) { onError((e as Error).message); }
    finally { setBusy(null); }
  };

  const erase = async () => {
    setBusy('erase');
    onError(null);
    try {
      await api(`/patients/${p.id}/erase`, { method: 'POST', json: { confirmName: confirm } });
      setAsking(false);
      onDone();
    } catch (e) { onError((e as Error).message); }
    finally { setBusy(null); }
  };

  return (
    <section className="card space-y-3">
      <h2 className="h2">{t('Patient data requests')}</h2>
      {p.erasedAt ? (
        <p className="text-sm text-slate-600">{t('Personal data was erased on {date}. Treatment records and bills are kept without name or number, as the law requires.', { date: dateLabel(p.erasedAt) })}</p>
      ) : (
        <p className="text-xs text-slate-500">{t('Under the DPDP Act a patient can ask for a copy of their data or for it to be erased. Only the clinic owner can do this, and it is logged.')}</p>
      )}
      <button className="btn-secondary btn-sm" disabled={!!busy} onClick={download}>
        {busy === 'export' ? t('Preparing…') : t('Download all data (ZIP)')}
      </button>
      {!p.erasedAt && !asking && (
        <button className="btn-danger btn-sm ml-2" onClick={() => setAsking(true)}>{t('Erase personal data…')}</button>
      )}
      {!p.erasedAt && asking && (
        <div className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm">
          <p className="font-medium text-red-800">{t('This cannot be undone.')}</p>
          <ul className="list-disc space-y-0.5 pl-5 text-red-900">
            <li>{t('Removes name, mobile number, date of birth, ABHA id and notes')}</li>
            <li>{t('Deletes WhatsApp chats, reminders, X-rays, reports and prescription PDFs')}</li>
            <li>{t('Cancels upcoming appointments and waitlist places')}</li>
            <li>{t('Keeps visits, prescriptions and bills without name or number, as medical and tax law require')}</li>
          </ul>
          <p className="text-red-900">{t('Download the data first if the patient wants a copy.')}</p>
          <label className="block text-red-900">
            {t('Type the patient’s name to confirm: {name}', { name: p.name })}
            <input className="input mt-1" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
          </label>
          <div className="flex gap-2">
            <button className="btn-danger btn-sm" disabled={!!busy || confirm.trim().toLowerCase() !== p.name.trim().toLowerCase()} onClick={erase}>
              {busy === 'erase' ? t('Erasing…') : t('Erase for good')}
            </button>
            <button className="btn-secondary btn-sm" onClick={() => { setAsking(false); setConfirm(''); }}>{t('Cancel')}</button>
          </div>
        </div>
      )}
    </section>
  );
}
