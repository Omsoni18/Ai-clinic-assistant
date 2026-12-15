'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useState } from 'react';
import { CATEGORY_INFO, pub, recentSearches, rememberSearch, type Category } from '@/lib/directory';
import { Icon } from './Icons';

export interface Place { lat: number; lng: number }

/**
 * Asks the browser for the visitor's position only when they press the button, and rounds it to
 * about a kilometre before it is used in a search, so a precise location never leaves the device.
 */
export function useLocateMe() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locate = () => new Promise<Place | null>((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) { setError('Location is not available in this browser.'); resolve(null); return; }
    setBusy(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => { setBusy(false); resolve({ lat: Math.round(pos.coords.latitude * 100) / 100, lng: Math.round(pos.coords.longitude * 100) / 100 }); },
      () => { setBusy(false); setError('Location permission was not given. Enter a city, area or PIN code instead.'); resolve(null); },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 },
    );
  });
  return { locate, busy, error };
}

/** Turns "390001", "Vadodara" or "Alkapuri" into search parameters. */
export function placeParams(location: string): Record<string, string> {
  const v = location.trim();
  if (!v) return {};
  if (/^[1-9]\d{5}$/.test(v)) return { pincode: v };
  return { city: v };
}

export function SearchBar({ initial = {}, big = false }: { initial?: { q?: string; category?: string; location?: string }; big?: boolean }) {
  const router = useRouter();
  const id = useId();
  const [q, setQ] = useState(initial.q ?? '');
  const [category, setCategory] = useState(initial.category ?? '');
  const [location, setLocation] = useState(initial.location ?? '');
  const [suggest, setSuggest] = useState<string[]>([]);
  const [cities, setCities] = useState<string[]>([]);
  const { locate, busy, error } = useLocateMe();

  useEffect(() => {
    pub<{ key: string; label: string }[]>('/directory/specialties').then((s) => setSuggest([...recentSearches(), ...s.map((x) => x.label)])).catch(() => setSuggest(recentSearches()));
    pub<{ cities: string[] }>('/directory/featured').then((f) => setCities(f.cities)).catch(() => undefined);
  }, []);

  const go = (extra: Record<string, string> = {}) => {
    rememberSearch(q);
    const params = new URLSearchParams({ ...(q.trim() ? { q: q.trim() } : {}), ...placeParams(location), ...extra });
    const base = category ? CATEGORY_INFO[category as Category].href : '/search';
    router.push(`${base}${params.size ? `?${params}` : ''}`);
  };

  return (
    <form role="search" onSubmit={(e) => { e.preventDefault(); go(); }}
      className={`pub-card grid gap-2 p-2 ${big ? 'md:grid-cols-[1.6fr_0.9fr_1fr_auto]' : 'md:grid-cols-[1.6fr_0.8fr_1fr_auto]'} md:items-center`}>
      <label className="flex items-center gap-2 rounded-xl px-3 md:border-r md:border-ink/10">
        <Icon name="search" className="h-5 w-5 shrink-0 text-teal" />
        <span className="sr-only">Search</span>
        <input className="w-full bg-transparent py-3 text-[15px] outline-none placeholder:text-slate-400" list={`${id}-s`} value={q} onChange={(e) => setQ(e.target.value)}
          placeholder="Search doctors, clinics, hospitals, companies or services..." maxLength={80} />
        <datalist id={`${id}-s`}>{suggest.map((s) => <option key={s} value={s} />)}</datalist>
      </label>
      <label className="px-3 md:border-r md:border-ink/10">
        <span className="sr-only">Category</span>
        <select className="w-full bg-transparent py-3 text-sm outline-none" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          <option value="doctor">Doctors</option>
          <option value="hospital">Hospitals</option>
          <option value="clinic">Clinics</option>
          <option value="company">Companies</option>
          <option value="finance">Finance offices</option>
        </select>
      </label>
      <div className="flex items-center gap-1 px-3">
        <Icon name="pin" className="h-5 w-5 shrink-0 text-teal" />
        <label className="flex-1"><span className="sr-only">Location</span>
          <input className="w-full bg-transparent py-3 text-sm outline-none placeholder:text-slate-400" list={`${id}-c`} value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Enter city, area or PIN code" maxLength={60} />
        </label>
        <datalist id={`${id}-c`}>{cities.map((c) => <option key={c} value={c} />)}</datalist>
        <button type="button" disabled={busy} title="Use my current location" aria-label="Use my current location" className="rounded-full p-2 text-teal hover:bg-mint"
          onClick={async () => { const at = await locate(); if (at) go({ lat: String(at.lat), lng: String(at.lng), radiusKm: '15' }); }}>
          <Icon name="locate" className="h-5 w-5" />
        </button>
      </div>
      <button type="submit" className="pub-btn-primary !py-3 !text-sm">Search</button>
      {error && <p className="px-3 text-xs text-red-700 md:col-span-4" role="alert">{error}</p>}
    </form>
  );
}
