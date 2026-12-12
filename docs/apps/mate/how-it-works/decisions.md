---
title: How Rowbutt works decisions
description: The constraints behind mate's code, grouped by topic, that a maintainer would otherwise break.
---

These are the constraints behind [how Rowbutt works](../how-it-works.md). Each bullet names the file it governs.

## Boot and shutdown

- An unreadable GitHub key or SSH key, a Slack failure, a missing voice model and an unbindable web port do not stop boot. With one replica, a refused boot takes every chat surface down. `apps/mate/src/mate.ts`
- Slack starts before the Discord gateway, so a revoked or rate-limited Discord token cannot hold Slack back. `apps/mate/src/mate.ts`
- Shutdown stops Slack and web intake first, because envelopes are acknowledged on receipt, then drains turns while both surfaces can still post. `apps/mate/src/mate.ts`
- The credential store closes before the database pool, so a running refresh saves its rotated token. `apps/mate/src/mate.ts`
- On SIGTERM mate closes the harness under each running turn and leaves the run open in the store. The caller delivers nothing and keeps the thread's turn mark. `apps/mate/src/brain-port.ts`
- A Stop pressed during the drain is not delivered, because the gateway has left. The drain deadline abandons the turn, which stays open for the next process. `apps/mate/test/mate.test.ts`
- A resume count is recorded before the resume runs, so a resume that crashes mate is not retried forever. A resume that SIGTERM stopped gets its count back. `apps/mate/src/threads.ts`
- A process that shares mate-db with the running mate adds its surfaces without rehydrating. Otherwise it opens or resumes threads the live mate owns. `apps/mate/src/surface.ts`
- After a restart the chat surfaces connect one at a time, so a Discord connection that never opens does not block Slack's threads. `apps/mate/test/surface.test.ts`
- The smoke run answers on the fallback model only. A second holder of the ChatGPT refresh token could spend it under the running mate. `apps/mate/src/smoke.ts`
- The people registry is read once at boot, so a change needs a restart. A tailnet login is matched inside the registry module, and logs, metrics and rows carry only the person's id. `apps/mate/src/people.ts`
- The metrics resource carries only the service name. The exporter turns `service.instance.id` into a label and splits every pod into its own series. `apps/mate/src/telemetry.ts`
- Metric instruments are re-created when the global provider changes, because the metrics API has no re-binding proxy. Histogram views set explicit buckets, since the SDK defaults stop at 10,000 ms. `apps/mate/src/metrics.ts`
- A gauge for an unconfigured feature stays absent, so no alert fires for it. The sandbox gauge reports on every collection, because `MateNotReporting` fires on its absence. `apps/mate/src/metrics.ts`
- The session budget gauges stop reporting once the reading is older than the limit's reset time. A stale low reading keeps a reserve alert firing after the budget resets. `apps/mate/src/metrics.ts`
- The spare sandbox count is zero unless the config gives a number, because each spare holds the memory of a sandbox. `apps/mate/test/config.test.ts`
- The turn cap stays under 120 minutes, and under 55 while the GitHub App is set, because a sandbox's `shutdownTime` is never more than two hours out. `clusters/offsite/apps/mate/deployment.yaml`
- A profile's turn limit never exceeds `MATE_TURN_MINUTES`, because the lifetimes of the sandbox tokens follow that setting. `apps/mate/src/profiles.ts`
- The Deployment has no liveness probe. `/healthz` returns 503 while the identify-budget guard sleeps, and a restart burns the budget it protects. `clusters/offsite/apps/mate/deployment.yaml`
- Turbo prune leaves the profile input files out of the pruned workspace. Each needs its own way into the image, a rebuild when it changes and a test run when it changes. `apps/mate/test/profile.test.ts`

## Model routing and ChatGPT sign-in

