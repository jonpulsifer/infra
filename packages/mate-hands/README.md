# @repo/mate-hands

mate-hands is the tool daemon in a [Crew](../../docs/apps/mate/how-it-works.md) sandbox. Crew starts it over one `pods/exec` stream and sends it newline-delimited JSON calls: the file and shell methods of pi-durable's `ExecutionEnv`, `writeFiles`, and `hello`, `ping`, `cancel` and `shutdown`. `src/protocol.ts` holds the wire types both sides import, and `apps/mate/src/executor.ts` is Crew's client. Crew opens one link per turn, at the turn's first tool call, and shuts the daemon down when the turn ends.

A daemon kills every process group it started, and exits, on stdin EOF, on `shutdown`, or when no message arrives within `--watchdog-ms`, 30 seconds by default. The client pings every third of that window. Reads stop at `--max-read-bytes`, and every buffer has a limit, listed in the `hello` answer.

## TLS over stdio

`--tls-stdio` requires a short-lived server certificate and key on a memory mount at `/run/mate-hands/tls/tls.crt` and `/run/mate-hands/tls/tls.key`. The daemon waits up to ten seconds for TLS before claiming an epoch. It opens no listener, disables the credential broker and never falls back to plaintext. The controller must verify the worker identity. TLS does not authenticate the controller; access to the exec stream remains the authorization boundary. The pilot accepts only `hello` and `ping` requests, plus `cancel` and `shutdown` notifications. This restriction does not isolate the mount from other processes. Do not run ordinary workers or untrusted commands with access to the key mount.

TLS mode rejects `writeFiles` because the controller uses it to stamp credentials when the broker is absent. This also excludes skill uploads. Use only for a fresh, credential-free shadow that skips stamping; ordinary file and shell calls still work.

## Epochs

A daemon records its process groups under `--state-dir`, so a daemon started with a newer `--epoch` kills what an older one left. A record with an epoch at or above a new daemon's supersedes it only while the process that wrote it lives. The new daemon kills a dead one's groups and removes its record, whatever its epoch, and removes a record not named for its own epoch and pid. A `superseded` error carries the highest live `epoch`, which `HandsError.ownerEpoch` reads, so a client can start its next daemon past it.

The client refuses a daemon whose `hello` names another `PROTOCOL_VERSION`, so a sandbox built from an older image fails to connect with `mismatch`.

## Files

Reads and writes open only regular files. Each call opens its path without blocking and checks the file it opened, so a FIFO, a socket, a device, or a symlink to one is refused with `invalid` and cannot hold the daemon. `exists` and `fileInfo` answer as pi's `NodeExecutionEnv` does: a FIFO, a socket or a device is an `invalid` "Unsupported file type", and a symlink to one is a `symlink`.

`writeFiles` writes credential files. It writes each file to a new temp file beside its path, sets its `mode` whatever the umask, syncs it, and renames it over the path, so a symlink there is replaced and not followed. Missing parents get `dirMode`, 0700 by default, and existing ones keep their mode. Empty content leaves an empty file. Files are written in order: a failure names its path, and the files before it stay written. The call is one request, so `maxRequestBytes` bounds it.

## Preview

`previewRequest` sends one HTTP request to the sandbox dev server on `127.0.0.1:8787`. It accepts a relative path, a method, and optional text and content type. It does not follow redirects or pass through caller headers. It returns status, content type, and up to 64 KiB of response text, with a five-second deadline. It is an internal daemon call, not a browser route.

## Develop

```bash
bun run --cwd packages/mate-hands test
bun run --cwd packages/mate-hands typecheck
bun run --cwd packages/mate-hands lint
bun run --cwd packages/mate-hands compile
```

The tests start the daemon from source over pipes. `compile` writes the single binary to `dist/mate-hands`.

## Deploy

The package has no manifests of its own. The `images/mate-sandbox` image compiles it with `bun build --compile` and installs it at `/usr/local/bin/mate-hands`. The `apps/mate` image copies `src/` for the protocol module.
