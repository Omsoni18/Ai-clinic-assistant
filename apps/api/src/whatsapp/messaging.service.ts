import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { PrismaService, type Tx } from '../db/prisma.service';
import { type JobRun, JobsService, PermanentJobError } from '../jobs/jobs.service';
import { MessageAuthor, MessageDirection, ReminderStatus } from '../../generated/prisma/enums';
import { type Outgoing, WhatsAppSender } from './whatsapp.sender';

interface QueuedSend { messageId: string; waId: string; msg: Outgoing; reminderId?: string }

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
      clinicId, kind: 'whatsapp.send', subject: waId, dedupeKey: `send:${message.id}`,
      payload: { messageId: message.id, waId, msg, reminderId: o.reminderId } satisfies QueuedSend,
    });
    return true;
  }

  private async deliverQueued({ clinicId, payload: p }: JobRun<QueuedSend>) {
    const found = await this.db.tenant(clinicId, async (tx) => ({
      message: await tx.message.findUnique({ where: { id: p.messageId }, select: { status: true } }),
      clinic: await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { whatsappPhoneNumberId: true, suspendedAt: true } }),
    }));
    // Erased meanwhile, or sent by an earlier try that was cut off before it could say so.
    if (!found.message || found.message.status !== 'queued') return;
    if (found.clinic.suspendedAt) throw new PermanentJobError("Clinic's account is paused; WhatsApp messages are not sent");
    const waMessageId = await this.sender.send(found.clinic.whatsappPhoneNumberId, p.waId, p.msg);
    await this.db.tenant(clinicId, async (tx) => {
      await tx.message.updateMany({ where: { id: p.messageId }, data: { status: 'sent', waMessageId } });
      if (p.reminderId) await tx.reminder.updateMany({ where: { id: p.reminderId }, data: { status: ReminderStatus.SENT, sentAt: new Date() } });
    });
  }

  private async gaveUp({ clinicId, payload: p }: JobRun<QueuedSend>, e: Error) {
    await this.db.tenant(clinicId, async (tx) => {
      await tx.message.updateMany({ where: { id: p.messageId }, data: { status: 'failed' } });
      if (p.reminderId) await tx.reminder.updateMany({ where: { id: p.reminderId }, data: { status: ReminderStatus.FAILED, error: e.message.slice(0, 300) } });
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

  conversation(tx: Tx, clinicId: string, waId: string, patientId?: string) {
    return tx.conversation.upsert({
      where: { clinicId_waId: { clinicId, waId } },
      create: { clinicId, waId, patientId },
      update: patientId ? { patientId } : {},
    });
  }

  async send(clinicId: string, waId: string, msg: Outgoing, author: MessageAuthor = MessageAuthor.AI, patientId?: string) {
    const { message, phoneNumberId } = await this.db.tenant(clinicId, async (tx) => {
      const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { whatsappPhoneNumberId: true, suspendedAt: true } });
      if (clinic.suspendedAt) throw new Error("Clinic's account is paused; WhatsApp messages are not sent");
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