- The router retries ChatGPT over SSE, one request at a time, while its breaker is open. Only SSE carries the usage-limit reset header, and the WebSocket path drops it. `apps/mate/src/route.ts`
- The primary model timeout is 120 seconds. Codex answers its first byte in under a second, and its slowest silent reasoning took about 45 seconds. `apps/mate/src/route.ts`
- The router's reason phrases match none of pi's retry or overflow patterns, so a fallback's error keeps its own retry verdict under the prefix. `apps/mate/src/route.ts`
- The router adds no clause to a fallback error that changes pi's verdict, because pi retries, compacts or gives up by the error's words. `apps/mate/test/route.test.ts`
- A ChatGPT failure is classified by its text before its HTTP status for usage limits, because OpenAI answers a plan without Codex with the usage-limit text and a status of its own. `apps/mate/src/route.ts`
- A 400, 401 or 403 on a token refresh marks a dead refresh token. Any other refresh failure may pass on retry. `apps/mate/src/route.ts`
- The router forces one rotation per refused token. A refusal of a token issued after that rotation means the account or client is refused, so the keeper hears that instead. `apps/mate/src/route.ts`
- Error text stays out of logs and forwarded failures for the `auth` and `unconfigured` reasons, because those errors can quote the sign-in. Other errors are redacted and logged. `apps/mate/src/route.ts`
- ChatGPT requests count at zero cost, because list price bills a flat-rate plan. `apps/mate/src/route.ts`
- The ChatGPT sign-in test request goes straight to each provider, not through the router, and the router sends it nowhere but ChatGPT. `apps/mate/src/brain-inputs.ts`
- Sign-in failures are reported as fixed classes and codes, because pi's device and token errors can quote the full token response. `apps/mate/src/chatgpt.ts`
- The keeper passes no abort signal, so a Stop in a turn cannot cut off a rotation. `apps/mate/src/chatgpt.ts`
- After a forced rotation pi can throw, because the next token lasts as long as the old one at most. The keeper treats a throw after a saved credential as a successful refresh. `apps/mate/src/chatgpt.ts`
- Only a process with a ChatGPT primary model holds the sign-in, so a process answering on another model never spends mate's refresh token. `apps/mate/src/mate.ts`
- The credential store holds no credential for a provider that uses a key file, because a stored credential owns its provider in pi and overrides the key file. `apps/mate/src/credential-store.ts`
- The credential store keeps a refreshed credential even when the caller stops waiting, and close waits for running writes. A refresh spends the old token at the provider, so a lost write locks out the sign-in. `apps/mate/src/credential-store.ts`
- Credential store failures are logged as the error class and codes only, because Postgres puts the failing row, credential included, in the error detail. `apps/mate/src/credential-store.ts`
- The OpenCode Go key is read from a mounted file on every request, and it never enters `process.env`, stream options or a log. `apps/mate/src/model.ts`
- An unsupported thinking level fails at boot. The catalog maps it to null, which sends no reasoning parameter, so the model would think at its own default. `apps/mate/src/model.ts`
- A fallback with a smaller context window than the primary draws a warning, because compaction follows the lane's window and the fallback could overflow. `apps/mate/src/model.ts`
- Setting `MATE_FALLBACK_MODEL` to `none` is the rollback. Nothing routes, and requests drop another model's reasoning blocks. An unset fallback thinking level takes the nearest level to `MATE_THINKING`. `apps/mate/test/model.test.ts`

## Brain and pi sessions

- pi refuses an empty prompt, so a bare mention or an attachment-only message gets a fixed notice. mate passes on only the text of a message. `apps/mate/src/brain.ts`
- mate adds the session id to every model request, because pi-durable sends none and the router names a request's thread by it. `apps/mate/src/brain.ts`
- pi has no error that marks a stored session as corrupt, and a session it cannot open after a rollback fails the same way. A session that will not open stays in place, and only faults in the middle of a turn set one aside. `apps/mate/src/brain.ts`
- A thread's tool registry holds only the base and bridged tools its profile lists, each name once. A tool the profile does not list never runs. `apps/mate/src/brain.ts`
- pi reports some failures only through a callback, and two of them leave a run that never settles. mate faults the running turn. A commit refused because mate-db is down retries while it stays down. `apps/mate/src/brain.ts`
- A bridged MCP tool name stays within 64 characters, the limit of pi's providers, and gets a hash suffix only when needed. A tool keeps its name once given, because pi throws on a duplicate and a saved run names its tools. `apps/mate/src/mcp.ts`
- A retired MCP client closes only after its last request settles, because closing earlier rejects requests that the stateless server still runs. `apps/mate/src/mcp.ts`
- An MCP server counts as down only for an unreachable fetch, a refused token or a closed client. Other HTTP errors and timeouts may be one failing command, since spindrift answers a throwing command with a 500. `apps/mate/src/mcp.ts`
- Every line mate posts that is not an answer stays in one list, so transcript replay leaves them out of a fresh session's history. A line mate stops posting stays listed, because old threads still hold it. `apps/mate/src/notices.ts`
- Tool card titles are redacted, because tool arguments can carry a secret into a public thread. A bash command is redacted before it is cut, since a cut secret is too short to match the redaction shape. `apps/mate/src/turn.ts`

