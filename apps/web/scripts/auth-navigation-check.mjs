// Browser checks for signing out, /login and private pages (Phase 16 acceptance tests).
//
// Needs the API (OTP_DEV_MODE=true, demo data from `pnpm db:seed`) and the web app running, and
// psql access to the same database for the expired-session and multi-role checks:
//   BASE_URL=http://localhost:3000 DB_URL=postgresql://clinic:clinic@localhost:5432/clinic \
//     node apps/web/scripts/auth-navigation-check.mjs
// Uses the Playwright that is installed with the browser (require('playwright')).
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const DB = process.env.DB_URL ?? 'postgresql://clinic:clinic@localhost:5432/clinic';
const sql = (q) => execFileSync('psql', [DB, '-qtAc', q], { encoding: 'utf8' }).trim();

// Start from the demo data as seeded: the owner is not also a patient, nobody has a saved workspace.
sql("DELETE FROM patients WHERE name = 'Owner as patient'");
sql('UPDATE users SET preferred_workspace = NULL');

const results = [];
async function check(name, fn) {
  try { await fn(); results.push([name, 'pass']); console.log(`✓ ${name}`); }
  catch (e) { results.push([name, 'FAIL', e.message]); console.log(`✗ ${name}\n    ${e.message.split('\n')[0]}`); }
}
const assert = (ok, msg) => { if (!ok) throw new Error(msg); };
const path = (page) => { const u = new URL(page.url()); return `${u.pathname}${u.search}`; };

const browser = await chromium.launch();
const fresh = async () => { const ctx = await browser.newContext(); return { ctx, page: await ctx.newPage() }; };

/** Signs in on the open /login page with a dev-mode code; picks `pick` when a workspace list shows. */
async function signIn(page, mobile, { pick } = {}) {
  await page.fill('#mobile', mobile);
  await page.getByRole('button', { name: 'Send OTP' }).click();
  const dev = await page.getByText('Dev mode: your code is').locator('b').textContent();
  await page.getByLabel('Verification code 1').click();
  await page.keyboard.type(dev.trim());
  if (pick) {
    await page.getByRole('heading', { name: 'Choose where to go' }).waitFor();
    await page.getByRole('button', { name: pick }).click();
  }
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
}

async function loginAt(page, mobile, opts) {
  await page.goto(`${BASE}/login`);
  await signIn(page, mobile, opts);
}

/** Clicks the visible sign-out button and checks the landing: exactly /, the note, storage cleared. */
async function logoutAndCheck(page) {
  await page.getByRole('button', { name: /^(sign out|logout|log out)$/i }).first().click();
  await page.waitForURL(`${BASE}/`, { timeout: 20000 });
  assert(path(page) === '/', `landed on ${path(page)}, not /`);
  await page.getByText('You have successfully logged out.').waitFor({ timeout: 5000 });
  const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k !== 'lang'));
  assert(keys.length === 0, `localStorage still has ${keys.join(', ')}`);
  const cookies = (await page.context().cookies()).map((c) => c.name);
  assert(!cookies.includes('cs_session') && !cookies.includes('__Host-cs_session') && !cookies.includes('cs_csrf'), `cookies left: ${cookies.join(', ')}`);
  assert(!(await page.locator('#mobile').count()), 'homepage shows the login form');
}

/** After logout, Back must not show the private page again: it either stays public or asks to log in. */
async function backIsSafe(page, privateText) {
  await page.goBack().catch(() => {});
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
  const u = new URL(page.url());
  if (u.protocol === 'about:') return; // left the site entirely: nothing of it shown
  if (privateText) assert(!(await page.getByText(privateText).count()), `Back showed "${privateText}" on ${u.pathname}`);
  assert(u.pathname === '/' || u.pathname === '/login', `Back stayed on private page ${u.pathname}`);
}

// ---------------------------------------------------------------- 7, 8, 9, 10
await check('8. opening / shows the homepage, not login', async () => {
  const { ctx, page } = await fresh();
  await page.goto(`${BASE}/`);
  assert(path(page) === '/', `went to ${path(page)}`);
  assert(!(await page.locator('#mobile').count()), 'login form on homepage');
  await ctx.close();
});

await check('7. opening /login directly shows the login form', async () => {
  const { ctx, page } = await fresh();
  await page.goto(`${BASE}/login`);
  await page.locator('#mobile').waitFor();
  assert(path(page) === '/login', `went to ${path(page)}`);
  await page.getByRole('heading', { name: 'Log in' }).waitFor();
  await ctx.close();
});

