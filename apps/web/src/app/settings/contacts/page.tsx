'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { phoneNice } from '@/lib/directory';
import { ErrorNote, Shell } from '@/components/Shell';
import { tk, useT } from '@/lib/i18n';
import { CardsSkeleton } from '@/components/States';

interface Contact {
  id: string; branchId: string | null; doctorId: string | null; purpose: string; purposeLabel: string;
  label: string | null; contactPerson: string | null; department: string | null;
  phone: string | null; phoneVerifiedAt: string | null; whatsapp: string | null; whatsappVerifiedAt: string | null;
  email: string | null; workingHours: string | null; preferredMethod: string | null;
  isPrimary: boolean; isPublic: boolean; suspended: { at: string; reason: string | null } | null;
}
interface DoctorRow {
  id: string; name: string; self: boolean; hasSignIn: boolean; registrationVerified: boolean; canEdit: boolean; blockedReason: string | null;
  settings: { contactMode: 'clinic' | 'own'; clinicContactId: string | null; directEnquiries: boolean; consultationPrefs: string | null };
  contacts: Contact[];
}
interface Overview {
  organization: { id: string; name: string; category: string; healthcare: boolean; doctorContactPolicy: 'doctor_choice' | 'clinic_only'; canEdit: boolean };
  contacts: Contact[];
  branches: { id: string; name: string; address: string | null; contacts: Contact[] }[];
  doctors: DoctorRow[];
  reports: { id: string; contactId: string; kind: string; reason: string; createdAt: string }[];
  verification: { phone: boolean; whatsapp: boolean };
}
type Scope = { branchId?: string; doctorId?: string };

const PURPOSE: Record<string, string> = {
  main: tk('Main number'), secondary: tk('Secondary number'), reception: tk('Main reception'), appointments: tk('Appointment booking'),
  whatsapp_appointments: tk('WhatsApp appointments'), enquiry: tk('Enquiries'), emergency: tk('Emergency (only if officially provided)'),
  department: tk('Department'), office: tk('Main office'), billing: tk('Billing and accounts'), professional: tk('Professional contact'),
};
const HEALTH = ['reception', 'appointments', 'whatsapp_appointments', 'main', 'secondary', 'enquiry', 'department', 'emergency'];
const BUSINESS = ['office', 'main', 'enquiry', 'appointments', 'whatsapp_appointments', 'secondary', 'billing', 'department'];

const REPORT_REASON: Record<string, string> = {
  wrong_number: tk('Wrong or not working'), not_this_provider: tk('Belongs to someone else'), fraud: tk('Looks fraudulent'), other: tk('Something else'), dispute: tk('Your dispute'),
};

/**
 * Contact Information: each organisation registers and verifies its own numbers. The owner
 * manages the organisation's and branches' contacts; each doctor manages their own. Numbers
 * appear on the public profile only after they are verified by a code sent to them.
 */
