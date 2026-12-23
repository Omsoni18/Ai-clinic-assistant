'use client';

import { useEffect } from 'react';

/** Names the browser tab after the page, e.g. "Today · Sanjivani Clinic". */
export function usePageTitle(page: string | null | undefined, owner = 'AI Clinic Assistant') {
  useEffect(() => { if (page) document.title = `${page} · ${owner}`; }, [page, owner]);
}
