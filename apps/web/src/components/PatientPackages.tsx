'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel } from '@/lib/api';
import { inr } from '@/lib/billing';
import { can, useSession } from '@/lib/session';
import { tk, useT } from '@/lib/i18n';
import { LinesSkeleton } from '@/components/States';

type Status = 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
interface PatientPackage {
  id: string; name: string; sittingsTotal: number; sittingsUsed: number; status: Status; cancelledReason: string | null; createdAt: string;
  invoice: { id: string; number: string; totalPaise: number; receivedPaise: number; status: string };
  sittingsDone: { id: string; at: string; note: string | null }[];
}
interface Pkg { id: string; name: string; sittings: number; pricePaise: number; gstRate: number }

export const PACKAGE_STATUS: Record<Status, { label: string; style: string }> = {
  ACTIVE: { label: tk('In progress'), style: 'bg-sky-50 text-sky-700' },
  COMPLETED: { label: tk('Completed'), style: 'bg-emerald-50 text-emerald-700' },
  CANCELLED: { label: tk('Cancelled'), style: 'bg-slate-100 text-slate-500' },
};

/** Multi-sitting treatments sold as one bill (root canal, aligners), and the sittings used so far. */
export function PatientPackages({ patientId, onError }: { patientId: string; onError: (m: string | null) => void }) {
  const t = useT();
  const { session } = useSession();
  const role = session?.role;
  const canSell = can(role, 'DOCTOR', 'RECEPTIONIST');
  const canCount = can(role, 'DOCTOR', 'RECEPTIONIST', 'NURSE');
  const [list, setList] = useState<PatientPackage[] | null>(null);
  const [catalogue, setCatalogue] = useState<Pkg[]>([]);
  const [selling, setSelling] = useState(false);
  const [choice, setChoice] = useState('');
  const [note, setNote] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const [failed, setFailed] = useState(false);
  const load = useCallback(() => api<PatientPackage[]>(`/patients/${patientId}/packages`).then(setList).catch((e) => { setFailed(true); onError(e.message); }), [patientId, onError]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (selling && catalogue.length === 0) api<Pkg[]>('/packages').then(setCatalogue).catch((e) => onError(e.message)); }, [selling, catalogue.length, onError]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); onError(null);
    try { await fn(); await load(); } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  };

  if (!list) return <section className="card space-y-3"><h2 className="h2">{t('Treatment packages')}</h2>{!failed && <LinesSkeleton lines={1} />}</section>;
  return (
    <section className="card space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="h2">{t('Treatment packages')}</h2>
        {canSell && <button className="text-sm text-brand-700" onClick={() => setSelling(!selling)}>{selling ? t('Close') : t('Start a package')}</button>}
      </div>
      {selling && (
        <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
          {catalogue.length === 0 ? <p className="text-slate-500">{t('No packages yet. The owner can add them in Settings.')}</p> : (
            <>
              <select className="input" value={choice} onChange={(e) => setChoice(e.target.value)} aria-label={t('Package')}>
                <option value="">{t('Choose a package')}</option>
                {catalogue.map((p) => <option key={p.id} value={p.id}>{p.name} · {t('{n} sittings', { n: p.sittings })} · {inr(p.pricePaise)}{p.gstRate ? ` + ${p.gstRate}% GST` : ''}</option>)}
              </select>
              <p className="text-xs text-slate-500">{t('This issues one bill for the full package. Payment is taken on the bill as usual.')}</p>
              <button className="btn-primary btn-sm" disabled={!choice || busy} onClick={() => act(async () => {
                await api(`/patients/${patientId}/packages`, { method: 'POST', json: { packageId: choice } });
                setSelling(false); setChoice('');
              })}>{t('Start package and issue bill')}</button>
            </>
          )}
        </div>
      )}
      {list.length === 0 && !selling && <p className="text-sm text-slate-500">{t('None yet.')}</p>}
      {list.map((p) => (
        <div key={p.id} className="space-y-2 border-t border-slate-100 pt-2 text-sm first:border-0 first:pt-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{p.name}</span>
            <span className={`badge ${PACKAGE_STATUS[p.status].style}`}>{t(PACKAGE_STATUS[p.status].label)}</span>
          </div>
          <div className="h-2 overflow-hidden rounded bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={p.sittingsTotal} aria-valuenow={p.sittingsUsed}>
            <div className="h-full bg-brand-600" style={{ width: `${(100 * p.sittingsUsed) / p.sittingsTotal}%` }} />
          </div>
          <p className="text-xs text-slate-600">
            {t('{used} of {total} sittings done', { used: p.sittingsUsed, total: p.sittingsTotal })} · {t('Bill')} {can(role, 'RECEPTIONIST', 'ACCOUNTANT', 'DOCTOR')
              ? <Link className="text-brand-700 hover:underline" href={`/billing/${p.invoice.id}`}>{p.invoice.number}</Link> : p.invoice.number}
            {' '}({inr(p.invoice.totalPaise)}{p.invoice.receivedPaise < p.invoice.totalPaise && p.invoice.status !== 'CANCELLED' ? `, ${t('{amount} due', { amount: inr(p.invoice.totalPaise - p.invoice.receivedPaise) })}` : ''})
          </p>
          {p.sittingsDone.length > 0 && (
            <ol className="list-decimal pl-5 text-xs text-slate-500">
              {p.sittingsDone.map((s) => <li key={s.id}>{dateLabel(s.at)}{s.note ? ` · ${s.note}` : ''}</li>)}
            </ol>
          )}
          {p.status === 'CANCELLED' && p.cancelledReason && <p className="text-xs text-slate-500">{p.cancelledReason}</p>}
          {p.status === 'ACTIVE' && canCount && (
            <div className="flex gap-2">
              <input className="input py-1 text-sm" placeholder={t('What was done (optional)')} value={note[p.id] ?? ''} onChange={(e) => setNote({ ...note, [p.id]: e.target.value })} aria-label={t('Sitting note')} />
              <button className="btn-secondary btn-sm whitespace-nowrap" disabled={busy} onClick={() => act(async () => {
                await api(`/patient-packages/${p.id}/sittings`, { method: 'POST', json: { note: note[p.id]?.trim() || undefined } });
                setNote({ ...note, [p.id]: '' });
              })}>{t('Record sitting')}</button>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