## Sandboxes and mate-hands

- Every sandbox carries its guild id label, Slack threads included, so two mates in one namespace never list each other's sandboxes. `apps/mate/src/sandboxes.ts`
- mate finds a sandbox's pod through the Sandbox status selector, because the agent-sandbox controller sets no pod-name annotation. `apps/mate/src/sandboxes.ts`
- The kubelet can rerun the checkout init container while the workspace emptyDir survives, so only a finished clone's marker skips the checkout, and the script never cleans a populated workspace. `apps/mate/src/sandbox-shape.ts`
- The checkout falls back to GitHub when the mirror refuses, and git removes a failed clone's files itself, so a mirror outage slows a mint and never fails it. `apps/mate/test/sandboxes.test.ts`
- The mirror polls GitHub rather than waiting on a push hook, and a fresh sandbox can start up to 30 seconds behind `main`. A claimed spare still fetches forward from GitHub. `clusters/offsite/apps/mate/git-mirror.yaml`
- The mirror fetches branches only, because a `--mirror` refspec also pulls every pull request head on each poll. Its repository lives on a PersistentVolumeClaim, because every `mate-sandbox` build restarts it and a fresh clone crosses the offsite uplink. `clusters/offsite/apps/mate/git-mirror.yaml`
- Raising or clearing a cap in the console re-checks the waiting turns and sandboxes at once. A saved runtime missing from `MATE_SANDBOX_RUNTIME_CLASSES` runs on `runc`, and mate logs it at start. `apps/mate/src/mate.ts`
- A spare is minted with the shape of its day, so the sweep condemns a spare whose `lolwtf.ca/shape` differs from the current shape, as it does one on an older image. `apps/mate/src/sandboxes.ts`
- The turn meter asks `mate-hands` for `stats` and treats an unknown method as no sample, so a sandbox on an older image keeps working without one. `apps/mate/src/sandbox-lease.ts`
- The spare pool metric counts only spares a thread could adopt now. A pool that stopped refilling would otherwise look healthy while threads still get answers. `apps/mate/src/sandboxes.ts`
- A spare's pod template carries the same labels as the Sandbox, including `app.kubernetes.io/name`. The network policy selects on it, and a spare without it could reach the LAN. `apps/mate/test/sandboxes.test.ts`
- A spare has its own short TTL, because only the pool sweep renews it. Renewal and condemn patches carry the `resourceVersion`, so a stale write cannot land on a spare a thread just claimed. `apps/mate/test/sandboxes.test.ts`
- A claimed spare's clone is fetched forward before use, because it is as old as the spare. The ref is passed to the shell script as `$1` and never spliced into the script text. `apps/mate/test/sandboxes.test.ts`
- Each network name is the pod's `app.kubernetes.io/name`, and a CiliumNetworkPolicy under `clusters/offsite/apps/mate` selects each one. A test checks that every network has a policy. `apps/mate/src/profiles.ts`
- The `mate-sandbox-reader` network does not reach the Talos nodes, so read-only profiles hold no talosconfig and that network holds no grant but the reader identity. `apps/mate/src/profiles.ts`
- A sandbox with the default profile's pod is the only kind that adopts a spare, because the owner's next thread would otherwise adopt the custodian's or dreamer's. `apps/mate/src/profiles.ts`
- Automation turns share the sandbox slots with interactive ones but never take an owner's sandbox. An automation waiter preempts only an idle automation holder. `apps/mate/test/sandbox-lease.test.ts`
- The sandbox lease reaches GitHub only through a mint and revoke interface, so nothing in the lease can reach the App's private key. `apps/mate/src/lease.ts`
- The clone runs as the harness uid so the agent owns every file. `fsGroup` leaves the emptyDir root owned by uid 0, so git needs `safe.directory` for the workspace, and the image's agent user has no ident for commits. `apps/mate/test/sandboxes.test.ts`
- The model, its key and the kthx agent token stay in mate's pod. The checkout container gets no credential helper and no secrets. `apps/mate/test/sandboxes.test.ts`
- Each connection to `mate-hands` takes an epoch newer than every earlier one in the process, so the daemon kills whatever an earlier connection left running. A clock that steps back cannot repeat an epoch. `apps/mate/src/hands-env.ts`
- mate never closes stdin on an exec stream, because v4 framing has no half-close and kata-clh drops stdout after a stdin EOF. The daemon is asked to shut down with a request before the stream closes. `apps/mate/src/credentials.ts`
- A pods/exec stream to a Kata pod delivers no EOF, so the daemon keeps running when the stream closes and ends only on what the client says. `apps/mate/test/kube.test.ts`
- A refused pods/exec upgrade, such as a 403, reaches Bun's WebSocket as a bare close. mate reads the reason from a plain HTTP GET to the same URL. `apps/mate/test/kube.test.ts`
- The daemon stops on a watchdog, a shutdown message or supersession, and kills every process group it started, because a crashed client may never send EOF. `packages/mate-hands/src/daemon.ts`
- A command's capture ends when output goes quiet after the exit, because background children can hold the command's pipes open. `packages/mate-hands/src/exec.ts`
- The daemon opens only regular files, checked on the opened fd so a symlink to a FIFO is refused too. A FIFO opened for a blocking read or write never returns, ignores cancel and holds a thread of the filesystem pool. `packages/mate-hands/src/files.ts`
- The daemon treats its state directory as untrusted, because the agent can write there. Records open without blocking, must be regular files and match the epoch and pid in their name, and dead daemons' records cannot supersede a live one. `packages/mate-hands/src/groups.ts`
- The daemon is compiled with `.env` and bunfig autoloading off. It starts in HOME, which the agent writes, so it must not load configuration from its working directory. `images/mate-sandbox/Dockerfile`
- Tools are baked into the image under `/usr/local/bin`, because the agent runs as uid 1337 without root, HOME is an emptyDir and Debian's `/etc/profile` resets PATH in login shells. `images/mate-sandbox/Dockerfile`
- The sandbox kthx CLI is a pinned Bun bundle behind a shim, bumped weekly, so it can trail the apex by up to a week. The update check is off, because `kthx upgrade` installs a second copy the shim never runs. `images/mate-sandbox/Dockerfile`
- mise runs offline in the sandbox, so a missing tool fails the task at once. Online, mise installs it into HOME, a copy that goes with the sandbox, and hides the drift. `images/mate-sandbox/mise.toml`
- The sandbox image lists every repo tool in mise's `disable_tools`, because mise has no wildcard. An unlisted tool makes mise resolve it on every run, which fails offline. `apps/mate/test/sandboxes.test.ts`

