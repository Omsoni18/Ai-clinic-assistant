import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService, type Tx } from '../db/prisma.service';
import { Prisma } from '../../generated/prisma/client';
import { AppointmentSource, AppointmentStatus, WaitlistOfferStatus, WaitlistStatus } from '../../generated/prisma/enums';
import { addDays, dbDate, fromDbDate, hhmm, istDate, istDateTime, istTime, minutes, weekday } from '../common/time';

export interface Slot {
  startsAt: string; // ISO instant
  time: string; // HH:MM IST
  available: boolean;
}

/** Allowed status moves. DONE is set by signing a prescription or by the doctor. */
const TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
  BOOKED: ['CHECKED_IN', 'NO_SHOW', 'CANCELLED', 'IN_CONSULTATION'],
  CHECKED_IN: ['IN_CONSULTATION', 'DONE', 'BOOKED'],
  IN_CONSULTATION: ['DONE', 'CHECKED_IN'],
  DONE: [],
  NO_SHOW: ['BOOKED', 'CHECKED_IN'],
  CANCELLED: [],
};

/** The next `days` clinic dates, starting today. */
export const nextDates = (days: number, now = new Date()) => Array.from({ length: days }, (_, i) => addDays(istDate(now), i));

/** Every slot in a day's working blocks, and whether it can still be booked. */
function slotsIn(blocks: { startTime: string; endTime: string }[], slotMinutes: number, date: string, taken: Set<number>, now: Date): Slot[] {
  const out: Slot[] = [];
  for (const b of blocks) {
    for (let m = minutes(b.startTime); m + slotMinutes <= minutes(b.endTime); m += slotMinutes) {
      const time = hhmm(m);
      const at = istDateTime(date, time);
      out.push({ startsAt: at.toISOString(), time, available: at > now && !taken.has(at.getTime()) });
    }
  }
  return out;
}

/**
 * Appointment rules shared by the desk, the doctor's app and the WhatsApp bot.
 * All methods take a transaction already scoped to one clinic.
 */
@Injectable()
export class AppointmentsService {
  constructor(private readonly db: PrismaService) {}

  async slots(tx: Tx, clinicId: string, doctorId: string, date: string, now = new Date()): Promise<Slot[]> {
    const doctor = await tx.doctor.findFirst({ where: { id: doctorId, clinicId, active: true } });
    if (!doctor) throw new NotFoundException('Doctor not found');

    const holiday = await tx.holiday.findFirst({
      where: { clinicId, date: dbDate(date), OR: [{ doctorId: null }, { doctorId }] },
    });
    if (holiday) return [];

    const blocks = await tx.doctorSchedule.findMany({
      where: { doctorId, weekday: weekday(date) },
      orderBy: { startTime: 'asc' },
    });
    const taken = await tx.appointment.findMany({
      where: { doctorId, date: dbDate(date), status: { not: AppointmentStatus.CANCELLED }, source: { not: AppointmentSource.WALK_IN } },
      select: { startsAt: true },
    });
    const takenSet = new Set(taken.map((a) => a.startsAt.getTime()));

    return slotsIn(blocks, doctor.slotMinutes, date, takenSet, now);
  }

  /**
   * Free slots of several doctors over several days, read with three queries however many there
   * are. Same rules as slots(). Keyed by doctor id; only days with a free slot are listed. The
   * doctors may belong to different clinics, when the transaction may read them.
   */
  async freeSlots(
    tx: Tx, doctors: { id: string; clinicId: string; slotMinutes: number }[], dates: string[], now = new Date(),
  ): Promise<Map<string, { date: string; slots: Slot[] }[]>> {
    if (!doctors.length || !dates.length) return new Map();
    const doctorId = { in: doctors.map((d) => d.id) };
    const clinicId = { in: [...new Set(doctors.map((d) => d.clinicId))] };
    const date = { in: dates.map(dbDate) };
    const holidays = await tx.holiday.findMany({
      where: { clinicId, date, OR: [{ doctorId: null }, { doctorId }] }, select: { clinicId: true, doctorId: true, date: true },
    });
    const blocks = await tx.doctorSchedule.findMany({
      where: { doctorId }, orderBy: { startTime: 'asc' }, select: { doctorId: true, weekday: true, startTime: true, endTime: true },
    });
    const taken = await tx.appointment.findMany({
      where: { doctorId, date, status: { not: AppointmentStatus.CANCELLED }, source: { not: AppointmentSource.WALK_IN } },
      select: { doctorId: true, startsAt: true },
    });
    const off = new Set(holidays.map((h) => `${h.clinicId}/${h.doctorId ?? ''}:${fromDbDate(h.date)}`));
    const takenAt = new Map<string, Set<number>>();
    for (const a of taken) {
      const set = takenAt.get(a.doctorId) ?? new Set<number>();
      takenAt.set(a.doctorId, set.add(a.startsAt.getTime()));
    }
    const blocksOf = new Map<string, typeof blocks>();
    for (const b of blocks) blocksOf.set(b.doctorId, [...(blocksOf.get(b.doctorId) ?? []), b]);
    return new Map(doctors.map((d) => [d.id, dates.flatMap((day) => {
      if (off.has(`${d.clinicId}/:${day}`) || off.has(`${d.clinicId}/${d.id}:${day}`)) return [];
      const wd = weekday(day);
      const today = (blocksOf.get(d.id) ?? []).filter((b) => b.weekday === wd);
      const slots = slotsIn(today, d.slotMinutes, day, takenAt.get(d.id) ?? new Set(), now).filter((s) => s.available);
      return slots.length ? [{ date: day, slots }] : [];
    })]));
  }

