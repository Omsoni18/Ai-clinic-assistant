import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { PrismaService, type Tx } from '../db/prisma.service';
import { type JobRun, JobsService, PermanentJobError } from '../jobs/jobs.service';
import { dbDate, istDate } from '../common/time';
import { AppointmentStatus, MessageAuthor, MessageDirection, PrescriptionStatus, ReminderKind, ReminderStatus } from '../../generated/prisma/enums';
import { wantsKind } from '../reminders/settings';
import { type Outgoing, WhatsAppSender } from './whatsapp.sender';

interface QueuedSend { messageId: string; waId: string; msg: Outgoing; patientId?: string; reminderId?: string }

/** Stores every outgoing WhatsApp message against its conversation, then sends it. */
@Injectable()
export class MessagingService implements OnModuleInit {
  private readonly log = new Logger(MessagingService.name);

  constructor(private readonly db: PrismaService, private readonly sender: WhatsAppSender, private readonly jobs: JobsService) {}

  onModuleInit() {
    this.jobs.register<QueuedSend>('whatsapp.send', (job) => this.deliverQueued(job), (job, e) => this.gaveUp(job, e));
  }

  /**
   * Stores a message and leaves the sending to the job queue, all in the caller's transaction: the
   * message goes out exactly when the change it is about was saved, and is tried again if WhatsApp
   * is down. Call jobs.kick() after the transaction. Returns false (nothing queued) for a paused clinic.
   */
  async queue(tx: Tx, clinicId: string, waId: string, msg: Outgoing, o: { author?: MessageAuthor; patientId?: string; reminderId?: string } = {}): Promise<boolean> {
    const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { suspendedAt: true } });
    if (clinic.suspendedAt) return false;
    const message = await this.store(tx, clinicId, waId, msg, o.author ?? MessageAuthor.SYSTEM, o.patientId);
    await this.jobs.enqueue(tx, {
      clinicId, kind: 'whatsapp.send', subject: waId, patientId: o.patientId, dedupeKey: `send:${message.id}`,
      payload: { messageId: message.id, waId, msg, patientId: o.patientId, reminderId: o.reminderId } satisfies QueuedSend,
    });
    return true;
  }

  private async deliverQueued({ clinicId, payload: p }: JobRun<QueuedSend>) {
    const found = await this.db.tenant(clinicId, async (tx) => ({
      message: await tx.message.findUnique({ where: { id: p.messageId }, select: { status: true } }),
      clinic: await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { whatsappPhoneNumberId: true, suspendedAt: true } }),
      outdated: await this.outdated(tx, p),
    }));
    // Erased meanwhile, or sent by an earlier try that was cut off before it could say so.
    if (!found.message || found.message.status !== 'queued') return;
    if (found.clinic.suspendedAt) throw new PermanentJobError("Clinic's account is paused; WhatsApp messages are not sent");
    if (found.outdated) {
      this.log.log(`Message ${p.messageId} not sent: ${found.outdated}`);
      return this.markFailed(clinicId, p, found.outdated);
    }
    // WhatsApp has no way to recognise a repeated message. If this server dies between the next two
    // steps the patient gets it twice, which is better than not at all.
    const waMessageId = await this.sender.send(found.clinic.whatsappPhoneNumberId, p.waId, p.msg);
    await this.db.tenant(clinicId, async (tx) => {
      await tx.message.updateMany({ where: { id: p.messageId }, data: { status: 'sent', waMessageId } });
      if (p.reminderId) await tx.reminder.updateMany({ where: { id: p.reminderId }, data: { status: ReminderStatus.SENT, sentAt: new Date() } });
    });
  }

  /** Why a waiting message should no longer go out, or null. Things may have changed since it was queued. */
  private async outdated(tx: Tx, p: QueuedSend): Promise<string | null> {
    if (p.patientId) {
      const patient = await tx.patient.findUnique({ where: { id: p.patientId }, select: { mobile: true, erasedAt: true, remindersOptOut: true } });
      if (!patient || patient.erasedAt || patient.mobile !== p.waId) return "the patient's number changed";
      if (p.reminderId && patient.remindersOptOut) return 'the patient turned reminders off';
    }
    if (!p.reminderId) return null;
    const r = await tx.reminder.findUnique({ where: { id: p.reminderId }, include: { appointment: true, prescription: true, clinic: { select: { reminderSettings: true } } } });
    if (!r) return 'the reminder was removed';
    if (!wantsKind(r.clinic.reminderSettings, r.kind)) return 'the clinic turned these reminders off';
    // Moving an appointment cancels the old one, so this covers a new time too.
    if (r.appointment && (r.appointment.status !== AppointmentStatus.BOOKED || r.appointment.startsAt < new Date())) return 'the appointment changed or is over';
    if (r.prescription) {
      const today = dbDate(istDate());
      const upcoming = r.kind === ReminderKind.FOLLOW_UP;
      const { status, followUpDate, signedAt } = r.prescription;
      if (status !== PrescriptionStatus.SIGNED || !followUpDate || (upcoming && followUpDate < today)) return 'the follow-up changed or is over';
      const booked = await tx.appointment.count({
        where: { patientId: r.patientId, status: { not: AppointmentStatus.CANCELLED }, ...(upcoming ? { date: { gte: today } } : { createdAt: { gt: signedAt ?? r.createdAt } }) },
      });
      if (booked) return 'a visit was booked';
    }
    return null;
  }

  private gaveUp({ clinicId, payload }: JobRun<QueuedSend>, e: Error) {
    return this.markFailed(clinicId, payload, e.message);
  }

  private async markFailed(clinicId: string, p: QueuedSend, error: string) {
    await this.db.tenant(clinicId, async (tx) => {
      await tx.message.updateMany({ where: { id: p.messageId }, data: { status: 'failed' } });
      if (p.reminderId) await tx.reminder.updateMany({ where: { id: p.reminderId }, data: { status: ReminderStatus.FAILED, error: error.slice(0, 300) } });
    });
  }

  private async store(tx: Tx, clinicId: string, waId: string, msg: Outgoing, author: MessageAuthor, patientId?: string) {
    const conv = await this.conversation(tx, clinicId, waId, patientId);
    const message = await tx.message.create({
      data: {
        clinicId,
        conversationId: conv.id,
        direction: MessageDirection.OUT,
        author,
        kind: msg.kind,
        content: msg.kind === 'document' ? (msg.caption ?? msg.filename) : msg.text,
        payload: msg.kind === 'text' ? undefined : (msg as object),
        status: 'queued',
      },
    });
    await tx.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date() } });
    return message;
  }

  async conversation(tx: Tx, clinicId: string, waId: string, patientId?: string) {
    await this.jobs.assertNotRemoved(tx, waId);
    return tx.conversation.upsert({
      where: { clinicId_waId: { clinicId, waId } },
      create: { clinicId, waId, patientId },
      update: patientId ? { patientId } : {},
    });
  }

  /** `about`: other patients the message may tell of. It goes out only while all of them are on this number. */
  async send(clinicId: string, waId: string, msg: Outgoing, author: MessageAuthor = MessageAuthor.AI, patientId?: string, about: string[] = []) {
    const { message, phoneNumberId } = await this.db.tenant(clinicId, async (tx) => {
      const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { whatsappPhoneNumberId: true, suspendedAt: true } });
      if (clinic.suspendedAt) throw new Error("Clinic's account is paused; WhatsApp messages are not sent");
      // The clinic may have corrected the number since this message was prepared.
      const ids = [...new Set(patientId ? [patientId, ...about] : about)];
      if (ids.length && (await tx.patient.count({ where: { id: { in: ids }, mobile: waId } })) !== ids.length) throw new Error("The patient's number changed");
      const message = await this.store(tx, clinicId, waId, msg, author, patientId);
      return { message, phoneNumberId: clinic.whatsappPhoneNumberId };
    });

    let status = 'sent';
    let waMessageId: string | null = null;
    try {
      waMessageId = await this.sender.send(phoneNumberId, waId, msg);
    } catch (e) {
      status = 'failed';
      this.log.error(`Message ${message.id} failed: ${(e as Error).message}`);
    }
    await this.db.tenant(clinicId, (tx) => tx.message.update({ where: { id: message.id }, data: { status, waMessageId } }));
    if (status === 'failed') throw new Error('WhatsApp message could not be sent');
    return { ...message, status, waMessageId };
  }

  sendText(clinicId: string, waId: string, text: string, author: MessageAuthor = MessageAuthor.AI) {
    return this.send(clinicId, waId, { kind: 'text', text }, author);
  }

  sendDocument(clinicId: string, waId: string, doc: { url: string; filename: string; caption?: string }, patientId?: string) {
    return this.send(clinicId, waId, { kind: 'document', ...doc }, MessageAuthor.SYSTEM, patientId);
  }
}
