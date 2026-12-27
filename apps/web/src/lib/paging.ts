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
 * A list read one page at a time. Pass null for the path to wait. `refresh` re-reads the newest
 * page and keeps the older ones already on screen. Answers to an earlier path are dropped, so a
 * slow old search never replaces a newer one, and neither does a slow poll. `patch` changes rows on
 * screen after an accepted change, and ignores reads asked for before it.
 */
export function usePaged<T extends { id: string }>(path: string | null, onError: (message: string | null) => void) {
  const [list, setList] = useState<{ rows: T[] | null; next: string | null }>({ rows: null, next: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const shown = useRef(list);
  const current = useRef(path);
  const head = useRef(0); // how many of the rows came from the newest page
  const reads = useFreshReads();
  const report = useRef(onError);
  report.current = onError;

  const show = (rows: T[] | null, next: string | null) => setList((shown.current = { rows, next }));

  const refresh = useCallback(async (keepOlder = true) => {
    if (!path) return;
    const read = reads.ask();
    try {
      const p = await apiPage<T>(path);
      if (current.current !== path || !reads.counts(read)) return;
      reads.show(read);
      const fresh = new Set(p.rows.map((r) => r.id));
      const older = keepOlder && p.next ? (shown.current.rows ?? []).slice(head.current).filter((r) => !fresh.has(r.id)) : [];
      head.current = p.rows.length;
      show([...p.rows, ...older], older.length ? shown.current.next : p.next);
      if (!keepOlder) report.current(null);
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
    const { next } = shown.current;
    if (!path || !next) return;
    setLoadingMore(true);
    try {
      const p = await apiPage<T>(path, next);
      if (current.current !== path) return;
      const rows = shown.current.rows ?? [];
      const have = new Set(rows.map((r) => r.id));
      show([...rows, ...p.rows.filter((r) => !have.has(r.id))], p.next);
    } catch (e) {
      if (current.current === path) report.current((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }, [path]);

  return { rows: list.rows, more, hasMore: !!list.next, loadingMore, refresh, patch };
}
