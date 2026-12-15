'use client';

/** The app's mark: a twisting helix that echoes the animated helix, drawn as a line icon so it takes the colour of its text. Fits every business type. */
export function ClinicIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M7 2.5c0 4.5 10 5 10 9.5s-10 5-10 9.5" />
      <path d="M17 2.5c0 4.5-10 5-10 9.5s10 5 10 9.5" />
      <path d="M8.5 5.5h7M8.5 18.5h7" />
    </svg>
  );
}

/** Helix mark on a black tile with a yellow offset block, like a printed stamp. */
export function Logo({ size = 'md' }: { size?: 'md' | 'lg' }) {
  const box = size === 'lg' ? 'h-14 w-14' : 'h-9 w-9';
  return (
    <div className={`grid shrink-0 place-items-center rounded-sm bg-ink text-void shadow-[3px_3px_0_0_#f6c343] ${box}`}>
      <ClinicIcon className={size === 'lg' ? 'h-7 w-7' : 'h-[18px] w-[18px]'} />
    </div>
  );
}
