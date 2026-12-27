// Looks at the live site and, when a recent release has left it down, puts the previous release
// back. Run by .github/workflows/release-watch.yml every 10 minutes.
//
// Render already refuses to switch to a release whose health check never passes. This covers the
// rest: a release that passed, went live and then stopped answering.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const API = 'https://api.render.com/v1';
/** An old release that stops answering is not fixed by going further back (database, host...). */
const RECENT_MS = 6 * 60 * 60_000;
const TRIES = 5;

/** True when any of several checks is answered. One slow answer is not an outage. */
export async function isUp(url, { fetch = globalThis.fetch, wait = 30_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let i = 0; i < TRIES; i++) {
    if (i) await sleep(wait);
    try {
      const res = await fetch(`${url.replace(/\/+$/, '')}/api/health`, { signal: AbortSignal.timeout(60_000) });
      if (res.ok && (await res.json()).ok === true) return true;
    } catch { /* counts as no answer */ }
  }
  return false;
}

/**
 * What to do about a dead site, from Render's list of deploys (newest first).
 * Never touches a release that is itself a rollback, so it cannot walk back through history.
 */
export function plan(deploys, now = Date.now()) {
  if (deploys.some((d) => /in_progress|^created$|^queued$/.test(d.status))) return { act: false, why: 'a release is being put live right now' };
  const live = deploys.find((d) => d.status === 'live');
  if (!live) return { act: false, why: 'no live release was found' };
  if (live.trigger === 'rollback' || live.trigger === 'api') return { act: false, live, why: 'the live release is already one that was put back' };
  if (now - Date.parse(live.finishedAt) > RECENT_MS) return { act: false, live, why: 'the live release is hours old, so it is probably not the cause' };
  const before = deploys.find((d) => d.status === 'deactivated' && d.commit?.id !== live.commit?.id && Date.parse(d.finishedAt) < Date.parse(live.finishedAt));
  if (!before) return { act: false, live, why: 'there is no earlier release to go back to' };
  return { act: true, live, to: before, why: 'a recent release stopped answering' };
}

/**
 * Releases without this file show whoever holds a phone number the records of people who only typed
 * that number as a contact. A live release that has it is never replaced by one that does not.
 * See docs/RENDER.md, "Going back past email-only accounts".
 */
const FLOOR = 'apps/api/prisma/migrations/20261228100000_email_code_account';

/** Whether a commit has the file above. Throws when the commit is not known here. */
function hasFloor(commit) {
  return execFileSync('git', ['ls-tree', '--name-only', commit, '--', FLOOR], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== '';
}

/** Stops a rollback across that line, and one where it cannot tell. */
export function guard(p, has = hasFloor) {
  if (!p.act) return p;
  try {
    if (!has(p.live.commit.id) || has(p.to.commit.id)) return p;
    return { ...p, act: false, why: 'the release before it would show private records to the wrong people. Read docs/RENDER.md, "Going back past email-only accounts"' };
  } catch {
    return { ...p, act: false, why: 'it could not check that the release before it is safe to go back to' };
  }
}

/** Longer than the checks and a build take, so by then the newest commit is live or is not coming. */
const TAKEOVER_MS = 45 * 60_000;

/**
 * Whether main's newest commit may still be on its way to replace the dead release. A failed check on
 * it would stop Render from deploying it, so the alarm waits, but not for ever.
 */
export function mayTakeOver(live, head, headAt, now = Date.now()) {
  return !!live && !!head && live.commit?.id !== head && now - headAt < TAKEOVER_MS;
}

/** When a commit was made, or 0 (long ago) when it is not known here. */
function commitTime(commit) {
  try {
    return Number(execFileSync('git', ['show', '-s', '--format=%ct', commit], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })) * 1000;
  } catch {
    return 0;
  }
}

/** Puts a release back: its saved build if Render still has it, otherwise a fresh build of the same commit. */
export async function putBack(render, service, to) {
  const quick = await render('POST', `/services/${service}/rollback`, { deployId: to.id });
  if (quick.ok) return 'rollback';
  // Free services keep a build for only 7 days.
  const rebuilt = await render('POST', `/services/${service}/deploys`, { commitId: to.commit.id });
  if (rebuilt.ok) return 'rebuild';
  throw new Error(`Render refused the rollback (HTTP ${quick.status}) and the rebuild (HTTP ${rebuilt.status})`);
}

async function main() {
  const { APP_URL, RENDER_SERVICE_ID: service, RENDER_API_KEY: key, HEAD_COMMIT = '' } = process.env;
  if (!APP_URL) throw new Error('Set APP_URL');
  if (await isUp(APP_URL)) return console.log('The site answers.');
  if (!key || !service) {
    console.log('::error::The site is down. Automatic rollback is off (RENDER_API_KEY and RENDER_SERVICE_ID are not both set).');
    process.exitCode = 1;
    return;
  }
  const render = (method, path, body) =>
    fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  const res = await render('GET', `/services/${service}/deploys?limit=20`);
  if (!res.ok) throw new Error(`Render would not list releases (HTTP ${res.status})`);
  const p = guard(plan((await res.json()).map((x) => x.deploy ?? x)));
  if (!p.act) {
    const waiting = mayTakeOver(p.live, HEAD_COMMIT, HEAD_COMMIT ? commitTime(HEAD_COMMIT) : 0);
    console.log(`::${waiting ? 'warning' : 'error'}::The site is down. Nothing was rolled back: ${p.why}.`);
    process.exitCode = waiting ? 0 : 1;
    return;
  }
  const how = await putBack(render, service, p.to);
  console.log(`::error::The site was down after release ${p.live.commit.id.slice(0, 7)}. Put ${p.to.commit.id.slice(0, 7)} back (${how}).`);
  process.exitCode = p.live.commit.id === HEAD_COMMIT || !HEAD_COMMIT ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.log(`::error::${e.message}`);
    process.exitCode = 1;
  });
}
