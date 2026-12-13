import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../db/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppointmentsService } from '../appointments/appointments.service';
import { StorageService } from '../storage/storage.service';
import { WaitlistService } from '../waitlist/waitlist.service';
import { AppointmentStatus, PrescriptionStatus } from '../../generated/prisma/enums';

export interface PortalUser { userId: string; ip?: string }

/**
 * Patient access. A signed-in person sees the records of every patient registered under the
 * mobile number they proved with an OTP, at every clinic. Family members who share a number
 * (a parent booking for children) are shown together, the same as on WhatsApp.
 */
@Injectable()
export class PortalService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly appts: AppointmentsService,
    private readonly storage: StorageService,
    private readonly waitlist: WaitlistService,
  ) {}

  private async mobile(userId: string) {
    return (await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId }, select: { mobile: true } }))).mobile;
  }

  async records(u: PortalUser) {
    const mobile = await this.mobile(u.userId);
    // Finding a patient by number has to look across clinics; everything after is per clinic.
    const patients = await this.db.system((tx) =>
      tx.patient.findMany({
        where: { mobile, erasedAt: null },
        select: { id: true, name: true, clinicId: true },
        orderBy: { createdAt: 'asc' },
      }),
    );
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
    return { mobile, clinics: out };
  }

  /** Finds a row that belongs to one of this person's patients, or 404 (never 403, so ids leak nothing). */
  private async owned<T extends { clinicId: string; patient: { mobile: string; erasedAt: Date | null } }>(userId: string, find: () => Promise<T | null>): Promise<T> {
    const [mobile, row] = await Promise.all([this.mobile(userId), find()]);
    if (!row || row.patient.mobile !== mobile || row.patient.erasedAt) throw new NotFoundException('Not found');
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
