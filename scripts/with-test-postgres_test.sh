#!/usr/bin/env bash
set -euo pipefail

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export TMPDIR="$work"
export DATABASE_URL=invalid MATE_TEST_DATABASE_URL=invalid PI_STORE_TEST_DATABASE_URL=invalid

check_cleanup() {
  if compgen -G "$work/ts-postgres.*" >/dev/null; then
    echo 'Temporary PostgreSQL directory survived the command' >&2
    exit 1
  fi
}

printf '%s\n' '{"packageManager":"bun@0.0.0"}' >"$work/package.json"
if (cd "$work" && bash "$OLDPWD/scripts/with-test-postgres.sh" true) 2>"$work/error"; then
  echo 'Unexpected success with the wrong Bun version' >&2
  exit 1
fi
grep -q 'Expected bun@0.0.0' "$work/error"

bash scripts/with-test-postgres.sh bun --no-env-file - <<'JS'
import assert from 'node:assert/strict';
const { DATABASE_URL, MATE_TEST_DATABASE_URL, PI_STORE_TEST_DATABASE_URL } = process.env;
assert.equal(new URL(DATABASE_URL).hostname, '127.0.0.1');
assert(MATE_TEST_DATABASE_URL === DATABASE_URL && PI_STORE_TEST_DATABASE_URL === DATABASE_URL);
const db = new Bun.SQL(DATABASE_URL);
const [row] = await db`SELECT current_database() AS name, current_setting('listen_addresses') AS host,
  current_setting('unix_socket_directories') AS sockets, current_setting('max_connections') AS connections,
  current_setting('fsync') AS fsync, current_setting('synchronous_commit') AS sync,
  current_setting('full_page_writes') AS writes`;
assert.deepEqual(row, {
  name: 'spindrift', host: '127.0.0.1', sockets: '', connections: '300', fsync: 'off', sync: 'off', writes: 'off',
});
await db`CREATE DATABASE smoke`;
await db`DROP DATABASE smoke`;
await db.close();
await Bun.write(`${process.env.TMPDIR}/connected`, 'ok');
JS
[[ -s $work/connected ]]
check_cleanup

rc=0
bash scripts/with-test-postgres.sh bash -c 'exit 42' || rc=$?
[[ $rc == 42 ]]
check_cleanup

rc=0
bash scripts/with-test-postgres.sh bash -c 'kill -TERM "$PPID"; sleep 5; touch "$TMPDIR/survived"' || rc=$?
[[ $rc == 143 && ! -e $work/survived ]]
check_cleanup