  /**
   * The branch a doctor works at for a given time, from the weekly timings. Null when the
   * timing names no branch (the clinic's main address applies).
   */
  async branchAt(tx: Tx, clinicId: string, doctorId: string, startsAt: Date) {
    const date = istDate(startsAt);
    const time = minutes(istTime(startsAt));
    const blocks = await tx.doctorSchedule.findMany({
      where: { clinicId, doctorId, weekday: weekday(date) },
      select: { startTime: true, endTime: true, branch: { select: { id: true, name: true, address: true } } },
    });
    const block = blocks.find((b) => minutes(b.startTime) <= time && time < minutes(b.endTime));
    return block?.branch ?? null;
  }

  /** Next dates (from today, up to `days`) that still have a free slot. Used by the bot. */
  async nextOpenDays(tx: Tx, clinicId: string, doctorId: string, days = 7, now = new Date()) {
    const doctor = await tx.doctor.findFirst({ where: { id: doctorId, clinicId, active: true }, select: { id: true, clinicId: true, slotMinutes: true } });
    if (!doctor) throw new NotFoundException('Doctor not found');
    const open = await this.freeSlots(tx, [doctor], nextDates(days, now), now);
    return open.get(doctorId)!.map((d) => ({ date: d.date, free: d.slots.length, first: d.slots[0].time }));
  }

