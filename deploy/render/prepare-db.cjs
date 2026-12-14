// Used by start.sh. Creates (or updates the password of) the restricted clinic_app role with
// the database owner's connection, then prints the clinic_app connection string. The API
// connects as clinic_app, which does not own the tables, so row-level security applies.
const { createRequire } = require('node:module');
const requireApi = createRequire('/app/apps/api/package.json');
const { Client } = requireApi('pg');

async function main() {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  const password = process.env.APP_DB_PASSWORD;
  if (!ownerUrl || !password) throw new Error('Set DATABASE_OWNER_URL and APP_DB_PASSWORD');
  const db = new Client({ connectionString: ownerUrl });
  await db.connect();
  const lit = (await db.query('SELECT quote_literal($1::text) AS q', [password])).rows[0].q;
  const exists = (await db.query("SELECT 1 FROM pg_roles WHERE rolname = 'clinic_app'")).rowCount;
  await db.query(`${exists ? 'ALTER' : 'CREATE'} ROLE clinic_app LOGIN PASSWORD ${lit}`);
  // CONNECT on the database, so it works even where PUBLIC has had it revoked.
  const dbName = (await db.query('SELECT current_database() AS d')).rows[0].d;
  await db.query(`GRANT CONNECT ON DATABASE "${dbName.replace(/"/g, '""')}" TO clinic_app`);
  await db.end();
  const u = new URL(ownerUrl);
  u.username = 'clinic_app';
  u.password = encodeURIComponent(password);
  process.stdout.write(u.toString());
}

main().catch((e) => {
  console.error('Database setup failed:', e.message);
  process.exit(1);
});
