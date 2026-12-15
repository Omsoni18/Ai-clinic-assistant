import { ApiError } from '@google/genai';
import { afterEach, describe, expect, it } from 'vitest';
import { GeminiService } from '../src/ai/gemini.service';

function service(answers: (Error | object)[]) {
  const svc = new GeminiService();
  const seen: any[] = [];
  (svc as any).client = {
    models: {
      generateContent: async (p: any) => {
        seen.push(p);
        const next = answers.shift()!;
        if (next instanceof Error) throw next;
        return next;
      },
    },
  };
  return { svc, seen };
}

describe('GeminiService', () => {
  afterEach(() => {
    process.env.GEMINI_API_KEY = '';
    delete process.env.GEMINI_FALLBACK_MODEL;
  });

  it('tries the fallback model once when the main one is busy', async () => {
    process.env.GEMINI_API_KEY = 'k';
    const { svc, seen } = service([new ApiError({ status: 503, message: 'overloaded' }), { ok: 1 }]);
    const res = await svc.generate({ contents: [], config: { thinkingConfig: { thinkingLevel: 'LOW' as never } } });
    expect(res).toEqual({ ok: 1 });
    expect(seen.map((p) => p.model)).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    expect(seen[0].config.httpOptions.retryOptions.attempts).toBe(2);
    expect(seen[1].config.thinkingConfig).toBeUndefined();
  });

  it('does not fall back on a wrong key or bad request', async () => {
    process.env.GEMINI_API_KEY = 'k';
    const { svc, seen } = service([new ApiError({ status: 400, message: 'API key not valid' })]);
    await expect(svc.generate({ contents: [] })).rejects.toThrow(/API key/);
    expect(seen).toHaveLength(1);
  });

  it('can turn the fallback off', async () => {
    process.env.GEMINI_API_KEY = 'k';
    process.env.GEMINI_FALLBACK_MODEL = 'none';
    const { svc, seen } = service([new ApiError({ status: 429, message: 'quota' })]);
    await expect(svc.generate({ contents: [] })).rejects.toThrow(/quota/);
    expect(seen).toHaveLength(1);
  });
});
