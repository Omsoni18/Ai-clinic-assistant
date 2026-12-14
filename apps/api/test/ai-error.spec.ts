import { ApiError } from '@google/genai';
import { describe, expect, it } from 'vitest';
import { describeAiError } from '../src/ai/ai-error';
import { MissingAiKeyError } from '../src/ai/gemini.service';

const apiError = (status: number, message: string) => new ApiError({ status, message });

describe('describeAiError', () => {
  it('names a wrong key without showing it', () => {
    const why = describeAiError(apiError(400, '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}'));
    expect(why).toMatch(/AI key .* wrong/);
  });

  it('names the free limit', () => {
    expect(describeAiError(apiError(429, 'Resource has been exhausted (e.g. check quota).'))).toMatch(/free AI limit/);
  });

  it('names an unknown model', () => {
    expect(describeAiError(apiError(404, 'models/nope is not found'))).toMatch(/model name/);
  });

  it('names outages', () => {
    expect(describeAiError(apiError(503, 'The model is overloaded.'))).toMatch(/busy/);
  });

  it('shows other API errors with their status, hiding any key in a URL', () => {
    const why = describeAiError(apiError(400, 'bad thing at https://x/y?key=SECRET123'));
    expect(why).toMatch(/\(400\).*bad thing/);
    expect(why).not.toContain('SECRET123');
  });

  it('names a missing key', () => {
    expect(describeAiError(new MissingAiKeyError())).toMatch(/no AI key.*GEMINI_API_KEY/);
  });

  it('names a network failure', () => {
    expect(describeAiError(new TypeError('fetch failed'))).toMatch(/could not reach/);
  });
});
