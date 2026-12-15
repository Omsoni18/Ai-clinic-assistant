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

interface Links {
  linked: { clinicId: string; name: string; city: string | null }[];
  available: { clinicId: string; name: string; city: string | null; records: number; needsDob: boolean }[];
}
interface AccessRow { at: string; action: string; clinic: string; patientName: string; by: string }

const ACTION: Record<string, string> = { read: tk('Viewed'), update: tk('Updated'), link: tk('Linked by you'), unlink: tk('Unlinked by you'), emergency_access: tk('Emergency access'), support_view: tk('Platform support view'), export: tk('Exported') };
const BY: Record<string, string> = { You: tk('You'), OWNER: tk('owner'), DOCTOR: tk('doctor'), RECEPTIONIST: tk('receptionist'), NURSE: tk('nurse'), ACCOUNTANT: tk('accountant'), 'Platform support': tk('Platform support'), System: tk('System') };

/**
 * Records found for this number at clinics not yet linked. No patient names are shown before
 * linking (a recycled number must not reveal who had it). Linking needs consent, and the date
 * of birth when the clinic has one.
 */
function LinkClinics({ available, onLinked }: { available: Links['available']; onLinked: () => Promise<unknown> }) {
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
              <div><div className="font-semibold">{c.name}</div><div className="text-xs text-muted">{[c.city, t('{n} records', { n: c.records })].filter(Boolean).join(' · ')}</div></div>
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

const BILL_STATUS: Record<string, string> = { ISSUED: tk('Unpaid'), PARTIALLY_PAID: tk('Part paid'), PAID: tk('Paid'), CANCELLED: tk('Cancelled') };

export default function MyRecordsPage() {
  const t = useT();
  const [data, setData] = useState<{ mobile: string; clinics: ClinicRecords[]; clinicsToLink: number } | null>(null);
  const [links, setLinks] = useState<Links | null>(null);
  const [log, setLog] = useState<AccessRow[] | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => Promise.all([
    api('/portal').then(setData),
    api<Links>('/portal/links').then(setLinks),
  ]).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <PlainShell title={t('My appointments and prescriptions')}>
      <ErrorNote error={error} />
      {links && links.available.length > 0 && <LinkClinics available={links.available} onLinked={load} />}
      {data === null ? (
        <p className="text-sm text-slate-500">{t('Loading…')}</p>
      ) : data.clinics.length === 0 ? (
        <div className="card max-w-lg space-y-2">
          <h1 className="h1">{links?.available.length ? t('Link your records to see them') : t('No records yet')}</h1>
          <p className="text-sm text-slate-600">{links?.available.length ? t('Your records stay hidden until you confirm they are yours.') : t('We could not find any clinic visits for this number. Records appear here once a clinic using this app registers you with this mobile number.')}</p>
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
                <div className="flex flex-wrap gap-2">
                  <button className="btn" disabled={busy} onClick={() => act(async () => { await api(`/portal/links/${c.clinic.id}`, { method: 'DELETE' }); await load(); })}>{t('Unlink')}</button>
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
          <section className="card space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="h2">{t('Who opened my records')}</h2>
              <button className="btn-secondary btn-sm" onClick={() => { setShowLog(!showLog); if (!log) api<AccessRow[]>('/portal/access-log').then(setLog).catch((e) => setError(e.message)); }}>{showLog ? t('Hide') : t('Show')}</button>
            </div>
            {showLog && (log === null ? <p className="text-sm text-slate-500">{t('Loading…')}</p> : log.length === 0 ? <p className="text-sm text-slate-500">{t('Nothing yet.')}</p> : (
              <ul className="divide-y divide-slate-100 text-sm">
                {log.map((r, i) => (
                  <li key={i} className="flex flex-wrap justify-between gap-2 py-1.5">
                    <span>{t(ACTION[r.action] ?? r.action)} · {r.patientName} · {r.clinic}</span>
                    <span className="text-xs text-slate-500">{t(BY[r.by] ?? r.by)} · {dateLabel(r.at)} {timeIST(r.at)}</span>
                  </li>
                ))}
              </ul>
            ))}
          </section>
          <p className="text-xs text-slate-400">{t('Showing records for {mobile}. Family members registered with this number are shown together.', { mobile: data.mobile.replace(/^91/, '') })}</p>
        </div>
      )}
    </PlainShell>
  );
}
