import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { safeHttpUrl } from '../common/safe-url';
import { ThinkingLevel, type Content, type FunctionDeclaration, type Part } from '@google/genai';
import { blockReason, GeminiService, modelTurn, textOf } from '../ai/gemini.service';
import { describeAiError } from '../ai/ai-error';
import { AppointmentsService } from '../appointments/appointments.service';
import { addDays, fromDbDate, istDate, istTime } from '../common/time';
import { contactOnly } from '../portal/contact-only';
import { lockNumber, optWord, wantsSilence } from './opt-out';
import { REACHED_PHONE } from './reached';
import { PrismaService, type Tx } from '../db/prisma.service';
import { AppointmentSource, AppointmentStatus, ConversationMode, MessageAuthor, MessageDirection, PrescriptionStatus } from '../../generated/prisma/enums';
import type { Message } from '../../generated/prisma/client';
import { BillingService, rupees } from '../billing/billing.service';
import { ConsultationsLinks } from './consultations-links';
import { WaitlistService } from '../waitlist/waitlist.service';
import { MessagingService } from './messaging.service';
import { detectSafety, emergencyReply, handoffReply, selfHarmReply, voiceNoteReply } from './safety';
import { AI_MEDICAL_POLICY, checkReply, classifyRequest, refusal, replyLang, type PolicyHit } from '../ai/medical-policy';
import { PolicyLogService, REPEAT_LIMIT } from '../ai/policy-log.service';
import { SttService } from '../ai/stt.service';
import { JobsService } from '../jobs/jobs.service';
import { RateLimitService } from '../security/rate-limit.service';
import { StorageService } from '../storage/storage.service';
import { env } from '../config/env';
import { downloadWhatsAppMedia, heardReply, validateVoiceNote } from './voice-notes';
import type { Choice } from './whatsapp.sender';
import { dayLabel, lang, REPLY, timeLabel } from '../reminders/reminder-texts';
import { businessNote, specialtyLabel } from '../clinics/specialties';

/** The job that answers one incoming WhatsApp message. */
export const INBOUND_JOB = 'whatsapp.inbound';

export interface Inbound {
  clinicId: string;
  /** Sender's WhatsApp number, digits only with country code */
  waId: string;
  profileName?: string;
  text?: string;
  choice?: { id: string; title: string };
  /** A voice note. `data` (base64) is only set by the in-app simulator; real ones are fetched by media id. */
  audio?: { mediaId: string; mimeType: string; data?: string };
  waMessageId?: string;
}

const MAX_FAILED = 2;
const MAX_TOOL_ROUNDS = 8;
const HISTORY = 20;
const BOT_AI_PER_10_MIN = 40;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const RULES = `You are the WhatsApp receptionist for an Indian clinic. You talk to patients and their
families on the clinic's WhatsApp number.

You can: share timings, fees, address and location; book, reschedule and cancel appointments;
tell a patient their token and queue position; send a signed prescription the patient asks for;
share what is due on their bill with a payment link (get_bill). Never say a payment went through:
only the clinic's system confirms payments, and it sends the receipt itself.

You must not give medical advice of any kind: no diagnosis, no opinion on symptoms, no medicine,
dose, supplement or home-remedy suggestions, no tests or treatments, no interpretation of reports,
and never tell anyone to start, stop or change a medicine. If a patient describes symptoms or asks
a medical question, say you cannot recommend medicines, dosages, diagnoses or treatments (in their
language) and offer to book an appointment with the doctor.

How to work:
- Reply in the language and script the patient uses (English, Hindi in Devanagari, Hinglish in
  Latin script, Gujarati, or another Indian language). Keep replies short and warm, like a good
  front-desk person. No markdown headings; WhatsApp supports *bold* only.
- Use the tools for every fact about slots, bookings and queues. Never invent a time, token,
  fee or doctor.
- When the patient has to pick from options (doctor, date, time slot, which family member, yes/no),
  call offer_choices with up to 10 options and do not also write the list in text.
- Before booking for a new patient, ask for their name and age, then call register_patient.
  If several patients share this number, ask which person the booking is for.
- After booking, confirm the doctor, date, time and token number, and include the address and map
  link if the clinic has them.
- Today's date and the clinic details are in the context below. Interpret "kal" as tomorrow and
  "parso" as the day after tomorrow. Times are Indian Standard Time.
- Reminder buttons: "rem:resched:<appointment id>" means the patient wants a new time for that
  appointment (offer days and slots, then reschedule it); "rem:book:<prescription id>" means they
  want to book the follow-up the doctor asked for (same doctor).
- If the day the patient wants is full (get_slots returns none), offer another day, or offer to add
  them to that day's waitlist (join_waitlist). Say clearly that the waitlist is not a booking: if a
  time opens up they get a WhatsApp message and must tap "Book it" to take it. They can leave the
  waitlist any time (leave_waitlist).
- If you cannot understand or cannot do what is asked, call cannot_help. If the patient asks for a
  person, or the request needs staff (billing disputes, reports, complaints), call handoff_to_staff.

${AI_MEDICAL_POLICY}`;

