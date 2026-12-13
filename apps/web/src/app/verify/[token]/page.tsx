'use client';

import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, uiLocale } from '@/lib/api';
import { LangSwitch, useT } from '@/lib/i18n';

export default function VerifyPage() {
  const { token } = useParams<{ token: string }>();
  const t = useT();
  const [r, setR] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api(`/public/rx/${token}/verify`).then(setR).catch((e) => setError(e.message)); }, [token]);
  return (
    <div className="grid min-h-screen place-items-center px-4">
      <div className="card w-full max-w-md">
        <LangSwitch className="mb-3 w-fit" />
        {error && <p className="text-red-700">✕ {error}</p>}
        {!r && !error && <p className="text-sm text-slate-500">{t('Checking…')}</p>}
        {r && (
          <div className="space-y-2 text-sm">
            <p className="text-lg font-semibold text-emerald-700">✓ {t('Genuine prescription')}</p>
            <p>{t('Signed by')} <b>{r.doctor.name}</b>, {r.doctor.qualification}</p>
            <p>{t('Registration')} {r.doctor.registrationNumber} ({r.doctor.registrationCouncil})</p>
            <p>{r.clinic.name}{r.clinic.city ? `, ${r.clinic.city}` : ''}</p>
            <p>{t('Patient initials {initials} · {n} medicine(s)', { initials: r.patientInitials, n: r.medicineCount })}</p>
            <p className="text-slate-500">{t('Signed')} {new Date(r.signedAt).toLocaleString(uiLocale(), { timeZone: 'Asia/Kolkata' })}</p>
          </div>
        )}
      </div>
    </div>
  );
}
