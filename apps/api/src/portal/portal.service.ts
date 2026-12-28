import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { fromDbDate } from '../common/time';
import { safeHttpUrl } from '../common/safe-url';
import { RateLimitService } from '../security/rate-limit.service';
import { SecurityEventsService } from '../security/security-events.service';
import { contactOnly } from './contact-only';
import { PrismaService } from '../db/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppointmentsService, nextDates } from '../appointments/appointments.service';
import { StorageService } from '../storage/storage.service';
import { WaitlistService } from '../waitlist/waitlist.service';
import { REACHED_PHONE } from '../whatsapp/reached';
import { AppointmentSource, AppointmentStatus, PrescriptionStatus, ReminderStatus } from '../../generated/prisma/enums';
import { istDate } from '../common/time';
import { categoryOf, HEALTHCARE_KINDS } from '../discovery/specialties';
import { directionsUrl } from '../discovery/discovery.service';
import { buildPublicContacts } from '../contacts/contacts.service';
import type { Tx } from '../db/prisma.service';

/** How an appointment is grouped on the dashboard. */
export type Bucket = 'pending' | 'confirmed' | 'completed' | 'cancelled';
export function bucketOf(a: { status: AppointmentStatus; confirmedAt: Date | null }): Bucket {
  if (a.status === AppointmentStatus.CANCELLED || a.status === AppointmentStatus.NO_SHOW) return 'cancelled';
  if (a.status === AppointmentStatus.DONE) return 'completed';
  if (a.status === AppointmentStatus.BOOKED && !a.confirmedAt) return 'pending';
  return 'confirmed';
}

const ACTIVE: AppointmentStatus[] = [AppointmentStatus.BOOKED, AppointmentStatus.CHECKED_IN, AppointmentStatus.IN_CONSULTATION];
const PROVIDER_SELECT = {
  id: true, name: true, specialty: true, facilityType: true, address: true, area: true, city: true, pincode: true,
  phone: true, mapUrl: true, latitude: true, longitude: true, whatsappNumber: true,
} as const;

export interface PortalUser { userId: string; ip?: string }

/**
 * Patient access. Proving a mobile number with an OTP is not enough on its own: numbers get
 * recycled, and one number can carry a whole family. So a patient links each clinic once, with
 * consent, and confirms their date of birth when the clinic has it on file. Only linked records
 * are shown. A link stops working if the clinic changes the patient's number or erases the record.
 * Family members on one number are linked together, the same as on WhatsApp.
 */
