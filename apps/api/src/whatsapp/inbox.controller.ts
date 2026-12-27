import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Auth, type AuthContext, Roles } from '../common/auth';
import { pageArgs, pageQuery, sendPage } from '../common/paging';
import { mobileSchema, parse } from '../common/validate';
import { PrismaService } from '../db/prisma.service';
import { ConversationMode, MessageAuthor, Role } from '../../generated/prisma/enums';
import { BotService } from './bot.service';
import { MessagingService } from './messaging.service';
import { MINUTE, RateLimit } from '../security/rate-limit.guard';

/** An open chat shows its latest messages, oldest of them on top. */
const LATEST = { orderBy: { createdAt: 'desc' }, take: 200 } as const;
const oldestFirst = <T extends { messages: unknown[] }>(c: T): T => ({ ...c, messages: [...c.messages].reverse() });

/** Front-desk WhatsApp inbox, plus the simulator used before the clinic's number is connected. */
@Controller('whatsapp')
export class InboxController {
  constructor(private readonly db: PrismaService, private readonly messaging: MessagingService, private readonly bot: BotService) {}

  @Roles(Role.RECEPTIONIST) @Get('conversations')
  async list(@Auth() auth: AuthContext, @Query() q: unknown, @Res({ passthrough: true }) res: Response) {
    const { alerts, ...page } = parse(pageQuery(50).extend({ alerts: z.string().optional() }), q);
    const rows = await this.db.tenant(auth.clinicId, (tx) =>
      tx.conversation.findMany({
        where: { clinicId: auth.clinicId, ...(alerts === 'true' ? { alert: { not: null } } : {}) },
        orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
        ...pageArgs(page),
        include: {
          patient: { select: { id: true, name: true } },
          messages: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
      }),
    );
    return sendPage(res, rows, page);
  }

  @Roles(Role.RECEPTIONIST) @Get('conversations/:id')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tenant(auth.clinicId, async (tx) =>
      oldestFirst(await tx.conversation.findFirstOrThrow({
        where: { id, clinicId: auth.clinicId },
        include: { patient: { select: { id: true, name: true } }, messages: LATEST },
      })),
    );
  }

  /** Staff reply. The chat switches to staff mode so the AI stops answering. */
  @RateLimit('wa-reply', 150, 10 * MINUTE)
  @Roles(Role.RECEPTIONIST) @Post('conversations/:id/reply')
  async reply(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { text } = parse(z.object({ text: z.string().min(1).max(4000) }), body);
    const conv = await this.db.tenant(auth.clinicId, (tx) =>
      tx.conversation.update({ where: { id, clinicId: auth.clinicId }, data: { mode: ConversationMode.HUMAN, alert: null } }),
    );
    return this.messaging.sendText(auth.clinicId, conv.waId, text, MessageAuthor.STAFF);
  }

  /** Give the chat back to the AI receptionist and clear its alert. */
  @Roles(Role.RECEPTIONIST) @Post('conversations/:id/release')
  release(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tenant(auth.clinicId, (tx) =>
      tx.conversation.update({
        where: { id, clinicId: auth.clinicId },
        data: { mode: ConversationMode.BOT, alert: null, failedAttempts: 0 },
      }),
    );
  }

  @Roles(Role.RECEPTIONIST) @Post('conversations/:id/clear-alert')
  clear(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tenant(auth.clinicId, (tx) => tx.conversation.update({ where: { id, clinicId: auth.clinicId }, data: { alert: null } }));
  }

  /**
   * Simulator: pretend to be a patient messaging the clinic. Runs the same pipeline as the
   * real webhook and returns the conversation afterwards.
   */
  @RateLimit('simulator', 100, 10 * MINUTE)
  @Roles(Role.RECEPTIONIST, Role.DOCTOR) @Post('simulator')
  async simulate(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(
      z.object({
        from: mobileSchema,
        name: z.string().optional(),
        text: z.string().max(4000).optional(),
        choice: z.object({ id: z.string(), title: z.string() }).optional(),
        /** A recorded voice note, base64. Same checks and transcription as a real WhatsApp voice note. */
        audio: z.object({ data: z.string().max(1_500_000), mimeType: z.string().max(60) }).optional(),
      }).refine((x) => x.text || x.choice || x.audio, 'Send text, a choice or a voice note'),
      body,
    );
    await this.bot.handle({
      clinicId: auth.clinicId, waId: input.from, profileName: input.name, text: input.text, choice: input.choice,
      audio: input.audio ? { mediaId: `sim-${Date.now()}`, mimeType: input.audio.mimeType, data: input.audio.data } : undefined,
    });
    return this.db.tenant(auth.clinicId, async (tx) =>
      oldestFirst(await tx.conversation.findUniqueOrThrow({
        where: { clinicId_waId: { clinicId: auth.clinicId, waId: input.from } },
        include: { messages: LATEST },
      })),
    );
  }

  @Roles(Role.RECEPTIONIST, Role.DOCTOR) @Get('simulator')
  simulatorThread(@Auth() auth: AuthContext, @Query('from') from: string) {
    const waId = parse(mobileSchema, from);
    return this.db.tenant(auth.clinicId, async (tx) => {
      const conv = await tx.conversation.findUnique({
        where: { clinicId_waId: { clinicId: auth.clinicId, waId } },
        include: { messages: LATEST },
      });
      return conv ? oldestFirst(conv) : { waId, messages: [], mode: ConversationMode.BOT, alert: null };
    });
  }
}
