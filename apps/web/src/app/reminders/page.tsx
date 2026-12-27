'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { dateLabel, timeIST } from '@/lib/api';
import { usePaged } from '@/lib/paging';
import { LoadMore } from '@/components/LoadMore';
import { ErrorNote, Shell } from '@/components/Shell';
import { tk, useT } from '@/lib/i18n';
import { EmptyState, RowsSkeleton } from '@/components/States';

interface Row {
  id: string;
  kind: 'APPOINTMENT_24H' | 'APPOINTMENT_2H' | 'FOLLOW_UP' | 'FOLLOW_UP_MISSED';
  status: 'PENDING' | 'SENT' | 'FAILED';
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  patient: { id: string; name: string; mobile: string };
  appointment: { startsAt: string; status: string; confirmedAt: string | null; doctor: { name: string } } | null;
  prescription: { followUpDate: string | null; doctor: { name: string } } | null;
}

const KIND: Record<Row['kind'], string> = {
  APPOINTMENT_24H: tk('Day before'),
  APPOINTMENT_2H: tk('2 hours before'),
  FOLLOW_UP: tk('Follow-up due'),
  FOLLOW_UP_MISSED: tk('Missed follow-up'),
};

const STATUS: Record<Row['status'], string> = {
  PENDING: 'bg-slate-100 text-slate-600',
  SENT: 'bg-emerald-50 text-emerald-700',
  FAILED: 'bg-red-50 text-red-700',
};

export default function RemindersPage() {
  const t = useT();
  const [filter, setFilter] = useState<'' | 'FAILED'>('');
  const [error, setError] = useState<string | null>(null);
  const list = usePaged<Row>(`/reminders${filter ? `?status=${filter}` : ''}`, setError);
  const { rows, refresh } = list;
  useEffect(() => { const t = setInterval(refresh, 60000); return () => clearInterval(t); }, [refresh]);

  return (
    <Shell>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h1">{t('Reminders')}</h1>
          <p className="text-sm text-slate-500">{t('Sent automatically on WhatsApp. Patients can confirm, change the time or cancel with one tap.')}</p>
        </div>
        <div className="flex gap-1">
          <button className={filter === '' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => setFilter('')}>{t('All')}</button>
          <button className={filter === 'FAILED' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => setFilter('FAILED')}>{t('Failed')}</button>
        </div>
      </div>
      <ErrorNote error={error} />
      <div className="card mt-3 p-0">
        {rows === null ? !error && <RowsSkeleton />
          : rows.length === 0 ? filter
            ? <EmptyState icon="bell" title={t('No failed reminders.')} />
            : <EmptyState icon="bell" title={t('No reminders sent yet')}>{t('They go out a day and 2 hours before booked appointments, and around follow-up dates.')}</EmptyState>
          : (
            <ul className="divide-y divide-slate-100">
              {rows.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                  <div className="min-w-0">
                    <Link href={`/patients/${r.patient.id}`} className="font-medium hover:underline">{r.patient.name}</Link>
                    <span className="ml-2 text-xs text-slate-500">+{r.patient.mobile}</span>
                    <div className="text-xs text-slate-500">
                      {t(KIND[r.kind])} ·{' '}
                      {r.appointment
                        ? `${r.appointment.doctor.name}, ${dateLabel(r.appointment.startsAt)} ${timeIST(r.appointment.startsAt)}`
                        : r.prescription ? `${r.prescription.doctor.name}, ${t('follow-up')} ${r.prescription.followUpDate ? dateLabel(r.prescription.followUpDate.slice(0, 10)) : ''}` : ''}
                    </div>
                    {r.error && <div className="text-xs text-red-600">{r.error}</div>}
                  </div>
                  <div className="flex items-center gap-2">
                    {r.appointment?.confirmedAt && r.appointment.status === 'BOOKED' && <span className="badge bg-emerald-50 text-emerald-700">✓ {t('Confirmed')}</span>}
                    {r.appointment?.status === 'CANCELLED' && <span className="badge bg-slate-100 text-slate-600">{t('Cancelled')}</span>}
                    <span className={`badge ${STATUS[r.status]}`}>{r.status === 'SENT' ? t('Sent {time}', { time: timeIST(r.sentAt!) }) : r.status === 'FAILED' ? t('failed') : t('pending')}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        <LoadMore list={list} />
      </div>
    </Shell>
  );
}
