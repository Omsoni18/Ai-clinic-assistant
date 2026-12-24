'use client';

import { useT } from '@/lib/i18n';
import { INDUSTRIES, SPECIALTIES } from '@/lib/specialties';

/** True for kinds that log in as a hospital or clinic; the rest are client businesses (same rule as orgPortal in the API). */
const healthcare = (s: { code: string; industry: string }) => s.industry === 'clinic' || s.code === 'lab';

/** Picker for the kind of business, grouped: clinics, health and fitness, finance, software, other. `only` limits it to one side. */
export function BusinessTypeSelect({ id, value, onChange, only }: { id?: string; only?: 'healthcare' | 'client'; value: string; onChange: (code: string) => void }) {
  const t = useT();
  const kinds = SPECIALTIES.filter((s) => !only || healthcare(s) === (only === 'healthcare'));
  return (
    <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      {INDUSTRIES.filter((g) => kinds.some((s) => s.industry === g.code)).map((g) => (
        <optgroup key={g.code} label={t(g.label)}>
          {kinds.filter((s) => s.industry === g.code).map((s) => <option key={s.code} value={s.code}>{t(s.label)}</option>)}
        </optgroup>
      ))}
    </select>
  );
}