## Sandbox and GitHub credentials

- Credential files are blanked with empty values in argv, because argv reaches the apiserver audit log and the exec stream cannot half-close stdin to carry the values. `apps/mate/src/credentials.ts`
- Cluster tokens use the `api` audience, the only one both apiservers list and folly's federation admits for an offsite token. The lifetime is at least ten minutes, the apiserver minimum. `apps/mate/src/credentials.ts`
- A bound cluster token cannot be revoked, so its expiry bounds any copy taken during a turn. The lifetime is the turn plus a short slack, so the token outlives a running kubectl. `apps/mate/src/credentials.ts`
- The sandbox kubeconfig names a CA when one is known and otherwise trusts the system store. It never sets `insecure-skip-tls-verify`. `apps/mate/src/credentials.ts`
- The sandbox reaches folly's Anchor hosts through the jump host in `MATE_SANDBOX_LAB_JUMP`, because offsite has no route to that network. The jump host is never optiplex, the only control plane of folly. `apps/mate/src/credentials.ts`
- The ssh client uses `accept-new` host key checking, because the home directory is a fresh emptyDir with no known hosts. A strict setting refuses every host, and a disabled one accepts a changed key. `apps/mate/src/credentials.ts`
- 1Password exports Ed25519 keys as PKCS#8, and a v2 key carries a public key that Bun's BoringSSL cannot parse. mate rebuilds it as v1 in OpenSSH format, because the sandbox's OpenSSH cannot load PKCS#8 Ed25519. `apps/mate/src/ssh-key.ts`
- A talosconfig whose client certificate carries any role but `os:reader` is refused. The Talos API reads roles from the certificate Organization and cannot revoke one, so a stored admin file hands every sandbox the nodes. `apps/mate/src/talosconfig.ts`
- A sandbox never carries a 1Password service account token. With the Connect host also set, `op` silently takes the Connect path and the other token hangs it. `apps/mate/src/sandboxes.ts`
- A sandbox gets the kthx CLI's claiming host and a projected token for Google's STS. The pod's own Kubernetes API token stays off, since the projected token carries the wrong audience for that API. `apps/mate/src/sandboxes.ts`
- The switchboard ring token Secret reference is optional, so a missing Secret cannot hold the pod in `CreateContainerConfigError`. The pod names the Secret and never carries the token. `apps/mate/test/sandboxes.test.ts`
- A reader-network sandbox is open to github.com only while its checkout clones. A baseline policy default-denies a sandbox whose own policy is missing. `apps/mate/src/sandboxes.ts`
- git asks every matching credential helper in config order and the first answer wins. The sandbox git environment sets an empty helper first, which clears earlier helpers for github.com. `apps/mate/src/sandboxes.ts`
- The git credential helper is scoped to github.com and fails a fill when the token file is absent or blank, because GitHub reads a blank password as a revoked credential. It never reads the token for store or erase, and `GIT_TERMINAL_PROMPT=0` keeps a missing credential from blocking on a terminal. `apps/mate/test/sandboxes.test.ts`
- The `gh` wrapper reads the token file path by variable name and passes the token to `gh` for one command, because `gh` ignores git's credential helper. The pod holds a path and never `GH_TOKEN` or `GITHUB_TOKEN`. `images/mate-sandbox/gh`
- Sandbox commits use the bot's noreply address resolved from GitHub (`<bot-id>+<slug>[bot]@users.noreply.github.com` when `/users/<slug>[bot]` returns an id) and stamped into `~/.gitconfig` per turn, so GitHub links commits to the App's bot account without hardcoding the slug. `apps/mate/src/github-app.ts` `apps/mate/src/credentials.ts`
- Every GitHub request has a timeout, because Bun's fetch has no happy-eyeballs fallback and an unreachable address hangs for minutes. `apps/mate/src/github-app.ts`
- The App JWT is issued a minute in the past, because GitHub rejects a JWT issued in its future. Its lifetime stays under GitHub's ten-minute cap on expiry. `apps/mate/src/github-app.ts`
- The App key is parsed with `node:crypto` at boot, because WebCrypto's pkcs8 import refuses the PKCS#1 key GitHub provides. A bad key fails at boot. `apps/mate/src/github-app.ts`
- Every installation token mint requests explicit repositories and permissions, so widening the App's own grant never widens what a sandbox reaches. `apps/mate/src/github-app.ts`
- Each turn gets its own one-hour token, revoked when the turn ends, because another turn may still use its own checkout. Revocation lands seconds after the 204, and mate's own reads use a separate cached token. `apps/mate/src/github-app.ts`
- The sandbox agent can read its installation token, so the token names one repository and is revoked after the turn. `apps/mate/src/sandboxes.ts`
- GitHub App errors keep the request id and drop the response body, because a body can echo a token and the message reaches the log. `apps/mate/src/github-app.ts`

