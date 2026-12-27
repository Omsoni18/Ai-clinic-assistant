'use client';

import dynamic from 'next/dynamic';
import { type ComponentProps, useEffect, useRef, useState } from 'react';
import type { MapView } from './MapView';

const Map = dynamic(() => import('./MapView').then((m) => m.MapView), { ssr: false });

/** The map, with its code, styles and tile images fetched only once it is about to be on screen. */
export function LazyMap(props: ComponentProps<typeof MapView>) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !box.current) return;
    const seen = new IntersectionObserver(([e]) => { if (e.isIntersecting) setNear(true); }, { rootMargin: '300px' });
    seen.observe(box.current);
    return () => seen.disconnect();
  }, [near]);
  // The same height before and after, so nothing below it moves.
  return <div ref={box} className={near ? undefined : `rounded-2xl bg-mint/40 ${props.className ?? 'h-[420px]'}`}>{near && <Map {...props} />}</div>;
}
