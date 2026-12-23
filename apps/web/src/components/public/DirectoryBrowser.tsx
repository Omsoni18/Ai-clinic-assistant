'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { CATEGORY_INFO, pub, type Category, type SearchResponse } from '@/lib/directory';
import { DoctorCardView, Empty, ProviderCardView, Skeleton } from './Cards';
import { Icon } from './Icons';
import { MapView } from './MapView';
import { PublicShell } from './PublicShell';
import { SearchBar, useLocateMe } from './SearchBar';

/** One page per directory section (and /search, /nearby), driven by the URL so results can be shared. */
export function DirectoryPage({ category, nearby = false }: { category?: Category; nearby?: boolean }) {
  return (
    <PublicShell>
      <Suspense fallback={<div className="mx-auto max-w-7xl px-4 py-10"><Skeleton /></div>}>
        <Browser category={category} nearby={nearby} />
      </Suspense>
    </PublicShell>
  );
}

function Browser({ category, nearby }: { category?: Category; nearby: boolean }) {
  const params = useSearchParams();
  const router = useRouter();
  const [data, setData] = useState<SearchResponse | null>(null);
  const [specialties, setSpecialties] = useState<{ key: string; label: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'list' | 'map'>(nearby ? 'map' : 'list');
  const { locate, busy, error: locError } = useLocateMe();
  const info = CATEGORY_INFO[nearby ? 'nearby' : category ?? 'doctor'];
  const cat = category ?? (params.get('category') as Category | null) ?? undefined;
  const healthcare = !cat || cat === 'doctor' || cat === 'clinic' || cat === 'hospital';

  const query = useMemo(() => {
    const q = new URLSearchParams(params.toString());
    if (cat) q.set('category', cat);
    q.set('pageSize', '12');
    return q.toString();
  }, [params, cat]);

  useEffect(() => { pub<{ key: string; label: string }[]>('/directory/specialties').then(setSpecialties).catch(() => undefined); }, []);
  useEffect(() => {
    if (nearby && !params.get('lat') && !params.get('city') && !params.get('pincode')) { setData(null); return; }
    setData(null);
    setError(null);
    pub<SearchResponse>(`/directory/search?${query}`).then(setData).catch((e) => setError(e.message));
  }, [query, nearby, params]);

  const set = (k: string, v: string | null) => {
    const q = new URLSearchParams(params.toString());
    if (v) q.set(k, v); else q.delete(k);
    if (k !== 'page') q.delete('page');
    router.push(`?${q}`);
  };
  const page = Number(params.get('page') ?? 1);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const here = params.get('lat') && params.get('lng') ? { lat: Number(params.get('lat')), lng: Number(params.get('lng')) } : null;
  const title = nearby ? 'Nearby Services' : category ? info.title : params.get('q') ? `Results for “${params.get('q')}”` : 'Search';

  return (
    <div className="mx-auto max-w-7xl px-4 pb-10 pt-8 sm:px-6">
      <div className="kicker !text-teal">Public access · no sign-in needed</div>
      <h1 className="mt-2 text-4xl font-extrabold tracking-tight sm:text-5xl">{title}</h1>
      <p className="mt-2 max-w-2xl text-slate-600">{info.blurb}</p>
      <div className="mt-6"><SearchBar initial={{ q: params.get('q') ?? '', category: cat ?? '', location: params.get('city') ?? params.get('pincode') ?? '' }} /></div>

      <div className="mt-5 flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
        {healthcare && (
          <label className="text-sm"><span className="sr-only">Specialty</span>
            <select className="pub-input !w-auto !py-1.5" value={params.get('specialty') ?? ''} onChange={(e) => set('specialty', e.target.value || null)}>
              <option value="">Any specialty</option>
              {specialties.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </label>
        )}
        <label className="text-sm"><span className="sr-only">Availability</span>
          <select className="pub-input !w-auto !py-1.5" value={params.get('availableWithinDays') ?? ''} onChange={(e) => set('availableWithinDays', e.target.value || null)}>
            <option value="">Any availability</option><option value="1">Available today</option><option value="2">Today or tomorrow</option><option value="7">This week</option>
          </select>
        </label>
        {healthcare && (
          <label className="text-sm"><span className="sr-only">Fee</span>
            <select className="pub-input !w-auto !py-1.5" value={params.get('maxFeeRupees') ?? ''} onChange={(e) => set('maxFeeRupees', e.target.value || null)}>
              <option value="">Any fee</option><option value="300">Up to ₹300</option><option value="500">Up to ₹500</option><option value="1000">Up to ₹1,000</option>
            </select>
          </label>
        )}
        {here && (
          <label className="text-sm"><span className="sr-only">Distance</span>
            <select className="pub-input !w-auto !py-1.5" value={params.get('radiusKm') ?? ''} onChange={(e) => set('radiusKm', e.target.value || null)}>
              <option value="">Any distance</option><option value="5">Within 5 km</option><option value="15">Within 15 km</option><option value="50">Within 50 km</option>
            </select>
          </label>
        )}
        <span className="pub-chip"><Icon name="shield" className="h-3.5 w-3.5" /> Verified listings only</span>
        <div className="ml-auto inline-flex rounded-full border border-ink/10 bg-white p-1" role="tablist" aria-label="View">
          {(['list', 'map'] as const).map((v) => (
            <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)} className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold pointer-coarse:min-h-11 ${view === v ? 'bg-teal text-white' : 'text-slate-600'}`}>
              <Icon name={v} className="h-3.5 w-3.5" /> {v === 'list' ? 'List' : 'Map'}
            </button>
          ))}
        </div>
      </div>

      <h2 className="sr-only">Results</h2>
      <div className="mt-6">
        {nearby && !here && !params.get('city') && !params.get('pincode') ? (
          <Empty title="Where are you?">
            Enter a city, area or PIN code above, or share your location. We only ask your browser when you press the button, and use it rounded to about a kilometre.
            <div className="mt-4"><button className="pub-btn-primary" disabled={busy} onClick={async () => { const at = await locate(); if (at) router.push(`?lat=${at.lat}&lng=${at.lng}&radiusKm=15`); }}><Icon name="locate" /> Use my location</button></div>
            {locError && <p className="mt-2 text-red-700">{locError}</p>}
          </Empty>
        ) : error ? (
          <Empty title="Something went wrong">{error}</Empty>
        ) : !data ? (
          <Skeleton n={6} />
        ) : data.total === 0 ? (
          <Empty title="No verified match was found">
            Try another city, area or PIN code, remove a filter, or search all categories. Only providers verified by the platform are shown here.
          </Empty>
        ) : (
          <>
            <p className="mb-3 text-sm text-slate-600" aria-live="polite">{data.total} verified {data.total === 1 ? 'result' : 'results'}{data.note ? `. ${data.note}` : ''}</p>
            {view === 'map' && <div className="mb-6"><MapView providers={cat === 'doctor' ? [] : data.results} center={here} /></div>}
            {view === 'map' && cat === 'doctor' && <p className="mb-4 text-sm text-slate-600">Open a doctor's clinic to see it on the map.</p>}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {data.doctors.map((d) => <DoctorCardView key={d.id} d={d} />)}
              {data.results.map((p) => <ProviderCardView key={p.id} p={p} />)}
            </div>
            {pages > 1 && (
              <nav className="mt-8 flex items-center justify-center gap-2" aria-label="Pages">
                <button className="pub-btn-ghost" disabled={page <= 1} onClick={() => set('page', String(page - 1))}>Previous</button>
                <span className="text-sm text-slate-600">Page {page} of {pages}</span>
                <button className="pub-btn-ghost" disabled={page >= pages} onClick={() => set('page', String(page + 1))}>Next</button>
              </nav>
            )}
          </>
        )}
      </div>
    </div>
  );
}
