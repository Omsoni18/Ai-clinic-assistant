import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService, type Tx } from '../db/prisma.service';
import { AppointmentsService } from '../appointments/appointments.service';
import { dbDate, fromDbDate, istDate } from '../common/time';
import { MessagingService } from '../whatsapp/messaging.service';
import { AppointmentSource, MessageAuthor, WaitlistOfferStatus, WaitlistStatus } from '../../generated/prisma/enums';
import { dayLabel, lang, REPLY, templateMessage, timeLabel, waitlistButtons } from '../reminders/reminder-texts';

const MINUTE = 60_000;
/** How long a patient has to answer an offer before it goes to the next person. */
export const OFFER_MINUTES = 30;
/** Slots starting sooner than this are not offered: the patient could not make it. */
const LEAD_MINUTES = 45;
/** An offer always closes this long before the slot starts. */
const CLOSE_BEFORE_MINUTES = 20;

interface NewOffer {
  clinicId: string;
  offerId: string;
  startsAt: Date;
  patient: { id: string; name: string; mobile: string; language: string };
  doctorName: string;
  clinicName: string;
}

/**
 * Waitlist for full days. A patient joins for one doctor and date (at the desk or on WhatsApp).
 * Every minute, and right after a cancellation, free slots on days with a waitlist are offered on
 * WhatsApp, one slot to one patient at a time, first come first served. The patient taps
 * "Book it" to take the slot; if they pass or do not answer within 30 minutes, the slot goes to
 * the next person. Nothing is booked until the patient taps, and a slot is never held from
 * the desk: if someone else books it first, the patient is told and stays on the list.
 */