const tools: FunctionDeclaration[] = [
  tool('find_open_days', 'Dates in the next 7 days on which the doctor still has free slots, with the first free time.', {
    doctor_id: { type: 'string' },
  }),
  tool('get_slots', 'Free appointment times for one doctor on one date (YYYY-MM-DD).', {
    doctor_id: { type: 'string' },
    date: { type: 'string', description: 'YYYY-MM-DD' },
  }),
  tool('register_patient', 'Create a patient record for someone using this WhatsApp number. Returns patient_id.', {
    name: { type: 'string' },
    age_years: { type: ['integer', 'null'] },
    gender: { type: ['string', 'null'], enum: ['male', 'female', 'other', null] },
  }),
  tool('book_appointment', 'Book a slot returned by get_slots for a patient on this number.', {
    patient_id: { type: 'string' },
    doctor_id: { type: 'string' },
    starts_at: { type: 'string', description: 'The slot startsAt value exactly as returned by get_slots' },
  }),
  tool('list_appointments', 'Upcoming booked appointments for patients on this number.', {}),
  tool('cancel_appointment', 'Cancel an upcoming appointment.', { appointment_id: { type: 'string' } }),
  tool('reschedule_appointment', 'Move an upcoming appointment to a new slot from get_slots.', {
    appointment_id: { type: 'string' },
    new_starts_at: { type: 'string' },
  }),
  tool('queue_status', "Token number and how many patients are ahead for today's appointment.", {
    appointment_id: { type: 'string' },
  }),
  tool('send_latest_prescription', 'Send the latest signed prescription PDF for a patient on this number.', {
    patient_id: { type: 'string' },
  }),
  tool('offer_choices', 'Show the patient tap-to-choose options. This becomes your reply message.', {
    text: { type: 'string', description: 'Message shown above the options' },
    choices: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Short id you will recognise when tapped, e.g. slot:2026-12-14T09:30:00+05:30' },
          title: { type: 'string', description: 'At most 24 characters' },
          description: { type: ['string', 'null'] },
        },
        required: ['id', 'title', 'description'],
        additionalProperties: false,
      },
    },
  }),
  tool('join_waitlist', 'Put a patient on this number on the waitlist for a doctor on a full day (YYYY-MM-DD).', {
    patient_id: { type: 'string' },
    doctor_id: { type: 'string' },
    date: { type: 'string', description: 'YYYY-MM-DD' },
  }),
  tool('leave_waitlist', 'Take a patient on this number off a waitlist.', { waitlist_id: { type: 'string' } }),
  tool('get_bill', "Unpaid bills of the patients on this number, and a secure link to pay the newest one online (UPI or card). Send the link exactly as returned.", {}),
  tool('handoff_to_staff', 'Hand the chat to clinic staff. Use when the patient asks for a person or needs something you cannot do.', {
    reason: { type: 'string' },
  }),
  tool('cannot_help', "Record that you could not understand or do what the patient asked. After 2, the chat goes to staff.", {
    reason: { type: 'string' },
  }),
];

function tool(name: string, description: string, properties: Record<string, unknown>): FunctionDeclaration {
  return {
    name,
    description,
    parametersJsonSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
  };
}

interface TurnState {
  choices?: { text: string; choices: Choice[] };
  handedOff?: string;
  booked?: boolean;
  documentSent?: boolean;
  /** Everyone on this number whose details the assistant was given: the reply may tell of them. */
  patients: Set<string>;
}

@Injectable()
export class BotService implements OnModuleInit {
  private readonly log = new Logger(BotService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly gemini: GeminiService,
    private readonly appts: AppointmentsService,
    private readonly messaging: MessagingService,
    private readonly links: ConsultationsLinks,
    private readonly billing: BillingService,
    private readonly waitlist: WaitlistService,
    private readonly policy: PolicyLogService,
    private readonly stt: SttService,
    private readonly storage: StorageService,
    private readonly jobs: JobsService,
    private readonly limits: RateLimitService,
  ) {}

  onModuleInit() {
    this.jobs.register<Inbound>(
      INBOUND_JOB,
      (job) => this.handle(job.payload, job.attempt > 1),
      async (job) => {
        const conv = await this.db.tenant(job.clinicId, (tx) => this.messaging.conversation(tx, job.clinicId, job.payload.waId));
        await this.flag(job.clinicId, conv.id, 'A message could not be answered automatically');
      },
    );
  }

