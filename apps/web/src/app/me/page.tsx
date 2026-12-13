'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, openPdf, rupees, timeIST } from '@/lib/api';
import { ErrorNote, PlainShell } from '@/components/Shell';
import { tk, useT } from '@/lib/i18n';

interface ClinicRecords {
  clinic: { id: string; name: string; city: string | null; address: string | null; phone: string | null; mapUrl: string | null };
  patients: { id: string; name: string }[];
  upcoming: { id: string; patientName: string; doctorName: string; startsAt: string; token: number; status: string; canCancel: boolean }[];
  prescriptions: { id: string; patientName: string; doctorName: string; signedAt: string; diagnosis: string | null; followUpDate: string | null; hasPdf: boolean }[];
  bills: { id: string; patientName: string; number: string; totalPaise: number; receivedPaise: number; status: string; createdAt: string }[];
}

const BILL_STATUS: Record<string, string> = { ISSUED: tk('Unpaid'), PARTIALLY_PAID: tk('Part paid'), PAID: tk('Paid'), CANCELLED: tk('Cancelled') };

export default function MyRecordsPage() {
  const t = useT();
  const [data, setData] = useState<{ mobile: string; clinics: ClinicRecords[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api('/portal').then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <PlainShell title={t('My appointments and prescriptions')}>
      <ErrorNote error={error} />
      {data === null ? (
        <p className="text-sm text-slate-500">{t('Loading…')}</p>
      ) : data.clinics.length === 0 ? (
        <div className="card max-w-lg space-y-2">
          <h1 className="h1">{t('No records yet')}</h1>
          <p className="text-sm text-slate-600">{t('We could not find any clinic visits for this number. Records appear here once a clinic using this app registers you with this mobile number.')}</p>
        </div>
      ) : (
        <div className="space-y-6">
          {data.clinics.map((c) => (
            <section key={c.clinic.id} className="card space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-lg font-semibold">{c.clinic.name}</h2>
                  <p className="text-sm text-slate-500">{[c.clinic.address, c.clinic.city].filter(Boolean).join(', ')}</p>
                  <p className="text-xs text-slate-400">{t('For')}: {c.patients.map((p) => p.name).join(', ')}</p>
                </div>
                <div className="flex gap-2">
                  {c.clinic.phone && <a className="btn-secondary" href={`tel:${c.clinic.phone.replace(/\s/g, '')}`}>{t('Call clinic')}</a>}
                  {c.clinic.mapUrl && <a className="btn-secondary" href={c.clinic.mapUrl} target="_blank" rel="noreferrer">{t('Map')}</a>}
                </div>
              </div>

              <div>
                <h3 className="mb-2 text-sm font-semibold text-slate-700">{t('Upcoming appointments')}</h3>
                {c.upcoming.length === 0 ? <p className="text-sm text-slate-500">{t('None booked.')}</p> : (
                  <ul className="divide-y divide-slate-100 text-sm">
                    {c.upcoming.map((a) => (
                      <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <div>
                          <div className="font-medium">{dateLabel(a.startsAt)} · {timeIST(a.startsAt)}</div>
                          <div className="text-slate-500">{a.patientName} · {a.doctorName} · {t('Token')} {a.token}</div>
                        </div>
                        {a.canCancel && (confirm === a.id ? (
                          <div className="flex gap-2">
                            <button className="btn-danger" disabled={busy} onClick={() => act(async () => { await api(`/portal/appointments/${a.id}/cancel`, { method: 'POST' }); setConfirm(null); await load(); })}>{t('Yes, cancel')}</button>
                            <button className="btn" onClick={() => setConfirm(null)}>{t('Keep it')}</button>
                          </div>
                        ) : (
                          <button className="btn-secondary" onClick={() => setConfirm(a.id)}>{t('Cancel')}</button>
                        ))}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h3 className="mb-2 text-sm font-semibold text-slate-700">{t('Prescriptions')}</h3>
                {c.prescriptions.length === 0 ? <p className="text-sm text-slate-500">{t('None yet.')}</p> : (
                  <ul className="divide-y divide-slate-100 text-sm">
                    {c.prescriptions.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <div>
                          <div className="font-medium">{dateLabel(r.signedAt)} · {r.patientName}</div>
                          <div className="text-slate-500">{r.doctorName}{r.diagnosis ? ` · ${r.diagnosis}` : ''}{r.followUpDate ? ` · ${t('Follow-up')}: ${dateLabel(r.followUpDate.slice(0, 10))}` : ''}</div>
                        </div>
                        {r.hasPdf && <button className="btn-secondary" disabled={busy} onClick={() => act(() => openPdf(`/portal/prescriptions/${r.id}/pdf`))}>{t('Download PDF')}</button>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h3 className="mb-2 text-sm font-semibold text-slate-700">{t('Bills')}</h3>
                {c.bills.length === 0 ? <p className="text-sm text-slate-500">{t('None yet.')}</p> : (
                  <ul className="divide-y divide-slate-100 text-sm">
                    {c.bills.map((b) => (
                      <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <div>
                          <div className="font-medium">{b.number} · {rupees(b.totalPaise)}</div>
                          <div className="text-slate-500">{dateLabel(b.createdAt)} · {b.patientName}</div>
                        </div>
                        <span className="text-xs font-medium text-slate-600">{t(BILL_STATUS[b.status] ?? b.status)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          ))}
          <p className="text-xs text-slate-400">{t('Showing records for {mobile}. Family members registered with this number are shown together.', { mobile: data.mobile.replace(/^91/, '') })}</p>
        </div>
      )}
    </PlainShell>
  );
}
