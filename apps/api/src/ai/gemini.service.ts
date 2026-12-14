import { Injectable } from '@nestjs/common';
import { GoogleGenAI, type Content, type GenerateContentParameters, type GenerateContentResponse, type Part } from '@google/genai';
import { env } from '../config/env';

/** Thrown when no GEMINI_API_KEY is set, so callers can tell staff plainly. */
export class MissingAiKeyError extends Error {
  constructor() {
    super('GEMINI_API_KEY is not set');
  }
}

/**
 * Shared Google Gemini client. The key comes from GEMINI_API_KEY (free from aistudio.google.com).
 * Without a key every call fails with MissingAiKeyError and the app falls back to staff and
 * hand-written prescriptions.
 */
@Injectable()
export class GeminiService {
  private client?: GoogleGenAI;

  get api(): GoogleGenAI {
    const apiKey = env.geminiApiKey;
    if (!apiKey) throw new MissingAiKeyError();
    this.client ??= new GoogleGenAI({ apiKey });
    return this.client;
  }

  get model(): string {
    return env.geminiModel;
  }

  generate(params: Omit<GenerateContentParameters, 'model'>): Promise<GenerateContentResponse> {
    return this.api.models.generateContent({ model: this.model, ...params });
  }
}

/** The model's turn from a response, exactly as returned (Gemini needs it sent back unchanged). */
export function modelTurn(res: GenerateContentResponse): Content {
  return res.candidates?.[0]?.content ?? { role: 'model', parts: [] };
}

/** Joined visible text of a response, skipping the model's hidden thoughts. */
export function textOf(res: GenerateContentResponse): string {
  return (modelTurn(res).parts ?? [])
    .filter((p: Part) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('');
}

/** Why the model stopped, or was blocked before answering. */
export function blockReason(res: GenerateContentResponse): string | null {
  if (res.promptFeedback?.blockReason) return String(res.promptFeedback.blockReason);
  const reason = res.candidates?.[0]?.finishReason;
  if (reason && !['STOP', 'MAX_TOKENS', 'FINISH_REASON_UNSPECIFIED'].includes(String(reason))) return String(reason);
  return null;
}
