import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ThinkingLevel } from '@google/genai';
import { env } from '../config/env';
import { GeminiService, textOf } from './gemini.service';

/**
 * Speech-to-text for doctor dictation. Uses Gemini's audio input, which handles Indian English,
 * Hindi, Gujarati and code-mixed speech. Off when there is no GEMINI_API_KEY.
 */
export interface Transcriber {
  transcribe(audio: Buffer, mimeType: string, languageHint?: string): Promise<string>;
}

const PROMPT = `Transcribe this doctor's dictation word for word. It may be in English, Hindi,
Gujarati or a mix. Write Hindi and Gujarati words in their own script, keep English words
(medicine names, doses) in English. Do not translate, summarise, correct or add anything.
Reply with the transcript only.`;

const VOICE_NOTE_PROMPT = `Transcribe this WhatsApp voice note from a patient to a clinic, word for word.
It may be in English, Hindi, Gujarati or a mix. Write Hindi in Devanagari and Gujarati in Gujarati
script. Do not translate, answer, summarise or add anything.
Reply in exactly this form:
LANG: <en|hi|gu|other>
<transcript>`;

export interface VoiceNoteTranscript { text: string; language: 'en' | 'hi' | 'gu' | 'other' }

@Injectable()
export class SttService implements Transcriber {
  private readonly log = new Logger(SttService.name);

  constructor(private readonly gemini: GeminiService) {}

  get available(): boolean {
    return env.sttProvider === 'gemini' && !!env.geminiApiKey;
  }

  async transcribe(audio: Buffer, mimeType: string, languageHint?: string): Promise<string> {
    if (!this.available) {
      throw new ServiceUnavailableException('Speech-to-text is not configured yet. Type or paste the dictation instead.');
    }
    let text = '';
    try {
      const res = await this.gemini.generate({
        contents: [{
          role: 'user',
          parts: [
            { inlineData: { mimeType: (mimeType || 'audio/webm').split(';')[0], data: audio.toString('base64') } },
            { text: PROMPT + (languageHint ? `\nLanguage hint: ${languageHint}` : '') },
          ],
        }],
        config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
      });
      text = textOf(res).trim();
    } catch (e) {
      this.log.error(`Transcription failed: ${(e as Error).message}`);
      throw new ServiceUnavailableException('Could not transcribe the recording. Type or paste the dictation instead.');
    }
    if (!text) throw new ServiceUnavailableException('Could not hear any speech. Try again or type the dictation.');
    return text;
  }

  /** Patient voice notes (WhatsApp). Returns the transcript and the language it was spoken in. */
  async transcribeVoiceNote(audio: Buffer, mimeType: string): Promise<VoiceNoteTranscript> {
    if (!this.available) throw new ServiceUnavailableException('Speech-to-text is not configured');
    let raw = '';
    try {
      const res = await this.gemini.generate({
        contents: [{
          role: 'user',
          parts: [
            { inlineData: { mimeType: (mimeType || 'audio/ogg').split(';')[0], data: audio.toString('base64') } },
            { text: VOICE_NOTE_PROMPT },
          ],
        }],
        config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
      });
      raw = textOf(res).trim();
    } catch (e) {
      this.log.error(`Voice note transcription failed: ${(e as Error).message}`);
      throw new ServiceUnavailableException('Could not transcribe the voice note');
    }
    const m = raw.match(/^LANG:\s*(en|hi|gu|other)\s*\n([\s\S]*)$/i);
    const text = (m ? m[2] : raw).trim().slice(0, 2000);
    if (!text) throw new ServiceUnavailableException('No speech heard in the voice note');
    const language = (m?.[1].toLowerCase() as VoiceNoteTranscript['language']) ?? (/[\u0A80-\u0AFF]/.test(text) ? 'gu' : /[\u0900-\u097F]/.test(text) ? 'hi' : 'en');
    return { text, language };
  }
}
