import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../common/auth';
import { addDays, dbDate, fromDbDate, istDate } from '../common/time';
import { env } from '../config/env';
import { PrismaService, type Tx } from '../db/prisma.service';
import { DrugsService, type MatchedMedicine } from '../drugs/drugs.service';
import { contactOnly } from '../portal/contact-only';
import { MessagingService } from '../whatsapp/messaging.service';
import { clinicalAccess, requireFullClinical, requireVisitAccess } from '../access/clinical-access';
import { ConsultationsLinks } from '../whatsapp/consultations-links';
import { JobsService } from '../jobs/jobs.service';
import { StorageService } from '../storage/storage.service';
import { AppointmentStatus, PrescriptionStatus, Role } from '../../generated/prisma/enums';
import { PdfService } from './pdf.service';
import { medicineSchema, PrescriptionAiService } from './prescription-ai.service';

export const vitalsSchema = z.object({
  bpSystolic: z.number().int().min(50).max(260),
  bpDiastolic: z.number().int().min(30).max(160),
  pulse: z.number().int().min(20).max(250),
  tempC: z.number().min(30).max(45),
  spo2: z.number().int().min(50).max(100),
  weightKg: z.number().min(0.5).max(300),
  heightCm: z.number().min(30).max(250),
  sugarMgDl: z.number().int().min(20).max(800),
}).partial();

export const draftUpdateSchema = z.object({
  complaints: z.string().nullable(),
  findings: z.string().nullable(),
  diagnosis: z.string().nullable(),
  medicines: z.array(medicineSchema.extend({ generic: z.string().nullable().optional(), drugId: z.string().nullable().optional() })),
  advice: z.string().nullable(),
  tests: z.array(z.string()),
  followUpDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
}).partial();

@Injectable()
export class ConsultationsService {
  private readonly log = new Logger(ConsultationsService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly ai: PrescriptionAiService,
    private readonly drugs: DrugsService,
    private readonly pdf: PdfService,
    private readonly storage: StorageService,
    private readonly messaging: MessagingService,
    private readonly jobs: JobsService,
    private readonly links: ConsultationsLinks,
  ) {}

  /** Opens (or returns) the visit for an appointment. Nurses open it to record vitals; doctors to consult. */
  openVisit(auth: AuthContext, appointmentId: string) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const appt = await tx.appointment.findFirst({ where: { id: appointmentId, clinicId: auth.clinicId } });
      if (!appt) throw new NotFoundException('Appointment not found');
      if (appt.status === AppointmentStatus.CANCELLED) throw new BadRequestException('Appointment is cancelled');
      // Nurses open it to record vitals. Anyone else must be the doctor this appointment is with;
      // an owner who is not that doctor cannot open the consultation.
      if (auth.role !== Role.NURSE) await this.mustBeDoctor(tx, auth, appt.doctorId);

