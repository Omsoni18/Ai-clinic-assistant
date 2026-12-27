import { Injectable, Logger } from '@nestjs/common';
import { ApiError, GoogleGenAI, type Content, type GenerateContentParameters, type GenerateContentResponse, type Part } from '@google/genai';
import { circuit, CircuitOpenError } from '../common/circuit-breaker';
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
/** Busy, overloaded or over the free limit: worth one try on the fallback model. */
const BUSY = new Set([429, 500, 502, 503, 504]);
/** One attempt may take this long (a long dictation is the slowest); then staff take over. */
const ATTEMPT_TIMEOUT_MS = 45_000;

@Injectable()
export class GeminiService {
  private readonly log = new Logger(GeminiService.name);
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

  /**
   * One request. The free tier is often busy, and the SDK's default retries can take minutes, so
   * it retries once quickly, then tries the fallback model once, then gives up so staff take over.
   */
  async generate(params: Omit<GenerateContentParameters, 'model'>): Promise<GenerateContentResponse> {
    try {
      return await this.send(this.model, params);
    } catch (e) {
      const fallback = env.geminiFallbackModel;
      const busy = e instanceof CircuitOpenError || (e instanceof ApiError && BUSY.has(e.status));
      if (!busy || !fallback || fallback === this.model) throw e;
      this.log.warn(`${this.model} ${e instanceof ApiError ? `answered ${e.status}` : 'is not being called for now'}; trying ${fallback}`);
      // The fallback picks its own thinking level, in case it does not accept ours.
      const { thinkingConfig: _ignored, ...config } = params.config ?? {};
      return this.send(fallback, { ...params, config });
    }
  }

  private send(model: string, params: Omit<GenerateContentParameters, 'model'>): Promise<GenerateContentResponse> {
    const api = this.api; // a missing key is our problem, not the service's
    return circuit(`AI (${model})`).run(() => api.models.generateContent({
      model,
      ...params,
      config: { ...params.config, httpOptions: { timeout: ATTEMPT_TIMEOUT_MS, retryOptions: { attempts: 2, initialDelay: 1, maxDelay: 2 } } },
    }), ({ error }) => error !== undefined && (!(error instanceof ApiError) || BUSY.has(error.status)));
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
