import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { describeAiError } from '../src/ai/ai-error';

/** Makes a real SDK call against a fake server that answers with the given status and error. */
async function failWith(status: number, type: string, message: string): Promise<unknown> {
  const client = new Anthropic({
    apiKey: 'test-key',
    maxRetries: 0,
    fetch: async () =>
      new Response(JSON.stringify({ type: 'error', error: { type, message } }), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
  });
  try {
    await client.messages.create({ model: 'claude-opus-5-5', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] });
  } catch (e) {
    return e;
  }
  throw new Error('expected the call to fail');
}

describe('describeAiError', () => {
  it('names a wrong key without showing it', async () => {
    const why = describeAiError(await failWith(401, 'authentication_error', 'invalid x-api-key'));
    expect(why).toMatch(/AI key .* wrong/);
    expect(why).not.toContain('test-key');
  });

  it('names an empty credit balance', async () => {
    const e = await failWith(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.');
    expect(describeAiError(e)).toMatch(/no credit/);
  });

  it('names an unknown model', async () => {
    expect(describeAiError(await failWith(404, 'not_found_error', 'model: nope'))).toMatch(/model name/);
  });

  it('names rate limits and outages', async () => {
    expect(describeAiError(await failWith(429, 'rate_limit_error', 'slow down'))).toMatch(/too many/);
    expect(describeAiError(await failWith(529, 'overloaded_error', 'Overloaded'))).toMatch(/busy/);
  });

  it('shows other API errors with their status', async () => {
    expect(describeAiError(await failWith(400, 'invalid_request_error', 'bad thing'))).toMatch(/\(400\).*bad thing/);
  });

  it('names a missing key', () => {
    let err: unknown;
    const saved = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      new Anthropic();
    } catch (e) {
      err = e;
    } finally {
      if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
    }
    // Newer SDKs may defer the check to the first request; only assert when construction threw.
    if (err) expect(describeAiError(err)).toMatch(/no AI key/);
  });
});
