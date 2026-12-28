import type { ReminderKind } from '../../generated/prisma/enums';

export interface ReminderSettings {
  appointment24h: boolean;
  appointment2h: boolean;
  followUp: boolean;
  followUpMissed: boolean;
}

export const DEFAULT_SETTINGS: ReminderSettings = { appointment24h: true, appointment2h: true, followUp: true, followUpMissed: true };

export function settingsOf(raw: unknown): ReminderSettings {
  return { ...DEFAULT_SETTINGS, ...((raw && typeof raw === 'object' ? raw : {}) as Partial<ReminderSettings>) };
}

/** Whether the clinic still wants this kind of reminder sent. */
export function wantsKind(raw: unknown, kind: ReminderKind): boolean {
  const s = settingsOf(raw);
  return { APPOINTMENT_24H: s.appointment24h, APPOINTMENT_2H: s.appointment2h, FOLLOW_UP: s.followUp, FOLLOW_UP_MISSED: s.followUpMissed }[kind];
}