await check('5. public pages open without login (/doctors /clinics /hospitals /companies /finance /search /about /contact /register /services)', async () => {
  const { ctx, page } = await fresh();
  for (const p of ['/doctors', '/clinics', '/hospitals', '/companies', '/finance', '/search', '/about', '/contact']) {
    const r = await page.goto(`${BASE}${p}`);
    assert(r.status() === 200 && new URL(page.url()).pathname === p, `${p} → ${page.url()} (${r.status()})`);
  }
  await page.goto(`${BASE}/register`);
  assert(new URL(page.url()).pathname === '/register', `/register → ${page.url()}`);
  await page.getByRole('heading', { name: 'Who is registering?' }).waitFor();
  await page.goto(`${BASE}/services`);
  assert(new URL(page.url()).pathname === '/search', `/services → ${page.url()}`);
  await ctx.close();
});

await check('9. logged-out visitors cannot open private dashboards (sent to /login with a safe return)', async () => {
  const { ctx, page } = await fresh();
  for (const p of ['/today', '/patients', '/client', '/me', '/admin', '/billing', '/settings', '/security']) {
    const r = await page.request.get(`${BASE}${p}`, { maxRedirects: 0 });
    assert(r.status() === 307 || r.status() === 308, `${p} answered ${r.status()} without a session`);
    const loc = r.headers().location;
    assert(loc === `/login?next=${encodeURIComponent(p)}`, `${p} → ${loc}`);
    await page.goto(`${BASE}${p}`);
    await page.locator('#mobile').waitFor();
  }
  await ctx.close();
});

await check('10. previously stored roles in the browser cause no redirect', async () => {
  const { ctx, page } = await fresh();
  await page.goto(`${BASE}/`);
  await page.evaluate(() => {
    localStorage.setItem('role', 'OWNER'); localStorage.setItem('workspace', 'CLINIC');
    localStorage.setItem('token', 'stale'); localStorage.setItem('lastDashboard', '/today');
  });
  await ctx.addCookies([{ name: 'cs_csrf', value: 'stale', url: BASE }]);
  await page.goto(`${BASE}/login`);
  await page.locator('#mobile').waitFor();
  await page.waitForTimeout(1000);
  assert(path(page) === '/login', `went to ${path(page)}`);
  await page.goto(`${BASE}/`);
  await page.waitForTimeout(1000);
  assert(path(page) === '/', `homepage went to ${path(page)}`);
  await ctx.close();
});

await check('open redirects are refused (?next=//evil.example, https://evil.example, /\\evil.example)', async () => {
  for (const bad of ['//evil.example', 'https://evil.example', '/\\evil.example', '/%2F%2Fevil.example']) {
    const { ctx, page } = await fresh();
    await page.goto(`${BASE}/login?next=${encodeURIComponent(bad)}`);
    await signIn(page, '9000000003');
    const u = new URL(page.url());
    // Never another site; a stray address stays on this site (at worst its "not found" page).
    assert(u.origin === BASE && !u.hostname.includes('evil'), `${bad} → ${page.url()}`);
    await ctx.close();
  }
});

// ---------------------------------------------------------------- 1–6 logout
await check('2. doctor logout returns to / and Back shows nothing private', async () => {
  const { ctx, page } = await fresh();
  await loginAt(page, '9000000002');
  assert(new URL(page.url()).pathname === '/today', `doctor landed on ${page.url()}`);
  await page.goto(`${BASE}/patients`);
  await page.getByText('Sunita Rao').first().waitFor({ timeout: 15000 });
  await logoutAndCheck(page);
  await backIsSafe(page, 'Sunita Rao');
  await page.goto(`${BASE}/patients`);
  await page.locator('#mobile').waitFor();
  await ctx.close();
});

await check('receptionist and nurse logout return to /', async () => {
  for (const m of ['9000000003', '9000000004']) {
    const { ctx, page } = await fresh();
    await loginAt(page, m);
    await logoutAndCheck(page);
    await ctx.close();
  }
});

await check('3. clinic owner logout returns to /', async () => {
  const { ctx, page } = await fresh();
  await loginAt(page, '9000000001');
  await logoutAndCheck(page);
  await backIsSafe(page);
  await ctx.close();
});

await check('5. finance user (accountant) logout returns to /', async () => {
  const { ctx, page } = await fresh();
  await loginAt(page, '9000000005');
  await logoutAndCheck(page);
  await ctx.close();
});

await check('1. patient logout returns to /', async () => {
  const { ctx, page } = await fresh();
  await loginAt(page, '9811111111');
  assert(new URL(page.url()).pathname.startsWith('/me'), `patient landed on ${page.url()}`);
  await logoutAndCheck(page);
  await backIsSafe(page);
  await ctx.close();
});