      const visit =
        (await tx.visit.findUnique({ where: { appointmentId } })) ??
        (await tx.visit.create({
          data: { clinicId: auth.clinicId, appointmentId, patientId: appt.patientId, doctorId: appt.doctorId },
        }));
      if (auth.role === Role.DOCTOR && [AppointmentStatus.BOOKED, AppointmentStatus.CHECKED_IN].includes(appt.status as 'BOOKED')) {
        await tx.appointment.update({ where: { id: appt.id }, data: { status: AppointmentStatus.IN_CONSULTATION } });
      }
      await this.audit.log(tx, auth, 'open', 'visit', visit.id);
      return this.visitView(tx, auth, visit.id);
    });
  }

  getVisit(auth: AuthContext, id: string) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const { access } = await requireVisitAccess(tx, auth, id, 'read');
      await this.audit.log(tx, auth, 'read', 'visit', id, { access: access.level });
      return this.visitView(tx, auth, id);
    });
  }

  recordVitals(auth: AuthContext, visitId: string, vitals: z.infer<typeof vitalsSchema>) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      await requireVisitAccess(tx, auth, visitId, 'vitals');
      const visit = await this.mustVisit(tx, auth.clinicId, visitId);
      const merged = { ...((visit.vitals as object | null) ?? {}), ...vitals };
      await tx.visit.update({ where: { id: visitId }, data: { vitals: merged } });
      await this.audit.log(tx, auth, 'update', 'visit', visitId, { vitals: Object.keys(vitals) });
      return merged;
    });
  }

  /** Dictation → AI draft. Nothing reaches the patient until the doctor signs. */
  async dictate(auth: AuthContext, visitId: string, transcript: string) {
    if (transcript.trim().length < 5) throw new BadRequestException('The dictation is empty');
    const { patient } = await this.db.tenant(auth.clinicId, async (tx) => {
      const v = await this.mustVisit(tx, auth.clinicId, visitId);
      await this.mustBeDoctor(tx, auth, v.doctorId);
      const existing = await tx.prescription.findUnique({ where: { visitId } });
      if (existing?.status === PrescriptionStatus.SIGNED) throw new BadRequestException('This prescription is already signed');
      return { patient: await tx.patient.findUniqueOrThrow({ where: { id: v.patientId } }) };
    });

    // The model call happens outside the transaction so no DB connection waits on it.
    const draft = await this.ai.structure(transcript, patient);

    return this.db.tenant(auth.clinicId, async (tx) => {
      const v = await this.mustVisit(tx, auth.clinicId, visitId);
      const medicines = await this.drugs.match(tx, draft.medicines);
      const warnings = [
        ...draft.unclear.map((u) => `Unclear in dictation: "${u}". Please check.`),
        ...this.drugs.warnings(medicines, patient),
      ];
      const followUpDate = draft.followUpInDays ? dbDate(addDays(istDate(), draft.followUpInDays)) : null;
      const data = {
        transcript,
        complaints: draft.complaints,
        findings: draft.findings,
        diagnosis: draft.diagnosis,
        medicines: medicines as unknown as object[],
        advice: draft.advice,
        tests: draft.tests,
        followUpDate,
        warnings,
        language: patient.language,
      };
      const rx = await tx.prescription.upsert({
        where: { visitId },
        create: { ...data, clinicId: auth.clinicId, visitId, patientId: v.patientId, doctorId: v.doctorId },
        update: data,
      });
      await this.audit.log(tx, auth, 'draft', 'prescription', rx.id);
      return rx;
    });
  }

  /** A blank draft for writing by hand (e.g. when AI drafting is unavailable). */
  blankDraft(auth: AuthContext, visitId: string) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const v = await this.mustVisit(tx, auth.clinicId, visitId);
      await this.mustBeDoctor(tx, auth, v.doctorId);
      const existing = await tx.prescription.findUnique({ where: { visitId } });
      if (existing) return existing;
      const patient = await tx.patient.findUniqueOrThrow({ where: { id: v.patientId } });
      const rx = await tx.prescription.create({
        data: { clinicId: auth.clinicId, visitId, patientId: v.patientId, doctorId: v.doctorId, language: patient.language },
      });
      await this.audit.log(tx, auth, 'create', 'prescription', rx.id);
      return rx;
    });
  }

  updateDraft(auth: AuthContext, rxId: string, input: z.infer<typeof draftUpdateSchema>) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const rx = await this.mustDraft(tx, auth, rxId);
      const patient = await tx.patient.findUniqueOrThrow({ where: { id: rx.patientId } });
      const { followUpDate, medicines: meds, ...rest } = input;
      let medicines: MatchedMedicine[] | undefined;
      let warnings: string[] | undefined;
      if (meds) {
        medicines = await this.drugs.match(tx, meds.map(({ generic: _g, drugId: _d, ...m }) => m));
        warnings = this.drugs.warnings(medicines, patient);
      }
      const updated = await tx.prescription.update({
        where: { id: rxId },
        data: {
          ...rest,
          ...(medicines ? { medicines: medicines as unknown as object[], warnings } : {}),
          ...(followUpDate !== undefined ? { followUpDate: followUpDate ? dbDate(followUpDate) : null } : {}),
        },
      });
      await this.audit.log(tx, auth, 'update', 'prescription', rxId);
      return updated;
    });
  }

  /** Doctor signs: PDF is generated, the visit closes, and the patient gets the PDF on WhatsApp. */
  async sign(auth: AuthContext, rxId: string) {
    const result = await this.db.tenant(auth.clinicId, async (tx) => {
      const rx = await this.mustDraft(tx, auth, rxId);
      const medicines = rx.medicines as unknown as MatchedMedicine[];
      if (!medicines.length && !rx.advice && !rx.tests.length) {
        throw new BadRequestException('Add at least one medicine, advice or test before signing');
      }
      const incomplete = medicines.filter((m) => !m.name || (!m.dose && !m.frequency));
      if (incomplete.length) throw new BadRequestException('Every medicine needs a name and a dose or frequency');

      // Sequential: one transaction is one connection.
      const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: auth.clinicId } });
      const doctor = await tx.doctor.findUniqueOrThrow({ where: { id: rx.doctorId } });
      const patient = await tx.patient.findUniqueOrThrow({ where: { id: rx.patientId } });
      const visit = await tx.visit.findUniqueOrThrow({ where: { id: rx.visitId } });
      const signedAt = new Date();
      const buf = await this.pdf.prescription({
        clinic,
        doctor,
        patient,
        date: istDate(signedAt),
        complaints: rx.complaints,
        findings: rx.findings,
        diagnosis: rx.diagnosis,
        vitals: visit.vitals as Record<string, unknown> | null,
        medicines,
        advice: rx.advice,
        tests: rx.tests,
        followUpDate: rx.followUpDate ? fromDbDate(rx.followUpDate) : null,
        signedAt,
        verifyUrl: `${env.publicBaseUrl}/verify/${rx.verifyToken}`,
      });
      const key = await this.storage.put(`prescriptions/${auth.clinicId}/${rx.id}.pdf`, buf);
      const signed = await tx.prescription.update({
        where: { id: rxId },
        data: { status: PrescriptionStatus.SIGNED, signedAt, pdfPath: key },
      });
      await tx.visit.update({
        where: { id: rx.visitId },
        data: { complaints: rx.complaints, findings: rx.findings, diagnosis: rx.diagnosis },
      });
      if (visit.appointmentId) {
        await tx.appointment.update({ where: { id: visit.appointmentId }, data: { status: AppointmentStatus.DONE } });
      }
      await this.audit.log(tx, auth, 'sign', 'prescription', rxId);
      // Saved with the signature and sent by the job queue, which tries again if WhatsApp is down.
      // Not to a number someone only typed while booking by email: they open it in their account.
      let onWhatsapp: boolean | undefined = false;
      if (!(await contactOnly(tx, [patient])).size) {
        const queued = await this.messaging.queue(tx, auth.clinicId, patient.mobile, this.prescriptionMessage(signed, patient, doctor), { patientId: patient.id });
        // Nothing goes out for a paused clinic, and the number is not why: say neither.
        onWhatsapp = queued || undefined;
      }
      return { ...signed, onWhatsapp };
    });
    this.jobs.kick();
    return result;
  }

  /**
   * Front desk or doctor re-sends a signed prescription to the patient's WhatsApp.
   * The caller never sees the prescription itself, so receptionists can use it.
   */
  async resend(auth: AuthContext, rxId: string) {
    const found = await this.db.tenant(auth.clinicId, async (tx) => {
      const rx = await tx.prescription.findFirst({
        where: { id: rxId, clinicId: auth.clinicId },
        include: { patient: true, doctor: true },
      });
      if (!rx) throw new NotFoundException('Prescription not found');
      if (rx.status !== PrescriptionStatus.SIGNED) throw new BadRequestException('Only signed prescriptions can be sent');
      if ((await contactOnly(tx, [rx.patient])).size) {
        throw new BadRequestException({ message: 'Not sent: this number was only typed in an online booking and is not proven to be the patient’s. They can open the prescription in their online account.', code: 'NUMBER_NOT_PROVEN' });
      }
      await this.audit.log(tx, auth, 'resend', 'prescription', rxId);
      return rx;
    });
    try {
      await this.messaging.sendDocument(auth.clinicId, found.patient.mobile, this.prescriptionMessage(found, found.patient, found.doctor), found.patient.id);
    } catch (e) {
      this.log.error(`Prescription ${rxId} resend failed: ${(e as Error).message}`);
      throw new ServiceUnavailableException('WhatsApp did not accept the message. Try again in a minute.');
    }
    return { sent: true, to: maskMobile(found.patient.mobile) };
  }

  private prescriptionMessage(
    rx: { verifyToken: string },
    patient: { name: string },
    doctor: { name: string },
  ) {
    return {
      kind: 'document' as const,
      url: this.links.publicPdfUrl(rx.verifyToken),
      filename: `Prescription-${patient.name.replace(/\W+/g, '_')}.pdf`,
      caption: `Your prescription from Dr. ${doctor.name.replace(/^dr\.?\s*/i, '')}.`,
    };
  }

  async pdfForStaff(auth: AuthContext, rxId: string): Promise<Buffer> {
    const key = await this.db.tenant(auth.clinicId, async (tx) => {
      const rx = await tx.prescription.findFirst({ where: { id: rxId, clinicId: auth.clinicId } });
      if (!rx?.pdfPath) throw new NotFoundException('No signed PDF yet');
      await requireFullClinical(tx, auth, rx.patientId);
      await this.audit.log(tx, auth, 'download', 'prescription', rxId);
      return rx.pdfPath;
    });
    return this.storage.get(key);
  }

  /** Public check of a printed QR code. Shows enough to verify, not the prescription itself. */
  async verify(token: string) {
    const rx = await this.db.system((tx) =>
      tx.prescription.findUnique({
        where: { verifyToken: token },
        include: { doctor: true, clinic: { select: { name: true, city: true } }, patient: { select: { name: true } } },
      }),
    );
    if (!rx || rx.status !== PrescriptionStatus.SIGNED) throw new NotFoundException('No signed prescription matches this code');
    return {
      valid: true,
      signedAt: rx.signedAt,
      doctor: { name: rx.doctor.name, qualification: rx.doctor.qualification, registrationNumber: rx.doctor.registrationNumber, registrationCouncil: rx.doctor.registrationCouncil },
      clinic: rx.clinic,
      patientInitials: rx.patient.name.split(/\s+/).map((p) => p[0]?.toUpperCase()).join(''),
      medicineCount: (rx.medicines as unknown[]).length,
    };
  }

  async publicPdf(token: string, sig: string): Promise<Buffer> {
    if (!this.links.check(token, sig)) throw new ForbiddenException();
    const rx = await this.db.system((tx) => tx.prescription.findUnique({ where: { verifyToken: token } }));
    if (!rx?.pdfPath) throw new NotFoundException();
    return this.storage.get(rx.pdfPath);
  }

  private async visitView(tx: Tx, auth: AuthContext, id: string) {
    const visit = await tx.visit.findFirst({
      where: { id, clinicId: auth.clinicId },
      include: {
        prescription: auth.role !== Role.NURSE,
        doctor: { select: { id: true, name: true } },
        appointment: { select: { id: true, token: true, status: true, startsAt: true } },
      },
    });
    if (!visit) throw new NotFoundException('Visit not found');
    const full = auth.role !== Role.NURSE && (await clinicalAccess(tx, auth, visit.patientId)).level === 'full';
    if (!full && auth.role !== Role.NURSE) throw new ForbiddenException('You are not treating this patient');
    if (!full) visit.prescription = null;
    const patient = await tx.patient.findUniqueOrThrow({ where: { id: visit.patientId } });
    const history =
      !full
        ? []
        : await tx.visit.findMany({
            where: { patientId: visit.patientId, id: { not: id } },
            orderBy: { createdAt: 'desc' },
            take: 10,
            include: { prescription: true, doctor: { select: { name: true } } },
          });
    return { ...visit, patient, history };
  }

  private async mustVisit(tx: Tx, clinicId: string, id: string) {
    const v = await tx.visit.findFirst({ where: { id, clinicId } });
    if (!v) throw new NotFoundException('Visit not found');
    return v;
  }

  private async mustDraft(tx: Tx, auth: AuthContext, rxId: string) {
    const rx = await tx.prescription.findFirst({ where: { id: rxId, clinicId: auth.clinicId } });
    if (!rx) throw new NotFoundException('Prescription not found');
    await this.mustBeDoctor(tx, auth, rx.doctorId);
    if (rx.status === PrescriptionStatus.SIGNED) throw new BadRequestException('This prescription is already signed');
    return rx;
  }

  /** Only the treating doctor can draft, edit and sign. */
  private async mustBeDoctor(tx: Tx, auth: AuthContext, doctorId: string) {
    const d = await tx.doctor.findFirst({ where: { id: doctorId, clinicId: auth.clinicId } });
    if (!d || d.userId !== auth.userId) throw new ForbiddenException('Only the treating doctor can do this');
  }
}

function maskMobile(m: string) {
  return m.length > 4 ? `${'•'.repeat(m.length - 4)}${m.slice(-4)}` : m;
}
