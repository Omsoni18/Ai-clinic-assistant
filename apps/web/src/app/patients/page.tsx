'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { ErrorNote, Shell } from '@/components/Shell';
import { PatientPicker, type PatientLite } from '@/components/PatientPicker';
import { useRouter } from 'next/navigation';
import { useT } from '@/lib/i18n';
import { EmptyState, RowsSkeleton } from '@/components/States';

export default function PatientsPage() {
  const router = useRouter();
  const t = useT();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<PatientLite[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => api(`/patients?q=${encodeURIComponent(q)}`).then((r) => { setRows(r); setError(null); }).catch((e) => setError(e.message)), 250);
    return () => clearTimeout(timer);
  }, [q]);

  return (
    <Shell>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="h1">{t('Patients')}</h1>
        <button className="btn-primary" onClick={() => setAdding(!adding)}>{adding ? t('Close') : t('+ New patient')}</button>
      </div>
      {adding && <div className="card mb-4"><PatientPicker value={null} onChange={(p) => p && router.push(`/patients/${p.id}`)} /></div>}
      <input type="search" aria-label={t('Search by name or mobile')} className="input mb-3 max-w-md" placeholder={t('Search by name or mobile')} value={q} onChange={(e) => setQ(e.target.value)} />
      <ErrorNote error={error} />
      <div className="card divide-y divide-slate-100 p-0">
        {rows === null && !error && <RowsSkeleton rows={6} />}
        {rows?.map((p) => (
          <Link key={p.id} href={`/patients/${p.id}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5 px-4 py-3 hover:bg-slate-50">
            <span className="font-medium">{p.name}</span>
            <span className="text-sm text-slate-500">+{p.mobile}{p.ageYears != null ? ` · ${p.ageYears}y` : ''}{p.gender ? ` · ${t(p.gender)}` : ''}</span>
          </Link>
        ))}
        {rows?.length === 0 && (
          <EmptyState icon="people" title={q ? t('No patients found.') : t('No patients yet')}
            action={!adding && <button className="btn-primary" onClick={() => setAdding(true)}>{t('+ New patient')}</button>}>
            {q ? t('Check the spelling or the mobile number, or add them as a new patient.') : t('Add your first patient to book visits and keep their records.')}
          </EmptyState>
        )}
      </div>
    </Shell>
  );
}
