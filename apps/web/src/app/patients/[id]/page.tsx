'use client';

import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, openPdf, timeIST } from '@/lib/api';
import { useBusiness, useSession } from '@/lib/session';
import { ErrorNote, Shell, STATUS_LABEL, STATUS_STYLE } from '@/components/Shell';
import { PatientPicker } from '@/components/PatientPicker';
import { VisitCard } from '@/components/VisitCard';
import { PatientFiles } from '@/components/PatientFiles';
import { PatientPrivacy } from '@/components/PatientPrivacy';
import { PatientPackages } from '@/components/PatientPackages';
import { tk, useT } from '@/lib/i18n';
import { LockIcon } from '@/components/StepUp';
import { Bone, CardsSkeleton, Waiting } from '@/components/States';

export default function PatientPage() {
  const { id } = useParams<{ id: string }>();
  const { session } = useSession();
  const t = useT();
  const [p, setP] = useState<any>(null);
  const [edit, setEdit] = useState(false);
  const [linking, setLinking] = useState(false);
  const [form, setForm] = useState({ allergies: '', chronicConditions: '', notes: '' });
  const [error, setError] = useState<string | null>(null);
  // What this person may see is decided by the server (treating doctor, nurse, emergency access);
  // the screen only follows it.
  const access: { level: 'full' | 'vitals' | 'contact'; basis: string; canRequestEmergency: boolean; emergencyUntil: string | null } | undefined = p?.clinicalAccess;
  const clinicalRole = !!access && access.level !== 'contact';
  // Businesses that are not clinics keep no health history, allergies or prescriptions; just notes.
  const { clinical: isClinicBusiness } = useBusiness();
  const clinical = clinicalRole && isClinicBusiness;

  const load = useCallback(() => api(`/patients/${id}`).then((d) => {
    setP(d);
    setForm({ allergies: (d.allergies ?? []).join(', '), chronicConditions: (d.chronicConditions ?? []).join(', '), notes: d.notes ?? '' });
  }).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
    try {
      await api(`/patients/${id}`, { method: 'PATCH', json: { allergies: list(form.allergies), chronicConditions: list(form.chronicConditions), notes: form.notes } });
      setEdit(false);
      load();
    } catch (e) { setError((e as Error).message); }
  };

  if (!p) return (
    <Shell>
      <ErrorNote error={error} />
      {!error && (
        <>
          <Waiting className="mb-5 space-y-2"><Bone className="h-9 w-56" /><Bone className="h-4 w-40" /></Waiting>
          <CardsSkeleton n={2} grid={`gap-4 ${isClinicBusiness ? 'lg:grid-cols-[1fr_2fr]' : 'lg:max-w-2xl'}`} box="h-72" />
        </>
      )}
    </Shell>
  );
  return (
    <Shell>
      <ErrorNote error={error} />
      <div className="mb-5">
        <h1 className="h1">{p.name}</h1>
        <p className="text-sm text-slate-500">
          {[p.ageYears != null ? t('{n} years', { n: p.ageYears }) : null, p.gender ? t(p.gender) : null, `+${p.mobile}`, p.abhaId ? `ABHA ${p.abhaId}` : null].filter(Boolean).join(' · ')}
        </p>
      </div>
      {isClinicBusiness && access && <AccessBanner patientId={p.id} access={access} onGranted={load} onError={setError} />}
      <div className={`grid gap-4 ${isClinicBusiness ? 'lg:grid-cols-[1fr_2fr]' : 'lg:max-w-2xl'}`}>
        <div className="space-y-4">
          {clinical && (
            <section className="card space-y-2">
              <div className="flex items-center justify-between"><h2 className="h2">{t('Clinical profile')}</h2>
                {!edit && <button className="text-sm text-brand-700" onClick={() => setEdit(true)}>{t('Edit')}</button>}</div>
              {edit ? (
                <div className="space-y-2">
                  <div><label className="label">{t('Allergies (comma separated)')}</label><input className="input" value={form.allergies} onChange={(e) => setForm({ ...form, allergies: e.target.value })} /></div>
                  <div><label className="label">{t('Chronic conditions')}</label><input className="input" value={form.chronicConditions} onChange={(e) => setForm({ ...form, chronicConditions: e.target.value })} /></div>
                  <div><label className="label">{t('Notes')}</label><textarea className="input" rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
                  <div className="flex gap-2"><button className="btn-primary btn-sm" onClick={save}>{t('Save')}</button><button className="btn-secondary btn-sm" onClick={() => setEdit(false)}>{t('Cancel')}</button></div>
                </div>
              ) : (
                <dl className="space-y-1 text-sm">
                  <div><dt className="inline text-slate-500">{t('Allergies')}: </dt><dd className={`inline ${p.allergies?.length ? 'font-medium text-red-700' : ''}`}>{p.allergies?.join(', ') || t('None recorded')}</dd></div>
                  <div><dt className="inline text-slate-500">{t('Conditions')}: </dt><dd className="inline">{p.chronicConditions?.join(', ') || t('None recorded')}</dd></div>
                  {p.notes && <div><dt className="inline text-slate-500">{t('Notes')}: </dt><dd className="inline">{p.notes}</dd></div>}
                </dl>
              )}
            </section>
          )}
          {clinicalRole && !isClinicBusiness && (
            <section className="card space-y-2">
              <div className="flex items-center justify-between"><h2 className="h2">{t('Notes')}</h2>
                {!edit && <button className="text-sm text-brand-700" onClick={() => setEdit(true)}>{t('Edit')}</button>}</div>
              {edit ? (
                <div className="space-y-2">
                  <textarea className="input" rows={4} aria-label={t('Notes')} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
                  <div className="flex gap-2"><button className="btn-primary btn-sm" onClick={save}>{t('Save')}</button><button className="btn-secondary btn-sm" onClick={() => setEdit(false)}>{t('Cancel')}</button></div>
                </div>
              ) : <p className="whitespace-pre-line text-sm">{p.notes || t('None recorded')}</p>}
            </section>
          )}
          <section className="card space-y-2">
            <div className="flex items-center justify-between"><h2 className="h2">{t('Family')}</h2>
              <button className="text-sm text-brand-700" onClick={() => setLinking(!linking)}>{linking ? t('Close') : t('Link')}</button></div>
            {p.family.length === 0 && !linking && <p className="text-sm text-slate-500">{t('No family members linked.')}</p>}
            {p.family.map((f: any) => <a key={f.id} href={`/patients/${f.id}`} className="block text-sm hover:underline">{f.name}{f.ageYears != null ? `, ${f.ageYears}y` : ''}</a>)}
            {linking && <PatientPicker value={null} onChange={async (other) => {
              if (!other) return;
              try { await api(`/patients/${id}/family`, { method: 'POST', json: { patientId: other.id } }); setLinking(false); load(); }
              catch (e) { setError((e as Error).message); }
            }} />}
          </section>
          <PatientPackages patientId={p.id} onError={setError} />
          {clinicalRole && <PatientFiles patientId={p.id} onError={setError} />}
          <Preferences p={p} onChange={load} onError={setError} />
          {session?.role === 'OWNER' && <PatientPrivacy p={p} onDone={load} onError={setError} />}
          <section className="card">
            <h2 className="h2 mb-2">{t('Appointments')}</h2>
            <ul className="space-y-1 text-sm">
              {p.appointments.map((a: any) => (
                <li key={a.id} className="flex justify-between">
                  <span>{dateLabel(a.startsAt)} {timeIST(a.startsAt)} · {a.doctor.name}</span>
                  <span className={`badge ${STATUS_STYLE[a.status]}`}>{t(STATUS_LABEL[a.status])}</span>
                </li>
              ))}
              {p.appointments.length === 0 && <li className="text-slate-500">{t('None yet.')}</li>}
            </ul>
          </section>
        </div>
        {isClinicBusiness && <section className="card">
          <h2 className="h2 mb-3">{t('Visit history')}</h2>
          {!clinical && <p className="text-sm text-slate-500">{t('Clinical history is visible only to the doctors treating this patient and to nurses.')}</p>}
          {clinical && p.visits.length === 0 && <p className="text-sm text-slate-500">{t('No visits yet.')}</p>}
          <div className="space-y-3">
            {p.visits.map((v: any) => <VisitCard key={v.id} v={v} onPdf={(rx) => openPdf(`/prescriptions/${rx}/pdf`).catch((e) => setError(e.message))} />)}
          </div>
        </section>}
      </div>
    </Shell>
  );
}

