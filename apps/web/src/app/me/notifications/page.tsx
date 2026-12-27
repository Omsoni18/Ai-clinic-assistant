'use client';

import { useEffect, useState } from 'react';
import { api, dateLabel, timeIST } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { NOTIFICATION_TEXT, type PortalNotification } from '@/lib/portal';
import { ErrorNote } from '@/components/Shell';
import { PageTitle, PortalShell } from '@/components/portal/PortalShell';
import { EmptyState, RowsSkeleton } from '@/components/States';

/** Bookings, cancellations, reminders and prescriptions from the last 60 days. */
export default function NotificationsPage() {
  return <PortalShell><Body /></PortalShell>;
}

function Body() {
  const t = useT();
  const [list, setList] = useState<PortalNotification[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<PortalNotification[]>('/portal/notifications').then(setList).catch((e) => setError(e.message)); }, []);
  return (
    <div className="space-y-6">
      <PageTitle title={t('Notifications')} note={t('The last 60 days, from the providers you linked.')} />
      <ErrorNote error={error} />
      {list === null ? !error && <div className="border-[0.8px] border-ink bg-void/95"><RowsSkeleton rows={4} /></div> : list.length === 0 ? <EmptyState icon="bell" framed title={t('Nothing new.')}>{t('Bookings, changes and reminders from your providers show here.')}</EmptyState> : (
        <ul className="divide-y divide-ink/15 border-[0.8px] border-ink bg-void/95">
          {list.map((n) => (
            <li key={n.id} className="flex flex-wrap items-baseline justify-between gap-2 p-3 text-sm">
              <span><span className="font-semibold">{t(NOTIFICATION_TEXT[n.kind] ?? n.kind)}</span> · {n.clinic} · {n.patientName}
                {n.startsAt && <span className="text-muted"> · {t('for')} {dateLabel(n.startsAt)} {timeIST(n.startsAt)}</span>}</span>
              <span className="text-xs text-muted">{dateLabel(n.at)} {timeIST(n.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
