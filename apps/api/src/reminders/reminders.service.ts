import { randomUUID } from 'crypto';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../db/prisma.service';
import { addDays, dbDate, istDate, istDateTime, istTime } from '../common/time';
import { JobsService } from '../jobs/jobs.service';
import { MessagingService } from '../whatsapp/messaging.service';
import type { Choice, Outgoing } from '../whatsapp/whatsapp.sender';
import { AppointmentSource, AppointmentStatus, PrescriptionStatus, ReminderKind } from '../../generated/prisma/enums';
import {
  appointmentButtons, dayLabel, followUpButtons, lang, templateMessage, type TemplateName, timeLabel,
} from './reminder-texts';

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

const HOUR = 3600_000;
const MINUTE = 60_000;
/** Follow-up reminders go out during the day only (IST). */
const DAY_START = '10:00';
const DAY_END = '20:00';

interface Due {
  kind: ReminderKind;
  clinicId: string;
  patient: { id: string; name: string; mobile: string; language: string };
  appointmentId?: string;
  prescriptionId?: string;
  build: () => Outgoing;
}

/**
 * Sends automatic WhatsApp reminders. Every minute it looks for:
 * - appointments about 24 hours away (only if booked more than a day ahead),
 * - appointments about 2 hours away (only if booked more than 3 hours ahead),
 * - follow-up dates two days away with nothing booked yet,
 * - follow-up dates missed in the last week with nothing booked since.
 * The row in `reminders` and the message to send are saved together, and the job queue sends it.
 * The row's unique keys make sure a reminder is queued once, even with several API servers running.
 */
