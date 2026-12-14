import { HttpException, Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import { ThinkingLevel } from '@google/genai';
import { blockReason, GeminiService, textOf } from '../ai/gemini.service';

export const medicineSchema = z.object({
  name: z.string().describe('Medicine as the doctor said it, brand or generic'),
  strength: z.string().nullable().describe('e.g. "500 mg", null if not said'),
  form: z.string().nullable().describe('tablet, capsule, syrup, gel, drops… null if not said'),
  dose: z.string().nullable().describe('Amount per intake, e.g. "1 tablet", "5 ml"'),
  frequency: z.string().nullable().describe('Normalised like "1-0-1" (morning-afternoon-night) or "SOS" or "once a week"'),
  duration: z.string().nullable().describe('e.g. "5 days", "1 month"'),
  timing: z.enum(['before_food', 'after_food', 'with_food', 'empty_stomach', 'bedtime', 'any']).nullable(),
  instructions: z.string().nullable(),
});

export const draftSchema = z.object({
  complaints: z.string().nullable(),
  findings: z.string().nullable(),
  diagnosis: z.string().nullable().describe('Exactly as the doctor stated it. Null if the doctor did not state one.'),
  medicines: z.array(medicineSchema),
  advice: z.string().nullable(),
  tests: z.array(z.string()),
  followUpInDays: z.number().int().nullable().describe('If the doctor said "review after N days/weeks", in days'),
  unclear: z.array(z.string()).describe('Words or instructions you could not make out with confidence'),
});
export type Draft = z.infer<typeof draftSchema>;
/** JSON Schema Gemini fills in, generated from the same zod schema the answer is checked against. */
const { $schema: _ignored, ...DRAFT_JSON_SCHEMA } = z.toJSONSchema(draftSchema) as Record<string, unknown>;
export type DraftMedicine = z.infer<typeof medicineSchema>;

const SYSTEM = `You are a medical scribe for a doctor in an Indian clinic. The doctor dictates a
prescription in English, Hindi, Gujarati or a mix. Turn the dictation into a structured draft that
the doctor will review and sign.

Rules:
- Record only what the doctor said. Never add, remove or change a medicine, dose, frequency,
  duration, diagnosis, test or advice. Never suggest anything. You are not making clinical decisions.
- If something is missing, leave that field null. If you are not sure what was said, write your
  best reading and also list it under "unclear" so the doctor checks it.
- Write the output in English. Keep medicine names as spoken (brand or generic).
- Frequency: convert phrases like "subah shaam" or "twice daily" to "1-0-1", "thrice daily" or "TDS" to
  "1-1-1", "once at night" to "0-0-1", "as needed" to "SOS".
- Timing: "khane ke baad" or "after food" is after_food; "khali pet" is empty_stomach.
- The patient context is for spelling and units only. Do not use it to add anything.`;

@Injectable()
export class PrescriptionAiService {
  private readonly log = new Logger(PrescriptionAiService.name);

  constructor(private readonly gemini: GeminiService) {}

  async structure(transcript: string, patient: { ageYears?: number | null; gender?: string | null }): Promise<Draft> {
    try {
      return await this.call(transcript, patient);
    } catch (e) {
      if (e instanceof HttpException) throw e;
      this.log.error(`Drafting failed: ${(e as Error).message}`);
      throw new ServiceUnavailableException('AI drafting is not available right now. You can write the prescription by hand.');
    }
  }

  private async call(transcript: string, patient: { ageYears?: number | null; gender?: string | null }): Promise<Draft> {
    const res = await this.gemini.generate({
      contents: [
        {
          role: 'user',
          parts: [{
            text:
              `Patient: ${patient.ageYears ?? 'unknown'} years, ${patient.gender ?? 'unknown gender'}\n\n` +
              `<dictation>\n${transcript}\n</dictation>`,
          }],
        },
      ],
      config: {
        systemInstruction: SYSTEM,
        maxOutputTokens: 8000,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseJsonSchema: DRAFT_JSON_SCHEMA,
      },
    });
    const blocked = blockReason(res);
    if (blocked) {
      this.log.warn(`Draft refused: ${blocked}`);
      throw new UnprocessableEntityException('Could not draft this dictation. Please fill the prescription by hand.');
    }
    let parsed: Draft;
    try {
      parsed = draftSchema.parse(JSON.parse(textOf(res)));
    } catch {
      throw new UnprocessableEntityException('Could not read the draft. Please try again.');
    }
    return parsed;
  }
}
