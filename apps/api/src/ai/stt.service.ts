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
}
