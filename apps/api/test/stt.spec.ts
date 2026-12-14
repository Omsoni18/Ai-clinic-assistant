import { afterEach, describe, expect, it } from 'vitest';
import { SttService } from '../src/ai/stt.service';
import { FakeGemini, say } from './helpers';

describe('voice dictation with Gemini', () => {
  afterEach(() => {
    process.env.GEMINI_API_KEY = '';
  });

  it('is off without a key', async () => {
    const stt = new SttService(new FakeGemini() as never);
    expect(stt.available).toBe(false);
    await expect(stt.transcribe(Buffer.from('x'), 'audio/webm')).rejects.toThrow(/not configured/);
  });

  it('sends the recording as audio and returns the transcript', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    const gemini = new FakeGemini();
    gemini.queue.push(say(' tab dolo 650 SOS, khane ke baad '));
    const stt = new SttService(gemini as never);
    expect(stt.available).toBe(true);
    expect(await stt.transcribe(Buffer.from('audio-bytes'), 'audio/webm;codecs=opus', 'hi')).toBe('tab dolo 650 SOS, khane ke baad');
    const parts = gemini.calls[0].params.contents[0].parts;
    expect(parts[0].inlineData).toEqual({ mimeType: 'audio/webm', data: Buffer.from('audio-bytes').toString('base64') });
  });
});
