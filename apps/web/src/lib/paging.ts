import { useCallback, useEffect, useRef, useState } from 'react';
import { apiPage } from './api';
import { useFreshReads } from './fresh';

/** The value, once it has stopped changing for a moment: what to search for while someone is typing. */
export function useDebounced<T>(value: T, ms = 250): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * A list read one page at a time. Pass null for the path to wait. `refresh` reads again every page
 * on screen, so changed, new and removed rows all show; `refresh(false)` starts over from the
 * first page. Answers to an earlier path are dropped, so a slow old search never replaces a newer
 * one, and neither does a slow poll. `patch` changes rows on screen after an accepted change, and
 * ignores reads asked for before it.
 */
export function usePaged<T extends { id: string }>(path: string | null, onError: (message: string | null) => void) {
  const [list, setList] = useState<{ rows: T[] | null; next: string | null }>({ rows: null, next: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const shown = useRef(list);
  const current = useRef(path);
  const pages = useRef(1); // on screen now
  const starts = useRef(0); // how often the list started over
  const reads = useFreshReads();
  const report = useRef(onError);
  report.current = onError;

  const show = (rows: T[] | null, next: string | null) => setList((shown.current = { rows, next }));

  const refresh = useCallback(async (keepPages = true) => {
    if (!path) return;
    if (!keepPages) {
      starts.current++;
      pages.current = 1;
      setLoadingMore(false);
    }
    const read = reads.ask();
    const want = pages.current;
    try {
      const rows = new Map<string, T>();
      let next: string | null = null;
      let got = 0;
      do {
        const p: { rows: T[]; next: string | null } = await apiPage<T>(path, next ?? undefined);
        if (current.current !== path || !reads.counts(read)) return;
        for (const r of p.rows) if (!rows.has(r.id)) rows.set(r.id, r);
        next = p.next;
        got++;
      } while (next && got < want);
      reads.show(read);
      pages.current = got;
      show([...rows.values()], next);
      if (!keepPages) report.current(null);
    } catch (e) {
      if (current.current === path) report.current((e as Error).message);
    }
  }, [path, reads]);

  const patch = useCallback((change: (row: T) => T) => {
    reads.drop();
    show(shown.current.rows && shown.current.rows.map(change), shown.current.next);
  }, [reads]);

  useEffect(() => {
    current.current = path;
    show(shown.current.rows, null); // the old rows stay until the new ones arrive, but not their next page
    refresh(false);
  }, [path, refresh]);

  const more = useCallback(async () => {
    if (!path) return;
    const start = starts.current;
    setLoadingMore(true);
    try {
      for (let tries = 0; tries < 3; tries++) {
        const { next } = shown.current;
        if (!next) return;
        const p = await apiPage<T>(path, next);
        if (current.current !== path || starts.current !== start) return;
        if (shown.current.next !== next) continue; // a refresh moved the end of the list meanwhile
        reads.drop(); // a refresh still on its way would leave this page out
        pages.current++;
        const rows = shown.current.rows ?? [];
        const have = new Set(rows.map((r) => r.id));
        show([...rows, ...p.rows.filter((r) => !have.has(r.id))], p.next);
        return;
      }
    } catch (e) {
      if (current.current === path && starts.current === start) report.current((e as Error).message);
    } finally {
      if (starts.current === start) setLoadingMore(false);
    }
  }, [path, reads]);

  return { rows: list.rows, more, hasMore: !!list.next, loadingMore, refresh, patch };
}
