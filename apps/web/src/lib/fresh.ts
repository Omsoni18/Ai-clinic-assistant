import { useMemo, useRef } from 'react';

/**
 * Decides which answers a screen that reads the same thing again and again may show. An answer is
 * used unless a later read has already been shown, or something changed after it was asked for.
 * Reads that are slower than the polling still get through, one after the other.
 */
export function useFreshReads() {
  const n = useRef({ asked: 0, shown: 0 });
  return useMemo(() => ({
    /** Call when asking; keep the number for the answer. */
    ask: () => ++n.current.asked,
    /** Whether this read still counts. */
    counts: (read: number) => read > n.current.shown,
    /** Call when showing an answer: earlier ones are then ignored. */
    show: (read: number) => { n.current.shown = read; },
    /** Ignore every answer still on its way: it does not know about a change just made. */
    drop: () => { n.current.shown = n.current.asked; },
  }), []);
}