const BASIS: Record<string, string> = {
  treating_doctor: tk('You are treating this patient'),
  nurse: tk('Nurse access: vitals and history'),
  emergency: tk('Emergency access'),
};

/**
 * Says why the records are or are not shown. A doctor who does not treat this patient can ask
 * for emergency access with a reason; it lasts 30 minutes and the owner sees it.
 */
function AccessBanner({ patientId, access, onGranted, onError }: {
  patientId: string;
  access: { level: string; basis: string; canRequestEmergency: boolean; emergencyUntil: string | null };
  onGranted: () => void;
  onError: (m: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try { await api(`/patients/${patientId}/emergency-access`, { method: 'POST', json: { reason } }); setOpen(false); setReason(''); onGranted(); }
    catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  };
  if (access.level !== 'contact') {
    return (
      <div className={`mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-[0.8px] border-ink px-4 py-2 text-sm ${access.basis === 'emergency' ? 'bg-pop' : 'bg-surface'}`}>
        <LockIcon />
        <span className="font-medium">{t(BASIS[access.basis] ?? access.basis)}</span>
        {access.emergencyUntil && <span>{t('until {time}', { time: timeIST(access.emergencyUntil) })} · {t('The clinic owner can see this access.')}</span>}
      </div>
    );
  }
  return (
    <div className="mb-4 space-y-2 border-[0.8px] border-ink bg-surface px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <LockIcon />
        <span className="font-medium">{t('Contact details only')}</span>
        <span className="text-slate-600">{t('Clinical records open for the doctor treating this patient.')}</span>
        {access.canRequestEmergency && !open && <button className="btn-secondary btn-sm ml-auto" onClick={() => setOpen(true)}>{t('Emergency access')}</button>}
      </div>
      {open && (
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (reason.trim().length >= 10) submit(); }}>
          <input className="input min-w-0 flex-1" autoFocus aria-label={t('Reason')} placeholder={t('Why do you need this patient’s records now?')} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          <button className="btn-danger" disabled={busy || reason.trim().length < 10}>{t('Open for 30 minutes')}</button>
          <button type="button" className="btn" onClick={() => setOpen(false)}>{t('Cancel')}</button>
          <p className="w-full text-xs text-slate-500">{t('This is recorded with your name and reason and shown to the clinic owner.')}</p>
        </form>
      )}
    </div>
  );
}

