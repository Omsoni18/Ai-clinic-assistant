'use client';

import dynamic from 'next/dynamic';
import { type ComponentProps, useEffect, useRef, useState } from 'react';
import type { MapView } from './MapView';

const load = () => import('./MapView').then((m) => m.MapView);
const Map = dynamic(load, { ssr: false });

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
  // The map's height is held until its code has arrived too, so nothing below it moves.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!near) return;
    let here = true;
    load().then(() => here && setReady(true), () => undefined);
    return () => { here = false; };
  }, [near]);
  return <div ref={box} className={ready ? undefined : `rounded-2xl bg-mint/40 ${props.className ?? 'h-[420px]'}`}>{ready && <Map {...props} />}</div>;
}