@Injectable()
export class RemindersService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(RemindersService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly db: PrismaService, private readonly messaging: MessagingService, private readonly jobs: JobsService) {}

  onModuleInit() {
    if (process.env.REMINDERS_ENABLED === 'false') return;
    this.timer = setInterval(() => void this.tick(), MINUTE);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.runOnce();
    } catch (e) {
      this.log.error(`Reminder run failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** One pass. Returns how many reminders were handed to the sending queue and how many could not be. */
  async runOnce(now = new Date()) {
    const due = [...(await this.dueAppointments(now)), ...(await this.dueFollowUps(now))];
    let sent = 0;
    let failed = 0;
    for (const d of due) {
      const r = await this.deliver(d);
      if (r === 'sent') sent++;
      if (r === 'failed') failed++;
    }
    if (sent) this.jobs.kick();
    return { sent, failed };
  }

  private async deliver(d: Due): Promise<'sent' | 'failed' | 'skipped'> {
    try {
      return await this.db.tenant(d.clinicId, async (tx) => {
        const id = randomUUID();
        const { count } = await tx.reminder.createMany({
          data: [{ id, clinicId: d.clinicId, patientId: d.patient.id, kind: d.kind, appointmentId: d.appointmentId, prescriptionId: d.prescriptionId }],
          skipDuplicates: true,
        });
        if (count === 0) return 'skipped'; // already queued, by this server or another
        const queued = await this.messaging.queue(tx, d.clinicId, d.patient.mobile, d.build(), { patientId: d.patient.id, reminderId: id });
        if (!queued) throw new Error("the clinic's account is paused");
        return 'sent';
      });
    } catch (e) {
      // Nothing was saved, so the next pass tries again.
      this.log.error(`Reminder ${d.kind} not queued: ${(e as Error).message}`);
      return 'failed';
    }
  }

  private async dueAppointments(now: Date): Promise<Due[]> {
    const rows = await this.db.system((tx) =>
      tx.appointment.findMany({
        where: {
          status: AppointmentStatus.BOOKED,
          source: { not: AppointmentSource.WALK_IN },
          startsAt: { gt: new Date(now.getTime() + 30 * MINUTE), lte: new Date(now.getTime() + 24 * HOUR) },
          patient: { remindersOptOut: false },
          clinic: { suspendedAt: null },
        },
        include: {
          patient: true,
          doctor: { select: { name: true } },
          clinic: { select: { name: true, reminderSettings: true } },
          reminders: { select: { kind: true } },
        },
      }),
    );
    const due: Due[] = [];
    for (const a of rows) {
      const settings = settingsOf(a.clinic.reminderSettings);
      const lead = a.startsAt.getTime() - now.getTime();
      const bookedAhead = a.startsAt.getTime() - a.createdAt.getTime();
      const done = new Set(a.reminders.map((r) => r.kind));
      let kind: ReminderKind | null = null;
      if (lead <= 2 * HOUR) {
        if (settings.appointment2h && bookedAhead > 3 * HOUR && !done.has(ReminderKind.APPOINTMENT_2H)) kind = ReminderKind.APPOINTMENT_2H;
      } else if (lead > 3 * HOUR) {
        if (settings.appointment24h && bookedAhead > 25 * HOUR && !done.has(ReminderKind.APPOINTMENT_24H)) kind = ReminderKind.APPOINTMENT_24H;
      }
      if (!kind) continue;
      const l = lang(a.patient.language);
      const params = [firstName(a.patient.name), a.doctor.name, a.clinic.name, dayLabel(a.startsAt, l), timeLabel(a.startsAt, l)];
      due.push({
        kind,
        clinicId: a.clinicId,
        patient: a.patient,
        appointmentId: a.id,
        build: () => template('appointment_reminder', l, params, appointmentButtons(a.id, l)),
      });
    }
    return due;
  }

  private async dueFollowUps(now: Date): Promise<Due[]> {
    const clock = istTime(now);
    if (clock < DAY_START || clock >= DAY_END) return [];
    const today = istDate(now);
    const rows = await this.db.system((tx) =>
      tx.prescription.findMany({
        where: {
          status: PrescriptionStatus.SIGNED,
          followUpDate: { gte: dbDate(addDays(today, -7)), lte: dbDate(addDays(today, 2)) },
          patient: { remindersOptOut: false },
          clinic: { suspendedAt: null },
        },
        include: {
          patient: { include: { appointments: { where: { status: { not: AppointmentStatus.CANCELLED } }, select: { date: true, createdAt: true } } } },
          doctor: { select: { name: true } },
          clinic: { select: { name: true, reminderSettings: true } },
          reminders: { select: { kind: true } },
        },
      }),
    );
    const due: Due[] = [];
    for (const rx of rows) {
      const settings = settingsOf(rx.clinic.reminderSettings);
      const follow = rx.followUpDate!.toISOString().slice(0, 10);
      const done = new Set(rx.reminders.map((r) => r.kind));
      let kind: ReminderKind | null = null;
      let name: TemplateName = 'follow_up_reminder';
      if (follow === addDays(today, 2)) {
        // Skip if they already have a visit booked from today on.
        const booked = rx.patient.appointments.some((a) => a.date.toISOString().slice(0, 10) >= today);
        if (settings.followUp && !booked && !done.has(ReminderKind.FOLLOW_UP)) kind = ReminderKind.FOLLOW_UP;
      } else if (follow < today) {
        // Missed: nothing booked since the prescription was signed.
        const bookedSince = rx.patient.appointments.some((a) => rx.signedAt && a.createdAt > rx.signedAt);
        if (settings.followUpMissed && !bookedSince && !done.has(ReminderKind.FOLLOW_UP_MISSED)) {
          kind = ReminderKind.FOLLOW_UP_MISSED;
          name = 'follow_up_missed';
        }
      }
      if (!kind) continue;
      const l = lang(rx.patient.language);
      const params = [firstName(rx.patient.name), rx.doctor.name, rx.clinic.name, dayLabel(istDateTime(follow, '12:00'), l)];
      due.push({
        kind,
        clinicId: rx.clinicId,
        patient: rx.patient,
        prescriptionId: rx.id,
        build: () => template(name, l, params, followUpButtons(rx.id, l)),
      });
    }
    return due;
  }
}

function firstName(name: string) {
  return name.trim().split(/\s+/)[0];
}

function template(name: TemplateName, l: ReturnType<typeof lang>, params: string[], choices: Choice[]): Outgoing {
  return templateMessage(name, l, params, choices);
}