## Threads and profiles

- A personal-instructions command runs only from a line the authenticated user sent, never from model output. `apps/mate/src/instructions.ts`
- A profile id is never renamed or removed while a row names it, because a row naming an unknown id opens nothing. Code enforces every grant, and the preamble only explains them. `apps/mate/src/profiles.ts`
- The persona file is shared with the owner's local pi package, so it makes no claims about capabilities. Each profile's preamble and grants state what a thread can do. `apps/mate/src/profile.ts`
- Retention deletes closed rows only for profiles with the default profile's grants. A deleted row is born again as that profile with its transcript replayed. `apps/mate/src/profiles.ts`
- The responder profile releases its sandbox when its turn ends, so an alert storm never holds a slot. An incident opens a thread per alert name, so the daily turn cap bounds spend and a group past it gets one line. `apps/mate/src/profiles.ts`
- Only a trusted trigger starts a thread under an automation or job profile, and its row is the attempt, so a failed first turn is reported once. Chat never creates such a row. `apps/mate/src/threads.ts`
- Any message authored by mate's own user id is dropped. Some Slack message shapes do not flag a bot, and mate's own post read back as a human's would answer itself. `apps/mate/src/threads.ts`
- mate reads the bot flag on each inbound message and ignores its own posts in an owned thread, or it answers itself in a loop. `apps/mate/test/surface.test.ts`
- A refused or profiled thread is recorded before any await, because Discord's thread-create event can adopt the thread first under the default profile. `apps/mate/src/threads.ts`
- Reaction marks on a thread are serialized. A turn refused on arrival marks its message twice in one tick, and out-of-order application leaves the stale mark. `apps/mate/src/threads.ts`
- A Stop cancels the running turn first and the pending wake second, so neither a slow store nor the dying turn's own wake call outlives the Stop. `apps/mate/src/threads.ts`
- Profile and person daily turn caps are claimed in the store, atomic across processes, at the first await after the budget check. Two turns starting at once cannot both pass a cap with room for one. `apps/mate/src/threads.ts`
- A Slack thread is keyed by channel and timestamp, because a Slack timestamp is unique only within its channel. Discord and web thread ids stand alone. `apps/mate/src/surface.ts`

