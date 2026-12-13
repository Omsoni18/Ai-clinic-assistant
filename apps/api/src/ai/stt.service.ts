import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { env } from '../config/env';

/**
 * Speech-to-text for doctor dictation and WhatsApp voice notes. It must handle Indian English,
 * Hindi, Gujarati and code-mixed speech. No provider is wired in yet: pick one (e.g. a speech API
 * with Indian-language models hosted in India) and add it here behind the same interface.
 */
export interface Transcriber {
  transcribe(audio: Buffer, mimeType: string, languageHint?: string): Promise<string>;
}

@Injectable()
export class SttService implements Transcriber {
  get available(): boolean {
    return env.sttProvider !== 'none';
  }

  async transcribe(_audio: Buffer, _mimeType: string, _languageHint?: string): Promise<string> {
    throw new ServiceUnavailableException(
      'Speech-to-text is not configured yet. Type or paste the dictation instead.',
    );
  }
}
