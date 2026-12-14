'use client';

import { useT } from '@/lib/i18n';
import { INDUSTRIES, SPECIALTIES } from '@/lib/specialties';

/** Picker for the kind of business, grouped: clinics, health and fitness, finance, software, other. */
export function BusinessTypeSelect({ id, value, onChange }: { id?: string; value: string; onChange: (code: string) => void }) {
  const t = useT();
  return (
    <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      {INDUSTRIES.map((g) => (
        <optgroup key={g.code} label={t(g.label)}>
          {SPECIALTIES.filter((s) => s.industry === g.code).map((s) => <option key={s.code} value={s.code}>{t(s.label)}</option>)}
        </optgroup>
      ))}
    </select>
  );
}