@Injectable()
export class WaitlistService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(WaitlistService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private again = false;

  constructor(
    private readonly db: PrismaService,
    private readonly appts: AppointmentsService,
    private readonly messaging: MessagingService,
  ) {}

  onModuleInit() {
    if (process.env.REMINDERS_ENABLED === 'false') return;
    this.timer = setInterval(() => void this.tick(), MINUTE);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Run soon (after the caller's transaction has committed), e.g. right after a cancellation. */
  kick() {
    if (process.env.REMINDERS_ENABLED === 'false') return;
    setTimeout(() => void this.tick(), 300);
  }

  private async tick() {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.again = false;
        await this.runOnce();
      } while (this.again);
    } catch (e) {
      this.log.error(`Waitlist run failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  // ---- desk and bot -------------------------------------------------------------------------

  /** Adds a patient to a doctor's waitlist for a date. With `reuse`, an existing entry is returned instead of a 409. */
  async add(
    tx: Tx,
    clinicId: string,
    input: { patientId: string; doctorId: string; date: string; source: AppointmentSource; note?: string },
    opts: { reuse?: boolean } = {},
    now = new Date(),
  ) {
    if (input.date < istDate(now)) throw new BadRequestException('Pick today or a later date');
    const doctor = await tx.doctor.findFirst({ where: { id: input.doctorId, clinicId, active: true } });
    if (!doctor) throw new NotFoundException('Doctor not found');
    const patient = await tx.patient.findFirst({ where: { id: input.patientId, clinicId }, select: { id: true } });
    if (!patient) throw new NotFoundException('Patient not found');

    const existing = await tx.waitlistEntry.findFirst({
      where: { clinicId, patientId: input.patientId, doctorId: input.doctorId, date: dbDate(input.date), status: WaitlistStatus.WAITING },
    });
    if (existing) {
      if (opts.reuse) return existing;
      throw new ConflictException('This patient is already on the waitlist for that day');
    }
    const booked = await tx.appointment.findFirst({
      where: { clinicId, patientId: input.patientId, doctorId: input.doctorId, date: dbDate(input.date), status: { in: ['BOOKED', 'CHECKED_IN', 'IN_CONSULTATION'] } },
    });
    if (booked) throw new ConflictException('This patient already has an appointment with this doctor that day');
    return tx.waitlistEntry.create({
      data: {
        clinicId,
        patientId: input.patientId,
        doctorId: input.doctorId,
        date: dbDate(input.date),
        source: input.source,
        note: input.note?.trim() || null,
      },
    });
  }

  /** Waitlist for a date (all doctors, or one), oldest first, with any open offer. */
  async list(tx: Tx, clinicId: string, date: string, doctorId?: string) {
    const rows = await tx.waitlistEntry.findMany({
      where: { clinicId, date: dbDate(date), ...(doctorId ? { doctorId } : {}) },
      orderBy: { createdAt: 'asc' },
      include: {
        patient: { select: { id: true, name: true, mobile: true } },
        doctor: { select: { id: true, name: true } },
        appointment: { select: { id: true, token: true, startsAt: true } },
        offers: { orderBy: { createdAt: 'desc' }, select: { id: true, startsAt: true, status: true, expiresAt: true, createdAt: true } },
      },
    });
    return rows.map(({ offers, ...e }) => ({
      ...e,
      date: fromDbDate(e.date),
      openOffer: offers.find((o) => o.status === WaitlistOfferStatus.OPEN) ?? null,
      offersMade: offers.length,
    }));
  }

  async remove(tx: Tx, clinicId: string, id: string, reason: string) {
    const e = await tx.waitlistEntry.findFirst({ where: { id, clinicId } });
    if (!e) throw new NotFoundException('Waitlist entry not found');
    if (e.status !== WaitlistStatus.WAITING) throw new BadRequestException('Only waiting entries can be removed');
    await tx.waitlistOffer.updateMany({ where: { entryId: id, status: WaitlistOfferStatus.OPEN }, data: { status: WaitlistOfferStatus.GONE } });
    return tx.waitlistEntry.update({ where: { id }, data: { status: WaitlistStatus.CLOSED, closedReason: reason } });
  }

  /** Waiting entries of the patients on one WhatsApp number (for the bot's context). */
  forPatients(tx: Tx, clinicId: string, patientIds: string[]) {
    return tx.waitlistEntry.findMany({
      where: { clinicId, patientId: { in: patientIds }, status: WaitlistStatus.WAITING },
      include: { patient: { select: { name: true } }, doctor: { select: { name: true } } },
      orderBy: { date: 'asc' },
    });
  }

  // ---- offers -------------------------------------------------------------------------------

  /** One pass: expire stale offers, close past days, offer free slots. Returns how many offers went out. */
  async runOnce(now = new Date()) {
    const today = dbDate(istDate(now));
    await this.db.system(async (tx) => {
      await tx.waitlistOffer.updateMany({ where: { status: WaitlistOfferStatus.OPEN, expiresAt: { lte: now } }, data: { status: WaitlistOfferStatus.EXPIRED } });
      await tx.waitlistEntry.updateMany({ where: { status: WaitlistStatus.WAITING, date: { lt: today } }, data: { status: WaitlistStatus.CLOSED, closedReason: 'Day passed' } });
    });
    const groups = await this.db.system((tx) =>
      tx.waitlistEntry.groupBy({ by: ['clinicId', 'doctorId', 'date'], where: { status: WaitlistStatus.WAITING, clinic: { suspendedAt: null } } }),
    );
    let offered = 0;
    let failed = 0;
    for (const g of groups) {
      const offers = await this.db.tenant(g.clinicId, (tx) => this.makeOffers(tx, g.clinicId, g.doctorId, fromDbDate(g.date), now));
      for (const o of offers) {
        if (await this.send(o)) offered++;
        else failed++;
      }
    }
    return { offered, failed };
  }

  private async makeOffers(tx: Tx, clinicId: string, doctorId: string, date: string, now: Date): Promise<NewOffer[]> {
    const free = (await this.appts.slots(tx, clinicId, doctorId, date, now)).filter(
      (s) => s.available && new Date(s.startsAt).getTime() > now.getTime() + LEAD_MINUTES * MINUTE,
    );
    if (!free.length) return [];
    const open = await tx.waitlistOffer.findMany({
      where: { doctorId, status: WaitlistOfferStatus.OPEN, startsAt: { in: free.map((s) => new Date(s.startsAt)) } },
      select: { startsAt: true },
    });
    const taken = new Set(open.map((o) => o.startsAt.getTime()));
    const entries = await tx.waitlistEntry.findMany({
      where: { clinicId, doctorId, date: dbDate(date), status: WaitlistStatus.WAITING },
      orderBy: { createdAt: 'asc' },
      include: { patient: true, offers: { select: { startsAt: true, status: true } } },
    });
    const busy = new Set(entries.filter((e) => e.offers.some((o) => o.status === WaitlistOfferStatus.OPEN)).map((e) => e.id));
    const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { name: true } });
    const doctor = await tx.doctor.findUniqueOrThrow({ where: { id: doctorId }, select: { name: true } });

    const out: NewOffer[] = [];
    for (const slot of free) {
      const at = new Date(slot.startsAt);
      if (taken.has(at.getTime())) continue;
      const entry = entries.find((e) => !busy.has(e.id) && !e.offers.some((o) => o.startsAt.getTime() === at.getTime()));
      if (!entry) continue;
      const expiresAt = new Date(Math.min(now.getTime() + OFFER_MINUTES * MINUTE, at.getTime() - CLOSE_BEFORE_MINUTES * MINUTE));
      const id = randomUUID();
      // ON CONFLICT DO NOTHING: another instance may have offered this slot a moment ago.
      const { count } = await tx.waitlistOffer.createMany({
        data: [{ id, clinicId, entryId: entry.id, doctorId, startsAt: at, expiresAt }],
        skipDuplicates: true,
      });
      if (!count) continue;
      busy.add(entry.id);
      out.push({ clinicId, offerId: id, startsAt: at, patient: entry.patient, doctorName: doctor.name, clinicName: clinic.name });
    }
    return out;
  }

  private async send(o: NewOffer): Promise<boolean> {
    const l = lang(o.patient.language);
    const params = [o.patient.name, o.doctorName, o.clinicName, dayLabel(o.startsAt, l), timeLabel(o.startsAt, l)];
    try {
      await this.messaging.send(
        o.clinicId,
        o.patient.mobile,
        templateMessage('waitlist_offer', l, params, waitlistButtons(o.offerId, l)),
        MessageAuthor.SYSTEM,
        o.patient.id,
      );
      return true;
    } catch (e) {
      // The patient never saw it, so the slot goes to the next person on the next pass.
      this.log.error(`Waitlist offer ${o.offerId} not sent: ${(e as Error).message}`);
      await this.db.tenant(o.clinicId, (tx) =>
        tx.waitlistOffer.update({ where: { id: o.offerId }, data: { status: WaitlistOfferStatus.GONE } }),
      );
      return false;
    }
  }

  /**
   * A tap on an offer's buttons. Only the patient's own number can act on it. Returns the reply
   * to send and the patient it tells of, or null when the tap is not theirs.
   */
  async handleTap(clinicId: string, waId: string, action: 'take' | 'skip' | 'leave', offerId: string, now = new Date()): Promise<{ text: string; patientId: string } | null> {
    const offer = await this.db.tenant(clinicId, (tx) =>
      tx.waitlistOffer.findFirst({ where: { id: offerId, clinicId }, include: { entry: { include: { patient: true } } } }),
    );
    if (!offer || offer.entry.patient.mobile !== waId) return null;
    const l = lang(offer.entry.patient.language);
    const about = (text: string) => ({ text, patientId: offer.entry.patientId });
    // Held until the change is saved, so the clinic cannot move the patient off this number meanwhile.
    const stillTheirs = async (tx: Tx) =>
      (await tx.$queryRaw<unknown[]>`SELECT 1 FROM patients WHERE id = ${offer.entry.patientId}::uuid AND mobile = ${waId} FOR SHARE`).length > 0;
    const entryWaiting = offer.entry.status === WaitlistStatus.WAITING;

    if (action === 'leave') {
      if (!entryWaiting) return about(REPLY.waitlistClosed[l]);
      const left = await this.db.tenant(clinicId, async (tx) => {
        if (!(await stillTheirs(tx))) return false;
        await tx.waitlistOffer.updateMany({ where: { id: offerId, status: WaitlistOfferStatus.OPEN }, data: { status: WaitlistOfferStatus.DECLINED, answeredAt: now } });
        await this.remove(tx, clinicId, offer.entryId, 'Patient left on WhatsApp');
        return true;
      });
      if (!left) return null;
      this.kick();
      return about(REPLY.waitlistLeft[l]);
    }
    // A late "Book it" still works if the slot is free and not offered to someone else meanwhile.
    const answerable = offer.status === WaitlistOfferStatus.OPEN || (action === 'take' && offer.status === WaitlistOfferStatus.EXPIRED);
    if (!entryWaiting || !answerable) return about(REPLY.waitlistClosed[l]);

    if (action === 'skip') {
      const skipped = await this.db.tenant(clinicId, async (tx) => {
        if (!(await stillTheirs(tx))) return false;
        await tx.waitlistOffer.update({ where: { id: offerId }, data: { status: WaitlistOfferStatus.DECLINED, answeredAt: now } });
        return true;
      });
      if (!skipped) return null;
      this.kick();
      return about(REPLY.waitlistSkipped[l]);
    }

    try {
      const appt = await this.db.tenant(clinicId, async (tx) => {
        if (!(await stillTheirs(tx))) return null;
        const other = await tx.waitlistOffer.findFirst({
          where: { doctorId: offer.doctorId, startsAt: offer.startsAt, status: WaitlistOfferStatus.OPEN, id: { not: offerId } },
        });
        if (other) throw new ConflictException('Offered to someone else');
        // book() also marks the waitlist entry as booked.
        const a = await this.appts.book(
          tx,
          clinicId,
          { patientId: offer.entry.patientId, doctorId: offer.doctorId, startsAt: offer.startsAt, source: AppointmentSource.WHATSAPP, notes: 'From the waitlist' },
          now,
        );
        await tx.waitlistOffer.update({ where: { id: offerId }, data: { status: WaitlistOfferStatus.TAKEN, answeredAt: now } });
        return a;
      });
      // The offer stays as it is for the patient on their new number.
      if (!appt) return null;
      return about(REPLY.waitlistBooked[l](dayLabel(appt.startsAt, l), timeLabel(appt.startsAt, l), appt.token));
    } catch (e) {
      if (!(e instanceof HttpException)) throw e;
      await this.db.tenant(clinicId, (tx) =>
        tx.waitlistOffer.updateMany({ where: { id: offerId, status: { in: [WaitlistOfferStatus.OPEN, WaitlistOfferStatus.EXPIRED] } }, data: { status: WaitlistOfferStatus.GONE, answeredAt: now } }),
      );
      this.kick();
      return about(REPLY.waitlistGone[l]);
    }
  }
}
