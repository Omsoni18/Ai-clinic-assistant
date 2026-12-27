import { Body, Controller, ForbiddenException, Get, HttpCode, Logger, Post, Query, Req, Res } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import type { Request, Response } from 'express';
import { Public } from '../common/auth';
import { env } from '../config/env';
import { PrismaService } from '../db/prisma.service';
import { JobsService } from '../jobs/jobs.service';
import { INBOUND_JOB, type Inbound } from './bot.service';

interface CloudWebhook {
  entry?: {
    changes?: {
      value?: {
        metadata?: { phone_number_id?: string };
        contacts?: { wa_id: string; profile?: { name?: string } }[];
        messages?: {
          id: string;
          from: string;
          type: string;
          text?: { body: string };
          interactive?: { button_reply?: { id: string; title: string }; list_reply?: { id: string; title: string } };
          button?: { payload: string; text: string };
          audio?: { id: string; mime_type: string };
        }[];
        statuses?: { id: string; status: string }[];
      };
    }[];
  }[];
}

/** Meta WhatsApp Cloud API webhook. Configure its URL as {API_PUBLIC_URL}/whatsapp/webhook. */
@Controller('whatsapp/webhook')
export class WebhookController {
  private readonly log = new Logger(WebhookController.name);

  constructor(private readonly db: PrismaService, private readonly jobs: JobsService) {}

  @Public() @Get()
  verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') token: string, @Query('hub.challenge') challenge: string, @Res() res: Response) {
    // Meta's challenge is echoed back as plain text (never HTML), and only for the real token.
    // The example value "change-me" never counts, so a forgotten setting cannot be guessed.
    const expected = env.whatsappVerifyToken;
    const sent = Buffer.from(typeof token === 'string' ? token : '');
    const want = Buffer.from(expected);
    const tokenOk = !!expected && expected !== 'change-me' && sent.length === want.length && timingSafeEqual(sent, want);
    if (mode === 'subscribe' && tokenOk && typeof challenge === 'string' && /^[\w-]{1,200}$/.test(challenge)) {
      res.status(200).type('text/plain').send(challenge);
      return;
    }
    res.sendStatus(403);
  }

  @Public() @Post() @HttpCode(200)
  async receive(@Req() req: Request & { rawBody?: Buffer }, @Body() body: CloudWebhook) {
    this.checkSignature(req);
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const v = change.value;
        const phoneNumberId = v?.metadata?.phone_number_id;
        if (!v || !phoneNumberId) continue;
        // Routing an incoming message to its clinic is the one lookup that must cross clinics.
        const clinic = await this.db.system((tx) =>
          tx.clinic.findUnique({ where: { whatsappPhoneNumberId: phoneNumberId }, select: { id: true } }),
        );
        if (!clinic) {
          this.log.warn(`Webhook for unknown phone_number_id ${phoneNumberId}`);
          continue;
        }
        for (const s of v.statuses ?? []) {
          await this.db.tenant(clinic.id, (tx) => tx.message.updateMany({ where: { waMessageId: s.id }, data: { status: s.status } }));
        }
        for (const msg of v.messages ?? []) {
          const inbound: Inbound = {
            clinicId: clinic.id,
            waId: msg.from,
            profileName: v.contacts?.find((c) => c.wa_id === msg.from)?.profile?.name,
            waMessageId: msg.id,
          };
          const choice = msg.interactive?.button_reply ?? msg.interactive?.list_reply;
          if (msg.type === 'text') inbound.text = msg.text?.body;
          else if (choice) inbound.choice = choice;
          else if (msg.type === 'button' && msg.button) inbound.choice = { id: msg.button.payload, title: msg.button.text };
          else if (msg.type === 'audio' && msg.audio) inbound.audio = { mediaId: msg.audio.id, mimeType: msg.audio.mime_type };
          else inbound.text = `[${msg.type} message]`;
          // Saved before Meta is answered, so a restart cannot lose it; the bot runs in the background.
          await this.db.tenant(clinic.id, (tx) => this.jobs.enqueue(tx, {
            clinicId: clinic.id, kind: INBOUND_JOB, payload: inbound, dedupeKey: `wa:${msg.id}`, subject: msg.from,
          }));
        }
      }
    }
    this.jobs.kick();
    return { ok: true };
  }

  private checkSignature(req: Request & { rawBody?: Buffer }) {
    // Without a secret nothing can be verified, so the webhook is off (the simulator does not use it).
    if (!env.whatsappAppSecret) throw new ForbiddenException('Webhook disabled: WHATSAPP_APP_SECRET is not set');
    const header = req.headers['x-hub-signature-256'];
    const expected = `sha256=${createHmac('sha256', env.whatsappAppSecret).update(req.rawBody ?? Buffer.alloc(0)).digest('hex')}`;
    if (typeof header !== 'string' || header.length !== expected.length || !timingSafeEqual(Buffer.from(header), Buffer.from(expected))) {
      throw new ForbiddenException('Bad signature');
    }
  }
}
