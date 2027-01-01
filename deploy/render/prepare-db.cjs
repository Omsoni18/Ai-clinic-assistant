// Used by start.sh, with the database owner's connection (DATABASE_OWNER_URL).
//   node prepare-db.cjs role      Creates the restricted clinic_app role, or updates its password if
//                                 that changed, and prints its connection string. The API connects as
//                                 clinic_app, which does not own the tables, so row-level
//                                 security applies.
//   node prepare-db.cjs lockdown  After migrations: on Supabase, takes the app's tables away from
//                                 Supabase's built-in web API roles (anon, authenticated), so the
//                                 tables are reachable only through this app.
const { createRequire } = require('node:module');
const requireApi = createRequire(require('node:path').join(__dirname, '../../apps/api/package.json'));
const { Client } = requireApi('pg');

const ownerUrl = process.env.DATABASE_OWNER_URL;

async function withDb(fn) {
  const db = new Client({ connectionString: ownerUrl });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

/** Several servers starting at once would otherwise change the same role together, and one would fail. */
const LOCK = "SELECT pg_advisory_lock(hashtext('clinic-prepare-db'))";

function appUrl(password) {
  const u = new URL(ownerUrl);
  // Connection poolers such as Supabase's name the user "<role>.<project>": keep the project part.
  const dot = u.username.indexOf('.');
  u.username = 'clinic_app' + (dot >= 0 ? u.username.slice(dot) : '');
  u.password = encodeURIComponent(password);
  return u.toString();
}

async function canSignIn(connectionString) {
  const db = new Client({ connectionString, connectionTimeoutMillis: 10_000 });
  db.on('error', () => {}); // a connection lost later must not stop the start
  try {
    await db.connect();
    return true;
  } catch {
    return false;
  } finally {
    await db.end().catch(() => {});
  }
}

async function role() {
  const password = process.env.APP_DB_PASSWORD;
  if (!password) throw new Error('Set APP_DB_PASSWORD');
  const url = appUrl(password);
  await withDb(async (db) => {
    await db.query(LOCK); // released when the connection closes
    const lit = (await db.query('SELECT quote_literal($1::text) AS q', [password])).rows[0].q;
    const exists = (await db.query("SELECT 1 FROM pg_roles WHERE rolname = 'clinic_app'")).rowCount;
    // Setting even the same password again changes how Postgres stores it, and Supabase's pooler then
    // refuses the next sign-in (28P01). So leave a password that already works alone.
    if (!exists || !(await canSignIn(url))) {
      await db.query(`${exists ? 'ALTER' : 'CREATE'} ROLE clinic_app LOGIN PASSWORD ${lit}`);
    }
    const dbName = (await db.query('SELECT current_database() AS d')).rows[0].d;
    try {
      await db.query(`GRANT CONNECT ON DATABASE "${dbName.replace(/"/g, '""')}" TO clinic_app`);
    } catch {
      // Not the database's owner (as on Supabase): CONNECT comes from PUBLIC instead.
    }
  });
  process.stdout.write(url);
}

async function lockdown() {
  await withDb(async (db) => {
    await db.query(LOCK);
    const roles = (await db.query("SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')")).rows;
    for (const { rolname } of roles) {
      await db.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${rolname}`);
      await db.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${rolname}`);
      await db.query(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM ${rolname}`);
    }
  });
}

const steps = { role, lockdown };
const step = steps[process.argv[2]];
if (!ownerUrl) {
  console.error('Set DATABASE_OWNER_URL');
  process.exit(1);
}
if (!step) {
  console.error('Usage: prepare-db.cjs role|lockdown');
  process.exit(1);
}
step().catch((e) => {
  console.error('Database setup failed:', e.message);
  process.exit(1);
});
