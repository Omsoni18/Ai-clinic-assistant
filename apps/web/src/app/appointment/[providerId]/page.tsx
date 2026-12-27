'use client';

import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { dateNice, pub, time12, type ProviderPage } from '@/lib/directory';
import { Empty, Skeleton } from '@/components/public/Cards';
import { Icon } from '@/components/public/Icons';
import { PublicShell } from '@/components/public/PublicShell';
import { useWhatsAppTarget } from '@/components/FloatingWhatsApp';
import { isMobile } from '@/lib/mobile';
import { safeHref } from '@/lib/safe-url';

interface Booked { appointmentId: string; token: number; startsAt: string; patientName: string; doctorName: string; clinicName: string; address: string | null; directionsUrl: string | null; mobile: string }

export default function AppointmentPage() {
  return <PublicShell><Suspense fallback={<div className="mx-auto max-w-3xl px-4 py-10"><Skeleton n={1} /></div>}><Booking /></Suspense></PublicShell>;
}

/**
 * Public booking: choose who, when and how without an account, then prove the mobile number or an
 * email with a one-time code only at the last step. With an email, the number is only how the
 * provider reaches them. The server books only for that person's own records and refuses a slot
 * someone else just took.
 */
function Booking() {
  const { providerId } = useParams<{ providerId: string }>();
  const params = useSearchParams();
  const { session, refresh } = useSession();
  const [p, setP] = useState<ProviderPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doctorId, setDoctorId] = useState(params.get('doctor') ?? '');
  const [date, setDate] = useState('');
  const [startsAt, setStartsAt] = useState(params.get('at') ?? '');
  const [name, setName] = useState('');
  const [age, setAge] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [options, setOptions] = useState<{ codes: 'sms' | 'email' | 'dev' | 'none'; email?: boolean } | null>(null);
  const [emailChosen, setEmailChosen] = useState(false);
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  /** Exactly where the code went, so it is checked against the same number or email. */
  const [sentTo, setSentTo] = useState<{ email?: string; mobile?: string } | null>(null);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [family, setFamily] = useState<{ id: string; name: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Booked | null>(null);
  const [branchId, setBranchId] = useState('');
  useWhatsAppTarget(p?.whatsapp, p?.name);
  useEffect(() => { api('/auth/options').then(setOptions).catch(() => setOptions(null)); }, []);

  useEffect(() => { pub<ProviderPage>(`/directory/providers/${providerId}`).then((x) => {
    setP(x);
    const d = params.get('doctor') && x.doctors.some((y) => y.id === params.get('doctor')) ? params.get('doctor')! : x.doctors.find((y) => (x.slots[y.id] ?? []).length)?.id ?? '';
    setDoctorId(d);
    const at = params.get('at');
    const day = (x.slots[d] ?? []).find((s) => s.slots.some((t) => t.startsAt === at)) ?? (x.slots[d] ?? [])[0];
    if (day) setDate(day.date);
  }).catch((e) => setError(e.message)); }, [providerId, params]);

  if (error && !p) return <div className="mx-auto max-w-3xl px-4 py-10"><Empty title="Provider not found">This provider is not listed or is waiting for verification.</Empty></div>;
  if (!p) return <div className="mx-auto max-w-3xl px-4 py-10"><Skeleton n={1} /></div>;
  const branches = p.branches ?? [];
  // With several branches, only the chosen branch's times are offered.
  const days = (p.slots[doctorId] ?? []).map((d) => ({ ...d, slots: d.slots.filter((s) => !branchId || s.branchId === branchId) })).filter((d) => d.slots.length);
  const slots = days.find((d) => d.date === date)?.slots ?? [];
  const doctor = p.doctors.find((d) => d.id === doctorId);
  const signedIn = !!session;
  // Codes to a phone need SMS; until it is set up they go by email, so an email is asked for.
  const byEmail = !!options?.email && (options.codes === 'email' || emailChosen);
  const phoneOk = isMobile(mobile);
  const askPhone = signedIn && !session.user.mobile;
  const contact = byEmail ? { email: email.trim() } : { mobile };

  const book = async (patientId?: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<Booked>('/directory/book', { method: 'POST', json: { clinicId: p.id, doctorId, startsAt, ...(branchId ? { branchId } : {}), ...(patientId ? { patientId } : name.trim() ? { name: name.trim() } : {}), ...(age ? { ageYears: Number(age) } : {}), ...(mobile ? { mobile } : {}) } });
      setDone(r);
    } catch (e) {
      const body = (e as ApiError).body as { patients?: { id: string; name: string }[] } | undefined;
      if (body?.patients) setFamily(body.patients);
      else setError((e as Error).message);
    } finally { setBusy(false); }
  };
  const sendCode = async () => {
    setBusy(true); setError(null);
    try { const r = await api<{ devCode?: string }>('/auth/otp/request', { method: 'POST', json: { ...contact, portal: 'patient', register: true } }); setSentTo(contact); setCodeSent(true); setDevCode(r.devCode ?? null); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const verifyAndBook = async () => {
    setBusy(true); setError(null);
    try {
      // A first booking also registers the person; after that they log in with the same number or email.
      // Signs in with the browser cookie; the patient workspace only lets this person book for themselves.
      await api('/auth/otp/verify', { method: 'POST', json: { ...sentTo, code, portal: 'patient', register: true } });
      await refresh();
      await book();
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };

  if (done) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
        <div className="pub-card p-8 text-center" role="status">
          <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-mint text-teal"><Icon name="check" className="h-7 w-7" /></span>
          <h1 className="mt-4 text-3xl font-black tracking-tight">Appointment booked</h1>
          <p className="mt-2 text-slate-600">{done.patientName} with {done.doctorName} at {done.clinicName}</p>
          <p className="mt-1 text-lg font-bold">{new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(done.startsAt))}</p>
          <p className="mt-1 text-sm text-slate-600">{done.clinicName} can reach you on {done.mobile.replace(/^91/, '')}.</p>
          <dl className="mx-auto mt-5 grid max-w-sm grid-cols-2 gap-3 text-left text-sm">
            <div className="rounded-xl bg-mint p-3"><dt className="text-xs text-slate-500">Token</dt><dd className="text-xl font-black">{done.token}</dd></div>
            <div className="rounded-xl bg-mint p-3"><dt className="text-xs text-slate-500">Reference</dt><dd className="font-mono text-sm font-bold">{done.appointmentId.slice(0, 8).toUpperCase()}</dd></div>
          </dl>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            {safeHref(done.directionsUrl) && <a href={safeHref(done.directionsUrl)} target="_blank" rel="noopener noreferrer" className="pub-btn-ghost"><Icon name="directions" /> Directions</a>}
            <Link href="/me" className="pub-btn-primary">My appointments</Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 pb-10 pt-8 sm:px-6">
      <Link href={`/listing/${p.id}`} className="text-xs text-slate-500 hover:text-teal">← {p.name}</Link>
      <h1 className="mt-2 text-4xl font-black tracking-tight">Book an appointment</h1>
      <p className="mt-1 text-slate-600">{p.name}{p.city ? `, ${p.city}` : ''}</p>

      <ol className="mt-8 space-y-6">
        <Step n={1} title={p.category === 'clinic' || p.category === 'hospital' ? 'Doctor' : 'Who you will meet'}>
          <div className="grid gap-2 sm:grid-cols-2">
            {p.doctors.map((d) => {
              const open = (p.slots[d.id] ?? []).length > 0;
              return (
                <button key={d.id} type="button" disabled={!open} onClick={() => { setDoctorId(d.id); setDate((p.slots[d.id] ?? [])[0]?.date ?? ''); setStartsAt(''); }}
                  className={`rounded-xl border p-3 text-left text-sm transition ${doctorId === d.id ? 'border-teal bg-mint' : 'border-ink/10 bg-white hover:border-teal/50'} disabled:opacity-50`}>
                  <div className="font-bold">{d.name}</div><div className="text-xs text-slate-500">{d.specialty}{d.feeRupees ? ` · ₹${d.feeRupees}` : ''}{!open ? ' · no open slots this week' : ''}</div>
                </button>
              );
            })}
          </div>
          {branches.length > 1 ? (
            <label className="mt-3 block text-sm"><span className="text-xs font-semibold text-slate-500">Branch</span>
              <select className="pub-input mt-1" value={branchId} onChange={(e) => { setBranchId(e.target.value); setStartsAt(''); setDate(''); }}>
                <option value="">Any branch</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}{b.address ? ` · ${b.address}` : ''}</option>)}
              </select>
            </label>
          ) : (
            <p className="mt-2 text-xs text-slate-500">Branch: {branches[0] ? `${branches[0].name}${branches[0].address ? `, ${branches[0].address}` : ''}` : [p.address, p.area, p.city].filter(Boolean).join(', ') || p.name}</p>
          )}
        </Step>

        {doctor && (
          <Step n={2} title="Date and time">
            {days.length === 0 ? <p className="text-sm text-slate-600">No open slots in the next 7 days.</p> : (
              <>
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Date">
                  {days.map((d) => <button key={d.date} type="button" role="radio" aria-checked={date === d.date} onClick={() => { setDate(d.date); setStartsAt(''); }} className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${date === d.date ? 'border-teal bg-teal text-white' : 'border-ink/10 bg-white'}`}>{dateNice(d.date)}</button>)}
                </div>
                <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Time">
                  {slots.map((s) => <button key={s.startsAt} type="button" role="radio" aria-checked={startsAt === s.startsAt} onClick={() => setStartsAt(s.startsAt)} className={`rounded-lg border px-3 py-1.5 text-sm ${startsAt === s.startsAt ? 'border-teal bg-mint font-bold text-teal' : 'border-ink/10 bg-white hover:border-teal/50'}`}>{time12(s.time)}</button>)}
                </div>
                <label className="mt-4 block text-sm"><span className="text-xs font-semibold text-slate-500">Consultation type</span>
                  <select className="pub-input mt-1 !w-auto" defaultValue="in_person"><option value="in_person">In-person visit</option></select>
                  <span className="ml-2 text-xs text-slate-500">Video consultations are not offered yet.</span>
                </label>
              </>
            )}
          </Step>
        )}

        {startsAt && (
          <Step n={3} title="Your details">
            {family ? (
              <div>
                <p className="text-sm">Several people are registered on your number here. Who is this appointment for?</p>
                <div className="mt-2 flex flex-wrap gap-2">{family.map((f) => <button key={f.id} className="pub-btn-ghost" disabled={busy} onClick={() => book(f.id)}>{f.name}</button>)}</div>
                <p className="mt-2 text-xs text-slate-500">Or type a new name below and confirm.</p>
              </div>
            ) : null}
            <div className="mt-2 grid gap-3 sm:grid-cols-[1fr_120px]">
              <label className="text-sm"><span className="text-xs font-semibold text-slate-500">Patient name {signedIn ? '(leave empty to use your saved record)' : ''}</span><input className="pub-input mt-1" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" /></label>
              <label className="text-sm"><span className="text-xs font-semibold text-slate-500">Age</span><input className="pub-input mt-1" inputMode="numeric" value={age} onChange={(e) => setAge(e.target.value.replace(/\D/g, '').slice(0, 3))} /></label>
            </div>
            {!signedIn && (
              <div className="mt-4 rounded-xl border border-teal/20 bg-mint/50 p-4">
                <p className="text-sm">To confirm, we send a one-time code to your {byEmail ? 'email' : 'mobile'}. {byEmail ? <>Your number goes to {p.name}.</> : <>Your number is shared only with {p.name} for this booking.</>}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <label className="flex-1"><span className="sr-only">Mobile number</span><input className="pub-input" inputMode="tel" placeholder="10-digit mobile" value={mobile} onChange={(e) => setMobile(e.target.value)} disabled={busy || codeSent} autoComplete="tel" /></label>
                  {byEmail && <label className="flex-1"><span className="sr-only">Email address</span><input className="pub-input" type="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy || codeSent} autoComplete="email" /></label>}
                  {!codeSent && <button className="pub-btn-primary" disabled={busy || !phoneOk || (byEmail && !/^\S+@\S+\.\S+$/.test(email.trim())) || !name.trim()} onClick={sendCode}>Send code</button>}
                </div>
                {byEmail && <p className="mt-2 text-xs text-slate-500">Use your own number: whoever has it on WhatsApp may get reminders about this visit and any follow-up, and can book, confirm, move or cancel appointments for you here.</p>}
                {!codeSent && options?.email && options.codes !== 'email' && (
                  <button type="button" className="mt-2 text-xs font-semibold text-teal hover:underline" disabled={busy} onClick={() => setEmailChosen(!emailChosen)}>{byEmail ? 'Send the code to my mobile instead' : 'Send the code to my email instead'}</button>
                )}
                {codeSent && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <label className="flex-1"><span className="sr-only">Code</span><input className="pub-input" inputMode="numeric" autoComplete="one-time-code" placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} /></label>
                    <button className="pub-btn-primary" disabled={busy || code.length !== 6} onClick={verifyAndBook}>Confirm booking</button>
                  </div>
                )}
                {devCode && <p className="mt-2 text-xs text-slate-500">Demo mode code: {devCode}</p>}
              </div>
            )}
            {askPhone && (
              <label className="mt-3 block text-sm"><span className="text-xs font-semibold text-slate-500">Mobile number, so {p.name} can reach you</span>
                <input className="pub-input mt-1" inputMode="tel" placeholder="10-digit mobile" value={mobile} onChange={(e) => setMobile(e.target.value)} autoComplete="tel" />
                <span className="mt-1 block text-xs text-slate-500">Use your own number: whoever has it on WhatsApp may get reminders about this visit and any follow-up, and can book, confirm, move or cancel appointments for you here.</span></label>
            )}
            {signedIn && <button className="pub-btn-primary mt-4" disabled={busy || (askPhone && !phoneOk)} onClick={() => book()}>{busy ? 'Booking…' : 'Confirm booking'}</button>}
            {error && <p className="mt-3 text-sm text-red-700" role="alert">{error}</p>}
          </Step>
        )}
      </ol>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="pub-card p-5">
      <h2 className="flex items-center gap-2 font-bold"><span className="grid h-6 w-6 place-items-center rounded-full bg-teal text-xs text-white">{n}</span>{title}</h2>
      <div className="mt-3">{children}</div>
    </li>
  );
}
