'use client';

import { dateLabel } from '@/lib/api';
import { useT } from '@/lib/i18n';

export function VisitCard({ v, onPdf }: { v: any; onPdf?: (rxId: string) => void }) {
  const t = useT();
  const rx = v.prescription;
  const vit = v.vitals ?? {};
  return (
    <div className="rounded-lg border border-slate-200 p-3 text-sm">
      <div className="mb-1 flex justify-between text-xs text-slate-500">
        <span>{dateLabel(v.createdAt)} · {v.doctor?.name}</span>
        {rx?.status === 'SIGNED' && onPdf && <button className="text-brand-700 hover:underline" onClick={() => onPdf(rx.id)}>PDF</button>}
      </div>
      {Object.keys(vit).length > 0 && (
        <p className="text-xs text-slate-600">
          {[vit.bpSystolic && `BP ${vit.bpSystolic}/${vit.bpDiastolic}`, vit.pulse && `${t('Pulse')} ${vit.pulse}`, vit.weightKg && `${vit.weightKg} kg`, vit.sugarMgDl && `${t('Sugar')} ${vit.sugarMgDl}`, vit.tempC && `${vit.tempC}°C`, vit.spo2 && `SpO₂ ${vit.spo2}%`].filter(Boolean).join(' · ')}
        </p>
      )}
      {(v.diagnosis ?? rx?.diagnosis) && <p><span className="text-slate-500">{t('Diagnosis')}:</span> {v.diagnosis ?? rx?.diagnosis}</p>}
      {(v.complaints ?? rx?.complaints) && <p><span className="text-slate-500">{t('Complaints')}:</span> {v.complaints ?? rx?.complaints}</p>}
      {rx?.medicines?.length > 0 && (
        <ul className="mt-1 list-inside list-disc text-slate-700">
          {rx.medicines.map((m: any, i: number) => <li key={i}>{m.name} {m.strength ?? ''} — {[m.dose, m.frequency, m.duration].filter(Boolean).join(', ')}</li>)}
        </ul>
      )}
      {rx?.advice && <p className="mt-1"><span className="text-slate-500">{t('Advice')}:</span> {rx.advice}</p>}
    </div>
  );
}