export default function ContactSettings() {
  const t = useT();
  const [o, setO] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Overview>('/contacts').then(setO).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const owner = !!o?.organization.canEdit;
  const purposes = o?.organization.healthcare ? HEALTH : BUSINESS;

  return (
    <Shell>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="h1">{t('Contact information')}</h1>
        {owner && <Link href="/settings" className="btn-secondary">{t('Back to settings')}</Link>}
      </div>
      <p className="mt-2 max-w-3xl text-sm text-slate-600">{t('Patients and visitors call and message you directly on the numbers you add here. Each number shows on your public profile only after you verify it with a code sent to that number. The WhatsApp number can be different from the calling number.')}</p>
      <ErrorNote error={error} />
      {!o && !error && <div className="mt-5"><CardsSkeleton n={3} grid="gap-6" box="h-44" /></div>}
      {o && (
        <div className="mt-5 space-y-6">
          {(!o.verification.phone || !o.verification.whatsapp) && (
            <p className="card text-sm text-amber-800">{t('Sending verification codes is not fully set up on this server yet. You can add numbers now and verify them later.')}</p>
          )}

          {owner && (
            <Section title={o.organization.name} hint={t('Your organisation’s own numbers. The main one is used for the Call and WhatsApp buttons on your profile.')}>
              {o.contacts.map((c) => <ContactRow key={c.id} c={c} canEdit purposes={purposes} onChange={load} />)}
              <AddContact scope={{}} purposes={purposes} onSaved={load} empty={!o.contacts.length} />
            </Section>
          )}

          {owner && o.branches.map((b) => (
            <Section key={b.id} title={`${t('Branch')}: ${b.name}`} hint={t('A branch shows only its own numbers. Your main number is not copied to it.')}>
              {b.contacts.map((c) => <ContactRow key={c.id} c={c} canEdit purposes={purposes} onChange={load} />)}
              <AddContact scope={{ branchId: b.id }} purposes={purposes} onSaved={load} empty={!b.contacts.length} />
            </Section>
          ))}

          {owner && o.organization.healthcare && <Policy value={o.organization.doctorContactPolicy} onSaved={load} />}

          {o.doctors.map((d) => <DoctorSection key={d.id} d={d} o={o} onChange={load} />)}

          {owner && o.reports.length > 0 && (
            <Section title={t('Reports and disputes')} hint={t('Visitors can report a number that is wrong. The platform team reviews reports and may pause a number while it checks.')}>
              <ul className="space-y-2 text-sm">
                {o.reports.map((r) => (
                  <li key={r.id} className="flex flex-wrap justify-between gap-2 rounded-lg border border-slate-200 p-2">
                    <span>{t(REPORT_REASON[r.reason] ?? r.reason)}</span>
                    <span className="text-slate-500">{new Date(r.createdAt).toLocaleDateString('en-IN')}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      )}
    </Shell>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="card space-y-3">
      <div><h2 className="h2">{title}</h2>{hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}</div>
      {children}
    </section>
  );
}

function Status({ verified }: { verified: boolean }) {
  const t = useT();
  return verified
    ? <span className="badge bg-emerald-100 text-emerald-800">{t('Verified')}</span>
    : <span className="badge bg-amber-100 text-amber-800">{t('Not verified: hidden from the public')}</span>;
}

function ContactRow({ c, canEdit, purposes, onChange }: { c: Contact; canEdit: boolean; purposes: string[]; onChange: () => void }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dispute, setDispute] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); onChange(); } catch (e) { setError((e as Error).message); } };
  if (editing) return <ContactForm initial={c} purposes={purposes} onDone={() => { setEditing(false); onChange(); }} onCancel={() => setEditing(false)} />;
  return (
    <div className="rounded-xl border border-slate-200 p-3 text-sm" data-testid="contact-row">
      <div className="flex flex-wrap items-center gap-2">
        <strong>{c.label || t(PURPOSE[c.purpose] ?? c.purposeLabel)}</strong>
        {c.label && <span className="text-xs text-slate-500">{t(PURPOSE[c.purpose] ?? c.purposeLabel)}</span>}
        {c.isPrimary && <span className="badge bg-sky-100 text-sky-800">{t('Main')}</span>}
        {!c.isPublic && <span className="badge bg-slate-100 text-slate-700">{t('Not shown publicly')}</span>}
      </div>
      {c.suspended && (
        <div className="mt-2 rounded-lg bg-red-50 p-2 text-red-800">
          {t('Paused by the platform team: {reason}', { reason: c.suspended.reason ?? '' })}
          {canEdit && dispute === null && <button className="ml-2 underline" onClick={() => setDispute('')}>{t('Dispute this')}</button>}
        </div>
      )}
      <dl className="mt-2 grid gap-2 sm:grid-cols-2">
        {c.phone && (
          <div><dt className="label">{t('Phone')}</dt><dd className="flex flex-wrap items-center gap-2">{phoneNice(c.phone)} <Status verified={!!c.phoneVerifiedAt} />
            {canEdit && !c.phoneVerifiedAt && <Verify id={c.id} channel="phone" onDone={onChange} />}</dd></div>
        )}
        {c.whatsapp && (
          <div><dt className="label">{t('WhatsApp')}</dt><dd className="flex flex-wrap items-center gap-2">{phoneNice(c.whatsapp)} <Status verified={!!c.whatsappVerifiedAt} />
            {canEdit && !c.whatsappVerifiedAt && <Verify id={c.id} channel="whatsapp" onDone={onChange} />}</dd></div>
        )}
        {c.email && <div><dt className="label">{t('Email')}</dt><dd>{c.email}</dd></div>}
        {c.contactPerson && <div><dt className="label">{t('Contact person')}</dt><dd>{c.contactPerson}</dd></div>}
        {c.department && <div><dt className="label">{t('Department')}</dt><dd>{c.department}</dd></div>}
        {c.workingHours && <div><dt className="label">{t('Working hours')}</dt><dd>{c.workingHours}</dd></div>}
        {c.preferredMethod && <div><dt className="label">{t('Preferred contact method')}</dt><dd>{t(c.preferredMethod === 'call' ? 'Call' : c.preferredMethod === 'whatsapp' ? 'WhatsApp' : 'Email')}</dd></div>}
      </dl>
      {dispute !== null && (
        <div className="mt-2 space-y-2">
          <textarea className="input h-20" maxLength={1000} placeholder={t('Explain why this number is yours and correct')} value={dispute} onChange={(e) => setDispute(e.target.value)} />
          <div className="flex gap-2">
            <button className="btn-primary btn-sm" onClick={() => act(() => api(`/contacts/${c.id}/dispute`, { method: 'POST', json: { note: dispute } })).then(() => setDispute(null))}>{t('Send dispute')}</button>
            <button className="btn-secondary btn-sm" onClick={() => setDispute(null)}>{t('Cancel')}</button>
          </div>
        </div>
      )}
      {canEdit && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn-secondary btn-sm" onClick={() => setEditing(true)}>{t('Edit')}</button>
          {!c.isPrimary && <button className="btn-secondary btn-sm" onClick={() => act(() => api(`/contacts/${c.id}`, { method: 'PATCH', json: { isPrimary: true } }))}>{t('Make main')}</button>}
          {confirmDelete
            ? <><button className="btn-danger btn-sm" onClick={() => act(() => api(`/contacts/${c.id}`, { method: 'DELETE' }))}>{t('Yes, delete')}</button><button className="btn-secondary btn-sm" onClick={() => setConfirmDelete(false)}>{t('Cancel')}</button></>
            : <button className="btn-secondary btn-sm" onClick={() => setConfirmDelete(true)}>{t('Delete')}</button>}
        </div>
      )}
      <ErrorNote error={error} />
    </div>
  );
}

