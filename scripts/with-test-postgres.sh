#!/usr/bin/env bash
set -euo pipefail

expected=$(jq -er '.packageManager' package.json)
actual="bun@$(bun --version)"
if [[ $actual != "$expected" ]]; then
  echo "Expected $expected from package.json, found $actual. Use a fresh worker or switch Bun versions." >&2
  exit 1
fi
if ! version=$(postgres --version) || [[ $version != 'postgres (PostgreSQL) 18.'* ]]; then
  echo 'Expected PostgreSQL 18 server tools on PATH.' >&2
  exit 1
fi
printf '%s · %s\n' "$actual" "$version"

work=$(mktemp -d "${TMPDIR:-/tmp}/ts-postgres.XXXXXXXX")
data=$work/data
cleanup() {
  if [[ -f $data/postmaster.pid ]]; then
    pg_ctl -D "$data" -m immediate -w stop >/dev/null || exit 1
  fi
  rm -rf -- "$work"
}
child=
cancel() {
  trap '' INT TERM HUP
  if [[ -n $child ]]; then
    kill -TERM -- "-$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  exit "$1"
}
trap cleanup EXIT
trap 'cancel 130' INT
trap 'cancel 143' TERM
trap 'cancel 129' HUP

password=$(bun --no-env-file -e 'console.log(crypto.randomUUID())')
printf '%s\n' "$password" | initdb -D "$data" -U postgres --pwfile=/dev/stdin \
  --auth-host=scram-sha-256 --auth-local=reject --no-sync --locale=C --encoding=UTF8 \
  -c max_connections=300 -c fsync=off -c synchronous_commit=off -c full_page_writes=off >/dev/null
for attempt in 1 2 3; do
  port=$(bun --no-env-file -e '
    const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    console.log(listener.port);
    listener.stop(true);
  ')
  : >"$work/postgres.log"
  if pg_ctl -D "$data" -l "$work/postgres.log" -o "-h 127.0.0.1 -p $port -k ''" -w start >/dev/null 2>&1; then
    break
  fi
  if [[ $attempt == 3 ]] || ! grep -q 'Address already in use' "$work/postgres.log"; then
    grep -E 'FATAL:|PANIC:|could not bind' "$work/postgres.log" >&2 || echo 'PostgreSQL startup failed' >&2
    exit 1
  fi
done
export DATABASE_URL="postgres://postgres:$password@127.0.0.1:$port/postgres"
bun --no-env-file - <<'JS'
const db = new Bun.SQL(process.env.DATABASE_URL);
await db`CREATE DATABASE spindrift`;
await db.close();
JS
export DATABASE_URL="${DATABASE_URL%/*}/spindrift"
export MATE_TEST_DATABASE_URL="$DATABASE_URL" PI_STORE_TEST_DATABASE_URL="$DATABASE_URL"
set -m
"$@" <&0 &
child=$!
set +m
wait "$child"
