'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { ErrorNote, PlainShell } from '@/components/Shell';
import { useT } from '@/lib/i18n';
import { CardsSkeleton, EmptyState } from '@/components/States';

interface Row {
  id: string; name: string; specialty: string; facilityType: string; address: string | null; area: string | null; city: string | null; pincode: string | null;
  phone: string | null; whatsappNumber: string | null; openingHours: string | null; website: string | null; latitude: number | null; longitude: number | null;
  description: string | null; services: string[]; publicEmail: string | null; suspendedAt: string | null; directoryVerifiedAt: string | null; verified: boolean;
  doctors: { name: string; qualification: string; specialty: string; registrationCouncil: string; registrationNumber: string }[];
}

/** Platform admin: verify organisations that asked to be listed in the public directory. */
export default function ListingsAdmin() {
  const t = useT();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [note, setNote] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Row[]>('/directory/admin/listings').then(setRows).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const act = async (id: string, what: 'verify' | 'unverify') => {
    setError(null);
    try { await api(`/directory/admin/listings/${id}/${what}`, { method: 'POST', json: { note: note[id] ?? '' } }); await load(); }
    catch (e) { setError((e as Error).message); }
  };

  return (
    <PlainShell title={t('Directory verification')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="h1">{t('Directory verification')}</h1>
        <Link href="/admin" className="btn-secondary">{t('Back to admin')}</Link>
      </div>
      <p className="mt-2 max-w-3xl text-sm text-slate-600">{t('Check each detail before verifying: call the phone number, match the address and map location, and for healthcare check each doctor’s registration with the state council. Write what you checked in the note; it goes to the audit log.')}</p>
      <ErrorNote error={error} />
      {!rows ? !error && <div className="mt-4"><CardsSkeleton n={3} grid="gap-4" box="h-44" /></div> : rows.length === 0 ? <div className="mt-4"><EmptyState icon="file" framed title={t('No organisation has asked to be listed.')} /></div> : (
        <div className="mt-4 grid gap-4">
          {rows.map((r) => (
            <div key={r.id} className="card space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <strong>{r.name}</strong>
                <span className="badge bg-slate-100 text-slate-700">{r.specialty} · {r.facilityType}</span>
                <span className={`badge ${r.verified ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>{r.verified ? t('Verified') : r.directoryVerifiedAt ? t('Changed since verification') : t('Waiting')}</span>
                {r.suspendedAt && <span className="badge bg-red-100 text-red-800">{t('Paused')}</span>}
              </div>
              <div className="grid gap-1 text-sm sm:grid-cols-2">
                <div>{[r.address, r.area, r.city, r.pincode].filter(Boolean).join(', ') || '—'}</div>
                <div>{r.phone ?? '—'}{r.whatsappNumber ? ` · WhatsApp ${r.whatsappNumber}` : ''}{r.publicEmail ? ` · ${r.publicEmail}` : ''}</div>
                <div>{r.latitude != null ? `${r.latitude}, ${r.longitude}` : t('No map location')}</div>
                <div>{r.openingHours ?? '—'}{r.website ? ` · ${r.website}` : ''}</div>
              </div>
              {r.description && <p className="text-sm text-slate-600">{r.description}</p>}
              {r.doctors.length > 0 && (
                <ul className="text-xs text-slate-600">{r.doctors.map((d) => <li key={d.name + d.registrationNumber}>{d.name}, {d.qualification}, {d.specialty}{d.registrationNumber ? ` · ${d.registrationNumber} (${d.registrationCouncil})` : ''}</li>)}</ul>
              )}
              <div className="flex flex-wrap gap-2">
                <input className="input max-w-md" placeholder={t('What did you check?')} value={note[r.id] ?? ''} onChange={(e) => setNote({ ...note, [r.id]: e.target.value })} />
                <button className="btn-primary" disabled={(note[r.id] ?? '').trim().length < 3} onClick={() => act(r.id, 'verify')}>{t('Verify')}</button>
                {r.directoryVerifiedAt && <button className="btn-danger" disabled={(note[r.id] ?? '').trim().length < 3} onClick={() => act(r.id, 'unverify')}>{t('Remove verification')}</button>}
              </div>
            </div>
          ))}
        </div>
      )}
    </PlainShell>
  );
}
