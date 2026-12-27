import { Injectable } from '@nestjs/common';
import { CacheService } from '../cache/cache.service';
import type { Tx } from '../db/prisma.service';

export interface MatchedMedicine {
  name: string;
  generic: string | null;
  strength: string | null;
  form: string | null;
  dose: string | null;
  frequency: string | null;
  duration: string | null;
  timing: string | null;
  instructions: string | null;
  drugId: string | null;
}

/**
 * Drug list look-ups and pre-signing checks. These checks only raise warnings for the doctor;
 * they never change what the doctor prescribed.
 */
@Injectable()
export class DrugsService {
  constructor(private readonly cache: CacheService) {}

  /** Medicine auto-complete. The drug list is the same for every clinic and changes only on a data load. */
  search(tx: Tx, q: string) {
    const term = q.trim().toLowerCase();
    if (term.length < 2) return Promise.resolve([]);
    return this.cache.remember(`drugs:${term}`, 600, () =>
      tx.drug.findMany({
        where: { OR: [{ brand: { startsWith: term, mode: 'insensitive' } }, { generic: { contains: term, mode: 'insensitive' } }] },
        orderBy: { brand: 'asc' },
        take: 15,
      }),
    );
  }

  async match(tx: Tx, medicines: Omit<MatchedMedicine, 'generic' | 'drugId'>[]): Promise<MatchedMedicine[]> {
    const names = [...new Set(medicines.map((m) => m.name.trim()))];
    const drugs = names.length
      ? await tx.drug.findMany({ where: { OR: [{ brand: { in: names, mode: 'insensitive' } }, { generic: { in: names, mode: 'insensitive' } }] } })
      : [];
    const out: MatchedMedicine[] = [];
    for (const m of medicines) {
      const name = m.name.trim().toLowerCase();
      const candidates = drugs.filter((d) => d.brand.toLowerCase() === name || d.generic.toLowerCase() === name);
      const byStrength = m.strength
        ? candidates.find((c) => norm(c.strength) === norm(m.strength))
        : undefined;
      const hit = byStrength ?? (candidates.length === 1 ? candidates[0] : undefined);
      out.push({
        ...m,
        generic: hit?.generic ?? candidates[0]?.generic ?? null,
        strength: m.strength ?? hit?.strength ?? null,
        form: m.form ?? hit?.form ?? null,
        drugId: hit?.id ?? null,
      });
    }
    return out;
  }

  warnings(medicines: MatchedMedicine[], patient: { allergies: string[]; ageYears?: number | null }): string[] {
    const w: string[] = [];
    for (const m of medicines) {
      const label = m.name;
      if (!m.generic) w.push(`${label}: not found in the drug list. Check the spelling.`);
      if (!m.dose && !m.frequency) w.push(`${label}: dose or frequency is missing.`);
      if (!m.duration && m.frequency !== 'SOS') w.push(`${label}: duration is missing.`);
      const perDay = dosesPerDay(m.frequency);
      if (perDay !== null && perDay > 4) w.push(`${label}: ${perDay} doses a day. Please confirm.`);
      const days = durationDays(m.duration);
      if (days !== null && days > 90) w.push(`${label}: ${m.duration} is longer than 90 days. Please confirm.`);
      for (const a of patient.allergies) {
        const al = a.toLowerCase().trim();
        if (al.length >= 3 && [m.name, m.generic ?? ''].some((s) => s.toLowerCase().includes(al))) {
          w.push(`${label}: patient has a recorded allergy to "${a}".`);
        }
      }
    }
    return w;
  }
}

function norm(s: string | null | undefined): string {
  return (s ?? '').toLowerCase().replace(/\s+/g, '');
}

/** "1-0-1" → 2, "1-1-1-1" → 4, "SOS" → null */
export function dosesPerDay(freq: string | null): number | null {
  if (!freq || !/^\d+(\.\d+)?(-\d+(\.\d+)?){1,5}$/.test(freq.trim())) return null;
  return freq.split('-').filter((x) => Number(x) > 0).length;
}

/** "5 days" → 5, "2 weeks" → 14, "1 month" → 30 */
export function durationDays(d: string | null): number | null {
  const m = d?.toLowerCase().match(/(\d+)\s*(day|din|week|hafta|month|mahina|year)/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2];
  if (unit.startsWith('day') || unit === 'din') return n;
  if (unit.startsWith('week') || unit === 'hafta') return n * 7;
  if (unit.startsWith('month') || unit === 'mahina') return n * 30;
  return n * 365;
}
