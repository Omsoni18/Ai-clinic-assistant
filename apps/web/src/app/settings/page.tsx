'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, dateLabel, rupees } from '@/lib/api';
import { ErrorNote, ROLE_LABEL, Shell } from '@/components/Shell';
import { tk, useT } from '@/lib/i18n';
import { inr, toPaise } from '@/lib/billing';
import { isClinic, specialtyOf } from '@/lib/specialties';
import { BusinessTypeSelect } from '@/components/BusinessTypeSelect';
import { useSession } from '@/lib/session';
import { LinesSkeleton } from '@/components/States';

const DAYS = [tk('Sun'), tk('Mon'), tk('Tue'), tk('Wed'), tk('Thu'), tk('Fri'), tk('Sat')];
const ROLES = ['DOCTOR', 'RECEPTIONIST', 'NURSE', 'ACCOUNTANT', 'OWNER'];

export default function SettingsPage() {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const wrap = (fn: () => Promise<unknown>) => async () => { setError(null); try { await fn(); } catch (e) { setError((e as Error).message); } };
  // The clinic's type sets sensible defaults below (doctor specialty, council, package examples).
  const [specialty, setSpecialty] = useState<string | null>(null);
  return (
    <Shell>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="h1">{t('Clinic settings')}</h1>
        <div className="flex flex-wrap gap-2">
          <Link href="/settings/listing" className="btn-secondary">{t('Public listing')}</Link>
          <Link href="/settings/contacts" className="btn-secondary">{t('Contact information')}</Link>
          <Link href="/settings/plan" className="btn-secondary">{t('Plan and billing')}</Link>
          <Link href="/settings/access" className="btn-secondary">{t('Access codes')}</Link>
        </div>
      </div>
      <ErrorNote error={error} />
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <ClinicProfile wrap={wrap} onSpecialty={setSpecialty} />
        <Staff wrap={wrap} />
        <div className="lg:col-span-2"><Doctors wrap={wrap} specialty={specialty} /></div>
        <Holidays wrap={wrap} />
        <ReminderSettings wrap={wrap} />
        <PaymentSettings wrap={wrap} />
        <div className="lg:col-span-2"><Packages wrap={wrap} specialty={specialty} /></div>
      </div>
    </Shell>
  );
}

type Wrap = (fn: () => Promise<unknown>) => () => Promise<void>;

/** Reads a section's data once when it opens. Says whether that failed, so its placeholder can go away. */
function useFirstLoad(wrap: Wrap, load: () => Promise<unknown>) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { wrap(() => load().catch((e) => { setFailed(true); throw e; }))(); /* eslint-disable-line react-hooks/exhaustive-deps */ }, []);
  return failed;
}

function ClinicProfile({ wrap, onSpecialty }: { wrap: Wrap; onSpecialty: (s: string) => void }) {
  const t = useT();
  const [c, setC] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const { refresh } = useSession();
  useEffect(() => {
    api('/clinic').then((d) => {
      setC(Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === 'string' ? v : ''])));
      onSpecialty(d.specialty);
    });
  }, [onSpecialty]);
  const fields: [string, string, string?][] = [
    ['name', tk('Clinic name')], ['address', tk('Address')], ['city', tk('City')], ['phone', tk('Phone')], ['mapUrl', tk('Google Maps link')], ['gstin', tk('GSTIN (optional)')],
    ['whatsappNumber', tk('WhatsApp number'), tk('Number patients message, with country code')],
    ['whatsappPhoneNumberId', tk('WhatsApp phone number ID'), tk('From Meta’s WhatsApp Manager; set during onboarding')],
  ];
  return (
    <section className="card space-y-3">
      <h2 className="h2">{t('Clinic profile')}</h2>
      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2"><label className="label" htmlFor="clinic-type">{t('Type of business')}</label>
          <BusinessTypeSelect id="clinic-type" value={c.specialty ?? 'general'} onChange={(specialty) => { setC({ ...c, specialty }); setSaved(false); }} /></div>
        {fields.map(([k, label, hint]) => (
          <div key={k} className={k === 'address' ? 'col-span-2' : ''}><label className="label" htmlFor={`clinic-${k}`}>{t(label)}</label>
            <input id={`clinic-${k}`} className="input" value={c[k] ?? ''} onChange={(e) => { setC({ ...c, [k]: e.target.value }); setSaved(false); }} />
            {hint && <p className="mt-0.5 text-[11px] text-slate-400">{t(hint)}</p>}</div>
        ))}
      </div>
      <div><label className="label" htmlFor="clinic-faq">{t('Answers for the AI receptionist (parking, payments, common questions)')}</label>
        <textarea id="clinic-faq" className="input" rows={4} value={c.faq ?? ''} onChange={(e) => { setC({ ...c, faq: e.target.value }); setSaved(false); }} /></div>
      <button className="btn-primary" onClick={wrap(async () => {
        const body = Object.fromEntries(fields.map(([k]) => [k, c[k]]).concat([['faq', c.faq], ['specialty', c.specialty]]).filter(([, v]) => v));
        const r = await api<{ accessCode?: { code: string } }>('/clinic', { method: 'PATCH', json: body });
        // A different kind of business now (e.g. became a clinic): its new access code is shown this once.
        if (r.accessCode) window.alert(t('Your new access code is {code}. Your staff need it to sign in. It is shown only now.', { code: r.accessCode.code }));
        if (c.specialty) onSpecialty(c.specialty);
        // The app's wording (patient or client, doctor or consultant) follows the kind of business.
        await refresh();
        setSaved(true);
      })}>{saved ? t('Saved ✓') : t('Save')}</button>
    </section>
  );
}