/** Sends a one-time code to the number and confirms it. The code is never shown here (except in a development server). */
function Verify({ id, channel, onDone }: { id: string; channel: 'phone' | 'whatsapp'; onDone: () => void }) {
  const t = useT();
  const [sent, setSent] = useState<{ to: string; devCode?: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = async () => {
    setBusy(true); setError(null);
    try { setSent(await api(`/contacts/${id}/verify/request`, { method: 'POST', json: { channel } })); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const confirm = async () => {
    setBusy(true); setError(null);
    try { await api(`/contacts/${id}/verify/confirm`, { method: 'POST', json: { channel, code } }); onDone(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  if (!sent) return (<>
    <button className="btn-primary btn-sm" disabled={busy} onClick={request}>{channel === 'phone' ? t('Send code by SMS') : t('Send code on WhatsApp')}</button>
    {error && <span className="w-full text-xs text-red-700">{error}</span>}
  </>);
  return (
    <span className="flex w-full flex-wrap items-center gap-2">
      <span className="text-xs text-slate-600">{t('Code sent to {to}', { to: sent.to })}{sent.devCode ? ` (dev: ${sent.devCode})` : ''}</span>
      <input className="input !w-28" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} aria-label={t('Code')} />
      <button className="btn-primary btn-sm" disabled={busy || code.length !== 6} onClick={confirm}>{t('Verify')}</button>
      <button className="btn-secondary btn-sm" disabled={busy} onClick={request}>{t('Send again')}</button>
      {error && <span className="w-full text-xs text-red-700">{error}</span>}
    </span>
  );
}

function AddContact({ scope, purposes, onSaved, empty }: { scope: Scope; purposes: string[]; onSaved: () => void; empty: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!open) return (
    <div className="flex flex-wrap items-center gap-3">
      <button className="btn-secondary btn-sm" onClick={() => setOpen(true)}>{t('Add a contact')}</button>
      {empty && <span className="text-xs text-slate-500">{t('No contact added yet. Nothing is shown publicly until you add and verify one.')}</span>}
    </div>
  );
  return <ContactForm scope={scope} purposes={purposes} onDone={() => { setOpen(false); onSaved(); }} onCancel={() => setOpen(false)} />;
}

function ContactForm({ initial, scope, purposes, onDone, onCancel }: { initial?: Contact; scope?: Scope; purposes: string[]; onDone: () => void; onCancel: () => void }) {
  const t = useT();
  const doctor = !!(initial?.doctorId ?? scope?.doctorId);
  const [f, setF] = useState<Record<string, string>>({
    purpose: initial?.purpose ?? (doctor ? 'professional' : purposes[0]), label: initial?.label ?? '', department: initial?.department ?? '',
    contactPerson: initial?.contactPerson ?? '', phone: initial?.phone ?? '', whatsapp: initial?.whatsapp ?? '', email: initial?.email ?? '',
    workingHours: initial?.workingHours ?? '', preferredMethod: initial?.preferredMethod ?? '',
  });
  const [sameWa, setSameWa] = useState(false);
  const [isPublic, setIsPublic] = useState(initial?.isPublic ?? true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bind = (k: string) => ({ value: f[k] ?? '', onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value }) });
  const save = async () => {
    setBusy(true); setError(null);
    const n = (v: string) => (v.trim() ? v.trim() : null);
    const body = {
      purpose: f.purpose, label: n(f.label), department: n(f.department), contactPerson: n(f.contactPerson),
      phone: n(f.phone), whatsapp: sameWa ? n(f.phone) : n(f.whatsapp), email: n(f.email), workingHours: n(f.workingHours),
      preferredMethod: f.preferredMethod || null, isPublic,
    };
    try {
      if (initial) await api(`/contacts/${initial.id}`, { method: 'PATCH', json: body });
      else await api('/contacts', { method: 'POST', json: { ...body, ...scope } });
      onDone();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/40 p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {!doctor && (
          <label><span className="label">{t('Kind of contact')}</span>
            <select className="input" {...bind('purpose')}>{purposes.map((p) => <option key={p} value={p}>{t(PURPOSE[p])}</option>)}</select>
          </label>
        )}
        <label><span className="label">{t('Label (optional)')}</span><input className="input" maxLength={80} placeholder={t('e.g. Cardiology desk')} {...bind('label')} /></label>
        <label><span className="label">{t('Phone number')}</span><input className="input" inputMode="tel" maxLength={32} placeholder={t('Phone number')} {...bind('phone')} /></label>
        <label><span className="label">{t('WhatsApp number')}</span><input className="input" inputMode="tel" maxLength={32} placeholder={t('Phone number')} disabled={sameWa} {...bind('whatsapp')} /></label>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={sameWa} onChange={(e) => setSameWa(e.target.checked)} />{t('WhatsApp is on the same number')}</label>
        <label><span className="label">{t('Email')}</span><input className="input" type="email" maxLength={120} {...bind('email')} /></label>
        <label><span className="label">{t('Contact person')}</span><input className="input" maxLength={80} {...bind('contactPerson')} /></label>
        {!doctor && <label><span className="label">{t('Department')}</span><input className="input" maxLength={80} {...bind('department')} /></label>}
        <label><span className="label">{t('Working hours')}</span><input className="input" maxLength={200} placeholder="Mon–Sat 9 AM–1 PM, 5–8 PM" {...bind('workingHours')} /></label>
        <label><span className="label">{t('Preferred contact method')}</span>
          <select className="input" {...bind('preferredMethod')}>
            <option value="">{t('No preference')}</option><option value="call">{t('Call')}</option><option value="whatsapp">{t('WhatsApp')}</option><option value="email">{t('Email')}</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />{t('Show on my public profile once verified')}</label>
      </div>
      <p className="text-xs text-slate-500">{t('Indian numbers can be typed without +91. For other countries start with + and the country code. Changing a number removes its verification until you verify it again.')}</p>
      <ErrorNote error={error} />
      <div className="flex gap-2">
        <button className="btn-primary btn-sm" disabled={busy} onClick={save}>{t('Save')}</button>
        <button className="btn-secondary btn-sm" onClick={onCancel}>{t('Cancel')}</button>
      </div>
    </div>
  );
}

function Policy({ value, onSaved }: { value: 'doctor_choice' | 'clinic_only'; onSaved: () => void }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const set = async (v: string) => { try { await api('/contacts/policy', { method: 'PUT', json: { doctorContactPolicy: v } }); onSaved(); } catch (e) { setError((e as Error).message); } };
  return (
    <Section title={t('Doctors’ contact numbers')} hint={t('Choose whether doctors may show their own professional numbers on their public profiles.')}>
      <label className="flex items-start gap-2 text-sm"><input type="radio" name="policy" checked={value === 'doctor_choice'} onChange={() => set('doctor_choice')} />{t('Each doctor chooses: the clinic’s number or their own verified professional number')}</label>
      <label className="flex items-start gap-2 text-sm"><input type="radio" name="policy" checked={value === 'clinic_only'} onChange={() => set('clinic_only')} />{t('Always show the clinic’s number on doctors’ profiles')}</label>
      <ErrorNote error={error} />
    </Section>
  );
}

function DoctorSection({ d, o, onChange }: { d: DoctorRow; o: Overview; onChange: () => void }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const clinicOnly = o.organization.doctorContactPolicy === 'clinic_only';
  const clinicContacts = [...o.contacts, ...o.branches.flatMap((b) => b.contacts.map((c) => ({ ...c, label: `${b.name}: ${c.label || t(PURPOSE[c.purpose] ?? c.purposeLabel)}` })))];
  const save = async (patch: Partial<DoctorRow['settings']>) => {
    setError(null);
    try { await api(`/contacts/doctors/${d.id}/settings`, { method: 'PUT', json: patch }); onChange(); } catch (e) { setError((e as Error).message); }
  };
  const s = d.settings;
  return (
    <Section title={d.self ? t('Your professional contact') : d.name} hint={o.organization.healthcare ? t('Shown on the doctor’s public profile.') : t('Shown on this person’s public profile.')}>
      {!d.canEdit && <p className="text-sm text-slate-600">{t(d.blockedReason ?? '')}</p>}
      {d.canEdit && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label><span className="label">{t('On the public profile, show')}</span>
              <select className="input" value={s.contactMode} disabled={clinicOnly} onChange={(e) => save({ contactMode: e.target.value as 'clinic' | 'own' })}>
                <option value="clinic">{t('The clinic’s shared number')}</option>
                <option value="own">{t('My own professional number')}</option>
              </select>
            </label>
            <label><span className="label">{t('Associated clinic number')}</span>
              <select className="input" value={s.clinicContactId ?? ''} onChange={(e) => save({ clinicContactId: e.target.value || null })}>
                <option value="">{t('The clinic’s main number')}</option>
                {clinicContacts.map((c) => <option key={c.id} value={c.id}>{c.label || t(PURPOSE[c.purpose] ?? c.purposeLabel)}{c.phone ? ` · ${phoneNice(c.phone)}` : ''}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.directEnquiries} disabled={clinicOnly} onChange={(e) => save({ directEnquiries: e.target.checked })} />{t('Accept direct enquiries from patients')}</label>
            <label className="sm:col-span-2"><span className="label">{t('Consultation communication preferences')}</span>
              <input className="input" maxLength={300} defaultValue={s.consultationPrefs ?? ''} placeholder={t('e.g. WhatsApp for reports; calls 5–7 PM only')} onBlur={(e) => e.target.value !== (s.consultationPrefs ?? '') && save({ consultationPrefs: e.target.value || null })} />
            </label>
          </div>
          {clinicOnly && <p className="text-xs text-slate-500">{t('The clinic shows its own number on doctors’ profiles, so your own number stays private.')}</p>}
          {!clinicOnly && s.contactMode === 'own' && !s.directEnquiries && <p className="text-xs text-amber-700">{t('Turn on direct enquiries to show your own number. Until then the clinic’s number is shown.')}</p>}
          {d.contacts.map((c) => <ContactRow key={c.id} c={c} canEdit purposes={['professional']} onChange={onChange} />)}
          {d.contacts.length === 0 && <AddContact scope={{ doctorId: d.id }} purposes={['professional']} onSaved={onChange} empty />}
        </>
      )}
      {!d.canEdit && d.contacts.length > 0 && d.contacts.map((c) => <ContactRow key={c.id} c={c} canEdit={false} purposes={['professional']} onChange={onChange} />)}
      <ErrorNote error={error} />
    </Section>
  );
}
