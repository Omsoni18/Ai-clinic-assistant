import { describe, expect, it } from 'vitest';
// @ts-expect-error plain script without types
import { guard, isUp, mayTakeOver, plan, putBack } from '../../../deploy/release-watch.mjs';

const now = Date.parse('2026-12-27T12:00:00Z');
const at = (h: number) => new Date(now - h * 3600_000).toISOString();
const dep = (id: string, status: string, h: number, trigger = 'new_commit') => ({ id, status, trigger, finishedAt: at(h), commit: { id: `c-${id}` } });

describe('release watch', () => {
  it('goes back to the release before when a new one is down', () => {
    const p = plan([dep('new', 'live', 1), dep('broken', 'build_failed', 2), dep('old', 'deactivated', 72), dep('older', 'deactivated', 90)], now);
    expect(p).toMatchObject({ act: true, to: { id: 'old' } });
  });

  it.each([
    ['an old release', [dep('new', 'live', 30), dep('old', 'deactivated', 72)]],
    ['a release that was itself put back', [dep('new', 'live', 1, 'rollback'), dep('old', 'deactivated', 72)]],
    ['a release that is still going live', [dep('next', 'update_in_progress', 0), dep('new', 'live', 1), dep('old', 'deactivated', 72)]],
    ['the first release ever', [dep('new', 'live', 1)]],
  ])('leaves %s alone', (_n, deploys) => expect(plan(deploys, now).act).toBe(false));

  it('never goes back past the release that keeps typed contact numbers private', () => {
    const p = plan([dep('new', 'live', 1), dep('old', 'deactivated', 72)], now);
    const has = (...ids: string[]) => (c: string) => ids.includes(c);
    expect(guard(p, has('c-new')).act).toBe(false);
    expect(guard(p, has('c-new', 'c-old')).act).toBe(true);
    expect(guard(p, has()).act).toBe(true);
    expect(guard(p, () => { throw new Error('unknown commit'); }).act).toBe(false);
  });

  it('holds the alarm only while a newer commit may still replace the dead release', () => {
    const live = dep('new', 'live', 1);
    expect(mayTakeOver(live, 'c-fix', now - 10 * 60_000, now)).toBe(true);
    expect(mayTakeOver(live, 'c-fix', now - 60 * 60_000, now)).toBe(false);
    expect(mayTakeOver(live, 'c-new', now - 10 * 60_000, now)).toBe(false);
    expect(mayTakeOver(undefined, 'c-fix', now, now)).toBe(false);
  });

  it('rebuilds the old commit when its build is no longer kept', async () => {
    const calls: unknown[] = [];
    const render = async (_m: string, path: string, body: unknown) => (calls.push([path, body]), { ok: path.endsWith('/deploys'), status: 404 });
    expect(await putBack(render, 'srv-1', dep('old', 'deactivated', 200))).toBe('rebuild');
    expect(calls).toEqual([['/services/srv-1/rollback', { deployId: 'old' }], ['/services/srv-1/deploys', { commitId: 'c-old' }]]);
  });

  it('calls a site down only after several failed checks', async () => {
    const sleep = async () => undefined;
    let n = 0;
    const slowStart = async () => (++n < 3 ? new Response('', { status: 502 }) : new Response('{"ok":true}'));
    expect(await isUp('https://x.example/', { fetch: slowStart, sleep })).toBe(true);
    n = 0;
    const dead = async () => (n++, new Response('', { status: 502 }));
    expect(await isUp('https://x.example', { fetch: dead, sleep })).toBe(false);
    expect(n).toBe(5);
  });
});
