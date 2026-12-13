/**
 * Clinic-local time helpers. India has one time zone (IST, UTC+05:30) and no daylight
 * saving, so a fixed offset is exact.
 */
export const IST_OFFSET = '+05:30';
const IST_MS = 330 * 60 * 1000;

/** "2026-12-14" + "09:30" → the UTC instant of 09:30 IST that day */
export function istDateTime(date: string, time: string): Date {
  return new Date(`${date}T${time}:00${IST_OFFSET}`);
}

/** Calendar date (YYYY-MM-DD) in IST for an instant */
export function istDate(d: Date = new Date()): string {
  return new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
}

/** HH:MM in IST for an instant */
export function istTime(d: Date): string {
  return new Date(d.getTime() + IST_MS).toISOString().slice(11, 16);
}

/** Day of week (0 = Sunday) of a YYYY-MM-DD date */
export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** A @db.Date column value for a YYYY-MM-DD string */
export function dbDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

export function fromDbDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function minutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

export function hhmm(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
