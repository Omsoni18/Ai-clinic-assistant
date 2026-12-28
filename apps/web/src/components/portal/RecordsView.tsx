'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, openPdf, rupees, timeIST } from '@/lib/api';
import { ErrorNote } from '@/components/Shell';
import { LinkClinics, type Links } from '@/components/portal/LinkClinics';
import { PageTitle, PortalShell } from '@/components/portal/PortalShell';
import { tk, useT } from '@/lib/i18n';
import { safeHref } from '@/lib/safe-url';
import { CardsSkeleton, EmptyState, LinesSkeleton } from '@/components/States';

interface ClinicRecords {
  clinic: { id: string; name: string; city: string | null; address: string | null; phone: string | null; mapUrl: string | null };
  patients: { id: string; name: string }[];
  upcoming: { id: string; patientName: string; doctorName: string; startsAt: string; token: number; status: string; canCancel: boolean }[];
  prescriptions: { id: string; patientName: string; doctorName: string; signedAt: string; diagnosis: string | null; followUpDate: string | null; hasPdf: boolean }[];
  bills: { id: string; patientName: string; number: string; totalPaise: number; receivedPaise: number; status: string; createdAt: string }[];
}

interface AccessRow { at: string; action: string; clinic: string; patientName: string; by: string }

const ACTION: Record<string, string> = { read: tk('Viewed'), update: tk('Updated'), link: tk('Linked by you'), unlink: tk('Unlinked by you'), emergency_access: tk('Emergency access'), support_view: tk('Platform support view'), export: tk('Exported') };
const BY: Record<string, string> = { You: tk('You'), OWNER: tk('owner'), DOCTOR: tk('doctor'), RECEPTIONIST: tk('receptionist'), NURSE: tk('nurse'), ACCOUNTANT: tk('accountant'), 'Platform support': tk('Platform support'), System: tk('System') };

const BILL_STATUS: Record<string, string> = { ISSUED: tk('Unpaid'), PARTIALLY_PAID: tk('Part paid'), PAID: tk('Paid'), CANCELLED: tk('Cancelled') };

/**
 * Health records (prescriptions and bills) from linked providers, and who opened them. Clients of
 * companies and finance offices see the same page as Invoices, with bills only.
 */
export function RecordsView({ invoicesOnly = false }: { invoicesOnly?: boolean }) {
  const t = useT();
  const [data, setData] = useState<{ mobile: string | null; mobileVerified: boolean; clinics: ClinicRecords[]; clinicsToLink: number } | null>(null);
  const [links, setLinks] = useState<Links | null>(null);
  const [log, setLog] = useState<AccessRow[] | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Shown together: the "link your records" box sits above the records and would push them down.
  // Each still counts on its own, so records are never held back because the other list failed.
  const load = useCallback(async () => {
    const [d, l] = await Promise.allSettled([api('/portal'), api<Links>('/portal/links')]);
    if (l.status === 'fulfilled') setLinks(l.value); else setError(l.reason.message);
    if (d.status === 'fulfilled') setData(d.value); else setError(d.reason.message);
  }, []);
  useEffect(() => { load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const unlink = async (clinicId: string) => {
    await api(`/portal/links/${clinicId}`, { method: 'DELETE' });
    // Hidden as soon as the server has unlinked it, whether or not the page can be read again.
    setData((d) => d && { ...d, clinics: d.clinics.filter((c) => c.clinic.id !== clinicId), clinicsToLink: d.clinicsToLink + 1 });
    await load();
  };
  const toLink = links ? links.available.length : data?.clinicsToLink;

  return (
    <PortalShell>
      <div className="mb-8"><PageTitle title={invoicesOnly ? t('Invoices') : t('Health Records')} note={invoicesOnly ? t('Bills from providers you linked to your number.') : t('Prescriptions and bills from providers you linked to your number.')} /></div>
      <ErrorNote error={error} />
      {links && links.available.length > 0 && <LinkClinics available={links.available} onLinked={load} />}
      {data === null ? !error && <CardsSkeleton n={2} grid="gap-6" box="h-56" /> : data.clinics.length === 0 ? (
        <EmptyState icon="file" framed title={toLink ? t('Link your records to see them') : t('No records yet')}>
          {toLink ? t('Your records stay hidden until you confirm they are yours.') : data && !data.mobile ? t('Nothing here yet. Your bookings are under My Appointments; prescriptions and bills from them appear here. Records an organisation already keeps under your phone number open only when you register with that number.') : t('We could not find any clinic visits for this number. Records appear here once a clinic using this app registers you with this mobile number.')}
        </EmptyState>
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
                  <button className="btn" disabled={busy} onClick={() => act(() => unlink(c.clinic.id))}>{t('Unlink')}</button>
                  {c.clinic.phone && <a className="btn-secondary" href={`tel:${c.clinic.phone.replace(/\s/g, '')}`}>{t('Call clinic')}</a>}
                  {safeHref(c.clinic.mapUrl) && <a className="btn-secondary" href={safeHref(c.clinic.mapUrl)} target="_blank" rel="noreferrer">{t('Map')}</a>}
                </div>
              </div>

              {!invoicesOnly && <div>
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
              </div>}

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
            {showLog && (log === null ? !error && <LinesSkeleton /> : log.length === 0 ? <p className="text-sm text-slate-500">{t('Nothing yet.')}</p> : (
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
          {data.mobile && data.mobileVerified && <p className="text-xs text-slate-400">{t('Showing records for {mobile}. Family members registered with this number are shown together.', { mobile: data.mobile.replace(/^91/, '') })}</p>}
        </div>
      )}
    </PortalShell>
  );
}
