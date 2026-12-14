'use client';

import { useEffect, useRef } from 'react';

/**
 * The moving background: a green double helix that keeps shedding specks of "ink". The specks drift
 * outward on a slowly changing flow and move aside wherever the mouse or finger goes.
 *
 * Drawn on a plain 2D canvas (no WebGL), with fewer specks on small screens, paused when the tab or
 * the canvas is out of view, and frozen as a still picture for people who ask for reduced motion.
 */
export function InkHelix({
  className = '',
  x = 0.6,
  xSmall,
  top = -0.05,
  bottom = 1,
  radius = 70,
  turns = 1.6,
}: {
  className?: string;
  /** Helix centre across the canvas, 0 (left) to 1 (right). */
  x?: number;
  /** Helix centre on phone-sized screens, if different. */
  xSmall?: number;
  /** Where the helix starts and ends down the canvas, 0 (top) to 1 (bottom). */
  top?: number;
  bottom?: number;
  /** Half the helix width, in pixels. */
  radius?: number;
  turns?: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    const g = cv?.getContext('2d');
    if (!cv || !g) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    let W = 0, H = 0, raf = 0, t = 0, onScreen = true;
    type P = { x: number; y: number; vx: number; vy: number; age: number; life: number; front: boolean; lime: boolean; big: boolean };
    const ps: P[] = [];
    const mouse = { x: -9999, y: -9999 };

    const size = () => {
      const r = cv.getBoundingClientRect();
      W = r.width; H = r.height;
      cv.width = Math.max(1, Math.round(W * dpr));
      cv.height = Math.max(1, Math.round(H * dpr));
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = '#060606';
      g.fillRect(0, 0, W, H);
    };
    const flow = (px: number, py: number) =>
      Math.sin(px * 1.7 + t * 0.6) * Math.cos(py * 1.3 - t * 0.4) + Math.sin((px + py) * 2.3 + t * 0.9) * 0.5 + Math.cos(px * 3.1 - py * 2.2 + t * 0.3) * 0.25;

    const frame = () => {
      t += 0.016;
      const cx = (W < 640 && xSmall != null ? xSmall : x) * W, y0 = top * H, y1 = bottom * H, R = Math.min(radius, W * 0.14);
      const rate = W < 640 ? 9 : 18;
      const cap = W < 640 ? 1500 : 3200;
      g.globalCompositeOperation = 'source-over';
      g.fillStyle = 'rgba(6,6,6,0.085)';
      g.fillRect(0, 0, W, H);

      for (let k = 0; k < rate; k++) {
        const u = Math.random();
        const side = Math.random() < 0.5 ? 0 : Math.PI;
        const ph = u * turns * Math.PI * 2 + t * 1.2 + side;
        ps.push({
          x: cx + Math.sin(ph) * R * (1 + 0.15 * Math.sin(u * 9)), y: y0 + (y1 - y0) * u,
          vx: 0, vy: 0, age: 0, life: 60 + Math.random() * 140,
          front: Math.cos(ph) > 0, lime: Math.random() < 0.08, big: Math.random() < 0.15,
        });
      }
      if (ps.length > cap) ps.splice(0, ps.length - cap);

      g.globalCompositeOperation = 'lighter';
      for (let i = ps.length - 1; i >= 0; i--) {
        const p = ps[i];
        const a = flow(p.x / 140, p.y / 140) * 3.1;
        p.vx = p.vx * 0.9 + Math.cos(a) * 0.55 + (p.x - cx) * 0.0016;
        p.vy = p.vy * 0.9 + Math.sin(a) * 0.55;
        const dx = p.x - mouse.x, dy = p.y - mouse.y, d2 = dx * dx + dy * dy;
        if (d2 < 9000) { const q = ((9000 - d2) / 9000) * 2.4 / Math.sqrt(d2 + 1); p.vx += dx * q; p.vy += dy * q; }
        p.x += p.vx; p.y += p.vy; p.age++;
        const k = p.age / p.life;
        if (k >= 1) { ps.splice(i, 1); continue; }
        const alpha = (1 - k) * Math.min(1, p.age / 6) * (p.front ? 0.55 : 0.28);
        g.fillStyle = p.lime ? `rgba(232,255,107,${alpha})` : `rgba(62,240,143,${alpha})`;
        g.beginPath();
        g.arc(p.x, p.y, (p.big ? 2.2 : 1.1) * (1 + k * 1.5), 0, Math.PI * 2);
        g.fill();
      }
      // the two strands and the rungs between them
      for (let s = 0; s < 2; s++) {
        for (let j = 0; j < 70; j++) {
          const u = j / 69, ph = u * turns * Math.PI * 2 + t * 1.2 + s * Math.PI, z = Math.cos(ph);
          g.fillStyle = `rgba(160,255,200,${z > 0 ? 0.5 : 0.15})`;
          g.beginPath();
          g.arc(cx + Math.sin(ph) * R, y0 + (y1 - y0) * u, z > 0 ? 1.8 : 1, 0, Math.PI * 2);
          g.fill();
        }
      }
      g.strokeStyle = 'rgba(62,240,143,0.12)';
      for (let j = 0; j < 14; j++) {
        const u = j / 13, ph = u * turns * Math.PI * 2 + t * 1.2, yy = y0 + (y1 - y0) * u;
        g.beginPath(); g.moveTo(cx + Math.sin(ph) * R, yy); g.lineTo(cx - Math.sin(ph) * R, yy); g.stroke();
      }
    };

    const loop = () => {
      if (onScreen && !document.hidden) frame();
      raf = requestAnimationFrame(loop);
    };
    const move = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top;
    };
    const leave = () => { mouse.x = mouse.y = -9999; };

    size();
    const ro = new ResizeObserver(size);
    ro.observe(cv);
    const io = new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; });
    io.observe(cv);
    if (still) {
      for (let i = 0; i < 120; i++) frame();
    } else {
      window.addEventListener('pointermove', move, { passive: true });
      document.addEventListener('pointerleave', leave);
      raf = requestAnimationFrame(loop);
    }
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener('pointermove', move);
      document.removeEventListener('pointerleave', leave);
    };
  }, [x, xSmall, top, bottom, radius, turns]);

  return <canvas ref={ref} aria-hidden className={`pointer-events-none ${className}`} />;
}

/** The app's mark: a chat bubble with a heartbeat line, drawn as a line icon so it takes the colour of its text. Fits every business type. */
export function ClinicIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M4 5.5h16a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5v-3.5H4A1.5 1.5 0 0 1 2.5 16V7A1.5 1.5 0 0 1 4 5.5z" />
      <path d="M6 11.5h3l1.5-3 3 6 1.5-3h3" />
    </svg>
  );
}

/** Chat-and-pulse mark in a thin green ring. */
export function Logo({ size = 'md' }: { size?: 'md' | 'lg' }) {
  const box = size === 'lg' ? 'h-14 w-14' : 'h-9 w-9';
  return (
    <div className={`grid shrink-0 place-items-center rounded-full border border-brand-500/50 bg-black/40 text-brand-500 shadow-[0_0_20px_-6px_rgb(62_240_143_/_0.8)] backdrop-blur ${box}`}>
      <ClinicIcon className={size === 'lg' ? 'h-7 w-7' : 'h-[18px] w-[18px]'} />
    </div>
  );
}
