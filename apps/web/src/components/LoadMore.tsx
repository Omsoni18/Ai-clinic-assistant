'use client';

import { useT } from '@/lib/i18n';

/** Under a long list: fetches the next page. Nothing is shown once everything is on screen. */
export function LoadMore({ list }: { list: { hasMore: boolean; loadingMore: boolean; more: () => void } }) {
  const t = useT();
  if (!list.hasMore) return null;
  return (
    <div className="p-3 text-center">
      <button type="button" className="btn-secondary btn-sm" disabled={list.loadingMore} onClick={list.more}>
        {list.loadingMore ? t('Loading…') : t('Load more')}
      </button>
    </div>
  );
}
