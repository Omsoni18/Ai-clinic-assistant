import { ApiError } from '@google/genai';
import { CircuitOpenError } from '../common/circuit-breaker';
import { MissingAiKeyError } from './gemini.service';

/**
 * A short, plain reason for a failed Gemini request, for staff to read in the WhatsApp inbox
 * banner. Never includes the key itself.
 */
export function describeAiError(e: unknown): string {
  if (e instanceof MissingAiKeyError) return 'no AI key is set (GEMINI_API_KEY is empty)';
  if (e instanceof CircuitOpenError) return 'the AI service is busy or down; try again later';
  if (e instanceof ApiError) {
    const msg = e.message ?? '';
    if (/api[ _]key/i.test(msg) && /invalid|not valid|expired/i.test(msg)) return 'the AI key (GEMINI_API_KEY) is wrong or was deleted';
    if (e.status === 401) return 'the AI key (GEMINI_API_KEY) is wrong or was deleted';
    if (e.status === 403) return 'the AI key is not allowed to use this model';
    if (e.status === 404) return 'the AI model name (GEMINI_MODEL) was not found';
    if (e.status === 429) return 'the free AI limit was reached (too many requests today or this minute); try again later';
    if ((e.status ?? 0) >= 500) return 'the AI service is busy or down; try again later';
    return `AI request failed (${e.status ?? 'no status'}): ${msg.replace(/key=[^&\s"]+/gi, 'key=…').slice(0, 160)}`;
  }
  const msg = e instanceof Error ? e.message : String(e);
  if (/fetch failed|ENOTFOUND|ECONNRE|ETIMEDOUT/i.test(msg)) return 'the server could not reach the AI service';
  if (msg.startsWith('Refused:')) return `the AI declined to answer (${msg.slice(8).trim()})`;
  return msg.slice(0, 160) || 'unknown error';
}
