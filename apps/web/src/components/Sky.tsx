/**
 * The coloured band at the top of every screen: a teal-to-violet glow that drifts slowly,
 * with layered waves along its bottom edge that fade into the page.
 */
export function Sky({ className = '', children }: { className?: string; children?: React.ReactNode }) {
  return (
    <div className={`sky relative isolate overflow-hidden ${className}`}>
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
        <div className="sky-glow -left-20 -top-36 h-96 w-96 bg-teal-300" />
        <div className="sky-glow -right-24 -top-40 h-[26rem] w-[26rem] bg-fuchsia-300 [animation-delay:-5s]" />
        <div className="sky-glow left-[40%] top-4 h-72 w-72 bg-indigo-300 [animation-delay:-9s]" />
      </div>
      {children}
      <svg aria-hidden viewBox="0 0 1200 110" preserveAspectRatio="none"
        className="pointer-events-none absolute -bottom-px -left-10 -z-10 h-16 w-[calc(100%+5rem)] sm:h-24">
        <path className="sky-wave" d="M0 50 C200 15 400 95 600 55 S1000 15 1200 55 V110 H0Z" fill="rgb(255 255 255 / 0.16)" />
        <path className="sky-wave-slow" d="M0 72 C250 42 450 102 700 70 S1050 42 1200 78 V110 H0Z" fill="rgb(255 255 255 / 0.26)" />
        <path d="M0 92 C300 72 500 110 800 90 S1100 80 1200 92 V110 H0Z" fill="#f7f6fc" />
      </svg>
    </div>
  );
}

/** The clinic's tooth mark, drawn as a line icon so it takes the colour of its text. */
export function ToothIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M7 3c-2.5 0-4 2-4 4.5 0 3 1.5 4.5 2 7 .5 3 1 6.5 2.5 6.5S9 17 10 15.5c.5-.8 1.5-.8 2 0 1 1.5 1.5 5.5 3 5.5s2-3.5 2.5-6.5c.5-2.5 2-4 2-7C21 5 19.5 3 17 3c-2 0-3 1-5 1S9 3 7 3z" />
    </svg>
  );
}

export function Logo({ size = 'md' }: { size?: 'md' | 'lg' }) {
  const box = size === 'lg' ? 'h-16 w-16 rounded-2xl' : 'h-10 w-10 rounded-xl';
  return (
    <div className={`grid shrink-0 place-items-center bg-white text-brand-600 shadow-[0_6px_16px_-6px_rgb(0_0_0_/_0.3)] ${box}`}>
      <ToothIcon className={size === 'lg' ? 'h-8 w-8' : 'h-5 w-5'} />
    </div>
  );
}