  /**
   * `again` is set when an earlier try of the same message failed or was cut off. Safety replies
   * are repeated then, but the assistant is not run a second time, because it may already have
   * booked something: staff are asked to look instead.
   */
  async handle(m: Inbound, again = false): Promise<void> {
    let text = m.choice ? m.choice.title : (m.text ?? '');
    const stored = await this.db.tenant(m.clinicId, async (tx) => {
      const known = m.waMessageId ? await tx.message.findUnique({ where: { waMessageId: m.waMessageId } }) : null;
      if (known && !again) return null; // webhook retry
      const conv = await this.messaging.conversation(tx, m.clinicId, m.waId);
      if (known) {
        const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: m.clinicId } });
        return { conv, clinic, messageId: known.id, content: known.content };
      }
      const msg = await tx.message.create({
        data: {
          clinicId: m.clinicId,
          conversationId: conv.id,
          direction: MessageDirection.IN,
          author: MessageAuthor.PATIENT,
          kind: m.audio ? 'audio' : m.choice ? 'interactive' : 'text',
          content: m.audio ? '[voice note]' : text,
          payload: m.choice ? { choice: m.choice } : m.audio ? { audio: { mediaId: m.audio.mediaId, mimeType: m.audio.mimeType } } : undefined,
          waMessageId: m.waMessageId,
        },
      });
      await tx.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date() } });
      const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: m.clinicId } });
      return { conv, clinic, messageId: msg.id, content: null };
    });
    if (!stored) return;
    const { conv, clinic, messageId } = stored;
    const resumed = stored.content !== null;
    // A paused clinic keeps the message for its inbox but sends nothing back.
    if (clinic.suspendedAt) return;

    if (m.audio && resumed && stored.content !== '[voice note]') {
      text = stored.content!.replace(/^\[voice note\] /, ''); // already transcribed
    } else if (m.audio) {
      const heard = await this.transcribeVoiceNote(m, messageId);
      if (!heard) {
        // No speech-to-text, or it failed: ask for text, or flag the note for staff.
        if (conv.mode === ConversationMode.BOT) await this.messaging.sendText(m.clinicId, m.waId, voiceNoteReply(), MessageAuthor.SYSTEM);
        else await this.flag(m.clinicId, conv.id, 'New voice note');
        return;
      }
      // Show the patient what was heard, then treat it like a typed message, through every check below.
      text = heard.text;
      if (conv.mode === ConversationMode.BOT) await this.messaging.sendText(m.clinicId, m.waId, heardReply(heard.language, heard.text), MessageAuthor.SYSTEM);
    }

    // Safety checks run first, whatever mode the chat is in.
    const safety = detectSafety(text);
    if (safety === 'emergency' || safety === 'self_harm') {
      const reply = safety === 'emergency' ? emergencyReply(text, clinic.phone) : selfHarmReply(text);
      // Staff are told first, so they know even if WhatsApp cannot deliver the reply.
      await this.handoff(m.clinicId, conv.id, safety === 'emergency' ? `EMERGENCY: "${text.slice(0, 120)}"` : `URGENT (self-harm words): "${text.slice(0, 120)}"`);
      await this.messaging.sendText(m.clinicId, m.waId, reply, MessageAuthor.SYSTEM);
      return;
    }
    // STOP / START and the one-tap reminder buttons work the same in every mode, without AI.
    if (await this.handleOptOut(m, text, messageId)) return;
    if (resumed) {
      await this.flag(m.clinicId, conv.id, 'Please check this chat: answering the last message was interrupted');
      return;
    }
    const reminderAction = m.choice?.id.match(/^rem:(confirm|cancel|resched|book):([0-9a-f-]{36})$/);
    if (reminderAction && (reminderAction[1] === 'confirm' || reminderAction[1] === 'cancel')) {
      await this.handleReminderTap(m, reminderAction[1], reminderAction[2]);
      return;
    }
    const waitlistAction = m.choice?.id.match(/^wl:(take|skip|leave):([0-9a-f-]{36})$/);
    if (waitlistAction) {
      const reply = await this.waitlist.handleTap(m.clinicId, m.waId, waitlistAction[1] as 'take' | 'skip' | 'leave', waitlistAction[2]);
      if (reply) await this.messaging.send(m.clinicId, m.waId, { kind: 'text', text: reply.text }, MessageAuthor.SYSTEM, undefined, [reply.patientId]);
      return;
    }
    if (conv.mode === ConversationMode.HUMAN) {
      await this.flag(m.clinicId, conv.id, reminderAction ? 'Patient wants a new time (from a reminder)' : 'New message');
      return;
    }
    if (safety === 'human') {
      await this.messaging.sendText(m.clinicId, m.waId, handoffReply(text), MessageAuthor.SYSTEM);
      await this.handoff(m.clinicId, conv.id, 'Patient asked for a person');
      return;
    }
    if (m.choice?.id === 'pol:find') {
      await this.messaging.sendText(m.clinicId, m.waId, findDoctorReply(replyLang(text), clinic.city), MessageAuthor.SYSTEM);
      return;
    }
    // Requests for medical advice never reach the model (src/ai/medical-policy.ts).
    const asked = classifyRequest(text);
    if (asked) {
      await this.refuseMedical(m, conv.id, text, asked, 'request', m.audio ? 'voice' : 'whatsapp');
      return;
    }

    // One number cannot run up the AI bill: past this many answers it goes to staff instead.
    // Emergencies, bookings from buttons and STOP were all handled above and are never limited.
    if ((await this.limits.hit(`bot-ai:${conv.id}`, 10 * 60_000)) > BOT_AI_PER_10_MIN) {
      // Staff take over even when WhatsApp could not deliver the note to the patient.
      await this.messaging.sendText(m.clinicId, m.waId, handoffReply(text), MessageAuthor.SYSTEM).catch(() => undefined);
      await this.handoff(m.clinicId, conv.id, 'Very many messages in a short time');
      return;
    }

    // "Change time" and "Book a time" go to the assistant, which has the booking tools.
    try {
      await this.runAgent(m, conv.id);
    } catch (e) {
      const why = describeAiError(e);
      this.log.error(`Bot failed for conversation ${conv.id}: ${why} (${(e as Error).message})`);
      await this.messaging.sendText(m.clinicId, m.waId, handoffReply(text), MessageAuthor.SYSTEM).catch(() => undefined);
      await this.handoff(m.clinicId, conv.id, reminderAction ? 'Patient wants a new time (from a reminder)' : `The assistant hit an error: ${why}`);
    }
  }

  /**
   * Answers a request for medical advice (or replaces a reply that gave some) with the fixed
   * refusal and two buttons: book here, or find another doctor. Repeated attempts go to staff.
   */
  private async refuseMedical(m: Inbound, conversationId: string, text: string, hit: PolicyHit, direction: 'request' | 'reply', channel: 'whatsapp' | 'voice') {
    const count = await this.policy.record({ clinicId: m.clinicId, channel, direction, hit, conversationId });
    const l = replyLang(text);
    await this.messaging.send(m.clinicId, m.waId, {
      kind: 'interactive',
      text: refusal(l, 'clinic'),
      choices: [
        { id: 'pol:book', title: l === 'hi' ? 'अपॉइंटमेंट बुक करें' : l === 'gu' ? 'એપોઇન્ટમેન્ટ બુક કરો' : 'Book appointment' },
        { id: 'pol:find', title: l === 'hi' ? 'दूसरा डॉक्टर खोजें' : l === 'gu' ? 'બીજા ડૉક્ટર શોધો' : 'Find a doctor' },
      ],
    });
    if (count >= REPEAT_LIMIT) {
      await this.handoff(m.clinicId, conversationId, 'Patient keeps asking for medical advice. Please call them or offer a consultation.');
    }
  }

  /** Transcribes a voice note when speech-to-text is set up. Returns null when it is not, or on failure. */
  private async transcribeVoiceNote(m: Inbound, messageId: string) {
    if (!m.audio || !this.stt.available) return null;
    try {
      const { data, mimeType } = m.audio.data !== undefined
        ? { data: Buffer.from(m.audio.data, 'base64'), mimeType: m.audio.mimeType }
        : await downloadWhatsAppMedia(m.audio.mediaId);
      const mime = validateVoiceNote(data, mimeType);
      // Kept encrypted with the chat, for staff to listen to.
      const key = await this.storage.put(`voice/${m.clinicId}/${messageId}`, data);
      const heard = await this.stt.transcribeVoiceNote(data, mime);
      await this.db.tenant(m.clinicId, (tx) =>
        tx.message.update({
          where: { id: messageId },
          data: { content: `[voice note] ${heard.text}`, payload: { audio: { mediaId: m.audio!.mediaId, mimeType: mime, storageKey: key }, transcript: heard } as object },
        }),
      );
      return heard;
    } catch (e) {
      this.log.warn(`Voice note ${messageId} not transcribed: ${(e as Error).message}`);
      return null;
    }
  }

  private async runAgent(m: Inbound, conversationId: string) {
    const { context, history } = await this.db.tenant(m.clinicId, async (tx) => ({
      context: await this.context(tx, m),
      history: await this.history(tx, conversationId),
    }));

    const contents: Content[] = history;
    const state: TurnState = { patients: new Set(context.patientIds) };
    let reply = '';

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const res = await this.gemini.generate({
        contents,
        config: {
          systemInstruction: { parts: [{ text: RULES }, { text: context.text }] },
          tools: [{ functionDeclarations: tools }],
          maxOutputTokens: 4000,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      const blocked = blockReason(res);
      if (blocked) throw new Error(`Refused: ${blocked}`);
      // The model's turn goes back unchanged: Gemini needs its thought signatures to continue.
      const turn = modelTurn(res);
      contents.push(turn);
      reply = textOf(res).trim();

      const calls = (turn.parts ?? []).flatMap((p) => (p.functionCall ? [p.functionCall] : []));
      if (calls.length === 0) break;

      const results: Part[] = [];
      for (const call of calls) {
        let response: Record<string, unknown>;
        try {
          response = { output: await this.runTool(m, conversationId, call.name ?? '', (call.args ?? {}) as Record<string, unknown>, state) };
        } catch (e) {
          response = { error: (e as Error).message };
        }
        results.push({ functionResponse: { id: call.id, name: call.name, response } });
      }
      contents.push({ role: 'user', parts: results });
      if (state.handedOff) break;
    }

    // Everything the model wants to say is checked before it leaves the server.
    const outgoing = state.choices
      ? [state.choices.text, ...state.choices.choices.flatMap((c) => [c.title, c.description ?? ''])].join('\n')
      : reply;
    const blocked = outgoing ? checkReply(outgoing) : null;
    if (blocked) {
      const lastIn = [...contents].reverse().find((c) => c.role === 'user' && c.parts?.some((p) => p.text))?.parts?.find((p) => p.text)?.text ?? '';
      await this.refuseMedical(m, conversationId, lastIn, blocked, 'reply', m.audio ? 'voice' : 'whatsapp');
      if (state.handedOff) await this.handoff(m.clinicId, conversationId, state.handedOff);
      return;
    }
    // The clinic may have moved a patient off this number while the assistant was writing: then nothing
    // it wrote is sent, and staff take over.
    const about = [...state.patients];
    if (state.choices) {
      await this.messaging.send(m.clinicId, m.waId, { kind: 'interactive', ...state.choices, listButton: 'Choose' }, MessageAuthor.AI, undefined, about);
    } else if (reply) {
      // WhatsApp bold is *one star*; models often write **two**.
      await this.messaging.send(m.clinicId, m.waId, { kind: 'text', text: reply.replace(/\*\*(.+?)\*\*/g, '*$1*') }, MessageAuthor.AI, undefined, about);
    }
    if (state.handedOff) await this.handoff(m.clinicId, conversationId, state.handedOff);
    if (state.booked) {
      await this.db.tenant(m.clinicId, (tx) => tx.conversation.update({ where: { id: conversationId }, data: { failedAttempts: 0 } }));
    }
  }

  private async runTool(m: Inbound, conversationId: string, name: string, input: Record<string, unknown>, state: TurnState): Promise<unknown> {
    const { clinicId, waId } = m;
    const s = (k: string) => String(input[k] ?? '');

    switch (name) {
      case 'offer_choices': {
        const choices = (input.choices as { id: string; title: string; description: string | null }[]).slice(0, 10);
        state.choices = { text: s('text'), choices: choices.map((c) => ({ id: c.id, title: c.title, description: c.description ?? undefined })) };
        return { ok: true, note: 'Options will be shown to the patient. End your turn now.' };
      }
      case 'handoff_to_staff':
        state.handedOff = s('reason') || 'Assistant handed over';
        return { ok: true, note: 'Tell the patient a staff member will reply shortly.' };
      case 'cannot_help': {
        const conv = await this.db.tenant(clinicId, (tx) =>
          tx.conversation.update({ where: { id: conversationId }, data: { failedAttempts: { increment: 1 } } }),
        );
        if (conv.failedAttempts >= MAX_FAILED) {
          state.handedOff = `Assistant could not help twice: ${s('reason')}`;
          return { handedOff: true, note: 'Tell the patient a staff member will reply shortly.' };
        }
        return { handedOff: false, note: 'Ask the patient to say it another way.' };
      }
      case 'get_bill': {
        const find = () => this.db.tenant(clinicId, async (tx) => {
          const mine = await tx.patient.findMany({ where: { clinicId, mobile: waId }, select: { id: true, mobile: true } });
          for (const p of mine) state.patients.add(p.id);
          const typed = await contactOnly(tx, mine);
          return this.billing.unpaidFor(tx, clinicId, mine.filter((p) => !typed.has(p.id)).map((p) => p.id));
        });
        const unpaid = await find();
        if (!unpaid.length) return { unpaid: [] };
        const list = (all: typeof unpaid) => all.map((i) => ({ number: i.number, date: istDate(i.createdAt), due: rupees(i.totalPaise - i.receivedPaise) }));
        try {
          const link = await this.billing.paymentLink(clinicId, unpaid[0].id, { send: false });
          // The clinic may have moved the patient off this number while Razorpay made the link.
          const now = await find();
          if (!now.some((i) => i.id === unpaid[0].id)) return { unpaid: list(now) };
          return { unpaid: list(now), pay_link_for: unpaid[0].number, amount: rupees(link.amountPaise), link: link.url };
        } catch (e) {
          return { unpaid: list(await find()), link: null, note: `Online payment is not available (${(e as Error).message}). The patient can pay at the clinic by cash, card or UPI.` };
        }
      }
    }

    return this.db.tenant(clinicId, async (tx) => {
      // Before the patients, as a STOP does: the two never wait for each other.
      if (name === 'register_patient') await lockNumber(tx, clinicId, waId);
      // Held until the tool is done, so the clinic cannot move them off this number halfway.
      const mine = await tx.$queryRaw<{ id: string; name: string }[]>`SELECT id, name FROM patients WHERE clinic_id = ${clinicId}::uuid AND mobile = ${waId} ORDER BY id FOR SHARE`;
      for (const p of mine) state.patients.add(p.id);
      const minePatient = (id: string) => {
        const p = mine.find((x) => x.id === id);
        if (!p) throw new Error('That patient is not registered on this WhatsApp number');
        return p;
      };
      const mineAppt = async (id: string) => {
        const a = await tx.appointment.findFirst({ where: { id, clinicId, patientId: { in: mine.map((p) => p.id) } }, include: { doctor: true } });
        if (!a) throw new Error('No such appointment for this number');
        return a;
      };
      const shape = (a: { id: string; token: number; startsAt: Date; doctor: { name: string }; patient?: { name: string } }) => ({
        appointment_id: a.id,
        token: a.token,
        date: istDate(a.startsAt),
        time: istTime(a.startsAt),
        doctor: a.doctor.name,
        patient: a.patient?.name,
      });

      switch (name) {
        case 'find_open_days':
          return this.appts.nextOpenDays(tx, clinicId, s('doctor_id'));
        case 'get_slots': {
          const slots = await this.appts.slots(tx, clinicId, s('doctor_id'), s('date'));
          const free = slots.filter((x) => x.available);
          return free.length ? free.map(({ startsAt, time }) => ({ startsAt, time })) : { none: true, note: 'No free slots that day' };
        }
        case 'register_patient': {
          const p = await tx.patient.create({
            data: {
              clinicId,
              name: s('name'),
              mobile: waId,
              ageYears: typeof input.age_years === 'number' ? input.age_years : null,
              gender: (input.gender as string | null) ?? null,
              remindersOptOut: await wantsSilence(tx, clinicId, waId),
            },
          });
          await tx.consent.create({ data: { clinicId, patientId: p.id, purpose: 'whatsapp_service', scope: 'Appointment and prescription messages' } });
          await tx.conversation.update({ where: { id: conversationId }, data: { patientId: p.id } });
          state.patients.add(p.id);
          return { patient_id: p.id, name: p.name };
        }
        case 'book_appointment': {
          const p = minePatient(s('patient_id'));
          const a = await this.appts.book(tx, clinicId, {
            patientId: p.id,
            doctorId: s('doctor_id'),
            startsAt: new Date(s('starts_at')),
            source: AppointmentSource.WHATSAPP,
          });
          state.booked = true;
          return shape(a);
        }
        case 'list_appointments': {
          const list = await this.appts.upcomingForPatient(tx, clinicId, mine.map((p) => p.id));
          return list.map(shape);
        }
        case 'cancel_appointment': {
          const a = await mineAppt(s('appointment_id'));
          await this.appts.setStatus(tx, clinicId, a.id, 'CANCELLED');
          this.waitlist.kick();
          return { cancelled: true, ...shape(a) };
        }
        case 'reschedule_appointment': {
          const a = await mineAppt(s('appointment_id'));
          const moved = await this.appts.reschedule(tx, clinicId, a.id, new Date(s('new_starts_at')));
          this.waitlist.kick();
          state.booked = true;
          return shape(moved);
        }
        case 'join_waitlist': {
          const p = minePatient(s('patient_id'));
          const free = (await this.appts.slots(tx, clinicId, s('doctor_id'), s('date'))).filter((x) => x.available);
          if (free.length) return { added: false, note: 'That day still has free times; offer these instead', free: free.map(({ startsAt, time }) => ({ startsAt, time })) };
          const e = await this.waitlist.add(tx, clinicId, { patientId: p.id, doctorId: s('doctor_id'), date: s('date'), source: AppointmentSource.WHATSAPP }, { reuse: true });
          return { added: true, waitlist_id: e.id, patient: p.name, date: s('date'), note: 'Not a booking. They will get a WhatsApp offer if a time opens up.' };
        }
        case 'leave_waitlist': {
          const e = await tx.waitlistEntry.findFirst({ where: { id: s('waitlist_id'), clinicId, patientId: { in: mine.map((p) => p.id) } } });
          if (!e) throw new Error('No such waitlist entry for this number');
          await this.waitlist.remove(tx, clinicId, e.id, 'Patient left on WhatsApp');
          return { removed: true };
        }
        case 'queue_status': {
          const a = await mineAppt(s('appointment_id'));
          return this.appts.position(tx, clinicId, a.id);
        }
        case 'send_latest_prescription': {
          const p = minePatient(s('patient_id'));
          if ((await contactOnly(tx, [{ id: p.id, mobile: waId }])).size) {
            return { found: false, note: 'This booking was made online with an email, so prescriptions are not sent here. The patient can see them after logging in with that email, or ask the clinic.' };
          }
          const rx = await tx.prescription.findFirst({
            where: { clinicId, patientId: p.id, status: PrescriptionStatus.SIGNED },
            orderBy: { signedAt: 'desc' },
            include: { doctor: { select: { name: true } } },
          });
          if (!rx) return { found: false };
          state.documentSent = true;
          // Sent after this transaction commits
          setImmediate(() => {
            this.messaging
              .sendDocument(clinicId, waId, {
                url: this.links.publicPdfUrl(rx.verifyToken),
                filename: `Prescription-${p.name.replace(/\W+/g, '_')}.pdf`,
                caption: `Prescription from Dr. ${rx.doctor.name.replace(/^dr\.?\s*/i, '')}, ${istDate(rx.signedAt ?? rx.createdAt)}`,
              }, p.id)
              .catch((e) => this.log.error(`Prescription send failed: ${(e as Error).message}`));
          });
          return { found: true, date: istDate(rx.signedAt ?? rx.createdAt), doctor: rx.doctor.name };
        }
        default:
          throw new Error(`Unknown tool ${name}`);
      }
    });
  }

  /** Clinic facts, doctors, timings and who is writing. Changes per message, so it sits after the cached rules. */
  private async context(tx: Tx, m: Inbound): Promise<{ text: string; patientIds: string[] }> {
    const now = new Date();
    const today = istDate(now);
    const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: m.clinicId } });
    const doctors = await tx.doctor.findMany({
      where: { clinicId: m.clinicId, active: true },
      include: { schedules: { orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }] } },
    });
    const holidays = await tx.holiday.findMany({
      where: { clinicId: m.clinicId, date: { gte: new Date(`${today}T00:00:00Z`), lte: new Date(`${addDays(today, 14)}T00:00:00Z`) } },
    });
    const patients = await tx.patient.findMany({ where: { clinicId: m.clinicId, mobile: m.waId }, select: { id: true, name: true, ageYears: true } });
    const upcoming = await this.appts.upcomingForPatient(tx, m.clinicId, patients.map((p) => p.id), now);
    const waiting = await this.waitlist.forPatients(tx, m.clinicId, patients.map((p) => p.id));

    const timing = (d: (typeof doctors)[number]) => {
      const byDay = new Map<number, string[]>();
      for (const s of d.schedules) byDay.set(s.weekday, [...(byDay.get(s.weekday) ?? []), `${s.startTime}-${s.endTime}`]);
      return [...byDay.entries()].map(([w, t]) => `${WEEKDAYS[w].slice(0, 3)} ${t.join(', ')}`).join('; ') || 'no timings set';
    };

    const text = [
      `Now: ${WEEKDAYS[new Date(`${today}T00:00:00Z`).getUTCDay()]} ${today}, ${istTime(now)} IST.`,
      `Clinic: ${clinic.name}${clinic.city ? `, ${clinic.city}` : ''} (${specialtyLabel(clinic.specialty)})`,
      businessNote(clinic.specialty),
      clinic.address ? `Address: ${clinic.address}` : null,
      safeHttpUrl(clinic.mapUrl) ? `Map: ${safeHttpUrl(clinic.mapUrl)}` : null,
      clinic.phone ? `Phone: ${clinic.phone}` : null,
      `Doctors:`,
      ...doctors.map((d) => `- ${d.name} (id ${d.id}), ${d.specialty}, ${d.qualification}. Fee ₹${(d.feePaise / 100).toFixed(0)}. Timings: ${timing(d)}`),
      holidays.length ? `Closed: ${holidays.map((h) => `${fromDbDate(h.date)}${h.doctorId ? ` (${doctors.find((d) => d.id === h.doctorId)?.name ?? 'one doctor'})` : ' (whole clinic)'}`).join(', ')}` : null,
      clinic.faq ? `Clinic FAQ:\n${clinic.faq}` : null,
      `This WhatsApp number: ${m.waId}${m.profileName ? ` (WhatsApp name: ${m.profileName})` : ''}`,
      patients.length
        ? `Patients registered on this number: ${patients.map((p) => `${p.name}${p.ageYears != null ? `, ${p.ageYears}y` : ''} (patient_id ${p.id})`).join('; ')}`
        : 'No patient is registered on this number yet.',
      upcoming.length
        ? `Their upcoming appointments: ${upcoming.map((a) => `${a.patient.name} with ${a.doctor.name} on ${istDate(a.startsAt)} ${istTime(a.startsAt)}, token ${a.token} (appointment_id ${a.id})`).join('; ')}`
        : null,
      waiting.length
        ? `On the waitlist (not booked): ${waiting.map((w) => `${w.patient.name} for ${w.doctor.name} on ${fromDbDate(w.date)} (waitlist_id ${w.id})`).join('; ')}`
        : null,
    ].filter(Boolean).join('\n');
    // Exactly the people the text above tells of, not whoever is on the number a moment later.
    return { text, patientIds: patients.map((p) => p.id) };
  }

  /**
   * Recent chat as alternating turns. Staff and system replies count as the clinic's side. Only what
   * reached this phone: a message held back because the patient left the number must not be told now.
   */
  private async history(tx: Tx, conversationId: string): Promise<Content[]> {
    const rows = (await tx.message.findMany({
      where: { conversationId, ...REACHED_PHONE }, orderBy: { createdAt: 'desc' }, take: HISTORY,
    })).reverse();
    const turns: Content[] = [];
    for (const r of rows) {
      const role = r.direction === MessageDirection.IN ? 'user' : 'model';
      const text = render(r);
      const last = turns[turns.length - 1];
      if (last && last.role === role) last.parts![0].text = `${last.parts![0].text}\n${text}`;
      else turns.push({ role, parts: [{ text }] });
    }
    while (turns.length && turns[0].role !== 'user') turns.shift();
    return turns;
  }

  /** STOP turns automatic reminders off for every patient on this number; START turns them on. */
  private async handleOptOut(m: Inbound, text: string, messageId: string): Promise<boolean> {
    const word = optWord(text);
    if (!word) return false;
    const stop = word === 'stop';
    const l = await this.db.tenant(m.clinicId, async (tx) => {
      await lockNumber(tx, m.clinicId, m.waId);
      // In the order the assistant's tools lock them, so the two never wait for each other. Held, so a
      // patient the clinic moves to another number meanwhile keeps what that number asked for.
      const patients = await tx.$queryRaw<{ id: string; language: string }[]>`SELECT id, language FROM patients WHERE clinic_id = ${m.clinicId}::uuid AND mobile = ${m.waId} ORDER BY id FOR UPDATE`;
      // Trying this message again must not undo a later STOP or START, nor note the consent twice.
      const msg = await tx.message.findUniqueOrThrow({ where: { id: messageId } });
      const payload = (msg.payload ?? {}) as Record<string, unknown>;
      if (payload.optSaved) return lang(patients[0]?.language);
      const later = await tx.message.findMany({
        where: { conversationId: msg.conversationId, direction: MessageDirection.IN, createdAt: { gt: msg.createdAt } }, select: { content: true },
      });
      if (later.some((x) => optWord(x.content))) return null;
      await tx.message.update({ where: { id: messageId }, data: { payload: { ...payload, optSaved: true } } });
      for (const p of patients) {
        await tx.patient.update({ where: { id: p.id }, data: { remindersOptOut: stop, ...(stop ? { promoOptIn: false } : {}) } });
        if (stop) {
          await tx.consent.updateMany({
            where: { clinicId: m.clinicId, patientId: p.id, purpose: { in: ['whatsapp_reminders', 'promotions'] }, withdrawnAt: null },
            data: { withdrawnAt: new Date() },
          });
        } else {
          await tx.consent.create({ data: { clinicId: m.clinicId, patientId: p.id, purpose: 'whatsapp_reminders', scope: 'WhatsApp: replied START' } });
        }
      }
      return lang(patients[0]?.language);
    });
    if (l) await this.messaging.sendText(m.clinicId, m.waId, stop ? REPLY.stopped[l] : REPLY.started[l], MessageAuthor.SYSTEM);
    return true;
  }

  /** "Confirm" or "Cancel" tapped on an appointment reminder. */
  private async handleReminderTap(m: Inbound, action: 'confirm' | 'cancel', appointmentId: string) {
    const reply = await this.db.tenant(m.clinicId, async (tx) => {
      const appt = await tx.appointment.findFirst({ where: { id: appointmentId, clinicId: m.clinicId }, include: { patient: true } });
      // Only the patient's own number can act on an appointment. Held until the change is saved, so the
      // clinic cannot move the patient off this number meanwhile.
      const theirs = appt && (await tx.$queryRaw<unknown[]>`SELECT 1 FROM patients WHERE id = ${appt.patientId}::uuid AND mobile = ${m.waId} FOR SHARE`).length;
      if (!theirs) return null;
      const about = (text: string) => ({ text, patientId: appt.patientId });
      const l = lang(appt.patient.language);
      if (appt.status !== AppointmentStatus.BOOKED || appt.startsAt < new Date()) return about(REPLY.notActive[l]);
      if (action === 'confirm') {
        await tx.appointment.update({ where: { id: appt.id }, data: { confirmedAt: new Date() } });
        return about(REPLY.confirmed[l](dayLabel(appt.startsAt, l), timeLabel(appt.startsAt, l)));
      }
      await this.appts.setStatus(tx, m.clinicId, appt.id, AppointmentStatus.CANCELLED);
      this.waitlist.kick();
      return about(REPLY.cancelled[l]);
    });
    if (reply) await this.messaging.send(m.clinicId, m.waId, { kind: 'text', text: reply.text }, MessageAuthor.SYSTEM, undefined, [reply.patientId]);
  }

  private async handoff(clinicId: string, conversationId: string, reason: string) {
    await this.db.tenant(clinicId, async (tx) => {
      await tx.conversation.update({ where: { id: conversationId }, data: { mode: ConversationMode.HUMAN, failedAttempts: 0 } });
      // An emergency alert stays until staff clear it: a routine reason never replaces it, even when
      // the two messages are handled at the same moment (the update above holds the row).
      const urgent = /^(EMERGENCY|URGENT)/.test(reason);
      await tx.conversation.updateMany({
        where: {
          id: conversationId,
          ...(urgent ? {} : { OR: [{ alert: null }, { NOT: [{ alert: { startsWith: 'EMERGENCY' } }, { alert: { startsWith: 'URGENT' } }] }] }),
        },
        data: { alert: reason },
      });
    });
  }

  private async flag(clinicId: string, conversationId: string, reason: string) {
    await this.db.tenant(clinicId, async (tx) => {
      const c = await tx.conversation.findUniqueOrThrow({ where: { id: conversationId } });
      // Keep an emergency flag until staff clear it.
      if (!c.alert?.startsWith('EMERGENCY') && !c.alert?.startsWith('URGENT')) {
        await tx.conversation.update({ where: { id: conversationId }, data: { alert: reason } });
      }
    });
  }
}

