import { Injectable, Logger } from '@nestjs/common';
import { PrismaService, type Tx } from '../db/prisma.service';
import { MessageAuthor, MessageDirection } from '../../generated/prisma/enums';
import { type Outgoing, WhatsAppSender } from './whatsapp.sender';

/** Stores every outgoing WhatsApp message against its conversation, then sends it. */
@Injectable()
export class MessagingService {
  private readonly log = new Logger(MessagingService.name);

  constructor(private readonly db: PrismaService, private readonly sender: WhatsAppSender) {}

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
