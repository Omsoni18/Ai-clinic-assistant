import { randomBytes } from 'crypto';
import { BadRequestException, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../common/auth';
import { fromDbDate } from '../common/time';
import { zip } from '../common/zip';
import { REACHED_PHONE } from '../whatsapp/reached';
import { PrismaService } from '../db/prisma.service';
import { withPreviews } from '../files/preview';
import { type JobRun, JobsService } from '../jobs/jobs.service';
import { StorageService } from '../storage/storage.service';
import { AppointmentStatus, WaitlistOfferStatus, WaitlistStatus } from '../../generated/prisma/enums';

const README = `This archive holds everything the clinic keeps about you.

patient.json      your details, consents, appointments, visits and prescriptions,
                  bills and payments, reminders and WhatsApp messages
prescriptions/    signed prescription PDFs
files/            X-rays, reports and other files on your record

Amounts are in rupees. Times are in Indian Standard Time (UTC+05:30) unless they end in Z (UTC).
`;

/** Deletes the files of an erased patient, for as long as it takes when storage is down. */
const DELETE_FILES_JOB = 'privacy.delete-files';

const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const rupees = (paise: number) => paise / 100;
const safe = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').trim().slice(0, 60) || 'file';

/**
 * A patient's rights under India's DPDP Act: get a copy of their data, and have it erased.
 * Owner only, and both are written to the audit log.
 *
 * Erasure removes what identifies the patient (name, number, date of birth, ABHA id, notes),
 * their WhatsApp chats, reminders, uploaded files and prescription PDFs, and cancels anything
 * upcoming. Medical and tax rules require clinics to keep treatment records and bills for years,
 * so those rows stay, no longer linked to a name or number.
 */
@Injectable()
export class PrivacyService implements OnModuleInit {
  private readonly log = new Logger(PrivacyService.name);

  constructor(private readonly db: PrismaService, private readonly storage: StorageService, private readonly audit: AuditService, private readonly jobs: JobsService) {}

  onModuleInit() {
    this.jobs.register<{ keys: string[] }>(
      DELETE_FILES_JOB,
      async (job) => {
        const left = await this.deleteFiles(job.payload.keys);
        if (left.length) throw new Error(`${left.length} files of an erased patient could not be deleted`);
      },
      async (job: JobRun<{ keys: string[] }>) => this.log.error(`Delete these files of an erased patient by hand: ${job.payload.keys.join(', ')}`),
    );
  }

  async export(auth: AuthContext, patientId: string): Promise<{ filename: string; data: Buffer }> {
    const { record, pdfs, files, name } = await this.db.tenant(auth.clinicId, async (tx) => {
      const p = await tx.patient.findFirst({
        where: { id: patientId, clinicId: auth.clinicId },
        include: {
          consents: { orderBy: { givenAt: 'asc' } },
          appointments: { orderBy: { startsAt: 'asc' }, include: { doctor: { select: { name: true } } } },
          visits: { orderBy: { createdAt: 'asc' }, include: { doctor: { select: { name: true } }, prescription: true } },
          invoices: { orderBy: { createdAt: 'asc' }, include: { payments: { include: { refunds: true } } } },
          reminders: { orderBy: { createdAt: 'asc' } },
          waitlist: { orderBy: { createdAt: 'asc' }, include: { doctor: { select: { name: true } } } },
          files: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
        },
      });
      if (!p) throw new NotFoundException('Patient not found');
      const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: auth.clinicId }, select: { name: true, address: true, phone: true, gstin: true } });
      const conversations = await tx.conversation.findMany({
        where: { clinicId: auth.clinicId, OR: [{ patientId }, ...(p.erasedAt ? [] : [{ waId: p.mobile }])] },
        include: { messages: { where: REACHED_PHONE, orderBy: { createdAt: 'asc' } } },
      });
      await this.audit.log(tx, auth, 'export', 'patient', patientId, { files: p.files.length });

      const record = {
        exportedAt: new Date().toISOString(),
        clinic,
        patient: {
          name: p.name, mobile: p.mobile, dateOfBirth: p.dob ? fromDbDate(p.dob) : null, ageYears: p.ageYears, gender: p.gender,
          language: p.language, abhaId: p.abhaId, allergies: p.allergies, chronicConditions: p.chronicConditions, notes: p.notes,
          remindersOff: p.remindersOptOut, offersAllowed: p.promoOptIn, registeredAt: p.createdAt, erasedAt: p.erasedAt,
        },
        consents: p.consents.map((c) => ({ purpose: c.purpose, scope: c.scope, givenAt: c.givenAt, withdrawnAt: c.withdrawnAt })),
        appointments: p.appointments.map((a) => ({ startsAt: a.startsAt, doctor: a.doctor.name, token: a.token, status: a.status, source: a.source, notes: a.notes })),
        visits: p.visits.map((v) => ({
          date: v.createdAt, doctor: v.doctor.name, vitals: v.vitals, complaints: v.complaints, findings: v.findings, diagnosis: v.diagnosis, notes: v.notes,
          prescription: v.prescription && {
            status: v.prescription.status, signedAt: v.prescription.signedAt, complaints: v.prescription.complaints, findings: v.prescription.findings,
            diagnosis: v.prescription.diagnosis, medicines: v.prescription.medicines, advice: v.prescription.advice, tests: v.prescription.tests,
            followUpDate: v.prescription.followUpDate ? fromDbDate(v.prescription.followUpDate) : null,
          },
        })),
        bills: p.invoices.map((i) => ({
          number: i.number, date: i.createdAt, items: i.items, subtotal: rupees(i.subtotalPaise), gst: rupees(i.gstPaise), total: rupees(i.totalPaise),
          status: i.status, cancelledAt: i.cancelledAt,
          payments: i.payments.map((pm) => ({
            method: pm.method, amount: rupees(pm.amountPaise), status: pm.status, at: pm.confirmedAt ?? pm.createdAt,
            refunds: pm.refunds.map((r) => ({ amount: rupees(r.amountPaise), reason: r.reason, status: r.status, at: r.processedAt ?? r.createdAt })),
          })),
        })),
        reminders: p.reminders.map((r) => ({ kind: r.kind, status: r.status, sentAt: r.sentAt })),
        waitlist: p.waitlist.map((w) => ({ date: fromDbDate(w.date), doctor: w.doctor.name, status: w.status, addedAt: w.createdAt })),
        files: p.files.map((f) => ({ title: f.title, kind: f.kind, type: f.mimeType, sizeBytes: f.sizeBytes, sha256: f.sha256, addedAt: f.createdAt })),
        whatsapp: conversations.map((c) => ({
          number: c.waId,
          messages: c.messages.map((m) => ({ at: m.createdAt, from: m.direction === 'IN' ? 'patient' : 'clinic', kind: m.kind, text: m.content })),
        })),
      };
      const pdfs = p.visits
        .filter((v) => v.prescription?.pdfPath)
        .map((v) => ({ key: v.prescription!.pdfPath!, name: `prescriptions/${fromDbDate(v.prescription!.signedAt ?? v.createdAt)}-${v.prescription!.id.slice(0, 8)}.pdf` }));
      const files = p.files.map((f, i) => ({
        key: f.storageKey,
        name: `files/${String(i + 1).padStart(2, '0')}-${safe(f.title)}.${EXT[f.mimeType] ?? 'bin'}`,
      }));
      return { record, pdfs, files, name: p.name };
    });

    const entries: { name: string; data: Buffer | string }[] = [
      { name: 'README.txt', data: README },
      { name: 'patient.json', data: JSON.stringify(record, null, 2) },
    ];
    for (const f of [...pdfs, ...files]) {
      try {
        entries.push({ name: f.name, data: await this.storage.get(f.key) });
      } catch (e) {
        // A missing file should not block the patient's copy of everything else.
        this.log.error(`Export ${patientId}: could not read ${f.key}: ${(e as Error).message}`);
        entries.push({ name: `${f.name}.missing.txt`, data: 'This file could not be read from storage. Please ask the clinic.' });
      }
    }
    return { filename: `patient-data-${safe(name).replace(/\s+/g, '-')}.zip`, data: zip(entries) };
  }

  async erase(auth: AuthContext, patientId: string, confirmName: string) {
    const toDelete = await this.db.tenant(auth.clinicId, async (tx) => {
      const p = await tx.patient.findFirst({ where: { id: patientId, clinicId: auth.clinicId } });
      if (!p) throw new NotFoundException('Patient not found');
      if (p.erasedAt) throw new BadRequestException('This patient’s data was already erased');
      if (confirmName.trim().toLowerCase() !== p.name.trim().toLowerCase()) {
        throw new BadRequestException('Type the patient’s name exactly to confirm');
      }
      // From here on nothing can save an answer about this patient (src/idempotency) until this is done.
      await tx.$queryRaw`SELECT 1 FROM patients WHERE id = ${patientId}::uuid FOR NO KEY UPDATE`;
      const now = new Date();
      const files = await tx.patientFile.findMany({ where: { clinicId: auth.clinicId, patientId }, select: { storageKey: true } });
      const rxs = await tx.prescription.findMany({ where: { clinicId: auth.clinicId, patientId, pdfPath: { not: null } }, select: { pdfPath: true } });

      // Chats: removed unless family members still use the same number, in which case the
      // chat is only unlinked from this patient.
      const sharing = await tx.patient.count({ where: { clinicId: auth.clinicId, mobile: p.mobile, id: { not: patientId }, erasedAt: null } });
      // Messages still waiting to be sent or answered; with a shared number only the ones about this
      // patient. Goes first: it waits for a job that is saving something now, which is then removed below.
      const waiting = { clinicId: auth.clinicId, OR: [{ patientId }, ...(sharing ? [] : [{ subject: p.mobile }])] };
      const unsent = (await tx.job.findMany({ where: { ...waiting, dedupeKey: { startsWith: 'send:' } }, select: { dedupeKey: true } })).map((j) => j.dedupeKey!.slice(5));
      await tx.job.deleteMany({ where: waiting });
      await tx.message.updateMany({ where: { id: { in: unsent }, status: 'queued' }, data: { status: 'failed' } });
      const convs = await tx.conversation.findMany({
        where: { clinicId: auth.clinicId, OR: [{ patientId }, ...(sharing ? [] : [{ waId: p.mobile }])] },
        select: { id: true, waId: true },
      });
      const own = convs.filter((c) => !sharing || c.waId !== p.mobile).map((c) => c.id);
      if (own.length) {
        await tx.message.deleteMany({ where: { conversationId: { in: own } } });
        await tx.conversation.deleteMany({ where: { id: { in: own } } });
      }
      await tx.conversation.updateMany({ where: { clinicId: auth.clinicId, patientId }, data: { patientId: null } });

      await tx.reminder.deleteMany({ where: { clinicId: auth.clinicId, patientId } });
      // Answers kept for repeated requests that show this patient; the keys stay, so nothing is done twice.
      await tx.idempotencyKey.updateMany({ where: { clinicId: auth.clinicId, patientId }, data: { response: null } });
      await tx.appointment.updateMany({
        where: { clinicId: auth.clinicId, patientId, status: AppointmentStatus.BOOKED, startsAt: { gte: now } },
        data: { status: AppointmentStatus.CANCELLED, notes: 'Cancelled: patient data erased' },
      });
      await tx.appointment.updateMany({ where: { clinicId: auth.clinicId, patientId }, data: { notes: null } });
      const entries = await tx.waitlistEntry.findMany({ where: { clinicId: auth.clinicId, patientId }, select: { id: true } });
      await tx.waitlistOffer.updateMany({ where: { entryId: { in: entries.map((e) => e.id) }, status: WaitlistOfferStatus.OPEN }, data: { status: WaitlistOfferStatus.GONE } });
      await tx.waitlistEntry.updateMany({ where: { clinicId: auth.clinicId, patientId, status: WaitlistStatus.WAITING }, data: { status: WaitlistStatus.CLOSED, closedReason: 'Patient data erased' } });
      await tx.waitlistEntry.updateMany({ where: { clinicId: auth.clinicId, patientId }, data: { note: null } });
      await tx.consent.updateMany({ where: { clinicId: auth.clinicId, patientId, withdrawnAt: null }, data: { withdrawnAt: now } });
      await tx.patientFile.updateMany({ where: { clinicId: auth.clinicId, patientId, deletedAt: null }, data: { deletedAt: now, deletedById: auth.userId } });
      await tx.patientFile.updateMany({ where: { clinicId: auth.clinicId, patientId }, data: { title: 'Erased' } });
      // Prescriptions stay for the legally required period; the voice transcript and the PDF
      // (which prints the name) go.
      await tx.prescription.updateMany({ where: { clinicId: auth.clinicId, patientId }, data: { pdfPath: null, transcript: null } });

      await tx.patient.update({
        where: { id: patientId },
        data: {
          name: 'Erased patient',
          mobile: `erased-${randomBytes(6).toString('hex')}`,
          dob: null,
          ageYears: null,
          gender: null,
          abhaId: null,
          notes: null,
          familyGroupId: null,
          remindersOptOut: true,
          promoOptIn: false,
          erasedAt: now,
        },
      });
      await this.audit.log(tx, auth, 'erase', 'patient', patientId, {
        files: files.length, prescriptionPdfs: rxs.length, conversationsRemoved: own.length, keptForLaw: ['visits', 'prescriptions', 'bills'],
      });
      const keys = [...files.map((f) => withPreviews(f.storageKey)), ...rxs.map((r) => [r.pdfPath!])];
      // In case the deletion below fails or is cut off. Deleting a file twice does no harm.
      if (keys.length) await this.jobs.enqueue(tx, { clinicId: auth.clinicId, kind: DELETE_FILES_JOB, payload: { keys: keys.flat() }, delaySeconds: 60, maxAttempts: 200 });
      return keys;
    });

    // The database is committed first; then the bytes go. What fails here is tried again by the job.
    const left = new Set(await this.deleteFiles(toDelete.flat()));
    return { erased: true, filesDeleted: toDelete.filter((copies) => !copies.some((k) => left.has(k))).length };
  }

  /** Returns the ones that could not be deleted. */
  private async deleteFiles(keys: string[]) {
    const left: string[] = [];
    for (const key of keys) {
      await this.storage.delete(key).catch((e) => {
        left.push(key);
        this.log.error(`Could not delete ${key} of an erased patient: ${(e as Error).message}`);
      });
    }
    return left;
  }
}
