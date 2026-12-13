#!/bin/sh
# Creates the restricted role the API connects as, with the password from APP_DB_PASSWORD.
# It does not own the tables, so row-level security applies to every query it runs.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v pw="$APP_DB_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE clinic_app LOGIN PASSWORD %L', :'pw')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'clinic_app') \gexec
SQL
