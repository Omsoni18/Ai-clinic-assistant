'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { api, type ApiError } from '@/lib/api';
import { tk, useT } from '@/lib/i18n';
import { addressLine, pub, type ProviderCard, type ProviderPage, type SearchResponse } from '@/lib/directory';
import { CATEGORY_LABEL, dateLong, telHref, time12, waHref } from '@/lib/portal';
import { ErrorNote } from '@/components/Shell';
import { useWhatsAppTarget } from '@/components/FloatingWhatsApp';
import { PageTitle, PortalShell, usePortal } from '@/components/portal/PortalShell';
import { isMobile } from '@/lib/mobile';
import { safeHref } from '@/lib/safe-url';
import { useSession } from '@/lib/session';

/** What the person can book with. Each maps to a search of verified providers. */
const KINDS: { key: string; label: string; query: string }[] = [
  { key: 'doctor', label: tk('Doctors'), query: 'category=doctor' },
  { key: 'clinic', label: tk('Clinics'), query: 'category=clinic' },
  { key: 'hospital', label: tk('Hospitals'), query: 'category=hospital' },
  { key: 'diagnostic', label: tk('Diagnostic centres'), query: 'specialty=lab' },
  { key: 'company', label: tk('Companies'), query: 'category=company' },
  { key: 'finance', label: tk('Finance offices'), query: 'category=finance' },
  { key: 'other', label: tk('All registered providers'), query: '' },
];

interface Booked { appointmentId: string; token: number; startsAt: string; patientName: string; doctorName: string; clinicName: string; address: string | null; directionsUrl: string | null }

/**
 * Add New Appointment: category, provider, profile, branch, date, time, details, confirm,
 * reference. The same booking the public site uses; the server checks the provider is verified,
 * the doctor works there, the branch and time are right, and nobody (including this person) holds the time.
 */
export default function BookPage() {
  return <PortalShell><Suspense><Wizard /></Suspense></PortalShell>;
}