## Wakes, recall and the responder

- A pull request wake treats a head with no Actions run 15 minutes after the wake is set as running none. CI routing lists paths, so a change to an unlisted path starts no workflow. `apps/mate/src/wakes.ts`
- A due wake is claimed in the store before it fires. A wake replaced since the list read belongs to the newer row, so a stale claim fires nothing. `apps/mate/src/wakes.ts`
- The recall tools read threads inside mate's own process, so no sandbox reaches mate-db. The nightly dream and an owner's thread both use them. `apps/mate/src/recall.ts`
- Stored session records are parsed in code, not with a SQL jsonb cast. A `\u0000` escape in one record fails the cast, so a bad record skips that session and leaves the rest readable. `apps/mate/src/recall.ts`
- Recall transcripts are redacted before clipping, so a clipped secret leaves no readable prefix, and redacted again in full to catch a secret joined across lines. Later lines are indented so a message cannot forge a transcript line. `apps/mate/src/recall.ts`
- The responder orders its writes so a crash repeats nothing on resolve and wakes a thread twice at worst, never zero times. A root posted before its save is at-least-once, and the loser of a race removes its orphan root. `apps/mate/src/responder.ts`

## Slack

- mate receives events over Socket Mode on Bun's WebSocket, which needs no public HTTP endpoint and no request-signature check. `apps/mate/src/socket.ts`
- mate acknowledges every envelope first, including ones it ignores, because Slack redelivers any envelope not acknowledged within three seconds. `apps/mate/src/socket.ts`
- mate pings the socket and drops it when the last ping goes unanswered. A connection whose peer vanished, such as when a router forgets its NAT state, never closes on its own because mate only sends acks. `apps/mate/src/socket.ts`
- Slack splits payloads across an app's connections, so each mate sharing the app token sees only some events. mate warns when the connection count differs from the expected one. `apps/mate/src/socket.ts`
- Slack retries an undelivered event for about six minutes. mate answers events up to an hour old and keeps claims for a day, longer than that window. `apps/mate/src/socket.ts`
- One Slack sentence arrives as both a `message` and an `app_mention` event, with different event ids. mate answers only the `message` event. `apps/mate/src/slack.ts`
- Every Slack call has a timeout, because Bun's fetch has no happy-eyeballs fallback. `apps/mate/src/slack.ts`
- Slack reports API errors as HTTP 200 with `ok: false`, and any other status is transport. Read methods refuse a JSON body with misleading errors such as `user_not_found`, so mate sends reads form-encoded and only writes that carry chunks as JSON. `apps/mate/src/slack.ts`
- A `processing` session status expires an hour after it is set, and only another status call renews it. mate renews every half hour, and teardown closes the session, because `chat.stopStream` leaves it `active`. `apps/mate/src/slack.ts`
- Slack silently drops a plan's tasks past the fiftieth, so a plan holds 49 rows and later work rolls into the last rows. `apps/mate/src/slack.ts`
- Slack folds a plan's title and every timeline card's into a message's `text`, so mate reads what it said from the blocks that hold the answer. `apps/mate/src/slack.ts`
- In a plan stream every task is a row of one block. Slack merges `task_update` chunks by id and appends each chunk's details to the row's. `apps/mate/src/slack.ts`
- A plan stream opens with chunks and a title. An untitled plan stopped over an open task retitles itself "Something went wrong", and a `markdown_text` stream refuses chunks later. The stop closes rows itself, since Slack turns a row left running into an error. `apps/mate/src/slack.ts`
- A message left streaming refuses every later edit, so mate always sends the stream stop. When Slack has ended the stream, the error code alone tells that apart from a broken one, and mate opens no second message for the stop mark. `apps/mate/test/slack.test.ts`
- mate splits a streamed reply into step labels and answer text itself, because the stream only appends. Nothing is sent after the final frame, since a late repaint reopens the stream and brings Stop back. `apps/mate/src/reply.ts`
- A Slack channel thread has no free-text status, and `assistant.threads.setStatus` does nothing there. The plan's title carries the live status. `apps/mate/src/slack.ts`
- Slack turns channel, here and user mentions in model output into real pings, so mate escapes them. It reads mentions from the raw text before decoding, so a human typing the escape's entities cannot forge one. `apps/mate/src/slack.ts`

