'use client';

import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

export default function VerifyPage() {
  const { token } = useParams<{ token: string }>();
  const [r, setR] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api(`/public/rx/${token}/verify`).then(setR).catch((e) => setError(e.message)); }, [token]);
  return (
    <div className="grid min-h-screen place-items-center px-4">
      <div className="card w-full max-w-md">
        {error && <p className="text-red-700">✕ {error}</p>}
        {!r && !error && <p className="text-sm text-slate-500">Checking…</p>}
        {r && (
          <div className="space-y-2 text-sm">
            <p className="text-lg font-semibold text-emerald-700">✓ Genuine prescription</p>
            <p>Signed by <b>{r.doctor.name}</b>, {r.doctor.qualification}</p>
            <p>Registration {r.doctor.registrationNumber} ({r.doctor.registrationCouncil})</p>
            <p>{r.clinic.name}{r.clinic.city ? `, ${r.clinic.city}` : ''}</p>
            <p>Patient initials {r.patientInitials} · {r.medicineCount} medicine(s)</p>
            <p className="text-slate-500">Signed {new Date(r.signedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</p>
          </div>
        )}
      </div>
    </div>
  );
}