function Staff({ wrap }: { wrap: Wrap }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [f, setF] = useState({ name: '', mobile: '', role: 'RECEPTIONIST', email: '' });
  const [note, setNote] = useState<string | null>(null);
  // Adding a sign-in email for someone who has none (codes go by email until SMS is set up).
  const [emailFor, setEmailFor] = useState<{ id: string; email: string } | null>(null);
  const t = useT();
  const load = useCallback(() => api('/clinic/staff').then(setRows), []);
  const failed = useFirstLoad(wrap, load);
  return (
    <section className="card space-y-3">
      <h2 className="h2">{t('Staff')}</h2>
      <ul className="divide-y divide-slate-100 text-sm">
        {rows === null && !failed && <li className="list-none"><LinesSkeleton /></li>}
        {rows?.map((m) => (
          <li key={m.id} className="flex items-center justify-between py-2">
            <span>{m.user?.name ?? '—'} <span className="text-slate-400">+{m.user?.mobile}</span>
              {m.user?.email ? <span className="block text-xs text-slate-400">{m.user.email}</span>
                : emailFor?.id === m.id ? (
                  <span className="mt-1 flex gap-1">
                    <input type="email" className="input py-1 text-xs" placeholder="name@example.com" aria-label={t('Email address')} autoFocus
                      value={emailFor?.email ?? ''} onChange={(e) => setEmailFor({ id: m.id, email: e.target.value })} />
                    <button className="btn-secondary btn-sm" onClick={wrap(async () => { await api(`/clinic/staff/${m.id}/email`, { method: 'PUT', json: { email: (emailFor?.email ?? '').trim() } }); setEmailFor(null); load(); })}>{t('Save')}</button>
                  </span>
                ) : <button className="block text-xs text-teal hover:underline pointer-coarse:py-3" onClick={() => setEmailFor({ id: m.id, email: '' })}>{t('Add sign-in email')}</button>}
            </span>
            <span className="flex items-center gap-2">
              <span className="badge bg-slate-100 text-slate-600">{t(ROLE_LABEL[m.role])}</span>
              {!m.active && <span className="badge bg-red-50 text-red-600">{t('removed')}</span>}
              {m.role !== 'OWNER' && m.active && <button className="tap whitespace-nowrap text-xs text-slate-500 hover:text-slate-800" title={t('Ends their sessions on every device')} onClick={wrap(async () => { const r = await api(`/clinic/staff/${m.id}/sign-out`, { method: 'POST' }); setNote(t('{name} signed out of {n} device(s).', { name: m.user?.name ?? t('Staff member'), n: r.signedOut })); })}>{t('Sign out')}</button>}
              {m.role !== 'OWNER' && <button className="tap text-xs text-slate-500 hover:text-red-600" onClick={wrap(async () => { await api(`/clinic/staff/${m.id}`, { method: 'PATCH', json: { active: !m.active } }); load(); })}>{m.active ? t('Remove') : t('Restore')}</button>}
            </span>
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <input className="input" aria-label={t('Name')} placeholder={t('Name')} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <input className="input" inputMode="tel" aria-label={t('Mobile')} placeholder={t('Mobile')} value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} />
        <select className="input" aria-label={t('Role')} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{ROLES.map((r) => <option key={r} value={r}>{t(ROLE_LABEL[r])}</option>)}</select>
        <input type="email" className="input" aria-label={t('Email address')} placeholder={t('Email address')} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
      </div>
      <button className="btn-secondary" onClick={wrap(async () => { await api('/clinic/staff', { method: 'POST', json: { ...f, email: f.email.trim() || undefined } }); setF({ name: '', mobile: '', role: 'RECEPTIONIST', email: '' }); load(); })}>{t('Add staff member')}</button>
      {note && <p className="text-xs text-emerald-700">{note}</p>}
      <p className="text-xs text-slate-500">{t('They sign in with their own mobile number and an OTP. Removing someone signs them out at once. Add doctors below so they get a doctor profile.')}</p>
    </section>
  );
}

function Doctors({ wrap, specialty }: { wrap: Wrap; specialty: string | null }) {
  const t = useT();
  const [rows, setRows] = useState<any[] | null>(null);
  const kind = specialtyOf(specialty);
  const clinical = isClinic(specialty);
  const empty = { name: '', qualification: '', registrationNumber: '', registrationCouncil: kind.council, specialty: kind.doctor, fee: '500', slotMinutes: '15', mobile: '' };
  const [f, setF] = useState(empty);
  // Once the clinic's type is known (or changed), pre-fill the doctor's specialty and council.
  useEffect(() => {
    if (specialty) setF((cur) => ({ ...cur, specialty: specialtyOf(specialty).doctor, registrationCouncil: specialtyOf(specialty).council }));
  }, [specialty]);
  const [editing, setEditing] = useState<string | null>(null);
  const load = useCallback(() => api('/doctors').then(setRows), []);
  const failed = useFirstLoad(wrap, load);
  return (
    <section className="card space-y-3">
      <h2 className="h2">{t('Doctors and timings')}</h2>
      <div className="space-y-2">
        {rows === null && !failed && <LinesSkeleton />}
        {rows?.map((d) => (
          <div key={d.id} className="rounded-lg border border-slate-200 p-3 text-sm">
            <div className="flex items-center justify-between">
              <div><b>{d.name}</b> · {[d.specialty, d.qualification, d.registrationNumber && `${t('Reg')} ${d.registrationNumber}`, rupees(d.feePaise), t('{n} min slots', { n: d.slotMinutes })].filter(Boolean).join(' · ')}</div>
              <button className="tap shrink-0 text-sm text-brand-700" onClick={() => setEditing(editing === d.id ? null : d.id)}>{editing === d.id ? t('Close') : t('Edit timings')}</button>
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {d.schedules.length ? DAYS.map((day, w) => {
                const s = d.schedules.filter((x: any) => x.weekday === w);
                return s.length ? `${t(day)} ${s.map((x: any) => `${x.startTime}–${x.endTime}`).join(', ')}` : null;
              }).filter(Boolean).join(' · ') : t('No timings yet')}
            </div>
            {editing === d.id && <TimingsEditor doctor={d} onSaved={() => { setEditing(null); load(); }} wrap={wrap} />}
          </div>
        ))}
      </div>
      <details className="rounded-lg bg-slate-50 p-3">
        <summary className="cursor-pointer text-sm font-medium">{t('+ Add doctor')}</summary>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {([['name', tk('Name')], ['qualification', tk('Qualification')], ['specialty', clinical ? tk('Specialty') : tk('Role or title')], ['registrationNumber', tk('Registration no.')], ['registrationCouncil', tk('Council')], ['fee', tk('Fee ₹')], ['slotMinutes', tk('Slot minutes')], ['mobile', tk('Doctor’s mobile (to sign in)')]] as const)
            // Medical registration is only for clinics.
            .filter(([k]) => clinical || (k !== 'registrationNumber' && k !== 'registrationCouncil')).map(([k, l]) => (
            <div key={k}><label className="label" htmlFor={`doctor-${k}`}>{t(l)}</label><input id={`doctor-${k}`} className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>
          ))}
        </div>
        <button className="btn-primary mt-3" onClick={wrap(async () => {
          const { fee, slotMinutes, mobile, ...rest } = f;
          await api('/doctors', { method: 'POST', json: { ...rest, feePaise: Math.round(Number(fee) * 100), slotMinutes: Number(slotMinutes), ...(mobile ? { mobile } : {}) } });
          setF(empty); load();
        })}>{t('Add doctor')}</button>
      </details>
    </section>
  );
}

function TimingsEditor({ doctor, onSaved, wrap }: { doctor: any; onSaved: () => void; wrap: Wrap }) {
  const [blocks, setBlocks] = useState<{ weekday: number; startTime: string; endTime: string }[]>(
    doctor.schedules.map(({ weekday, startTime, endTime }: any) => ({ weekday, startTime, endTime })),
  );
  const t = useT();
  const copyMonToSat = () => {
    const mon = blocks.filter((b) => b.weekday === 1);
    setBlocks([...blocks.filter((b) => b.weekday === 0), ...[1, 2, 3, 4, 5, 6].flatMap((w) => mon.map((b) => ({ ...b, weekday: w })))]);
  };
  return (
    <div className="mt-3 space-y-2">
      {DAYS.map((day, w) => (
        <div key={w} className="flex flex-wrap items-center gap-2">
          <span className="w-10 text-xs font-medium">{t(day)}</span>
          {blocks.map((b, i) => b.weekday !== w ? null : (
            <span key={i} className="flex items-center gap-1">
              <input type="time" aria-label={`${t(day)}: ${t('From')}`} className="input w-28 px-2 py-1" value={b.startTime} onChange={(e) => setBlocks(blocks.map((x, j) => j === i ? { ...x, startTime: e.target.value } : x))} />–
              <input type="time" aria-label={`${t(day)}: ${t('To')}`} className="input w-28 px-2 py-1" value={b.endTime} onChange={(e) => setBlocks(blocks.map((x, j) => j === i ? { ...x, endTime: e.target.value } : x))} />
              <button aria-label={`${t('Remove')}: ${t(day)} ${b.startTime}–${b.endTime}`} className="tap text-xs text-slate-400 hover:text-red-600" onClick={() => setBlocks(blocks.filter((_, j) => j !== i))}>✕</button>
            </span>
          ))}
          <button className="text-xs text-brand-700" onClick={() => setBlocks([...blocks, { weekday: w, startTime: '10:00', endTime: '13:00' }])}>{t('+ add')}</button>
        </div>
      ))}
      <div className="flex gap-2">
        <button className="btn-secondary btn-sm" onClick={copyMonToSat}>{t('Copy Monday to Mon–Sat')}</button>
        <button className="btn-primary btn-sm" onClick={wrap(async () => { await api(`/doctors/${doctor.id}/schedule`, { method: 'PUT', json: blocks }); onSaved(); })}>{t('Save timings')}</button>
      </div>
    </div>
  );
}

function Holidays({ wrap }: { wrap: Wrap }) {
  const t = useT();
  const [rows, setRows] = useState<any[] | null>(null);
  const [f, setF] = useState({ date: '', reason: '' });
  const load = useCallback(() => api('/holidays').then(setRows), []);
  const failed = useFirstLoad(wrap, load);
  return (
    <section className="card space-y-3">
      <h2 className="h2">{t('Holidays')}</h2>
      <ul className="text-sm">
        {rows === null && !failed && <li className="list-none"><LinesSkeleton /></li>}
        {rows?.map((h) => (
          <li key={h.id} className="flex justify-between py-1">
            <span>{dateLabel(h.date.slice(0, 10))}{h.reason ? ` · ${h.reason}` : ''}{h.doctorId ? ` (${t('one doctor')})` : ''}</span>
            <button className="tap text-xs text-slate-400 hover:text-red-600" onClick={wrap(async () => { await api(`/holidays/${h.id}`, { method: 'DELETE' }); load(); })}>{t('Remove')}</button>
          </li>
        ))}
        {rows?.length === 0 && <li className="text-slate-500">{t('No upcoming holidays.')}</li>}
      </ul>
      <div className="flex gap-2">
        <input type="date" aria-label={t('Date')} className="input w-auto" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
        <input className="input" aria-label={t('Reason (optional)')} placeholder={t('Reason (optional)')} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
        <button className="btn-secondary" onClick={wrap(async () => { await api('/holidays', { method: 'POST', json: { date: f.date, ...(f.reason ? { reason: f.reason } : {}) } }); setF({ date: '', reason: '' }); load(); })}>{t('Add')}</button>
      </div>
    </section>
  );
}

const REMINDER_OPTIONS: [string, string][] = [
  ['appointment24h', tk('Appointment reminder a day before (if booked more than a day ahead)')],
  ['appointment2h', tk('Appointment reminder 2 hours before')],
  ['followUp', tk('Follow-up reminder 2 days before the date the doctor set')],
  ['followUpMissed', tk('Reminder when a follow-up was missed')],
];

function ReminderSettings({ wrap }: { wrap: Wrap }) {
  const t = useT();
  const [s, setS] = useState<Record<string, boolean> | null>(null);
  // What was just ticked, shown over the saved settings until the server answers.
  const [want, setWant] = useState<Record<string, boolean>>({});
  // Saved one after the other: the server merges each change into the settings it already has.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const failed = useFirstLoad(wrap, () => api('/clinic').then((c) => setS(c.reminderSettings)));
  const set = (k: string, on: boolean) => {
    setWant((w) => ({ ...w, [k]: on }));
    const save = queue.current.then(() => api('/clinic', { method: 'PATCH', json: { reminderSettings: { [k]: on } } }))
      .then((c) => setS(c.reminderSettings))
      .finally(() => setWant(({ [k]: _done, ...rest }) => rest));
    queue.current = save.catch(() => undefined);
    return save;
  };
  if (!s) return failed ? null : <section className="card"><LinesSkeleton lines={6} /></section>;
  return (
    <section className="card space-y-2">
      <h2 className="h2">{t('WhatsApp reminders')}</h2>
      {REMINDER_OPTIONS.map(([k, label]) => (
        <label key={k} className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5" disabled={k in want} checked={want[k] ?? !!s[k]} onChange={(e) => wrap(() => set(k, e.target.checked))()} />
          {t(label)}
        </label>
      ))}
      <p className="text-xs text-slate-500">{t('Patients get buttons to confirm, change the time or cancel. Patients who replied STOP get nothing. Real WhatsApp needs the approved templates listed in the README.')}</p>
    </section>
  );
}

interface PaySettings {
  keyId: string | null; hasKeySecret: boolean; hasWebhookSecret: boolean; ready: boolean; webhookUrl: string; webhookEvents: string[];
}

/** Clinic's own Razorpay account. Secrets are write-only: they are encrypted on the server and never shown again. */
function PaymentSettings({ wrap }: { wrap: Wrap }) {
  const t = useT();
  const [s, setS] = useState<PaySettings | null>(null);
  const [form, setForm] = useState({ keyId: '', keySecret: '', webhookSecret: '' });
  const [saved, setSaved] = useState(false);
  const load = () => api<PaySettings>('/billing/settings').then((r) => { setS(r); setForm({ keyId: r.keyId ?? '', keySecret: '', webhookSecret: '' }); });
  const failed = useFirstLoad(wrap, load);
  if (!s) return failed ? null : <section className="card"><LinesSkeleton lines={6} /></section>;
  return (
    <section className="card space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="h2">{t('Online payments (Razorpay)')}</h2>
        <span className={`badge ${s.ready ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{s.ready ? t('Connected') : t('Not set up')}</span>
      </div>
      <p className="text-sm text-slate-600">{t("Patients pay bills by UPI or card through a link sent on WhatsApp. Money goes straight to the clinic's Razorpay account. Cash, card and UPI at the desk work without this.")}</p>
      <form className="grid gap-2 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); wrap(async () => {
        await api('/billing/settings', { method: 'PUT', json: {
          keyId: form.keyId.trim(),
          keySecret: form.keySecret.trim() || undefined,
          webhookSecret: form.webhookSecret.trim() || undefined,
        } });
        await load();
        setSaved(true);
      })(); }}>
        <div>
          <label className="label" htmlFor="rzp-key">{t('Key id')}</label>
          <input id="rzp-key" className="input" placeholder="rzp_live_…" value={form.keyId} onChange={(e) => setForm({ ...form, keyId: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="rzp-secret">{t('Key secret')}</label>
          <input id="rzp-secret" type="password" autoComplete="off" className="input" placeholder={s.hasKeySecret ? t('Saved · type to replace') : ''} value={form.keySecret} onChange={(e) => setForm({ ...form, keySecret: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="rzp-wh">{t('Webhook secret')}</label>
          <input id="rzp-wh" type="password" autoComplete="off" className="input" placeholder={s.hasWebhookSecret ? t('Saved · type to replace') : ''} value={form.webhookSecret} onChange={(e) => setForm({ ...form, webhookSecret: e.target.value })} />
        </div>
        <div className="flex items-center gap-3 sm:col-span-3">
          <button className="btn-primary btn-sm" type="submit">{t('Save')}</button>
          {s.keyId && <button className="btn-danger btn-sm" type="button" onClick={wrap(async () => { await api('/billing/settings', { method: 'DELETE' }); await load(); })}>{t('Disconnect')}</button>}
          {saved && <span className="text-xs text-emerald-700">{t('Saved. Secrets are stored encrypted.')}</span>}
        </div>
      </form>
      <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
        {t('In the Razorpay dashboard, add a webhook with this URL and the same webhook secret:')}
        <code className="mt-1 block break-all rounded bg-slate-100 px-2 py-1 text-slate-800">{s.webhookUrl}</code>
        <span className="mt-1 block">{t('Events')}: {s.webhookEvents.join(', ')}</span>
      </div>
    </section>
  );
}

interface Pkg { id: string; name: string; sittings: number; pricePaise: number; gstRate: number; active: boolean }
const blankPkg = { name: '', sittings: '3', price: '', gstRate: '0' };

/** Fixed-price treatments over several sittings. Prices here are what the bill will show. */
function Packages({ wrap, specialty }: { wrap: Wrap; specialty: string | null }) {
  const t = useT();
  const [rows, setRows] = useState<Pkg[] | null>(null);
  const [f, setF] = useState(blankPkg);
  const load = useCallback(() => api<Pkg[]>('/packages?all=true').then(setRows), []);
  const failed = useFirstLoad(wrap, load);
  const price = toPaise(f.price);
  return (
    <section className="card space-y-3">
      <h2 className="h2">{t('Treatment packages')}</h2>
      <p className="text-sm text-slate-600">{t('For treatments done over several sittings or sessions, such as a course of physiotherapy, laser sessions or a root canal. The patient gets one bill and staff tick off each sitting.')}</p>
      <ul className="divide-y divide-slate-100 text-sm">
        {rows === null && !failed && <li className="list-none"><LinesSkeleton /></li>}
        {rows?.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className={p.active ? '' : 'text-slate-400 line-through'}>
              {p.name} · {t('{n} sittings', { n: p.sittings })} · {inr(p.pricePaise)}{p.gstRate ? ` + ${p.gstRate}% GST` : ''}
            </span>
            <button className="tap text-xs text-slate-500 hover:text-slate-800" onClick={wrap(async () => { await api(`/packages/${p.id}`, { method: 'PATCH', json: { active: !p.active } }); await load(); })}>
              {p.active ? t('Stop offering') : t('Offer again')}
            </button>
          </li>
        ))}
        {rows?.length === 0 && <li className="py-1 text-slate-500">{t('No packages yet.')}</li>}
      </ul>
      <form className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr_1fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); wrap(async () => {
        await api('/packages', { method: 'POST', json: { name: f.name.trim(), sittings: Number(f.sittings), pricePaise: price, gstRate: Number(f.gstRate) } });
        setF(blankPkg);
        await load();
      })(); }}>
        <div><label className="label" htmlFor="pkg-name">{t('Name')}</label><input id="pkg-name" className="input" placeholder={t(specialtyOf(specialty).packageExample)} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div><label className="label" htmlFor="pkg-sit">{t('Sittings')}</label><input id="pkg-sit" type="number" min={2} max={100} className="input" value={f.sittings} onChange={(e) => setF({ ...f, sittings: e.target.value })} /></div>
        <div><label className="label" htmlFor="pkg-price">{t('Price (₹)')}</label><input id="pkg-price" inputMode="decimal" className="input" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></div>
        <div><label className="label" htmlFor="pkg-gst">GST</label>
          <select id="pkg-gst" className="input" value={f.gstRate} onChange={(e) => setF({ ...f, gstRate: e.target.value })}>
            {['0', '5', '18', '40'].map((r) => <option key={r} value={r}>{r === '0' ? t('None (exempt)') : `${r}%`}</option>)}
          </select>
        </div>
        <button className="btn-primary" type="submit" disabled={!f.name.trim() || !(price >= 0)}>{t('Add')}</button>
      </form>
    </section>
  );
}
