'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { ErrorNote, Shell } from '@/components/Shell';
import { tk, useT } from '@/lib/i18n';

interface Listing {
  listed: boolean; facilityType: string; area: string | null; pincode: string | null; latitude: number | null; longitude: number | null;
  openingHours: string | null; website: string | null; description: string | null; services: string[]; publicEmail: string | null;
  category: string; status: 'off' | 'verified' | 'awaiting_verification' | 'changed_since_verification'; verifiedAt: string | null;
}

const STATUS: Record<Listing['status'], { text: string; tone: string }> = {
  off: { text: tk('Not listed'), tone: 'bg-slate-100 text-slate-700' },
  awaiting_verification: { text: tk('Waiting for verification'), tone: 'bg-amber-100 text-amber-800' },
  changed_since_verification: { text: tk('Changed: waiting for verification again'), tone: 'bg-amber-100 text-amber-800' },
  verified: { text: tk('Verified and public'), tone: 'bg-emerald-100 text-emerald-800' },
};

/** Owner: the organisation's public directory profile. Shown publicly only after platform verification. */
export default function ListingSettings() {
  const t = useT();
  const [l, setL] = useState<Listing | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const fill = (x: Listing) => {
    setL(x);
    setForm({
      facilityType: x.facilityType, area: x.area ?? '', pincode: x.pincode ?? '', latitude: x.latitude?.toString() ?? '', longitude: x.longitude?.toString() ?? '',
      openingHours: x.openingHours ?? '', website: x.website ?? '', description: x.description ?? '', services: x.services.join(', '), publicEmail: x.publicEmail ?? '',
    });
  };
  useEffect(() => { api<Listing>('/directory/listing').then(fill).catch((e) => setError(e.message)); }, []);

  const save = async (listed?: boolean) => {
    setBusy(true); setError(null); setSaved(false);
    const n = (v: string) => (v.trim() ? v.trim() : null);
    try {
      fill(await api<Listing>('/directory/listing', { method: 'PUT', json: {
        ...(listed !== undefined ? { listed } : {}),
        facilityType: form.facilityType, area: n(form.area), pincode: n(form.pincode),
        latitude: form.latitude.trim() ? Number(form.latitude) : null, longitude: form.longitude.trim() ? Number(form.longitude) : null,
        openingHours: n(form.openingHours), website: n(form.website), description: n(form.description), publicEmail: n(form.publicEmail),
        services: form.services.split(',').map((s) => s.trim()).filter(Boolean),
      } }));
      setSaved(true);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const f = (k: string) => ({ value: form[k] ?? '', onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value }) });

  return (
    <Shell>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="h1">{t('Public listing')}</h1>
        <Link href="/settings" className="btn-secondary">{t('Back to settings')}</Link>
      </div>
      <p className="mt-2 max-w-2xl text-sm text-slate-600">{t('Your profile on the public website: people can find you, call, message on WhatsApp, get directions and book. It is shown only after the platform team verifies it. Changing any listed detail, including the name, address or phone in Settings, hides it until it is verified again.')}</p>
      <ErrorNote error={error} />
      {l && (
        <div className="mt-5 grid gap-5 lg:grid-cols-[1fr_320px]">
          <div className="card space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label><span className="label">{t('Type')}</span>
                <select className="input" {...f('facilityType')}>
                  <option value="clinic">{t('Clinic')}</option><option value="hospital">{t('Hospital')}</option>
                  <option value="diagnostic_centre">{t('Diagnostic centre')}</option><option value="healthcare_company">{t('Company or office')}</option>
                </select>
              </label>
              <label><span className="label">{t('Public email')}</span><input className="input" type="email" {...f('publicEmail')} /></label>
              <label><span className="label">{t('Area')}</span><input className="input" {...f('area')} /></label>
              <label><span className="label">{t('PIN code')}</span><input className="input" inputMode="numeric" maxLength={6} {...f('pincode')} /></label>
              <label><span className="label">{t('Latitude')}</span><input className="input" inputMode="decimal" placeholder="22.3072" {...f('latitude')} /></label>
              <label><span className="label">{t('Longitude')}</span><input className="input" inputMode="decimal" placeholder="73.1812" {...f('longitude')} /></label>
            </div>
            <p className="text-xs text-slate-500">{t('Copy the exact coordinates of your entrance from Google Maps (press and hold the spot). Leave them empty rather than guessing: directions then use your address.')}</p>
            <label className="block"><span className="label">{t('Working hours')}</span><input className="input" placeholder="Mon–Sat 9 AM–1 PM, 5–8 PM" {...f('openingHours')} /></label>
            <label className="block"><span className="label">{t('Website')}</span><input className="input" placeholder="https://" {...f('website')} /></label>
            <label className="block"><span className="label">{t('Description')}</span><textarea className="input h-24" maxLength={1000} {...f('description')} /></label>
            <label className="block"><span className="label">{t('Services (separate with commas)')}</span><input className="input" {...f('services')} /></label>
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary" disabled={busy} onClick={() => save()}>{t('Save')}</button>
              {saved && <span className="self-center text-sm text-emerald-700">{t('Saved')}</span>}
            </div>
          </div>
          <aside className="card space-y-3 self-start">
            <div className="h2">{t('Status')}</div>
            <span className={`badge ${STATUS[l.status].tone}`}>{t(STATUS[l.status].text)}</span>
            {l.listed
              ? <button className="btn-secondary w-full" disabled={busy} onClick={() => save(false)}>{t('Take my profile off the website')}</button>
              : <button className="btn-primary w-full" disabled={busy} onClick={() => save(true)}>{t('Ask to be listed')}</button>}
            <p className="text-xs text-slate-500">{t('The name and address come from Settings. Phone and WhatsApp numbers come from Contact information and show only once verified. Doctors, their fees and hours come from the Doctors section.')}</p>
            {l.status === 'verified' && <p className="text-xs text-slate-500">{t('Bookings made on the website appear in your queue like any other appointment.')}</p>}
          </aside>
        </div>
      )}
    </Shell>
  );
}