@Injectable()
export class PortalService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly appts: AppointmentsService,
    private readonly storage: StorageService,
    private readonly waitlist: WaitlistService,
    private readonly limits: RateLimitService,
    private readonly events: SecurityEventsService,
  ) {}

  /**
   * Patients this person has linked, still on the number they were linked with and not erased.
   * An account with a number sees only links on that number. An email-only account (mobile null)
   * sees only the records it made itself by booking. The number on those is only a contact, so they
   * stay open when the clinic corrects it.
   */
  private async linked(userId: string) {
    const mobile = await this.mobile(userId);
    const links = await this.db.system((tx) => tx.patientLink.findMany({ where: { userId, revokedAt: null, ...(mobile ? { mobile } : {}) }, orderBy: { createdAt: 'asc' } }));
    const byPatient = new Map(links.map((l) => [l.patientId, l]));
    const found = links.length
      ? await this.db.system((tx) => tx.patient.findMany({
          where: { id: { in: links.map((l) => l.patientId) }, erasedAt: null },
          select: { id: true, name: true, clinicId: true, mobile: true },
          orderBy: { createdAt: 'asc' },
        }))
      : [];
    const patients = found.filter((p) => !mobile || p.mobile === byPatient.get(p.id)!.mobile).map((p) => ({ ...p, method: byPatient.get(p.id)!.method }));
    return { mobile, patients };
  }

  /**
   * Records this person made by booking and then unlinked. Without a proven number these are the
   * only way back to their own appointments, so they may be shown again; nothing else on the number is.
   */
  private async unlinkedOwn(userId: string, mobile: string | null) {
    const links = await this.db.system((tx) => tx.patientLink.findMany({ where: { userId, method: 'booking', revokedAt: { not: null }, ...(mobile ? { mobile } : {}) } }));
    if (!links.length) return [];
    const patients = await this.db.system((tx) => tx.patient.findMany({ where: { id: { in: links.map((l) => l.patientId) }, erasedAt: null }, select: { id: true, mobile: true } }));
    return links.filter((l) => patients.some((p) => p.id === l.patientId && (!mobile || p.mobile === l.mobile)));
  }

  /**
   * True once this person proved they hold the mobile number (an SMS code). Accounts that only
   * ever signed in by email have not, so a clinic's records for the number open for them only with
   * the date of birth the clinic has on file, and clinic names stay hidden until then.
   */
  private async mobileVerified(userId: string) {
    return !!(await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId }, select: { mobileVerifiedAt: true } }))).mobileVerifiedAt;
  }

  /** Clinics with records for this number: linked ones by name, others only as "can be linked". */
  async links(u: PortalUser) {
    const { mobile, patients: linked } = await this.linked(u.userId);
    const verified = await this.mobileVerified(u.userId);
    const linkedIds = new Set(linked.map((p) => p.id));
    // An email proves no number, so an email-only account is offered nothing beyond what it already has.
    const onNumber: { id: string; clinicId: string; dob: Date | null }[] = mobile
      ? await this.db.system((tx) => tx.patient.findMany({ where: { mobile, erasedAt: null }, select: { id: true, clinicId: true, dob: true, mobile: true } }))
      : linked.map((p) => ({ id: p.id, clinicId: p.clinicId, dob: null }));
    // Someone else's booking that only gave this number as a contact is not offered without a date of birth to check.
    const typed = mobile ? await this.db.system((tx) => contactOnly(tx, onNumber.map((p) => ({ id: p.id, mobile })))) : new Set<string>();
    const all = onNumber
      .filter((p) => !typed.has(p.id) || !!p.dob || linkedIds.has(p.id))
      // Without a proven mobile, only clinics that can check a date of birth are offered.
      .filter((p) => verified || !!p.dob || linkedIds.has(p.id));
    const own = verified ? [] : await this.unlinkedOwn(u.userId, mobile);
    const clinicIds = [...new Set([...all, ...own].map((p) => p.clinicId))];
    const clinics = await this.db.system((tx) => tx.clinic.findMany({ where: { id: { in: clinicIds } }, select: { id: true, name: true, city: true } }));
    return {
      linked: clinics
        .filter((c) => linked.some((p) => p.clinicId === c.id))
        .map((c) => ({ clinicId: c.id, name: c.name, city: c.city, patients: linked.filter((p) => p.clinicId === c.id).map((p) => ({ id: p.id, name: p.name })) })),
      // Before linking, a clinic shows no names: a recycled number must not reveal who had it.
      available: clinics
        .filter((c) => [...all, ...own.map((l) => ({ clinicId: l.clinicId, id: l.patientId }))].some((p) => p.clinicId === c.id && !linkedIds.has(p.id)))
        .map((c) => own.some((l) => l.clinicId === c.id) ? {
          // Their own bookings come back first; anything else on the number is offered after that.
          clinicId: c.id, name: c.name, city: c.city, records: own.filter((l) => l.clinicId === c.id).length, needsDob: false,
        } : {
          clinicId: c.id, name: verified ? c.name : null, city: verified ? c.city : null,
          records: all.filter((p) => p.clinicId === c.id && !linkedIds.has(p.id)).length,
          needsDob: all.some((p) => p.clinicId === c.id && !!p.dob),
        }),
    };
  }

  /** Links this number's records at one clinic, with the patient's consent (and date of birth when on file). */
  async link(u: PortalUser, clinicId: string, input: { consent: true; dob?: string }) {
    const tries = await this.limits.hit(`portal-link:${u.userId}:${clinicId}`, 3600_000);
    if (tries > 5) throw new HttpException({ message: 'Too many tries. Try again in an hour or ask the clinic.', code: 'LOCKED' }, HttpStatus.TOO_MANY_REQUESTS);
    const mobile = await this.mobile(u.userId);
    const verified = await this.mobileVerified(u.userId);
    const own = verified ? [] : (await this.unlinkedOwn(u.userId, mobile)).filter((l) => l.clinicId === clinicId);
    if (own.length) {
      await this.db.tenant(clinicId, async (tx) => {
        for (const l of own) {
          const consent = await tx.consent.create({ data: { clinicId, patientId: l.patientId, purpose: 'portal_access', scope: 'Patient linked the record they made by booking online again' } });
          await tx.patientLink.update({ where: { id: l.id }, data: { revokedAt: null, consentId: consent.id } });
          await this.audit.log(tx, { clinicId, userId: u.userId, ip: u.ip }, 'link', 'patient', l.patientId, { via: 'portal', method: 'booking' });
        }
      });
      await this.events.record({ type: 'portal_linked', userId: u.userId, clinicId, ip: u.ip, meta: { method: 'booking', records: own.length } });
      await this.limits.reset(`portal-link:${u.userId}:${clinicId}`);
      return { linked: own.length, method: 'booking' };
    }
    if (!mobile) throw new ForbiddenException({ message: 'Records are linked by mobile number. Register with your mobile number to link them.', code: 'MOBILE_NEEDED' });
    const { typed, patients } = await this.db.tenant(clinicId, async (tx) => {
      const found = await tx.patient.findMany({ where: { clinicId, mobile, erasedAt: null } });
      const typed = await contactOnly(tx, found);
      return { typed, patients: found.filter((p) => !typed.has(p.id) || !!p.dob) };
    });
    if (!patients.length) throw new NotFoundException('No records for your number at this clinic');
    if (!verified && !patients.some((p) => !!p.dob)) {
      throw new ForbiddenException({ message: 'This clinic needs to confirm it is you. Ask them to add your date of birth, or sign in with an SMS code once SMS is available.', code: 'MOBILE_NOT_VERIFIED' });
    }
    const needsDob = patients.some((p) => !!p.dob);
    if (needsDob) {
      const ok = !!input.dob && patients.some((p) => p.dob && fromDbDate(p.dob) === input.dob);
      if (!ok) {
        await this.events.record({ type: 'portal_link_failed', severity: tries >= 3 ? 'warn' : 'info', userId: u.userId, clinicId, ip: u.ip, meta: { reason: 'dob_mismatch' } });
        throw new BadRequestException({ message: 'That date of birth does not match the clinic’s records.', code: 'IDENTITY_MISMATCH' });
      }
    }
    // A record that only names this number as a contact needs its own date of birth, not a relative's.
    const toLink = patients.filter((p) => !typed.has(p.id) || fromDbDate(p.dob!) === input.dob);
    const method = verified ? (needsDob ? 'otp+dob' : 'otp') : 'email+dob';
    await this.db.tenant(clinicId, async (tx) => {
      for (const p of toLink) {
        // A date of birth opens the records here but proves no number: a link that says this one was
        // only typed when booking keeps saying so, or the bills would start going to it on WhatsApp.
        const booked = await tx.patientLink.count({ where: { userId: u.userId, patientId: p.id, method: 'booking', mobile } });
        const consent = await tx.consent.create({
          data: { clinicId, patientId: p.id, purpose: 'portal_access', scope: `Patient linked these records to their verified mobile (${method}) to view them online` },
        });
        await tx.patientLink.upsert({
          where: { userId_patientId: { userId: u.userId, patientId: p.id } },
          create: { clinicId, userId: u.userId, patientId: p.id, mobile, method, consentId: consent.id },
          update: { mobile, method: booked ? 'booking' : method, consentId: consent.id, revokedAt: null },
        });
        await this.audit.log(tx, { clinicId, userId: u.userId, ip: u.ip }, 'link', 'patient', p.id, { via: 'portal', method });
      }
    });
    await this.events.record({ type: 'portal_linked', userId: u.userId, clinicId, ip: u.ip, meta: { method, records: toLink.length } });
    await this.limits.reset(`portal-link:${u.userId}:${clinicId}`);
    return { linked: toLink.length, method };
  }

  /** Stops showing a clinic's records here and withdraws the consent. */
  async unlink(u: PortalUser, clinicId: string) {
    return this.db.tenant(clinicId, async (tx) => {
      const links = await tx.patientLink.findMany({ where: { clinicId, userId: u.userId, revokedAt: null } });
      if (!links.length) throw new NotFoundException('Not linked');
      await tx.patientLink.updateMany({ where: { id: { in: links.map((l) => l.id) } }, data: { revokedAt: new Date() } });
      // Someone else may have the same record linked too: their consent stands.
      const patientId = { in: links.map((l) => l.patientId) };
      const others = await tx.patientLink.findMany({ where: { clinicId, patientId, userId: { not: u.userId }, revokedAt: null, consentId: { not: null } }, select: { consentId: true } });
      await tx.consent.updateMany({ where: { clinicId, patientId, id: { notIn: others.map((l) => l.consentId!) }, purpose: 'portal_access', withdrawnAt: null }, data: { withdrawnAt: new Date() } });
      for (const l of links) await this.audit.log(tx, { clinicId, userId: u.userId, ip: u.ip }, 'unlink', 'patient', l.patientId, { via: 'portal' });
      return { unlinked: links.length };
    });
  }

  /** Who opened my records, when, and in what role. Staff are shown by role, not by name. */
  async accessLog(u: PortalUser) {
    const { patients } = await this.linked(u.userId);
    const byClinic = new Map<string, string[]>();
    for (const p of patients) byClinic.set(p.clinicId, [...(byClinic.get(p.clinicId) ?? []), p.id]);
    const out = [];
    for (const [clinicId, ids] of byClinic) {
      const rows = await this.db.tenant(clinicId, async (tx) => {
        const logs = await tx.auditLog.findMany({
          where: { clinicId, entityId: { in: ids }, entity: { in: ['patient', 'patient_files'] } },
          orderBy: { at: 'desc' },
          take: 100,
        });
        const members = await tx.membership.findMany({ where: { clinicId, userId: { in: logs.flatMap((l) => (l.userId ? [l.userId] : [])) } }, select: { userId: true, role: true } });
        const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { name: true } });
        return logs.map((l) => ({
          at: l.at, action: l.action, clinic: clinic.name,
          patientName: patients.find((p) => p.id === l.entityId)?.name ?? '',
          by: l.userId === u.userId ? 'You' : members.find((m) => m.userId === l.userId)?.role ?? ((l.meta as { by?: string } | null)?.by === 'platform' ? 'Platform support' : 'System'),
        }));
      });
      out.push(...rows);
    }
    return out.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 200);
  }

  private async mobile(userId: string) {
    return (await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId }, select: { mobile: true } }))).mobile;
  }

  async records(u: PortalUser) {
    // Only records this person linked with consent; everything after is per clinic under RLS.
    const { mobile, patients } = await this.linked(u.userId);
    const byClinic = new Map<string, typeof patients>();
    for (const p of patients) byClinic.set(p.clinicId, [...(byClinic.get(p.clinicId) ?? []), p]);

    const now = new Date();
    const out = [];
    for (const [clinicId, list] of byClinic) {
      const ids = list.map((p) => p.id);
      const name = (id: string) => list.find((p) => p.id === id)?.name ?? '';
      out.push(
        await this.db.tenant(clinicId, async (tx) => {
          const found = await tx.clinic.findUniqueOrThrow({
            where: { id: clinicId },
            select: { id: true, name: true, city: true, address: true, phone: true, mapUrl: true },
          });
          const clinic = { ...found, mapUrl: safeHttpUrl(found.mapUrl) };
          const upcoming = await tx.appointment.findMany({
            where: { patientId: { in: ids }, status: { in: [AppointmentStatus.BOOKED, AppointmentStatus.CHECKED_IN] }, startsAt: { gte: new Date(now.getTime() - 2 * 3600_000) } },
            orderBy: { startsAt: 'asc' },
            select: { id: true, patientId: true, startsAt: true, token: true, status: true, doctor: { select: { name: true } } },
          });
          const prescriptions = await tx.prescription.findMany({
            where: { patientId: { in: ids }, status: PrescriptionStatus.SIGNED },
            orderBy: { signedAt: 'desc' },
            take: 50,
            select: { id: true, patientId: true, signedAt: true, diagnosis: true, followUpDate: true, pdfPath: true, doctor: { select: { name: true } } },
          });
          const bills = await tx.invoice.findMany({
            where: { patientId: { in: ids } },
            orderBy: { createdAt: 'desc' },
            take: 50,
            select: { id: true, patientId: true, number: true, totalPaise: true, receivedPaise: true, status: true, createdAt: true },
          });
          for (const id of ids) await this.audit.log(tx, { clinicId, userId: u.userId, ip: u.ip }, 'read', 'patient', id, { via: 'portal' });
          return {
            clinic,
            patients: list.map((p) => ({ id: p.id, name: p.name })),
            upcoming: upcoming.map((a) => ({
              id: a.id, patientName: name(a.patientId), doctorName: a.doctor.name, startsAt: a.startsAt, token: a.token, status: a.status,
              canCancel: a.status === AppointmentStatus.BOOKED && a.startsAt > now,
            })),
            prescriptions: prescriptions.map((r) => ({
              id: r.id, patientName: name(r.patientId), doctorName: r.doctor.name, signedAt: r.signedAt,
              diagnosis: r.diagnosis, followUpDate: r.followUpDate, hasPdf: !!r.pdfPath,
            })),
            bills: bills.map((b) => ({ ...b, patientName: name(b.patientId), patientId: undefined })),
          };
        }),
      );
    }
    const unlinked = (await this.links(u)).available.length;
    return { mobile, mobileVerified: await this.mobileVerified(u.userId), clinics: out, clinicsToLink: unlinked };
  }

  /** Linked patients grouped by clinic. */
  private async byClinic(userId: string) {
    const { mobile, patients } = await this.linked(userId);
    const map = new Map<string, typeof patients>();
    for (const p of patients) map.set(p.clinicId, [...(map.get(p.clinicId) ?? []), p]);
    return { mobile, patients, map };
  }

  /**
   * The provider's public contact details: its own OTP-verified numbers from its contact
   * settings (never typed by the patient, never a platform number). Read inside its tenant transaction.
   */
  private async provider(tx: Tx, c: { id: string; name: string; specialty: string; facilityType: string; address: string | null; area: string | null; city: string | null; pincode: string | null; mapUrl: string | null; latitude: number | null; longitude: number | null }) {
    const rows = await tx.contactPoint.findMany({ where: { clinicId: c.id, branchId: null, doctorId: null } });
    const { primary } = buildPublicContacts('clinic_only', rows, []);
    return {
      id: c.id, name: c.name, category: categoryOf(c.specialty, c.facilityType), healthcare: HEALTHCARE_KINDS.has(c.specialty),
      address: [c.address, c.area, c.city, c.pincode].filter(Boolean).join(', ') || null, city: c.city,
      phone: primary.phone, whatsapp: primary.whatsapp ? primary.whatsapp.replace(/\D/g, '') : null,
      mapUrl: safeHttpUrl(c.mapUrl), directionsUrl: directionsUrl(c),
    };
  }

  /**
   * Every appointment of this person's linked records, at every provider: upcoming first, then
   * the last six months. Each has its provider, branch, status group and what can be done with it.
   */
  async appointments(u: PortalUser) {
    const { map } = await this.byClinic(u.userId);
    const now = new Date();
    const since = new Date(now.getTime() - 180 * 86_400_000);
    const out = [];
    for (const [clinicId, list] of map) {
      const ids = list.map((p) => p.id);
      const rows = await this.db.tenant(clinicId, async (tx) => {
        const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: PROVIDER_SELECT });
        const appts = await tx.appointment.findMany({
          where: { patientId: { in: ids }, startsAt: { gte: since } },
          orderBy: { startsAt: 'desc' },
          take: 200,
          select: { id: true, patientId: true, doctorId: true, startsAt: true, endsAt: true, token: true, status: true, confirmedAt: true, source: true, doctor: { select: { name: true, specialty: true, qualification: true } } },
        });
        const schedules = appts.length ? await tx.doctorSchedule.findMany({
          where: { clinicId, doctorId: { in: [...new Set(appts.map((a) => a.doctorId))] } },
          select: { doctorId: true, weekday: true, startTime: true, endTime: true, branch: { select: { id: true, name: true, address: true } } },
        }) : [];
        for (const id of ids) await this.audit.log(tx, { clinicId, userId: u.userId, ip: u.ip }, 'read', 'patient', id, { via: 'portal', view: 'appointments' });
        const provider = await this.provider(tx, clinic);
        return appts.map((a) => {
          const day = istDate(a.startsAt);
          const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(a.startsAt);
          const wd = new Date(`${day}T00:00:00Z`).getUTCDay();
          const branch = schedules.find((b) => b.doctorId === a.doctorId && b.weekday === wd && b.startTime <= time && time < b.endTime)?.branch ?? null;
          const open = a.status === AppointmentStatus.BOOKED && a.startsAt > now;
          return {
            id: a.id,
            reference: a.id.slice(0, 8).toUpperCase(),
            patientName: list.find((p) => p.id === a.patientId)?.name ?? '',
            provider,
            doctor: { name: a.doctor.name, specialty: a.doctor.specialty, qualification: a.doctor.qualification },
            branch: branch ? { id: branch.id, name: branch.name, address: branch.address } : null,
            date: day, time, startsAt: a.startsAt, endsAt: a.endsAt, token: a.token,
            status: a.status, bucket: bucketOf(a),
            upcoming: ACTIVE.includes(a.status) && a.startsAt.getTime() > now.getTime() - 2 * 3600_000,
            canCancel: open, canReschedule: open,
          };
        });
      });
      out.push(...rows);
    }
    const upcoming = out.filter((a) => a.upcoming).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    const past = out.filter((a) => !a.upcoming).sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime());
    const all = [...upcoming, ...past];
    const count = (b: Bucket) => all.filter((a) => a.bucket === b).length;
    return {
      summary: { upcoming: upcoming.length, pending: count('pending'), confirmed: count('confirmed'), completed: count('completed'), cancelled: count('cancelled') },
      appointments: all,
    };
  }

  /** Open times for moving one of my appointments, with the same doctor, for the next 14 days. */
  async rescheduleSlots(u: PortalUser, apptId: string) {
    const appt = await this.owned(u.userId, () =>
      this.db.system((tx) => tx.appointment.findUnique({ where: { id: apptId }, include: { patient: { select: { erasedAt: true } } } })),
    );
    if (appt.status !== AppointmentStatus.BOOKED || appt.startsAt <= new Date()) throw new BadRequestException('This appointment can no longer be moved here. Please contact the provider.');
    return this.db.tenant(appt.clinicId, async (tx) => {
      const doctor = await tx.doctor.findFirst({ where: { id: appt.doctorId, active: true }, select: { id: true, clinicId: true, slotMinutes: true } });
      if (!doctor) throw new NotFoundException('Doctor not found');
      const open = (await this.appts.freeSlots(tx, [doctor], nextDates(14))).get(doctor.id)!;
      return { appointmentId: appt.id, days: open.map((d) => ({ date: d.date, slots: d.slots.map(({ startsAt, time }) => ({ startsAt, time })) })) };
    });
  }

  /** Moves one of my appointments to another free time with the same doctor. A taken time is refused. */
  async reschedule(u: PortalUser, apptId: string, startsAt: Date) {
    const appt = await this.owned(u.userId, () =>
      this.db.system((tx) => tx.appointment.findUnique({ where: { id: apptId }, include: { patient: { select: { erasedAt: true } } } })),
    );
    if (startsAt <= new Date()) throw new BadRequestException('Pick a time in the future');
    const moved = await this.db.tenant(appt.clinicId, async (tx) => {
      const fresh = await tx.appointment.findUniqueOrThrow({ where: { id: apptId } });
      if (fresh.status !== AppointmentStatus.BOOKED || fresh.startsAt <= new Date()) {
        throw new BadRequestException('This appointment can no longer be moved here. Please contact the provider.');
      }
      const r = await this.appts.reschedule(tx, appt.clinicId, apptId, startsAt);
      await this.audit.log(tx, { clinicId: appt.clinicId, userId: u.userId, ip: u.ip }, 'reschedule', 'appointment', apptId, { via: 'portal', to: r.id });
      return { id: r.id, startsAt: r.startsAt, token: r.token, reference: r.id.slice(0, 8).toUpperCase() };
    });
    this.waitlist.kick(); // the old time is free for the next person in line
    return moved;
  }

  /**
   * What happened recently: reminders that were sent, appointments booked or cancelled, and
   * prescriptions signed. Read from the records themselves; nothing is stored twice.
   */
  async notifications(u: PortalUser) {
    const { map } = await this.byClinic(u.userId);
    const since = new Date(Date.now() - 60 * 86_400_000);
    const out: { id: string; at: Date; kind: string; clinic: string; patientName: string; startsAt?: Date }[] = [];
    for (const [clinicId, list] of map) {
      const ids = list.map((p) => p.id);
      const name = (id: string) => list.find((p) => p.id === id)?.name ?? '';
      await this.db.tenant(clinicId, async (tx) => {
        const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { name: true } });
        const [reminders, appts, rx] = await Promise.all([
          tx.reminder.findMany({ where: { patientId: { in: ids }, status: ReminderStatus.SENT, sentAt: { gte: since } }, select: { id: true, kind: true, sentAt: true, patientId: true, appointment: { select: { startsAt: true } } }, take: 50, orderBy: { sentAt: 'desc' } }),
          tx.appointment.findMany({ where: { patientId: { in: ids }, updatedAt: { gte: since } }, select: { id: true, status: true, createdAt: true, updatedAt: true, startsAt: true, patientId: true }, take: 50, orderBy: { updatedAt: 'desc' } }),
          tx.prescription.findMany({ where: { patientId: { in: ids }, status: PrescriptionStatus.SIGNED, signedAt: { gte: since } }, select: { id: true, signedAt: true, patientId: true }, take: 20 }),
        ]);
        for (const r of reminders) out.push({ id: `r-${r.id}`, at: r.sentAt!, kind: `reminder_${r.kind.toLowerCase()}`, clinic: clinic.name, patientName: name(r.patientId), startsAt: r.appointment?.startsAt });
        for (const a of appts) {
          out.push({ id: `a-${a.id}`, at: a.createdAt, kind: 'appointment_booked', clinic: clinic.name, patientName: name(a.patientId), startsAt: a.startsAt });
          if (a.status === AppointmentStatus.CANCELLED) out.push({ id: `c-${a.id}`, at: a.updatedAt, kind: 'appointment_cancelled', clinic: clinic.name, patientName: name(a.patientId), startsAt: a.startsAt });
        }
        for (const p of rx) out.push({ id: `p-${p.id}`, at: p.signedAt!, kind: 'prescription_ready', clinic: clinic.name, patientName: name(p.patientId) });
      });
    }
    return out.filter((n) => n.at >= since).sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 60);
  }

  /**
   * WhatsApp with my providers. Every linked provider is listed with its registered WhatsApp
   * number (for click-to-chat), and, where the provider uses this platform's WhatsApp Business
   * integration, the messages exchanged with this number since this person's account was made.
   * Older messages on a number may belong to its previous owner, so they are never shown. Nor are
   * any to someone who has not shown the number is theirs (an SMS code, or the date of birth on file).
   */
  async whatsapp(u: PortalUser) {
    const { mobile, map } = await this.byClinic(u.userId);
    const user = await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: u.userId }, select: { createdAt: true } }));
    const waId = mobile?.replace(/\D/g, '');
    const verified = await this.mobileVerified(u.userId);
    const out = [];
    for (const [clinicId, list] of map) {
      const proven = verified || list.some((p) => p.method === 'email+dob');
      out.push(await this.db.tenant(clinicId, async (tx) => {
        const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { ...PROVIDER_SELECT, whatsappPhoneNumberId: true } });
        const conv = waId && proven ? await tx.conversation.findUnique({ where: { clinicId_waId: { clinicId, waId } }, select: { id: true } }) : null;
        const messages = conv ? await tx.message.findMany({
          where: { conversationId: conv.id, createdAt: { gte: user.createdAt }, ...REACHED_PHONE },
          orderBy: { createdAt: 'desc' },
          take: 50,
          select: { id: true, direction: true, author: true, kind: true, content: true, status: true, createdAt: true },
        }) : [];
        if (conv) await this.audit.log(tx, { clinicId, userId: u.userId, ip: u.ip }, 'read', 'conversation', conv.id, { via: 'portal' });
        return {
          provider: await this.provider(tx, clinic),
          integrated: !!clinic.whatsappPhoneNumberId,
          messages: messages.reverse().map((m) => ({ id: m.id, at: m.createdAt, fromMe: m.direction === 'IN', author: m.author, kind: m.kind, text: m.content, status: m.status })),
        };
      }));
    }
    return { mobile, conversations: out };
  }

  /** Who I am here, the people on my number I can see, and which kind of portal fits (patient or client). */
  async profile(u: PortalUser) {
    const { mobile, patients, map } = await this.byClinic(u.userId);
    const lastBooked = mobile ? null : await this.db.system((tx) => tx.appointment.findFirst({
      where: { patientId: { in: patients.map((p) => p.id) }, source: AppointmentSource.PORTAL }, orderBy: { createdAt: 'desc' }, select: { patient: { select: { mobile: true } } },
    }));
    const user = await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: u.userId }, select: { name: true, email: true, mobileVerifiedAt: true, createdAt: true } }));
    const providers = await this.db.system((tx) => tx.clinic.findMany({ where: { id: { in: [...map.keys()] } }, select: { id: true, name: true, specialty: true, facilityType: true } }));
    const people = providers.flatMap((c) => (map.get(c.id) ?? []).map((p) => ({ name: p.name, provider: c.name })));
    const healthcare = providers.some((c) => HEALTHCARE_KINDS.has(c.specialty));
    return {
      mobile, mobileVerified: !!user.mobileVerifiedAt, email: user.email,
      /** The number providers have for this person: their own, or the one given with their last booking. */
      contactMobile: mobile ?? lastBooked?.patient.mobile ?? null, name: user.name, memberSince: user.createdAt, people,
      providers: providers.map((c) => ({ id: c.id, name: c.name, category: categoryOf(c.specialty, c.facilityType) })),
      audience: providers.length && !healthcare ? 'client' : 'patient',
    };
  }

  async updateProfile(u: PortalUser, input: { name: string }) {
    const user = await this.db.system((tx) => tx.user.update({ where: { id: u.userId }, data: { name: input.name }, select: { name: true } }));
    return { name: user.name };
  }

  /**
   * Finds a row that belongs to one of this person's linked patients, or 404 (never 403, so ids
   * leak nothing). Knowing an appointment or prescription id is never enough on its own.
   */
  private async owned<T extends { clinicId: string; patientId: string; patient: { erasedAt: Date | null } }>(userId: string, find: () => Promise<T | null>): Promise<T> {
    const row = await find();
    // Read last: a link must still hold after the row was read, or a number corrected in between would let it through.
    const { patients } = await this.linked(userId);
    if (!row || row.patient.erasedAt || !patients.some((p) => p.id === row.patientId && p.clinicId === row.clinicId)) {
      throw new NotFoundException('Not found');
    }
    return row;
  }

  async prescriptionPdf(u: PortalUser, rxId: string): Promise<Buffer> {
    const rx = await this.owned(u.userId, () =>
      this.db.system((tx) => tx.prescription.findUnique({ where: { id: rxId }, include: { patient: { select: { erasedAt: true } } } })),
    );
    if (rx.status !== PrescriptionStatus.SIGNED || !rx.pdfPath) throw new NotFoundException('Not found');
    await this.db.tenant(rx.clinicId, (tx) => this.audit.log(tx, { clinicId: rx.clinicId, userId: u.userId, ip: u.ip }, 'download', 'prescription', rx.id, { via: 'portal' }));
    return this.storage.get(rx.pdfPath);
  }

  async cancel(u: PortalUser, apptId: string) {
    const appt = await this.owned(u.userId, () =>
      this.db.system((tx) => tx.appointment.findUnique({ where: { id: apptId }, include: { patient: { select: { erasedAt: true } } } })),
    );
    const done = await this.db.tenant(appt.clinicId, async (tx) => {
      const fresh = await tx.appointment.findUniqueOrThrow({ where: { id: apptId } });
      if (fresh.status !== AppointmentStatus.BOOKED || fresh.startsAt <= new Date()) {
        throw new BadRequestException('This appointment can no longer be cancelled here. Please call the clinic.');
      }
      const r = await this.appts.setStatus(tx, appt.clinicId, apptId, AppointmentStatus.CANCELLED);
      await this.audit.log(tx, { clinicId: appt.clinicId, userId: u.userId, ip: u.ip }, 'cancel', 'appointment', apptId, { via: 'portal' });
      return { id: r.id, status: r.status };
    });
    this.waitlist.kick(); // the slot is free for the next patient in line
    return done;
  }
}
