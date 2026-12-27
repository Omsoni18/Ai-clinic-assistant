'use client';

import { useT } from '@/lib/i18n';

/*
 * What a page shows while it waits and when there is nothing to show. Skeletons take up about the
 * space the real content will, so the page does not jump when it arrives. The public website has
 * its own pair (Skeleton and Empty in public/Cards).
 */

/** One grey bar of a skeleton. Give it a height and width with classes. */
export function Bone({ className = '' }: { className?: string }) {
  return <span aria-hidden className={`skeleton block ${className}`} />;
}

/** Wraps a skeleton so a screen reader hears "Loading…" once instead of the empty shapes. */
export function Waiting({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  const t = useT();
  return (
    <div role="status" className={className}>
      <span className="sr-only">{t('Loading…')}</span>
      {children}
    </div>
  );
}

const WIDTHS = ['w-40', 'w-32', 'w-48', 'w-36', 'w-44'];

/** Rows of a list: a name, a smaller line under it and a tag on the right. */
export function RowsSkeleton({ rows = 5, className = '' }: { rows?: number; className?: string }) {
  return (
    <Waiting className={`divide-y divide-slate-100 ${className}`}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0 flex-1 space-y-2">
            <Bone className={`h-4 max-w-full ${WIDTHS[i % WIDTHS.length]}`} />
            <Bone className="h-3 w-24 max-w-full" />
          </div>
          <Bone className="h-5 w-16 shrink-0 !rounded-full" />
        </div>
      ))}
    </Waiting>
  );
}

/** A few lines of text inside a panel that already has its title. */
export function LinesSkeleton({ lines = 3, className = '' }: { lines?: number; className?: string }) {
  return (
    <Waiting className={`space-y-2.5 py-0.5 ${className}`}>
      {Array.from({ length: lines }, (_, i) => <Bone key={i} className={`h-4 max-w-full ${i === lines - 1 ? 'w-1/2' : 'w-full'}`} />)}
    </Waiting>
  );
}

/** Framed boxes in a grid. `grid` sets the columns, `box` the height of each. */
export function CardsSkeleton({ n = 2, grid = 'gap-4 lg:grid-cols-2', box = 'h-48' }: { n?: number; grid?: string; box?: string }) {
  return (
    <Waiting className={`grid ${grid}`}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className={`card space-y-3 overflow-hidden ${box}`}>
          <Bone className="h-3 w-24" />
          <Bone className="h-6 w-2/3" />
          <Bone className="h-4 w-full" />
          <Bone className="h-4 w-4/5" />
        </div>
      ))}
    </Waiting>
  );
}

/** Four number tiles, then two panels: the shape of the workspace and Security pages. */
export function OverviewSkeleton() {
  return (
    <Waiting className="space-y-4">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="space-y-2 border-[0.8px] border-ink/60 bg-void/80 p-3"><Bone className="h-3 w-20" /><Bone className="h-6 w-12" /></div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="card h-56 space-y-3"><Bone className="h-3 w-24" /><Bone className="h-4 w-full" /><Bone className="h-4 w-4/5" /><Bone className="h-4 w-2/3" /></div>
        ))}
      </div>
    </Waiting>
  );
}

/** Drawn while the server confirms who is signed in: the masthead and menu bar every private page has. */
export function FrameSkeleton() {
  return (
    <Waiting className="min-h-screen">
      <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 pt-5 sm:px-6">
        <Bone className="h-10 w-10" />
        <div className="space-y-2"><Bone className="h-4 w-40" /><Bone className="h-2.5 w-24" /></div>
        <Bone className="ml-auto h-8 w-24 !rounded-full" />
      </div>
      <div aria-hidden className="mt-10 h-[45px] bg-ink" />
      <div className="mx-auto max-w-7xl space-y-6 px-4 pt-10 sm:px-6">
        <Bone className="h-10 w-56 max-w-full" />
        <Bone className="h-40 w-full" />
      </div>
    </Waiting>
  );
}

const ICONS = {
  calendar: <><path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4" /><path d="M12 13v4M10 15h4" /></>,
  people: <><circle cx="9" cy="8" r="3.5" /><path d="M3 20c0-3.5 2.5-6 6-6s6 2.5 6 6M18 9v6M15 12h6" /></>,
  chat: <path d="M4 5h16v11H11l-4 4v-4H4zM8 9h8M8 12h5" />,
  bell: <path d="M6 17V11a6 6 0 0 1 12 0v6l2 1H4zM10 21h4" />,
  receipt: <path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6" />,
  file: <path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h4" />,
};

/** Nothing here yet: says so, says what will show here, and offers the next step when there is one. */
export function EmptyState({ icon, title, children, action, framed = false }: {
  icon: keyof typeof ICONS; title: string; children?: React.ReactNode; action?: React.ReactNode; framed?: boolean;
}) {
  return (
    <div className={`flex flex-col items-center px-6 py-10 text-center ${framed ? 'border-[0.8px] border-dashed border-ink/60 bg-void/80' : ''}`}>
      <span aria-hidden className="grid h-12 w-12 place-items-center border-[0.8px] border-ink bg-pop shadow-[3px_3px_0_0_#0a0a0a]">
        <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">{ICONS[icon]}</svg>
      </span>
      <p className="mt-5 text-base font-semibold text-ink">{title}</p>
      {children && <p className="mt-1 max-w-sm text-sm text-slate-600">{children}</p>}
      {action && <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}