## Discord

- mate throttles every IDENTIFY and never a RESUME, because Discord resets the bot token when the daily IDENTIFY budget runs out. The throttler throws only on abort or breach, since the shard otherwise reconnects and identifies again. `apps/mate/src/guard.ts`
- The gateway session store is sealed synchronously before the socket closes and ignores later updates. The library wipes the session on close, and a late dispatch must not move the sequence past an unhandled message. `apps/mate/src/session.ts`
- A resume keeps the intents of the session it resumes and delivers no READY. mate drops a stored session that identified with other intents and identifies fresh. `apps/mate/src/session.ts`
- The Discord surface joins once, on the first READY or, for a resumed session, after the API names the bot. The voice side handles every READY, because a fresh identify drops the bot's voice state and the voice side rejoins a held call. `apps/mate/src/discord.ts`
- The Discord card is a Components V2 message, which has no content field and limits the summed text of all components to 4000 characters. The live card reserves room for the status line, the tool list and Stop. `apps/mate/src/discord.ts`
- The Discord notice is a real message, because the typing indicator carries no words and expires after ten seconds. mate deletes it at the end, since Discord has no empty message. `apps/mate/src/discord.ts`

## Voice

- A resumed gateway session replays no guild-create event, so the map of who is in which voice channel starts cold. mate asks the API for a member's channel and treats a voice packet as proof the speaker is in the call. `apps/mate/src/voice.ts`
- mate joins any voice channel the owner is in, since the owner is the gate, not the room. The allowed text channels bound only where a call's words and work may go. `apps/mate/src/voice.ts`
- mate learns who is transmitting from Discord's speaking map and hears no audio from anyone but the owner. `packages/mate-voice-protocol/src/index.ts`
- A voice tool that changes something runs only after mate reads the task back and the owner's next words are a yes. It runs the task it read, not the wording of a later call, and each start needs its own read-back. `apps/mate/test/voice-tools.test.ts`
- The voice lane names the call as the session id on each model request, because OpenCode Go refuses a request that names no session. `apps/mate/src/speech-engine.ts`
- The voice lane runs on `gpt-6-luna` because it called the call's tools on every try and spoke first within a second. The flash model missed one call in eight. `clusters/offsite/apps/mate/deployment.yaml`
- The Speech Engine token is HS256 signed with the raw SHA-256 digest of the owning API key. mate holds that digest as hex and never the key. `apps/mate/src/speech-engine.ts`
- Browser voice leaves the TTS model at the Flash default, because ElevenLabs multi-stream-input rejects the v4 Turbo model. `clusters/offsite/apps/mate/deployment.yaml`
- Browser calls open speech WebSockets with Bun's WebSocket constructor, because the standard constructor takes no request headers and the speech provider needs the API key header. `apps/mate/src/web-call.ts`
- Browser calls have no echo guard, because the browser cancels its own echo, so any words heard while mate speaks count as a barge-in. A person has one call at a time, and a new call replaces the old one. `apps/mate/src/web-call.ts`
- Discord sends no silence, and Scribe's voice activity detection closes an utterance only after hearing some. The session sends a silent chunk for every chunk span with nothing sent, which also keeps an idle session alive. `packages/mate-voice-speech/src/scribe.ts`
- The Scribe redial wait starts at one second, so a refused key does not use up the redial cap in a second. `packages/mate-voice-speech/src/scribe.ts`
- Voice speech sessions log counts and codes, never audio or words. `packages/mate-voice-speech/src/scribe.ts`
- Reply text goes to ElevenLabs at clause or sentence boundaries, never word by word. The server voices each piece as it arrives, and the intonation lives in the clause. `packages/mate-voice-speech/src/tts.ts`
- `RealtimeSession` sends 100 ms silent PCM chunks on idle ticks, strips inline expressive tags such as `[happy]` from assistant transcripts, seeds prior assistant turns with `output_text`, and queues `conversation.item.create` plus `response.create` behind an active response so announcements never collide with an in-flight turn. `packages/mate-voice-speech/src/realtime.ts`
- Discord Realtime mode negotiates per call through the bridge's `ready.realtime` capability and `join.realtime` flag, so `mate` and `mate-voice` can roll out in either order and fall back cleanly to Scribe plus TTS. `apps/mate/src/voice.ts`
- Browser capture stays at 48 kHz and `web-call.ts` downsamples 2:1 to 24 kHz for Realtime, so toggling `MATE_VOICE_REALTIME_MODEL` never drifts against cached browser bundles. `apps/mate/src/web-call.ts`
- In Discord Realtime mode, `realtime-relay.ts` mixes active speakers on a 20 ms tick into one 24 kHz mono PCM stream rather than injecting Scribe transcripts for non-owners, avoiding queued turn backlogs and echo loops while `Voice` gates private tools (`start_task`, `recall_*`, `github_pr_status`, `kthx_*`) behind `privateCall` and allows only read-only room tools (`channel_members`, `current_time`, `roll_or_pick`, `set_timer`, `cancel_timer`, `weather_*`, `leetify_*`) in shared channels. `apps/mate/src/voice.ts`
- `Voice` deduplicates `session.update` patches on instructions, tool names, and `semantic_vad` `eagerness` so speaking events and asynchronous member lookups do not flood active Realtime sessions. `apps/mate/src/voice.ts`
- `VoiceTimers` cancels all active timer handles on call teardown (`endTalk` and `WebCall.end`) so timers never fire into a closed call or leak across reconnects. `apps/mate/src/voice-tools.ts`
- Secret `mate-leetify` mounts optionally and `LeetifyClient` reads `MATE_LEETIFY_KEY_FILE` per request, falling back to unauthenticated requests when absent so a missing or rotating key never blocks boot or crashes voice calls. `apps/mate/src/leetify.ts`

