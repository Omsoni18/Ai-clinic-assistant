'use client';

import { useEffect, useRef } from 'react';

const still = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The page background: a sparse grid of light grey dots that slowly breathes (dots swell and fade
 * in soft waves) and drifts a little away from the pointer. Plain 2D canvas, paused when the tab is
 * hidden, drawn once and left still for people who ask for reduced motion.
 */
export function DotField({ className = '', gap = 18 }: { className?: string; gap?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    const g = cv?.getContext('2d');
    if (!cv || !g) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let W = 0, H = 0, raf = 0, last = 0;
    const mouse = { x: -9999, y: -9999, sx: -9999, sy: -9999 };
    const size = () => {
      const r = cv.getBoundingClientRect();
      W = r.width; H = r.height;
      cv.width = Math.max(1, Math.round(W * dpr));
      cv.height = Math.max(1, Math.round(H * dpr));
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const draw = (t: number) => {
      g.clearRect(0, 0, W, H);
      g.fillStyle = '#0a0a0a';
      mouse.sx += (mouse.x - mouse.sx) * 0.08;
      mouse.sy += (mouse.y - mouse.sy) * 0.08;
      for (let y = gap / 2; y < H; y += gap) {
        for (let x = gap / 2; x < W; x += gap) {
          // two slow waves crossing the page make the "breathing"
          const w = Math.sin(x * 0.006 + t * 0.45) * Math.cos(y * 0.008 - t * 0.3) + Math.sin((x + y) * 0.003 - t * 0.25);
          let px = x, py = y;
          const dx = x - mouse.sx, dy = y - mouse.sy, d2 = dx * dx + dy * dy;
          if (d2 < 22000) { const k = (1 - d2 / 22000) * 10 / Math.sqrt(d2 + 1); px += dx * k; py += dy * k; }
          const r = 0.55 + Math.max(0, w) * 0.65;
          g.globalAlpha = 0.06 + Math.max(0, w) * 0.09;
          g.fillRect(px - r, py - r, r * 2, r * 2);
        }
      }
      g.globalAlpha = 1;
    };
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden || now - last < 33) return; // ~30 fps is plenty for a slow field
      last = now;
      draw(now / 1000);
    };
    const move = (e: PointerEvent) => { const r = cv.getBoundingClientRect(); mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top; };
    const leave = () => { mouse.x = mouse.y = -9999; };
    size();
    const ro = new ResizeObserver(() => { size(); if (still()) draw(0); });
    ro.observe(cv);
    if (still()) draw(0);
    else {
      window.addEventListener('pointermove', move, { passive: true });
      document.addEventListener('pointerleave', leave);
      raf = requestAnimationFrame(loop);
    }
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('pointermove', move);
      document.removeEventListener('pointerleave', leave);
    };
  }, [gap]);
  return <canvas ref={ref} aria-hidden className={`pointer-events-none ${className}`} />;
}

const VERT = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
// Soft grey folds, like light across draped paper. Value noise, warped, plus fine film grain.
const FRAG = `precision mediump float;
uniform vec2 r;uniform float t;uniform vec2 m;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<4;i++){v+=a*n(p);p*=2.02;a*=.5;}return v;}
void main(){vec2 uv=gl_FragCoord.xy/r;vec2 q=uv*vec2(r.x/r.y,1.)*.9;
q+=(m-.5)*.12;
float w=fbm(q*.8+vec2(t*.03,-t*.02)+.6*fbm(q*.7-t*.03));
float s=sin((q.x*1.1-q.y*1.7)*1.6+w*3.2+t*.1);
float band=smoothstep(-.6,.9,s);
float v=mix(.94,.36,band*.8)+(w-.5)*.12;
v+=(h(gl_FragCoord.xy+fract(t))-.5)*.045;
gl_FragColor=vec4(vec3(v*.99,v*.98,v*.96),1.);}`;

/**
 * A slowly moving grey gradient (WebGL shader) for the inside of a Spotlight frame. Falls back to
 * a still CSS gradient if WebGL is not there, and stays still for reduced motion.
 */
export function ShaderGradient({ className = '' }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    const gl = cv?.getContext('webgl', { antialias: false, preserveDrawingBuffer: false });
    if (!cv || !gl) return;
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const pr = gl.createProgram()!;
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return;
    gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const uR = gl.getUniformLocation(pr, 'r'), uT = gl.getUniformLocation(pr, 't'), uM = gl.getUniformLocation(pr, 'm');
    const mouse = { x: 0.5, y: 0.5, sx: 0.5, sy: 0.5 };
    let raf = 0, visible = true;
    const size = () => {
      const r = cv.getBoundingClientRect();
      const s = Math.min(window.devicePixelRatio || 1, 1.5) * 0.6; // soft image, so a lower resolution is fine
      cv.width = Math.max(1, Math.round(r.width * s));
      cv.height = Math.max(1, Math.round(r.height * s));
      gl.viewport(0, 0, cv.width, cv.height);
    };
    const draw = (t: number) => {
      mouse.sx += (mouse.x - mouse.sx) * 0.05; mouse.sy += (mouse.y - mouse.sy) * 0.05;
      gl.uniform2f(uR, cv.width, cv.height);
      gl.uniform1f(uT, t);
      gl.uniform2f(uM, mouse.sx, mouse.sy);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const t0 = performance.now() - Math.random() * 60000;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (!visible || document.hidden) return;
      draw((now - t0) / 1000);
    };
    const move = (e: PointerEvent) => { mouse.x = e.clientX / window.innerWidth; mouse.y = 1 - e.clientY / window.innerHeight; };
    size();
    const ro = new ResizeObserver(() => { size(); if (still()) draw(12); });
    ro.observe(cv);
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; });
    io.observe(cv);
    if (still()) draw(12);
    else {
      window.addEventListener('pointermove', move, { passive: true });
      raf = requestAnimationFrame(loop);
    }
    return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); window.removeEventListener('pointermove', move); };
  }, []);
  return (
    <div className={`relative overflow-hidden bg-[linear-gradient(160deg,#ecebe7_20%,#7d7b77_55%,#d9d7d2_80%)] ${className}`}>
      <canvas ref={ref} aria-hidden className="absolute inset-0 h-full w-full" />
    </div>
  );
}

/**
 * The "spotlight" frame: a black outlined box with a header strip (three small circles, a dotted
 * rule, a label in the middle and a number on the right), then the content in an inner frame.
 */
export function Spotlight({ label, no, children, className = '', inner = '' }: {
  label: React.ReactNode; no?: React.ReactNode; children: React.ReactNode; className?: string; inner?: string;
}) {
  return (
    <section className={`border-[0.8px] border-ink bg-void/70 p-1.5 backdrop-blur-[2px] ${className}`}>
      <div className="flex items-center gap-3 px-1.5 pt-1 pb-2 text-[10px] font-medium uppercase tracking-[0.2em] text-ink/80">
        <span aria-hidden className="flex gap-1">{[0, 1, 2].map((i) => <span key={i} className="h-[7px] w-[7px] rounded-full border border-ink/80" />)}</span>
        <span aria-hidden className="h-px flex-1 border-t border-dashed border-ink/40" />
        <span className="whitespace-nowrap">{label}</span>
        <span aria-hidden className="h-px flex-1 border-t border-dashed border-ink/40" />
        {no != null && <span className="whitespace-nowrap font-mono tracking-[0.1em]">[{no}]</span>}
      </div>
      <div className={`relative border-[0.8px] border-ink ${inner}`}>{children}</div>
    </section>
  );
}
