'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, dateLabel, rupees } from '@/lib/api';
import { ErrorNote, Shell } from '@/components/Shell';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ROLES = ['DOCTOR', 'RECEPTIONIST', 'NURSE', 'ACCOUNTANT', 'OWNER'];

export default function SettingsPage() {
  const [error, setError] = useState<string | null>(null);
  const wrap = (fn: () => Promise<unknown>) => async () => { setError(null); try { await fn(); } catch (e) { setError((e as Error).message); } };
  return (
    <Shell>
      <h1 className="h1 mb-4">Clinic settings</h1>
      <ErrorNote error={error} />
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <ClinicProfile wrap={wrap} />
        <Staff wrap={wrap} />
        <div className="lg:col-span-2"><Doctors wrap={wrap} /></div>
        <Holidays wrap={wrap} />
        <ReminderSettings wrap={wrap} />
        <PaymentSettings wrap={wrap} />
      </div>
    </Shell>
  );
}

type Wrap = (fn: () => Promise<unknown>) => () => Promise<void>;

function ClinicProfile({ wrap }: { wrap: Wrap }) {
  const [c, setC] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  useEffect(() => { api('/clinic').then((d) => setC(Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === 'string' ? v : ''])))); }, []);
  const fields: [string, string, string?][] = [
    ['name', 'Clinic name'], ['address', 'Address'], ['city', 'City'], ['phone', 'Phone'], ['mapUrl', 'Google Maps link'], ['gstin', 'GSTIN (optional)'],
    ['whatsappNumber', 'WhatsApp number', 'Number patients message, with country code'],
    ['whatsappPhoneNumberId', 'WhatsApp phone number ID', 'From Meta’s WhatsApp Manager; set during onboarding'],
  ];
  return (
    <section className="card space-y-3">
      <h2 className="h2">Clinic profile</h2>
      <div className="grid grid-cols-2 gap-2">
        {fields.map(([k, label, hint]) => (
          <div key={k} className={k === 'address' ? 'col-span-2' : ''}><label className="label">{label}</label>
            <input className="input" value={c[k] ?? ''} onChange={(e) => { setC({ ...c, [k]: e.target.value }); setSaved(false); }} />
            {hint && <p className="mt-0.5 text-[11px] text-slate-400">{hint}</p>}</div>
        ))}
      </div>
      <div><label className="label">Answers for the AI receptionist (parking, payments, common questions)</label>
        <textarea className="input" rows={4} value={c.faq ?? ''} onChange={(e) => { setC({ ...c, faq: e.target.value }); setSaved(false); }} /></div>
      <button className="btn-primary" onClick={wrap(async () => {
        const body = Object.fromEntries(fields.map(([k]) => [k, c[k]]).concat([['faq', c.faq]]).filter(([, v]) => v));
        await api('/clinic', { method: 'PATCH', json: body });
        setSaved(true);
      })}>{saved ? 'Saved ✓' : 'Save'}</button>
    </section>
  );
}