function Wizard() {
  const t = useT();
  const params = useSearchParams();
  const { profile } = usePortal();
  const { session } = useSession();
  const [kind, setKind] = useState(KINDS.some((k) => k.key === params.get('category')) ? params.get('category')! : '');
  const [q, setQ] = useState('');
  const [city, setCity] = useState('');
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [provider, setProvider] = useState<ProviderPage | null>(null);
  const [doctorId, setDoctorId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [date, setDate] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [name, setName] = useState('');
  const [age, setAge] = useState('');
  const [phone, setPhone] = useState('');
  const [family, setFamily] = useState<{ id: string; name: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Booked | null>(null);
  useWhatsAppTarget(provider?.whatsapp, provider?.name);

  useEffect(() => {
    const k = params.get('category');
    if (k && KINDS.some((x) => x.key === k)) setKind(k);
    if (params.get('find')) setKind((v) => v || 'other');
  }, [params]);
  useEffect(() => { if (profile?.name && !name) setName(profile.name); }, [profile?.name, name]);
  // Registered with only an email: the provider still needs a number to reach them on.
  const askPhone = !!session && !session.user.mobile;
  useEffect(() => { if (profile?.contactMobile) setPhone((v) => v || profile.contactMobile!.replace(/^91/, '')); }, [profile?.contactMobile]);

  const search = async () => {
    const k = KINDS.find((x) => x.key === kind);
    if (!k) return;
    setBusy(true); setError(null);
    const qs = [k.query, q.trim() && `q=${encodeURIComponent(q.trim())}`, city.trim() && `city=${encodeURIComponent(city.trim())}`, 'pageSize=20'].filter(Boolean).join('&');
    try { setResults(await pub<SearchResponse>(`/directory/search?${qs}`)); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  useEffect(() => { if (kind) search(); /* eslint-disable-line react-hooks/exhaustive-deps */ }, [kind]);

  const choose = async (id: string, doctor?: string) => {
    setBusy(true); setError(null); setFamily(null);
    try {
      const p = await pub<ProviderPage>(`/directory/providers/${id}`);
      setProvider(p);
      const d = doctor && p.doctors.some((x) => x.id === doctor) ? doctor : p.doctors.find((x) => (p.slots[x.id] ?? []).length)?.id ?? '';
      setDoctorId(d); setBranchId(''); setStartsAt('');
      setDate((p.slots[d] ?? [])[0]?.date ?? '');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const book = async (patientId?: string) => {
    if (!provider) return;
    setBusy(true); setError(null);
    try {
      const r = await api<Booked>('/directory/book', { method: 'POST', json: {
        clinicId: provider.id, doctorId, startsAt, ...(branchId ? { branchId } : {}),
        ...(patientId ? { patientId } : name.trim() ? { name: name.trim() } : {}), ...(age ? { ageYears: Number(age) } : {}), ...(askPhone ? { mobile: phone } : {}),
      } });
      setDone(r);
    } catch (e) {
      const body = (e as ApiError).body as { patients?: { id: string; name: string }[] } | undefined;
      if (body?.patients) setFamily(body.patients); else setError((e as Error).message);
    } finally { setBusy(false); }
  };

  if (done) {
    return (
      <div className="mx-auto max-w-xl border-[0.8px] border-ink bg-void p-6 text-center" role="status">
        <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-800">✓ {t('Appointment confirmed')}</div>
        <h1 className="mt-2 font-heavy text-4xl leading-none">{done.clinicName}</h1>
        <p className="mt-2 text-sm">{done.patientName} · {done.doctorName}</p>
        <p className="mt-1 font-semibold">{new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(done.startsAt))}</p>
        <dl className="mx-auto mt-5 grid max-w-xs grid-cols-2 gap-2 text-left">
          <div className="border-[0.8px] border-ink p-3"><dt className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">{t('Reference')}</dt><dd className="font-mono text-lg font-bold" data-testid="booking-reference">{done.appointmentId.slice(0, 8).toUpperCase()}</dd></div>
          <div className="border-[0.8px] border-ink p-3"><dt className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">{t('Token')}</dt><dd className="font-heavy text-2xl">{done.token}</dd></div>
        </dl>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {safeHref(done.directionsUrl) && <a href={safeHref(done.directionsUrl)} target="_blank" rel="noopener noreferrer" className="btn-secondary">{t('Directions')}</a>}
          <Link href="/me/appointments" className="btn-primary">{t('My Appointments')}</Link>
        </div>
      </div>
    );
  }

  const branches = provider?.branches ?? [];
  const days = provider ? (provider.slots[doctorId] ?? []).map((d) => ({ ...d, slots: d.slots.filter((s) => !branchId || s.branchId === branchId) })).filter((d) => d.slots.length) : [];
  const times = days.find((d) => d.date === date)?.slots ?? [];
  const list: { p: Pick<ProviderCard, 'id' | 'name' | 'city' | 'area'> & { category?: ProviderCard['category']; bookable?: boolean }; doctor?: { id: string; name: string; specialty: string; open: boolean } }[] = results
    ? kind === 'doctor'
      ? results.doctors.map((d) => ({ p: { ...d.provider, bookable: !!d.nextAvailable }, doctor: { id: d.id, name: d.name, specialty: d.specialty, open: !!d.nextAvailable } }))
      : results.results.map((p) => ({ p }))
    : [];

  return (
    <div className="space-y-6">
      <PageTitle title={t('Add New Appointment')} note={t('Only verified providers that take appointments can be booked. Times shown are free right now; the provider is checked again when you confirm.')} />
      <ErrorNote error={error} />
      <ol className="space-y-4">
        <Step n={1} title={t('Select a category')}>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('Select a category')}>
            {KINDS.map((k) => (
              <button key={k.key} type="button" role="radio" aria-checked={kind === k.key} onClick={() => { setKind(k.key); setProvider(null); setResults(null); }}
                className={`border-[0.8px] px-3 py-2 text-[12px] font-semibold uppercase tracking-[0.08em] ${kind === k.key ? 'border-ink bg-ink text-void' : 'border-ink/50 bg-void hover:border-ink'}`}>{t(k.label)}</button>
            ))}
          </div>
        </Step>

        {kind && !provider && (
          <Step n={2} title={t('Search for a provider')}>
            <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); search(); }}>
              <input className="input max-w-sm flex-1" placeholder={t('Name, specialty or service')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('Name, specialty or service')} />
              <input className="input w-40" placeholder={t('City')} value={city} onChange={(e) => setCity(e.target.value)} aria-label={t('City')} />
              <button className="btn-primary" disabled={busy}>{t('Search')}</button>
            </form>
            {results && (list.length === 0 ? <p className="mt-3 text-sm text-slate-600">{t('No verified providers found. Try another name or city.')}</p> : (
              <ul className="mt-3 divide-y divide-ink/15 border-[0.8px] border-ink/60">
                {list.map(({ p, doctor }) => {
                  const open = doctor ? doctor.open : p.bookable;
                  return (
                    <li key={`${p.id}-${doctor?.id ?? ''}`} className="flex flex-wrap items-center justify-between gap-2 p-3">
                      <div className="min-w-0">
                        <div className="font-semibold">{doctor ? doctor.name : p.name}</div>
                        <div className="text-xs text-muted">{doctor ? `${doctor.specialty} · ${p.name}` : p.category ? t(CATEGORY_LABEL[p.category]) : ''}{[p.area, p.city].filter(Boolean).length ? ` · ${[p.area, p.city].filter(Boolean).join(', ')}` : ''}</div>
                      </div>
                      <div className="flex gap-2">
                        <Link href={`/listing/${p.id}`} className="btn btn-sm">{t('Profile')}</Link>
                        <button className="btn-secondary btn-sm" disabled={!open || busy} onClick={() => choose(p.id, doctor?.id)}>{open ? t('Select') : t('Not taking bookings')}</button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ))}
          </Step>
        )}

        {provider && (
          <>
            <Step n={3} title={t('Provider')}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="font-heavy text-2xl leading-tight">{provider.name}</div>
                  <div className="text-sm text-slate-600">{t(CATEGORY_LABEL[provider.category])} · {addressLine(provider) || provider.city}</div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {telHref(provider.phone) && <a className="btn-secondary btn-sm" href={telHref(provider.phone)!}>{t('Call')}</a>}
                    {provider.whatsapp && <a className="btn-secondary btn-sm" href={waHref(provider.whatsapp, t('Hello {name}, I would like to book an appointment.', { name: provider.name }))!} target="_blank" rel="noopener noreferrer">{t('WhatsApp')}</a>}
                    {safeHref(provider.directionsUrl) && <a className="btn-secondary btn-sm" href={safeHref(provider.directionsUrl)} target="_blank" rel="noopener noreferrer">{t('Directions')}</a>}
                    <Link className="btn btn-sm" href={`/listing/${provider.id}`}>{t('Full profile')}</Link>
                  </div>
                </div>
                <button className="btn btn-sm" onClick={() => setProvider(null)}>{t('Change provider')}</button>
              </div>
              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                {provider.doctors.map((d) => {
                  const open = (provider.slots[d.id] ?? []).length > 0;
                  return (
                    <button key={d.id} type="button" disabled={!open} onClick={() => { setDoctorId(d.id); setDate((provider.slots[d.id] ?? [])[0]?.date ?? ''); setStartsAt(''); }}
                      className={`border-[0.8px] p-3 text-left text-sm disabled:opacity-50 ${doctorId === d.id ? 'border-ink bg-pop' : 'border-ink/40 bg-void'}`}>
                      <div className="font-semibold">{d.name}</div>
                      <div className="text-xs text-muted">{d.specialty}{d.feeRupees ? ` · ₹${d.feeRupees}` : ''}{!open ? ` · ${t('no open times this week')}` : ''}</div>
                    </button>
                  );
                })}
              </div>
            </Step>

            {branches.length > 1 && (
              <Step n={4} title={t('Select a branch')}>
                <select className="input max-w-md" value={branchId} onChange={(e) => { setBranchId(e.target.value); setDate(''); setStartsAt(''); }} aria-label={t('Select a branch')}>
                  <option value="">{t('Any branch')}</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}{b.address ? ` · ${b.address}` : ''}</option>)}
                </select>
              </Step>
            )}

            {doctorId && (
              <Step n={branches.length > 1 ? 5 : 4} title={t('Choose a date and time')}>
                {days.length === 0 ? <p className="text-sm text-slate-600">{t('No free times in the next 7 days.')}</p> : (
                  <>
                    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('Date')}>
                      {days.map((d) => <button key={d.date} type="button" role="radio" aria-checked={date === d.date} onClick={() => { setDate(d.date); setStartsAt(''); }} className={`border-[0.8px] px-2.5 py-1.5 text-xs font-semibold ${date === d.date ? 'border-ink bg-ink text-void' : 'border-ink/40 bg-void'}`}>{dateLong(d.date)}</button>)}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('Time')}>
                      {times.map((s) => <button key={s.startsAt} type="button" role="radio" aria-checked={startsAt === s.startsAt} onClick={() => setStartsAt(s.startsAt)} className={`border-[0.8px] px-2.5 py-1.5 text-sm ${startsAt === s.startsAt ? 'border-ink bg-pop font-bold' : 'border-ink/40 bg-void'}`}>{time12(s.time)}</button>)}
                    </div>
                  </>
                )}
              </Step>
            )}

            {startsAt && (
              <Step n={branches.length > 1 ? 6 : 5} title={t('Your details and confirm')}>
                {family && (
                  <div className="mb-3">
                    <p className="text-sm">{t('Several people are registered on your number here. Who is this appointment for?')}</p>
                    <div className="mt-2 flex flex-wrap gap-2">{family.map((f) => <button key={f.id} className="btn-secondary btn-sm" disabled={busy} onClick={() => book(f.id)}>{f.name}</button>)}</div>
                  </div>
                )}
                <div className="grid max-w-lg gap-3 sm:grid-cols-[1fr_100px]">
                  <label className="text-sm"><span className="label">{t('Name of the person visiting')}</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" /></label>
                  <label className="text-sm"><span className="label">{t('Age')}</span><input className="input" inputMode="numeric" value={age} onChange={(e) => setAge(e.target.value.replace(/\D/g, '').slice(0, 3))} /></label>
                  {askPhone && <label className="text-sm"><span className="label">{t('Phone number for this appointment')}</span><input id="contact-mobile" className="input" inputMode="tel" autoComplete="tel-national" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={16} /></label>}
                </div>
                <p className="mt-2 text-xs text-muted">{askPhone ? t('{provider} sees your name and this number. Whoever has it on WhatsApp may get reminders about this visit and any follow-up, and can book, confirm, move or cancel appointments for you here.', { provider: provider.name }) : t('Booked on your number. {provider} sees your name and number for this appointment.', { provider: provider.name })}</p>
                <button className="btn-primary mt-3 px-5 py-3" disabled={busy || name.trim().length < 2 || (askPhone && !isMobile(phone))} onClick={() => book()} data-testid="confirm-booking">{busy ? t('Booking…') : t('Confirm appointment')}</button>
              </Step>
            )}
          </>
        )}
      </ol>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="border-[0.8px] border-ink bg-void/90 p-4">
      <h2 className="mb-3 flex items-center gap-3 text-[11px] font-bold uppercase tracking-[0.16em]"><span className="font-mono text-ink/60">[{String(n).padStart(2, '0')}]</span>{title}</h2>
      {children}
    </li>
  );
}
