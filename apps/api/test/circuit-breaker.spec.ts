import { CircuitBreaker, CircuitOpenError } from '../src/common/circuit-breaker';

describe('Circuit breaker', () => {
  const down = () => Promise.reject(new TypeError('fetch failed'));
  const answer = (status: number) => async () => new Response(null, { status });
  let clock = 1_000_000;
  let b: CircuitBreaker;
  beforeEach(() => { b = new CircuitBreaker('Test', () => clock); });
  const fail = async (n: number) => { for (let i = 0; i < n; i++) await expect(b.fetch(down)).rejects.toThrow('fetch failed'); };

  it('counts a new run of failures from its own start', async () => {
    const start = clock;
    await fail(1);
    await b.run(async () => 'ok');
    for (const s of [55, 56, 57, 58, 61]) { clock = start + s * 1000; await fail(1); }
    expect(b.open).toBe(true);
  });

  it('stops calling after 5 failures in a row, then tries again after 30 seconds', async () => {
    await fail(5);
    const call = vi.fn(answer(200));
    await expect(b.fetch(call)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(call).not.toHaveBeenCalled();
    clock += 30_001;
    expect((await b.fetch(call)).status).toBe(200);
    await fail(4); // the count started again
    expect(b.open).toBe(false);
  });

  it('lets only one trial call through, and closes again if it fails', async () => {
    await fail(5);
    clock += 30_001;
    let finish!: (e: Error) => void;
    const trial = b.fetch(() => new Promise((_, no) => { finish = no; }));
    await expect(b.fetch(answer(200))).rejects.toBeInstanceOf(CircuitOpenError);
    finish(new Error('still down'));
    await expect(trial).rejects.toThrow('still down');
    await expect(b.fetch(answer(200))).rejects.toBeInstanceOf(CircuitOpenError);
  });

  it('counts 5xx answers but not refusals of one request', async () => {
    for (let i = 0; i < 10; i++) await b.fetch(answer(400));
    expect(b.open).toBe(false);
    for (let i = 0; i < 5; i++) await b.fetch(answer(503));
    expect(b.open).toBe(true);
  });

  it('forgets failures that are more than a minute old', async () => {
    await fail(4);
    clock += 60_001;
    await fail(4);
    expect(b.open).toBe(false);
  });
});