function Staff({ wrap }: { wrap: Wrap }) {
  const [rows, setRows] = useState<any[]>([]);
  const [f, setF] = useState({ name: '', mobile: '', role: 'RECEPTIONIST' });
  const [note, setNote] = useState<string | null>(null);
  const load = useCallback(() => api('/clinic/staff').then(setRows), []);
  useEffect(() => { load(); }, [load]);
  return (
    <section className="card space-y-3">
      <h2 className="h2">Staff</h2>
      <ul className="divide-y divide-slate-100 text-sm">
        {rows.map((m) => (
          <li key={m.id} className="flex items-center justify-between py-2">
            <span>{m.user?.name ?? '—'} <span className="text-slate-400">+{m.user?.mobile}</span></span>
            <span className="flex items-center gap-2">
              <span className="badge bg-slate-100 text-slate-600">{m.role.toLowerCase()}</span>
              {!m.active && <span className="badge bg-red-50 text-red-600">removed</span>}
              {m.role !== 'OWNER' && m.active && <button className="whitespace-nowrap text-xs text-slate-500 hover:text-slate-800" title="Ends their sessions on every device" onClick={wrap(async () => { const r = await api(`/clinic/staff/${m.id}/sign-out`, { method: 'POST' }); setNote(`${m.user?.name ?? 'Staff member'} signed out of ${r.signedOut} device${r.signedOut === 1 ? '' : 's'}.`); })}>Sign out</button>}
              {m.role !== 'OWNER' && <button className="text-xs text-slate-500 hover:text-red-600" onClick={wrap(async () => { await api(`/clinic/staff/${m.id}`, { method: 'PATCH', json: { active: !m.active } }); load(); })}>{m.active ? 'Remove' : 'Restore'}</button>}
            </span>
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-3 gap-2">
        <input className="input" placeholder="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <input className="input" placeholder="Mobile" value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} />
        <select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{ROLES.map((r) => <option key={r} value={r}>{r.toLowerCase()}</option>)}</select>
      </div>
      <button className="btn-secondary" onClick={wrap(async () => { await api('/clinic/staff', { method: 'POST', json: f }); setF({ name: '', mobile: '', role: 'RECEPTIONIST' }); load(); })}>Add staff member</button>
      {note && <p className="text-xs text-emerald-700">{note}</p>}
      <p className="text-xs text-slate-500">They sign in with their own mobile number and an OTP. Removing someone signs them out at once. Add doctors below so they get a doctor profile.</p>
    </section>
  );
}

function Doctors({ wrap }: { wrap: Wrap }) {
  const [rows, setRows] = useState<any[]>([]);
  const empty = { name: '', qualification: '', registrationNumber: '', registrationCouncil: 'Gujarat State Dental Council', specialty: 'Dentist', fee: '500', slotMinutes: '15', mobile: '' };
  const [f, setF] = useState(empty);
  const [editing, setEditing] = useState<string | null>(null);
  const load = useCallback(() => api('/doctors').then(setRows), []);
  useEffect(() => { load(); }, [load]);
  return (
    <section className="card space-y-3">
      <h2 className="h2">Doctors and timings</h2>
      <div className="space-y-2">
        {rows.map((d) => (
          <div key={d.id} className="rounded-lg border border-slate-200 p-3 text-sm">
            <div className="flex items-center justify-between">
              <div><b>{d.name}</b> · {d.specialty} · {d.qualification} · Reg {d.registrationNumber} · {rupees(d.feePaise)} · {d.slotMinutes} min slots</div>
              <button className="text-sm text-brand-700" onClick={() => setEditing(editing === d.id ? null : d.id)}>{editing === d.id ? 'Close' : 'Edit timings'}</button>
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {d.schedules.length ? DAYS.map((day, w) => {
                const s = d.schedules.filter((x: any) => x.weekday === w);
                return s.length ? `${day} ${s.map((x: any) => `${x.startTime}–${x.endTime}`).join(', ')}` : null;
              }).filter(Boolean).join(' · ') : 'No timings yet'}
            </div>
            {editing === d.id && <TimingsEditor doctor={d} onSaved={() => { setEditing(null); load(); }} wrap={wrap} />}
          </div>
        ))}
      </div>
      <details className="rounded-lg bg-slate-50 p-3">
        <summary className="cursor-pointer text-sm font-medium">+ Add doctor</summary>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {([['name', 'Name'], ['qualification', 'Qualification'], ['specialty', 'Specialty'], ['registrationNumber', 'Registration no.'], ['registrationCouncil', 'Council'], ['fee', 'Fee ₹'], ['slotMinutes', 'Slot minutes'], ['mobile', 'Doctor’s mobile (to sign in)']] as const).map(([k, l]) => (
            <div key={k}><label className="label">{l}</label><input className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>
          ))}
        </div>
        <button className="btn-primary mt-3" onClick={wrap(async () => {
          const { fee, slotMinutes, mobile, ...rest } = f;
          await api('/doctors', { method: 'POST', json: { ...rest, feePaise: Math.round(Number(fee) * 100), slotMinutes: Number(slotMinutes), ...(mobile ? { mobile } : {}) } });
          setF(empty); load();
        })}>Add doctor</button>
      </details>
    </section>
  );
}

function TimingsEditor({ doctor, onSaved, wrap }: { doctor: any; onSaved: () => void; wrap: Wrap }) {
  const [blocks, setBlocks] = useState<{ weekday: number; startTime: string; endTime: string }[]>(
    doctor.schedules.map(({ weekday, startTime, endTime }: any) => ({ weekday, startTime, endTime })),
  );
  const copyMonToSat = () => {
    const mon = blocks.filter((b) => b.weekday === 1);
    setBlocks([...blocks.filter((b) => b.weekday === 0), ...[1, 2, 3, 4, 5, 6].flatMap((w) => mon.map((b) => ({ ...b, weekday: w })))]);
  };
  return (
    <div className="mt-3 space-y-2">
      {DAYS.map((day, w) => (
        <div key={w} className="flex flex-wrap items-center gap-2">
          <span className="w-10 text-xs font-medium">{day}</span>
          {blocks.map((b, i) => b.weekday !== w ? null : (
            <span key={i} className="flex items-center gap-1">
              <input type="time" className="input w-28 px-2 py-1" value={b.startTime} onChange={(e) => setBlocks(blocks.map((x, j) => j === i ? { ...x, startTime: e.target.value } : x))} />–
              <input type="time" className="input w-28 px-2 py-1" value={b.endTime} onChange={(e) => setBlocks(blocks.map((x, j) => j === i ? { ...x, endTime: e.target.value } : x))} />
              <button className="text-xs text-slate-400 hover:text-red-600" onClick={() => setBlocks(blocks.filter((_, j) => j !== i))}>✕</button>
            </span>
          ))}
          <button className="text-xs text-brand-700" onClick={() => setBlocks([...blocks, { weekday: w, startTime: '10:00', endTime: '13:00' }])}>+ add</button>
        </div>
      ))}
      <div className="flex gap-2">
        <button className="btn-secondary btn-sm" onClick={copyMonToSat}>Copy Monday to Mon–Sat</button>
        <button className="btn-primary btn-sm" onClick={wrap(async () => { await api(`/doctors/${doctor.id}/schedule`, { method: 'PUT', json: blocks }); onSaved(); })}>Save timings</button>
      </div>
    </div>
  );
}

function Holidays({ wrap }: { wrap: Wrap }) {
  const [rows, setRows] = useState<any[]>([]);
  const [f, setF] = useState({ date: '', reason: '' });
  const load = useCallback(() => api('/holidays').then(setRows), []);
  useEffect(() => { load(); }, [load]);
  return (
    <section className="card space-y-3">
      <h2 className="h2">Holidays</h2>
      <ul className="text-sm">
        {rows.map((h) => (
          <li key={h.id} className="flex justify-between py-1">
            <span>{dateLabel(h.date.slice(0, 10))}{h.reason ? ` · ${h.reason}` : ''}{h.doctorId ? ' (one doctor)' : ''}</span>
            <button className="text-xs text-slate-400 hover:text-red-600" onClick={wrap(async () => { await api(`/holidays/${h.id}`, { method: 'DELETE' }); load(); })}>Remove</button>
          </li>
        ))}
        {rows.length === 0 && <li className="text-slate-500">No upcoming holidays.</li>}
      </ul>
      <div className="flex gap-2">
        <input type="date" className="input w-auto" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
        <input className="input" placeholder="Reason (optional)" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
        <button className="btn-secondary" onClick={wrap(async () => { await api('/holidays', { method: 'POST', json: { date: f.date, ...(f.reason ? { reason: f.reason } : {}) } }); setF({ date: '', reason: '' }); load(); })}>Add</button>
      </div>
    </section>
  );
}

const REMINDER_OPTIONS: [string, string][] = [
  ['appointment24h', 'Appointment reminder a day before (if booked more than a day ahead)'],
  ['appointment2h', 'Appointment reminder 2 hours before'],
  ['followUp', 'Follow-up reminder 2 days before the date the doctor set'],
  ['followUpMissed', 'Reminder when a follow-up was missed'],
];

function ReminderSettings({ wrap }: { wrap: Wrap }) {
  const [s, setS] = useState<Record<string, boolean> | null>(null);
  useEffect(() => { api('/clinic').then((c) => setS(c.reminderSettings)); }, []);
  if (!s) return null;
  return (
    <section className="card space-y-2">
      <h2 className="h2">WhatsApp reminders</h2>
      {REMINDER_OPTIONS.map(([k, label]) => (
        <label key={k} className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5" checked={!!s[k]} onChange={wrap(async () => {
            const r = await api('/clinic', { method: 'PATCH', json: { reminderSettings: { [k]: !s[k] } } });
            setS(r.reminderSettings);
          })} />
          {label}
        </label>
      ))}
      <p className="text-xs text-slate-500">Patients get buttons to confirm, change the time or cancel. Patients who replied STOP get nothing. Real WhatsApp needs the approved templates listed in the README.</p>
    </section>
  );
}