## Web API

- The web API listens on its own port, and only that port trusts the `Tailscale-User-Login` header. It accepts the header only from a peer in the trusted-proxy list, the tailnet Ingress proxy, which overwrites any copy a client sends. `apps/mate/src/web-api.ts`
- Every non-GET request and WebSocket upgrade must carry an `Origin` header that matches mate's own origin. The tailnet login is ambient, so without this check a page on another site could post to mate as the signed-in person. `apps/mate/src/web-api.ts`
- Each registry person maps to one user id per platform, and mate never infers a platform identity from chat text. The web archive uses that mapping to decide which conversations a person owns. `apps/mate/src/web-archive.ts`
- Web event ids start at the process clock time in milliseconds times 1000, so they keep rising across a restart. A browser reconnecting with an id from before a restart finds it older than the ring and refetches. `apps/mate/src/web.ts`

## Session store

- pi-store-postgres sends rows to Postgres as one JSON document per statement. Bun's array parameters cannot carry SQL nulls, and a single parameter never meets the Postgres parameter limit. `packages/pi-store-postgres/src/commit.ts`
- Records and indexed strings are kept as JSON text, because jsonb refuses `\u0000` and reorders keys, and lone surrogates and NUL stay lossless. Keys use the C collation so they sort by code point. `packages/pi-store-postgres/src/schema.ts`
- Every integer is read through one helper, because Bun's SQL returns bigint columns as strings. The helper refuses any value a JS number cannot hold. `packages/pi-store-postgres/src/rows.ts`
- Each batch is one transaction that holds the session's advisory lock and row, so one writer at a time assigns sequence numbers from any process. Batches from one instance run in the order admitted. `packages/pi-store-postgres/src/storage.ts`
- A commit retries only when earlier attempts provably did not commit. Otherwise it raises `CommitOutcomeUnknownError`, and the host reopens the session to learn the outcome. `packages/pi-store-postgres/src/storage.ts`
- No retry attempt starts more than two seconds after the first began. An attempt at a server that never answers waits out the pool's connection timeout, so a failure that slow is not retried. `packages/pi-store-postgres/src/retry.ts`
- Bun counts `idleTimeout` as silence on the socket even while a query waits, so it also bounds a server that stops answering. A stalled commit fails after 30 seconds and faults its harness. `apps/mate/src/store.ts`