  async book(
    tx: Tx,
    clinicId: string,
    input: { patientId: string; doctorId: string; startsAt: Date; source: AppointmentSource; notes?: string },
    now = new Date(),
  ) {
    const date = istDate(input.startsAt);
    const time = istTime(input.startsAt);
    const slot = (await this.slots(tx, clinicId, input.doctorId, date, now)).find((s) => s.time === time);
    if (!slot) throw new BadRequestException('That time is outside the doctor’s timings');
    if (!slot.available) throw new ConflictException('That slot is already taken');
    await this.mustPatient(tx, clinicId, input.patientId);

    const doctor = await tx.doctor.findUniqueOrThrow({ where: { id: input.doctorId } });
    let appt;
    try {
      appt = await tx.appointment.create({
        data: {
          clinicId,
          patientId: input.patientId,
          doctorId: input.doctorId,
          date: dbDate(date),
          startsAt: input.startsAt,
          endsAt: new Date(input.startsAt.getTime() + doctor.slotMinutes * 60_000),
          token: await this.nextToken(tx, input.doctorId, date),
          source: input.source,
          notes: input.notes,
        },
        include: { patient: true, doctor: true },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('That slot was just taken. Pick another one.');
      }
      throw e;
    }
    // A patient waiting for this doctor and day is now booked: take them off the waitlist.
    const waiting = await tx.waitlistEntry.findFirst({
      where: { clinicId, patientId: input.patientId, doctorId: input.doctorId, date: dbDate(date), status: WaitlistStatus.WAITING },
    });
    if (waiting) {
      await tx.waitlistEntry.update({ where: { id: waiting.id }, data: { status: WaitlistStatus.BOOKED, appointmentId: appt.id } });
      await tx.waitlistOffer.updateMany({ where: { entryId: waiting.id, status: WaitlistOfferStatus.OPEN }, data: { status: WaitlistOfferStatus.GONE } });
    }
    return appt;
  }

  /** Walk-ins get the next token today and join the queue checked in. */
  async walkIn(tx: Tx, clinicId: string, input: { patientId: string; doctorId: string }, now = new Date()) {
    await this.mustPatient(tx, clinicId, input.patientId);
    const doctor = await tx.doctor.findFirst({ where: { id: input.doctorId, clinicId, active: true } });
    if (!doctor) throw new NotFoundException('Doctor not found');
    const date = istDate(now);
    return tx.appointment.create({
      data: {
        clinicId,
        patientId: input.patientId,
        doctorId: input.doctorId,
        date: dbDate(date),
        startsAt: now,
        endsAt: new Date(now.getTime() + doctor.slotMinutes * 60_000),
        token: await this.nextToken(tx, input.doctorId, date),
        source: AppointmentSource.WALK_IN,
        status: AppointmentStatus.CHECKED_IN,
      },
      include: { patient: true, doctor: true },
    });
  }

  async reschedule(tx: Tx, clinicId: string, id: string, startsAt: Date, now = new Date()) {
    const appt = await this.mustFind(tx, clinicId, id);
    if (appt.status !== AppointmentStatus.BOOKED) throw new BadRequestException('Only booked appointments can be moved');
    await tx.appointment.update({ where: { id }, data: { status: AppointmentStatus.CANCELLED, notes: 'Rescheduled' } });
    return this.book(
      tx,
      clinicId,
      { patientId: appt.patientId, doctorId: appt.doctorId, startsAt, source: appt.source, notes: appt.notes ?? undefined },
      now,
    );
  }

  async setStatus(tx: Tx, clinicId: string, id: string, status: AppointmentStatus) {
    const appt = await this.mustFind(tx, clinicId, id);
    if (appt.status === status) return appt;
    if (!TRANSITIONS[appt.status].includes(status)) {
      throw new BadRequestException(`Cannot change from ${appt.status} to ${status}`);
    }
    return tx.appointment.update({ where: { id }, data: { status } });
  }

  /** Today's (or a date's) queue in token order. */
  queue(tx: Tx, clinicId: string, date: string, doctorId?: string) {
    return tx.appointment.findMany({
      where: { clinicId, date: dbDate(date), ...(doctorId ? { doctorId } : {}) },
      orderBy: [{ doctorId: 'asc' }, { token: 'asc' }],
      include: {
        patient: { select: { id: true, name: true, mobile: true, ageYears: true, gender: true } },
        doctor: { select: { id: true, name: true } },
        visit: { select: { id: true, prescription: { select: { id: true, status: true } } } },
      },
    });
  }

  /**
   * Calendar: appointments and holidays between two clinic dates (inclusive), for the day, week
   * and month views. Only what a calendar cell needs: name, time, status, doctor.
   */
  async calendar(tx: Tx, clinicId: string, from: string, to: string, doctorId?: string) {
    const [appointments, holidays] = await Promise.all([
      tx.appointment.findMany({
        where: { clinicId, date: { gte: dbDate(from), lte: dbDate(to) }, ...(doctorId ? { doctorId } : {}) },
        orderBy: [{ startsAt: 'asc' }, { token: 'asc' }],
        select: {
          id: true, date: true, startsAt: true, endsAt: true, token: true, status: true, source: true,
          patient: { select: { id: true, name: true } },
          doctor: { select: { id: true, name: true } },
        },
      }),
      tx.holiday.findMany({
        where: { clinicId, date: { gte: dbDate(from), lte: dbDate(to) }, ...(doctorId ? { OR: [{ doctorId: null }, { doctorId }] } : {}) },
        select: { date: true, reason: true, doctor: { select: { id: true, name: true } } },
      }),
    ]);
    return {
      from, to,
      appointments: appointments.map((a) => ({ ...a, date: fromDbDate(a.date) })),
      holidays: holidays.map((h) => ({ ...h, date: fromDbDate(h.date) })),
    };
  }

  /** Patients waiting ahead of this appointment (for "queue position" on WhatsApp). */
  async position(tx: Tx, clinicId: string, id: string) {
    const appt = await this.mustFind(tx, clinicId, id);
    const ahead = await tx.appointment.count({
      where: {
        doctorId: appt.doctorId,
        date: appt.date,
        token: { lt: appt.token },
        status: { in: [AppointmentStatus.BOOKED, AppointmentStatus.CHECKED_IN, AppointmentStatus.IN_CONSULTATION] },
      },
    });
    return { token: appt.token, ahead, date: fromDbDate(appt.date) };
  }

  upcomingForPatient(tx: Tx, clinicId: string, patientIds: string[], now = new Date()) {
    return tx.appointment.findMany({
      where: { clinicId, patientId: { in: patientIds }, status: AppointmentStatus.BOOKED, startsAt: { gte: now } },
      orderBy: { startsAt: 'asc' },
      include: { doctor: { select: { id: true, name: true } }, patient: { select: { id: true, name: true } } },
    });
  }

  private async nextToken(tx: Tx, doctorId: string, date: string): Promise<number> {
    // Lock per doctor-day so two bookings at once cannot take the same token.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${doctorId}:${date}`}))`;
    const max = await tx.appointment.aggregate({ where: { doctorId, date: dbDate(date) }, _max: { token: true } });
    return (max._max.token ?? 0) + 1;
  }

  private async mustFind(tx: Tx, clinicId: string, id: string) {
    const a = await tx.appointment.findFirst({ where: { id, clinicId } });
    if (!a) throw new NotFoundException('Appointment not found');
    return a;
  }

  private async mustPatient(tx: Tx, clinicId: string, id: string) {
    const p = await tx.patient.findFirst({ where: { id, clinicId }, select: { id: true } });
    if (!p) throw new NotFoundException('Patient not found');
  }
}