function render(m: Message): string {
  const p = m.payload as { choice?: { id: string; title: string }; choices?: Choice[]; filename?: string } | null;
  if (m.direction === MessageDirection.IN && p?.choice) return `[Tapped "${p.choice.title}" (id ${p.choice.id})]`;
  if ((m.kind === 'interactive' || m.kind === 'template') && p?.choices) return `${m.content}\n[Options shown: ${p.choices.map((c) => `${c.title} (id ${c.id})`).join(' | ')}]`;
  if (m.kind === 'document') return `[Sent document: ${p?.filename ?? m.content}]`;
  if (m.author === MessageAuthor.STAFF) return `[Clinic staff] ${m.content}`;
  return m.content;
}

/** Where to find other verified doctors: the public directory, near the clinic's city. */
function findDoctorReply(l: 'en' | 'hi' | 'gu', city: string | null): string {
  const url = `${env.publicBaseUrl}/doctors${city ? `?city=${encodeURIComponent(city)}` : ''}`;
  if (l === 'hi') return `आप यहाँ सत्यापित डॉक्टर, क्लिनिक और अस्पताल खोज सकते हैं: ${url}`;
  if (l === 'gu') return `તમે અહીં ચકાસાયેલા ડૉક્ટર, ક્લિનિક અને હોસ્પિટલ શોધી શકો છો: ${url}`;
  return `You can search verified doctors, clinics and hospitals here: ${url}`;
}
