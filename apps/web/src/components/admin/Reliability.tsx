'use client';

import { useEffect, useState } from 'react';
import { api, dateLabel, timeIST } from '@/lib/api';
import { ErrorNote } from '@/components/Shell';
import { useT } from '@/lib/i18n';
import { LinesSkeleton } from '@/components/States';

interface Summary { count: number; errors: number; p50: number; p95: number; p99: number }
interface Report {
  latency: { hours: number; targetMs: number; since: string; overall: Summary; routes: (Summary & { route: string })[] };
  backup: { configured: boolean; lastAt: string | null; lastBytes: number | null; stored: number; overdue: boolean; error: string | null };
}

const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Daily backup and answer times (SECURITY role). */
export function Reliability() {
  const t = useT();
  const [hours, setHours] = useState(24);
  const [r, setR] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    api<Report>(`/admin/reliability?hours=${hours}`).then(setR).catch((e) => setError(e.message));
  }, [hours]);
  if (!r) return error ? <ErrorNote error={error} /> : <LinesSkeleton />;
  const { latency, backup } = r;
  const slow = latency.overall.p95 > latency.targetMs;
  return (
    <div className="space-y-8">
      <ErrorNote error={error} />
      <section>
        <h2 className="h1 mb-2">{t('Backups')}</h2>
        <div className={`card space-y-1 text-sm ${!backup.configured || backup.overdue ? 'bg-red-50' : ''}`}>
          {!backup.configured && <p className="font-medium text-red-800">{t('Automatic backups are off. If the database is lost, the records cannot be brought back.')}</p>}
          {!backup.configured && <p>{t('Add the backup storage settings on the server to turn them on.')}</p>}
          {backup.configured && backup.lastAt && <p><b>{t('Last backup')}</b>: {dateLabel(backup.lastAt)} {timeIST(backup.lastAt)}{backup.lastBytes ? ` · ${size(backup.lastBytes)}` : ''} · {t('{n} kept', { n: backup.stored })}</p>}
          {backup.configured && !backup.lastAt && !backup.error && <p>{t('No backup yet. The first one is made a few minutes after the server starts.')}</p>}
          {backup.overdue && backup.lastAt && <p className="font-medium text-red-800">{t('The last backup is more than two days old.')}</p>}
          {backup.error && <p className="text-red-800">{t('Last problem')}: {backup.error}</p>}
        </div>
      </section>
      <section>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="h1">{t('Speed')}</h2>
          <select className="input ml-auto w-auto" aria-label={t('Period')} value={hours} onChange={(e) => setHours(Number(e.target.value))}>
            <option value={1}>{t('Last hour')}</option>
            <option value={24}>{t('Last 24 hours')}</option>
          </select>
        </div>
        {latency.overall.count === 0 ? <p className="text-sm text-slate-500">{t('No requests in this period yet.')}</p> : (
          <>
            <p className="mb-1 text-sm">
              {t('95 of 100 requests were answered within {time}.', { time: seconds(latency.overall.p95) })}{' '}
              <span className={`badge ${slow ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'}`}>{slow ? t('Slower than the target') : t('On target')}</span>
            </p>
            <p className="mb-3 text-xs text-muted">{t('Target: {time}. Requests: {n}. Server errors: {errors}.', { time: seconds(latency.targetMs), n: latency.overall.count, errors: latency.overall.errors })} {t('Counting restarts when the server does, last on {when}.', { when: `${dateLabel(latency.since)} ${timeIST(latency.since)}` })}</p>
            <div className="card overflow-x-auto p-0">
              <table className="w-full min-w-[520px] text-sm">
                <thead><tr className="text-left">
                  <th className="px-3 py-2">{t('Slowest requests')}</th>
                  <th className="px-3 py-2 text-right">{t('Typical')}</th>
                  <th className="px-3 py-2 text-right">p95</th>
                  <th className="px-3 py-2 text-right">{t('Requests')}</th>
                  <th className="px-3 py-2 text-right">{t('Errors')}</th>
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {latency.routes.map((x) => (
                    <tr key={x.route}>
                      <td className="px-3 py-1.5 font-mono text-xs">{x.route}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{seconds(x.p50)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{seconds(x.p95)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{x.count}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{x.errors}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