const PURPOSE: Record<string, string> = { whatsapp_reminders: tk('WhatsApp reminders'), promotions: tk('Offers and health camps'), records: tk('Health records'), whatsapp_service: tk('WhatsApp messages') };

/** Reminder and offer preferences, with the consent history behind them. */
function Preferences({ p, onChange, onError }: { p: any; onChange: () => Promise<unknown> | void; onError: (m: string) => void }) {
  const t = useT();
  // What was just ticked, shown until the server's answer arrives (or taken back if it refuses).
  const [want, setWant] = useState<{ remindersOptOut?: boolean; promoOptIn?: boolean }>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { setWant({}); }, [p]); // the patient was read again: that is the truth now
  const set = async (json: typeof want) => {
    setWant((w) => ({ ...w, ...json }));
    setBusy(true);
    try { await api(`/patients/${p.id}/preferences`, { method: 'PATCH', json }); await onChange(); }
    catch (e) { setWant(({ ...w }) => { for (const k of Object.keys(json) as (keyof typeof json)[]) delete w[k]; return w; }); onError((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <section className="card space-y-2">
      <h2 className="h2">{t('Messages and consent')}</h2>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" disabled={busy} checked={!(want.remindersOptOut ?? p.remindersOptOut)} onChange={(e) => set({ remindersOptOut: !e.target.checked })} />
        {t('Appointment and follow-up reminders on WhatsApp')}
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" disabled={busy} checked={want.promoOptIn ?? p.promoOptIn} onChange={(e) => set({ promoOptIn: e.target.checked })} />
        {t("Offers and health camps (only with the patient's agreement)")}
      </label>
      <p className="text-xs text-slate-500">{t('Patients can also reply STOP or START on WhatsApp.')}</p>
      {p.consents?.length > 0 && (
        <ul className="border-t border-slate-100 pt-2 text-xs text-slate-500">
          {p.consents.slice(0, 6).map((c: any) => (
            <li key={c.id}>
              {PURPOSE[c.purpose] ? t(PURPOSE[c.purpose]) : c.purpose}: {t('given {date}', { date: dateLabel(c.givenAt) })}
              {c.withdrawnAt ? `, ${t('withdrawn {date}', { date: dateLabel(c.withdrawnAt) })}` : ''}{c.scope ? ` · ${c.scope}` : ''}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
