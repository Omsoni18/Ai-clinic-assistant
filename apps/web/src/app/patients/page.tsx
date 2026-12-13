'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Shell } from '@/components/Shell';
import { PatientPicker, type PatientLite } from '@/components/PatientPicker';
import { useRouter } from 'next/navigation';
import { useT } from '@/lib/i18n';

export default function PatientsPage() {
  const router = useRouter();
  const t = useT();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<PatientLite[]>([]);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => api(`/patients?q=${encodeURIComponent(q)}`).then(setRows).catch(() => undefined), 250);
    return () => clearTimeout(timer);
  }, [q]);

  return (
    <Shell>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="h1">{t('Patients')}</h1>
        <button className="btn-primary" onClick={() => setAdding(!adding)}>{adding ? t('Close') : t('+ New patient')}</button>
      </div>
      {adding && <div className="card mb-4"><PatientPicker value={null} onChange={(p) => p && router.push(`/patients/${p.id}`)} /></div>}
      <input className="input mb-3 max-w-md" placeholder={t('Search by name or mobile')} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="card divide-y divide-slate-100 p-0">
        {rows.map((p) => (
          <Link key={p.id} href={`/patients/${p.id}`} className="flex items-center justify-between px-4 py-3 hover:bg-slate-50">
            <span className="font-medium">{p.name}</span>
            <span className="text-sm text-slate-500">+{p.mobile}{p.ageYears != null ? ` · ${p.ageYears}y` : ''}{p.gender ? ` · ${t(p.gender)}` : ''}</span>
          </Link>
        ))}
        {rows.length === 0 && <p className="p-6 text-center text-sm text-slate-500">{t('No patients found.')}</p>}
      </div>
    </Shell>
  );
}
