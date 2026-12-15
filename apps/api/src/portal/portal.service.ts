import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { fromDbDate } from '../common/time';
import { RateLimitService } from '../security/rate-limit.service';
import { SecurityEventsService } from '../security/security-events.service';
import { PrismaService } from '../db/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppointmentsService } from '../appointments/appointments.service';
import { StorageService } from '../storage/storage.service';
import { WaitlistService } from '../waitlist/waitlist.service';
import { AppointmentStatus, PrescriptionStatus } from '../../generated/prisma/enums';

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

  /** Patients this person has linked, still on their number and not erased. */
  private async linked(userId: string) {
    const mobile = await this.mobile(userId);
    const links = await this.db.system((tx) => tx.patientLink.findMany({ where: { userId, revokedAt: null, mobile } }));
    const patients = links.length
      ? await this.db.system((tx) => tx.patient.findMany({
          where: { id: { in: links.map((l) => l.patientId) }, mobile, erasedAt: null },
          select: { id: true, name: true, clinicId: true },
          orderBy: { createdAt: 'asc' },
        }))
      : [];
    return { mobile, patients };
  }

  /** Clinics with records for this number: linked ones by name, others only as "can be linked". */
  async links(u: PortalUser) {
    const { mobile, patients: linked } = await this.linked(u.userId);
    const all = await this.db.system((tx) => tx.patient.findMany({ where: { mobile, erasedAt: null }, select: { id: true, clinicId: true, dob: true } }));
    const clinicIds = [...new Set(all.map((p) => p.clinicId))];
    const clinics = await this.db.system((tx) => tx.clinic.findMany({ where: { id: { in: clinicIds } }, select: { id: true, name: true, city: true } }));
    const linkedIds = new Set(linked.map((p) => p.id));
    return {
      linked: clinics
        .filter((c) => linked.some((p) => p.clinicId === c.id))
        .map((c) => ({ clinicId: c.id, name: c.name, city: c.city, patients: linked.filter((p) => p.clinicId === c.id).map((p) => ({ id: p.id, name: p.name })) })),
      // Before linking, a clinic shows no names: a recycled number must not reveal who had it.
      available: clinics
        .filter((c) => all.some((p) => p.clinicId === c.id && !linkedIds.has(p.id)))
        .map((c) => ({
          clinicId: c.id, name: c.name, city: c.city,
          records: all.filter((p) => p.clinicId === c.id && !linkedIds.has(p.id)).length,
          needsDob: all.some((p) => p.clinicId === c.id && !!p.dob),
        })),
    };
  }

  /** Links this number's records at one clinic, with the patient's consent (and date of birth when on file). */
  async link(u: PortalUser, clinicId: string, input: { consent: true; dob?: string }) {
    const tries = await this.limits.hit(`portal-link:${u.userId}:${clinicId}`, 3600_000);
    if (tries > 5) throw new HttpException({ message: 'Too many tries. Try again in an hour or ask the clinic.', code: 'LOCKED' }, HttpStatus.TOO_MANY_REQUESTS);
    const mobile = await this.mobile(u.userId);
    const patients = await this.db.tenant(clinicId, (tx) => tx.patient.findMany({ where: { clinicId, mobile, erasedAt: null } }));
    if (!patients.length) throw new NotFoundException('No records for your number at this clinic');
    const needsDob = patients.some((p) => !!p.dob);
    if (needsDob) {
      const ok = !!input.dob && patients.some((p) => p.dob && fromDbDate(p.dob) === input.dob);
      if (!ok) {
        await this.events.record({ type: 'portal_link_failed', severity: tries >= 3 ? 'warn' : 'info', userId: u.userId, clinicId, ip: u.ip, meta: { reason: 'dob_mismatch' } });
        throw new BadRequestException({ message: 'That date of birth does not match the clinic’s records.', code: 'IDENTITY_MISMATCH' });
      }
    }
    const method = needsDob ? 'otp+dob' : 'otp';
    await this.db.tenant(clinicId, async (tx) => {
      for (const p of patients) {
        const consent = await tx.consent.create({
          data: { clinicId, patientId: p.id, purpose: 'portal_access', scope: `Patient linked these records to their verified mobile (${method}) to view them online` },
        });
        await tx.patientLink.upsert({
          where: { userId_patientId: { userId: u.userId, patientId: p.id } },
          create: { clinicId, userId: u.userId, patientId: p.id, mobile, method, consentId: consent.id },
          update: { mobile, method, consentId: consent.id, revokedAt: null },
        });
        await this.audit.log(tx, { clinicId, userId: u.userId, ip: u.ip }, 'link', 'patient', p.id, { via: 'portal', method });
      }
    });
    await this.events.record({ type: 'portal_linked', userId: u.userId, clinicId, ip: u.ip, meta: { method, records: patients.length } });
    await this.limits.reset(`portal-link:${u.userId}:${clinicId}`);
    return { linked: patients.length, method };
  }

  /** Stops showing a clinic's records here and withdraws the consent. */
  async unlink(u: PortalUser, clinicId: string) {
    return this.db.tenant(clinicId, async (tx) => {
      const links = await tx.patientLink.findMany({ where: { clinicId, userId: u.userId, revokedAt: null } });
      if (!links.length) throw new NotFoundException('Not linked');
      await tx.patientLink.updateMany({ where: { id: { in: links.map((l) => l.id) } }, data: { revokedAt: new Date() } });
      await tx.consent.updateMany({ where: { clinicId, patientId: { in: links.map((l) => l.patientId) }, purpose: 'portal_access', withdrawnAt: null }, data: { withdrawnAt: new Date() } });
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
          const clinic = await tx.clinic.findUniqueOrThrow({
            where: { id: clinicId },
            select: { id: true, name: true, city: true, address: true, phone: true, mapUrl: true },
          });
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
    return { mobile, clinics: out, clinicsToLink: unlinked };
  }

  /**
   * Finds a row that belongs to one of this person's linked patients, or 404 (never 403, so ids
   * leak nothing). Knowing an appointment or prescription id is never enough on its own.
   */
  private async owned<T extends { clinicId: string; patientId: string; patient: { mobile: string; erasedAt: Date | null } }>(userId: string, find: () => Promise<T | null>): Promise<T> {
    const [{ mobile, patients }, row] = await Promise.all([this.linked(userId), find()]);
    if (!row || row.patient.mobile !== mobile || row.patient.erasedAt || !patients.some((p) => p.id === row.patientId && p.clinicId === row.clinicId)) {
      throw new NotFoundException('Not found');
    }
    return row;
  }

  async prescriptionPdf(u: PortalUser, rxId: string): Promise<Buffer> {
    const rx = await this.owned(u.userId, () =>
      this.db.system((tx) => tx.prescription.findUnique({ where: { id: rxId }, include: { patient: { select: { mobile: true, erasedAt: true } } } })),
    );
    if (rx.status !== PrescriptionStatus.SIGNED || !rx.pdfPath) throw new NotFoundException('Not found');
    await this.db.tenant(rx.clinicId, (tx) => this.audit.log(tx, { clinicId: rx.clinicId, userId: u.userId, ip: u.ip }, 'download', 'prescription', rx.id, { via: 'portal' }));
    return this.storage.get(rx.pdfPath);
  }

  async cancel(u: PortalUser, apptId: string) {
    const appt = await this.owned(u.userId, () =>
      this.db.system((tx) => tx.appointment.findUnique({ where: { id: apptId }, include: { patient: { select: { mobile: true, erasedAt: true } } } })),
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
