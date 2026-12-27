'use client';

import { useState } from 'react';
import { api } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { BUCKET_LABEL, BUCKET_STYLE, CATEGORY_LABEL, dateLong, type PortalAppointment, telHref, time12, waHref } from '@/lib/portal';
import { safeHref } from '@/lib/safe-url';
import { Bone, Waiting } from '@/components/States';

/**
 * One appointment: provider, who and when, branch and place, status, contact options, and
 * reschedule, cancel and details. Every change is checked again on the server (owner, status, free time).
 */
export function AppointmentCard({ a, onChanged }: { a: PortalAppointment; onChanged: () => Promise<unknown> | void }) {
  const t = useT();
  const [mode, setMode] = useState<'none' | 'details' | 'move' | 'cancel'>('none');
  const [days, setDays] = useState<{ date: string; slots: { startsAt: string; time: string }[] }[] | null>(null);
  const [date, setDate] = useState('');
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const openMove = () => {
    setMode(mode === 'move' ? 'none' : 'move');
    if (!days) run(async () => {
      const r = await api<{ days: { date: string; slots: { startsAt: string; time: string }[] }[] }>(`/portal/appointments/${a.id}/slots`);
      setDays(r.days);
      setDate(r.days[0]?.date ?? '');
    });
  };
  const place = [a.branch?.name, a.branch?.address ?? a.provider.address].filter(Boolean).join(' · ');
  const when = `${dateLong(a.date)} · ${time12(a.time)}`;
  const enquiry = t('Hello {name}, about my appointment on {when} (ref {ref}): ', { name: a.provider.name, when, ref: a.reference });
  const wa = waHref(a.provider.whatsapp, enquiry);
  const tel = telHref(a.provider.phone);

  return (
    <article className="border-[0.8px] border-ink bg-void/95 p-4" data-testid="appointment">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
            <span>{t(CATEGORY_LABEL[a.provider.category])}</span>
            <span aria-hidden>·</span>
            <span className="font-mono">{t('Ref')} {a.reference}</span>
          </div>
          <h3 className="mt-1 truncate font-heavy text-xl leading-tight">{a.provider.name}</h3>
          <p className="text-sm text-slate-700">{a.doctor.name}{a.doctor.specialty ? ` · ${a.doctor.specialty}` : ''} · {t('For')} {a.patientName}</p>
        </div>
        <span className={`px-2 py-1 text-[10px] font-bold uppercase tracking-[0.12em] ${BUCKET_STYLE[a.bucket]}`}>{t(BUCKET_LABEL[a.bucket])}</span>
      </div>
      <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
        <div><dt className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">{t('Date')}</dt><dd className="font-semibold">{dateLong(a.date)}</dd></div>
        <div><dt className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">{t('Time')}</dt><dd className="font-semibold">{time12(a.time)}</dd></div>
        <div><dt className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">{t('Branch and location')}</dt><dd>{place || a.provider.city || '—'}</dd></div>
      </dl>

      <div className="mt-4 flex flex-wrap gap-2">
        {tel && <a className="btn-secondary btn-sm" href={tel}>{t('Call')}</a>}
        {wa && <a className="btn-secondary btn-sm" href={wa} target="_blank" rel="noopener noreferrer">{t('WhatsApp')}</a>}
        {safeHref(a.provider.directionsUrl) && <a className="btn-secondary btn-sm" href={safeHref(a.provider.directionsUrl)} target="_blank" rel="noopener noreferrer">{t('Directions')}</a>}
        {a.canReschedule && <button className="btn-secondary btn-sm" onClick={openMove} aria-expanded={mode === 'move'}>{t('Reschedule')}</button>}
        {a.canCancel && <button className="btn-secondary btn-sm" onClick={() => setMode(mode === 'cancel' ? 'none' : 'cancel')}>{t('Cancel')}</button>}
        <button className="btn btn-sm" onClick={() => setMode(mode === 'details' ? 'none' : 'details')} aria-expanded={mode === 'details'}>{t('View details')}</button>
      </div>

      {note && <p role="status" className="mt-3 text-sm font-medium text-emerald-800">{note}</p>}
      {error && <p role="alert" className="mt-3 text-sm font-medium text-red-700">{error}</p>}

      {mode === 'details' && (
        <dl className="mt-4 grid gap-2 border-t-[0.8px] border-ink/30 pt-3 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-muted">{t('Reference')}</dt><dd className="font-mono font-semibold">{a.reference}</dd></div>
          <div><dt className="text-xs text-muted">{t('Token')}</dt><dd className="font-semibold">{a.token}</dd></div>
          <div><dt className="text-xs text-muted">{t('With')}</dt><dd>{a.doctor.name}{a.doctor.qualification ? `, ${a.doctor.qualification}` : ''}</dd></div>
          <div><dt className="text-xs text-muted">{t('Address')}</dt><dd>{a.branch?.address ?? a.provider.address ?? '—'}</dd></div>
          {a.provider.phone && <div><dt className="text-xs text-muted">{t('Phone')}</dt><dd>{a.provider.phone}</dd></div>}
          {a.provider.whatsapp && <div><dt className="text-xs text-muted">{t('WhatsApp')}</dt><dd>+{a.provider.whatsapp}</dd></div>}
        </dl>
      )}

      {mode === 'cancel' && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t-[0.8px] border-ink/30 pt-3">
          <span className="text-sm">{t('Cancel this appointment?')}</span>
          <button className="btn-danger btn-sm" disabled={busy} onClick={() => run(async () => { await api(`/portal/appointments/${a.id}/cancel`, { method: 'POST' }); setMode('none'); await onChanged(); })}>{t('Yes, cancel')}</button>
          <button className="btn btn-sm" onClick={() => setMode('none')}>{t('Keep it')}</button>
        </div>
      )}

      {mode === 'move' && (
        <div className="mt-4 border-t-[0.8px] border-ink/30 pt-3">
          {!days ? !error && <Waiting className="flex flex-wrap gap-1.5">{Array.from({ length: 6 }, (_, i) => <Bone key={i} className="h-7 w-24" />)}</Waiting> : days.length === 0 ? (
            <p className="text-sm text-slate-600">{t('No free times in the next 14 days. Please contact the provider.')}</p>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('Date')}>
                {days.map((d) => (
                  <button key={d.date} type="button" role="radio" aria-checked={date === d.date} onClick={() => { setDate(d.date); setPick(''); }}
                    className={`border-[0.8px] px-2.5 py-1 text-xs font-semibold ${date === d.date ? 'border-ink bg-ink text-void' : 'border-ink/40 bg-void'}`}>{dateLong(d.date)}</button>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('Time')}>
                {(days.find((d) => d.date === date)?.slots ?? []).map((s) => (
                  <button key={s.startsAt} type="button" role="radio" aria-checked={pick === s.startsAt} onClick={() => setPick(s.startsAt)}
                    className={`border-[0.8px] px-2.5 py-1 text-sm ${pick === s.startsAt ? 'border-ink bg-pop font-bold' : 'border-ink/40 bg-void'}`}>{time12(s.time)}</button>
                ))}
              </div>
              <button className="btn-primary btn-sm mt-3" disabled={busy || !pick} onClick={() => run(async () => {
                const r = await api<{ reference: string }>(`/portal/appointments/${a.id}/reschedule`, { method: 'POST', json: { startsAt: pick } });
                setNote(t('Moved. New reference {ref}.', { ref: r.reference }));
                setMode('none'); setDays(null);
                await onChanged();
              })}>{busy ? t('Saving…') : t('Confirm new time')}</button>
            </>
          )}
        </div>
      )}
    </article>
  );
}
