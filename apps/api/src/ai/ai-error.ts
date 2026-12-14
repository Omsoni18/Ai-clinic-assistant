import Anthropic from '@anthropic-ai/sdk';

/**
 * A short, plain reason for a failed Claude request, for staff to read in the WhatsApp inbox
 * banner. Never includes the key itself.
 */
export function describeAiError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'the AI key (ANTHROPIC_API_KEY) is wrong or was deleted';
  if (e instanceof Anthropic.PermissionDeniedError) return 'the AI key is not allowed to use this model';
  if (e instanceof Anthropic.NotFoundError) return 'the AI model name (CLAUDE_MODEL) was not found';
  if (e instanceof Anthropic.RateLimitError) return 'too many AI requests or the monthly spend limit was reached; try again later';
  if (e instanceof Anthropic.APIConnectionError) return 'the server could not reach the AI service';
  if (e instanceof Anthropic.APIError) {
    const msg = e.message ?? '';
    if (/credit balance/i.test(msg)) return 'the Anthropic account has no credit left (add credit in the Anthropic Console, Billing)';
    if (e.status === 529 || (e.status ?? 0) >= 500) return 'the AI service is busy or down; try again later';
    return `AI request failed (${e.status ?? 'no status'}): ${msg.slice(0, 160)}`;
  }
  const msg = e instanceof Error ? e.message : String(e);
  if (/ANTHROPIC_API_KEY|apiKey or authToken/i.test(msg)) return 'no AI key is set (ANTHROPIC_API_KEY is empty)';
  if (msg.startsWith('Refused:')) return `the AI declined to answer (${msg.slice(8).trim()})`;
  return msg.slice(0, 160) || 'unknown error';
}
