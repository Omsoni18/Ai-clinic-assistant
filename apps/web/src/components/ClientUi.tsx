'use client';

import Link from 'next/link';
import { useT } from '@/lib/i18n';
import { LockIcon } from './StepUp';

/** Header for the three areas of the clinic workspace: a back link, the area number and a big title. */
export function AreaHeader({ no, title, note }: { no: string; title: string; note: string }) {
  const t = useT();
  return (
    <div className="mb-6 space-y-3">
      <Link href="/client" className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] hover:underline">
        <span aria-hidden>←</span> {t('Workspace')}
      </Link>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
        <span className="font-mono text-sm text-muted">[{no}]</span>
        <h1 className="font-heavy text-5xl leading-[0.9] tracking-tight sm:text-6xl">{title}</h1>
      </div>
      <p className="flex max-w-2xl items-start gap-2 text-sm text-slate-600"><LockIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />{note}</p>
    </div>
  );
}

/** One number with a small caption, in a thin frame. */
export function Stat({ label, value, tone = '' }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <div className={`border-[0.8px] border-ink/60 bg-void/80 p-3 ${tone}`}>
      <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">{label}</div>
      <div className="mt-1 font-heavy text-2xl tabular-nums leading-none">{value}</div>
    </div>
  );
}

/** A small "on/off" marker used for integrations and checks. */
export function Dot({ on, label }: { on: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs">
      <span aria-hidden className={`h-2 w-2 ${on ? 'bg-lime' : 'border border-ink/50'}`} />
      {label}
    </span>
  );
}

export function Loading() {
  const t = useT();
  return <p className="text-sm text-slate-500" aria-live="polite">{t('Loading…')}</p>;
}
