#!/bin/sh
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=apppass="$APP_DB_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE lavadero_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD %L', :'apppass')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'lavadero_app')
\gexec
SQL
