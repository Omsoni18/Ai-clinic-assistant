'use client';

import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';
import type { ProviderCard } from '@/lib/directory';

/**
 * Interactive map (OpenStreetMap tiles via Leaflet) of providers that shared verified coordinates.
 * Providers without coordinates are left off rather than guessed. Directions open Google Maps.
 */
export function MapView({ providers, center, className = 'h-[420px]' }: { providers: ProviderCard[]; center?: { lat: number; lng: number } | null; className?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const placed = providers.filter((p) => p.location);

  useEffect(() => {
    if (!el.current) return;
    let map: import('leaflet').Map | undefined;
    let cancelled = false;
    import('leaflet').then((L) => {
      if (cancelled || !el.current) return;
      map = L.map(el.current, { scrollWheelZoom: false, attributionControl: true });
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap contributors' }).addTo(map);
      const pts: [number, number][] = [];
      for (const p of placed) {
        const at: [number, number] = [p.location!.lat, p.location!.lng];
        pts.push(at);
        const box = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = p.name;
        const addr = document.createElement('div');
        addr.textContent = [p.address, p.city].filter(Boolean).join(', ');
        const links = document.createElement('div');
        links.style.marginTop = '6px';
        const view = document.createElement('a');
        view.href = `/listing/${p.id}`;
        view.textContent = 'View details';
        links.append(view);
        if (p.directionsUrl) {
          const dir = document.createElement('a');
          dir.href = p.directionsUrl;
          dir.target = '_blank';
          dir.rel = 'noopener noreferrer';
          dir.textContent = ' · Directions';
          links.append(dir);
        }
        box.append(title, addr, links);
        L.circleMarker(at, { radius: 9, color: '#0b3b3a', weight: 2, fillColor: '#0f5e5c', fillOpacity: 0.9 }).addTo(map).bindPopup(box);
      }
      if (center) L.circleMarker([center.lat, center.lng], { radius: 6, color: '#5b7fa6', fillColor: '#5b7fa6', fillOpacity: 0.6 }).addTo(map).bindTooltip('Your area (approximate)');
      if (pts.length > 1) map.fitBounds(pts, { padding: [40, 40] });
      else map.setView(pts[0] ?? (center ? [center.lat, center.lng] : [22.3, 73.18]), pts[0] ? 14 : center ? 12 : 5);
    });
    return () => { cancelled = true; map?.remove(); };
  }, [providers, center?.lat, center?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="relative">
      <div ref={el} className={`z-0 overflow-hidden rounded-2xl border border-ink/10 ${className}`} role="region" aria-label="Map of providers" />
      {providers.length > 0 && placed.length < providers.length && (
        <p className="mt-2 text-xs text-slate-500">{providers.length - placed.length} of {providers.length} providers have not shared map coordinates and are not on the map.</p>
      )}
    </div>
  );
}