interface PaySettings {
  keyId: string | null; hasKeySecret: boolean; hasWebhookSecret: boolean; ready: boolean; webhookUrl: string; webhookEvents: string[];
}

/** Clinic's own Razorpay account. Secrets are write-only: they are encrypted on the server and never shown again. */
function PaymentSettings({ wrap }: { wrap: Wrap }) {
  const [s, setS] = useState<PaySettings | null>(null);
  const [form, setForm] = useState({ keyId: '', keySecret: '', webhookSecret: '' });
  const [saved, setSaved] = useState(false);
  const load = () => api<PaySettings>('/billing/settings').then((r) => { setS(r); setForm({ keyId: r.keyId ?? '', keySecret: '', webhookSecret: '' }); });
  useEffect(() => { load().catch(() => undefined); }, []);
  if (!s) return null;
  return (
    <section className="card space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="h2">Online payments (Razorpay)</h2>
        <span className={`badge ${s.ready ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{s.ready ? 'Connected' : 'Not set up'}</span>
      </div>
      <p className="text-sm text-slate-600">Patients pay bills by UPI or card through a link sent on WhatsApp. Money goes straight to the clinic&apos;s Razorpay account. Cash, card and UPI at the desk work without this.</p>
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
          <label className="label" htmlFor="rzp-key">Key id</label>
          <input id="rzp-key" className="input" placeholder="rzp_live_…" value={form.keyId} onChange={(e) => setForm({ ...form, keyId: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="rzp-secret">Key secret</label>
          <input id="rzp-secret" type="password" autoComplete="off" className="input" placeholder={s.hasKeySecret ? 'Saved · type to replace' : ''} value={form.keySecret} onChange={(e) => setForm({ ...form, keySecret: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="rzp-wh">Webhook secret</label>
          <input id="rzp-wh" type="password" autoComplete="off" className="input" placeholder={s.hasWebhookSecret ? 'Saved · type to replace' : ''} value={form.webhookSecret} onChange={(e) => setForm({ ...form, webhookSecret: e.target.value })} />
        </div>
        <div className="flex items-center gap-3 sm:col-span-3">
          <button className="btn-primary btn-sm" type="submit">Save</button>
          {s.keyId && <button className="btn-danger btn-sm" type="button" onClick={wrap(async () => { await api('/billing/settings', { method: 'DELETE' }); await load(); })}>Disconnect</button>}
          {saved && <span className="text-xs text-emerald-700">Saved. Secrets are stored encrypted.</span>}
        </div>
      </form>
      <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
        In the Razorpay dashboard, add a webhook with this URL and the same webhook secret:
        <code className="mt-1 block break-all rounded bg-white px-2 py-1 text-slate-800">{s.webhookUrl}</code>
        <span className="mt-1 block">Events: {s.webhookEvents.join(', ')}</span>
      </div>
    </section>
  );
}