await check('4. company owner (new software company) logout returns to /', async () => {
  const { ctx, page } = await fresh();
  const mobile = `97${String(Date.now()).slice(-8)}`;
  await page.goto(`${BASE}/login?register=1&as=business`);
  await page.fill('#mobile', mobile);
  await page.getByRole('button', { name: 'Send OTP' }).click();
  const dev = await page.getByText('Dev mode: your code is').locator('b').textContent();
  await page.getByLabel('Verification code 1').click();
  await page.keyboard.type(dev.trim());
  await page.locator('#biz-type').waitFor();
  await page.selectOption('#biz-type', 'software').catch(async () => { await page.click('#biz-type'); });
  await page.fill('#owner-name', 'Test Owner');
  await page.fill('#clinic-name', 'Nav Test Software');
  await page.getByRole('button', { name: /^Create/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
  await logoutAndCheck(page);
  await ctx.close();
});

// ---------------------------------------------------------------- 11–13 after sign-in
await check('12. a person with several workspaces chooses one (and can ask to always open it)', async () => {
  sql("INSERT INTO patients (id, clinic_id, name, mobile) SELECT gen_random_uuid(), id, 'Owner as patient', '919000000001' FROM clinics ORDER BY created_at LIMIT 1");
  const { ctx, page } = await fresh();
  await page.goto(`${BASE}/login`);
  await page.fill('#mobile', '9000000001');
  await page.getByRole('button', { name: 'Send OTP' }).click();
  const dev = await page.getByText('Dev mode: your code is').locator('b').textContent();
  await page.getByLabel('Verification code 1').click();
  await page.keyboard.type(dev.trim());
  await page.getByRole('heading', { name: 'Choose where to go' }).waitFor();
  await page.getByText('Always open the one I choose when I log in').waitFor();
  await page.getByRole('button', { name: /My dashboard/ }).click();
  await page.waitForURL((u) => u.pathname.startsWith('/me'));
  await logoutAndCheck(page);
  await ctx.close();
  sql("DELETE FROM patients WHERE name = 'Owner as patient'");
});

await check('13. a page of another workspace is refused with a way to the person\'s own', async () => {
  const { ctx, page } = await fresh();
  await loginAt(page, '9811111111');
  await page.goto(`${BASE}/today`);
  await page.getByRole('heading', { name: 'No access to that page' }).waitFor({ timeout: 15000 });
  assert(await page.getByText('Your account cannot open the page you asked for').count(), 'no denial message');
  await page.getByRole('button', { name: 'Go to my workspace' }).click();
  await page.waitForURL((u) => u.pathname.startsWith('/me'));
  await ctx.close();
});

await check('after sign-in the person returns to the page they asked for, when allowed', async () => {
  const { ctx, page } = await fresh();
  await page.goto(`${BASE}/patients`);
  await page.waitForURL((u) => u.pathname === '/login');
  await signIn(page, '9000000003');
  assert(new URL(page.url()).pathname === '/patients', `went to ${page.url()}`);
  await ctx.close();
});

// ---------------------------------------------------------------- 14, multiple tabs
await check('14. an expired session is handled safely (sent to /login, nothing private shown)', async () => {
  const { ctx, page } = await fresh();
  await loginAt(page, '9000000004');
  sql("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE revoked_at IS NULL AND user_id = (SELECT id FROM users WHERE mobile = '919000000004')");
  await page.goto(`${BASE}/patients`);
  await page.locator('#mobile').waitFor({ timeout: 15000 });
  assert(new URL(page.url()).pathname === '/login', `stayed on ${page.url()}`);
  assert(!(await page.getByText('Sunita Rao').count()), 'private data shown');
  await ctx.close();
});

await check('multiple tabs: logging out in one tab signs out the other', async () => {
  const { ctx, page } = await fresh();
  await loginAt(page, '9000000003');
  const other = await ctx.newPage();
  await other.goto(`${BASE}/patients`);
  await other.getByText('Sunita Rao').first().waitFor({ timeout: 15000 });
  await logoutAndCheck(page);
  await other.waitForURL(`${BASE}/`, { timeout: 10000 });
  assert(!(await other.getByText('Sunita Rao').count()), 'other tab still shows patients');
  await ctx.close();
});

await check('private pages are sent with Cache-Control: no-store', async () => {
  const { ctx, page } = await fresh();
  await loginAt(page, '9000000003');
  const r = await page.request.get(`${BASE}/patients`, { maxRedirects: 0 });
  assert(/no-store/.test(r.headers()['cache-control'] ?? ''), `cache-control: ${r.headers()['cache-control']}`);
  await ctx.close();
});

await browser.close();
const failed = results.filter((r) => r[1] !== 'pass');
console.log(`\n${results.length - failed.length}/${results.length} browser checks passed`);
process.exit(failed.length ? 1 : 0);
