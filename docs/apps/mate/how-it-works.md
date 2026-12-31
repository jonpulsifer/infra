---
title: How Crew works
description: How Crew runs conversations and tools, limits access and recovers interrupted work.
---

[Crew](../mate.md) runs the agent loop for each thread. The executor runs tools in a worker with the credentials its profile grants for that turn.

## Parts

![Crew architecture across Old School, Folly, agentgateway, and Agent Substrate](../../assets/crew-architecture.svg)

Crew splits control, tool routing, and execution across `mate`, `agentgateway`, and Agent Substrate on Old School. `kthx-engine-web` serves `https://crew.kthx.dev` directly and proxies chat and voice (`/talk`, `/talk/device`) to `mate`.

| Part | Job |
| --- | --- |
| `mate` on Old School | Connects chat channels, calls models, manages workers, runs direct voice, radio and UniFi tools, and issues turn credentials. |
| Worker | Runs `mate-hands --serve` inside an Agent Substrate actor in `ate-workers` (`WorkerPool/crew`). Crew connects over mTLS HTTP/2 CONNECT with WebSocket framing through `atenet-router`. |
| `agentgateway` | Standalone MCP proxy on both clusters (`clusters/offsite/agentgateway/`, `clusters/folly/agentgateway/`). Serves `weather_*` tools on both clusters and `kthx_*` tools on Old School for `mate`. |
| `mate-voice` | Connects Discord audio to Crew. Crew owns the gateway session. |
| `mate-db` | Keeps conversations, settings and work in progress in Postgres. |

The [speechpi2](../../runbooks/connect-mate-to-speechpi2.md) button at folly connects over Site Magic directly to `wss://crew.kthx.dev/talk/device` on Old School.

## Access tiers

Crew assigns each caller one of three access tiers: `owner`, `member` or `guest`.

| Tier | Who gets it | Capabilities |
| --- | --- | --- |
| `owner` | `MATE_OWNER_LOGIN` or registered admins in `clusters/offsite/apps/crew/people.sops.yaml` | Full autonomous homelab operation: lab Kubernetes RBAC, SSH, read-only Talos, GitHub App, 1Password Connect, kthx sites, Switchboard, UniFi read diagnostics, radio and direct voice tools. |
| `member` | Registered members and any passkey login matching `MATE_MEMBER_DOMAINS` (`pulsifer.ca`) | Personal chat, shared custom agents, MCP tools permitted by their profile, and safe scheduled automations without infrastructure credentials. |
| `guest` | Registered guests outside `MATE_MEMBER_DOMAINS` | Chat and explicitly granted non-privileged agents only. |

New `*@pulsifer.ca` logins resolve to the `member` tier automatically without requiring a manual entry in `people.sops.yaml`.

## Agents

Each `mate_threads` row keeps its target: Personal chat or a lightweight named custom agent. Personal chat resolves the caller's tier, instructions and private memory. Named custom agents carry their own model, instructions, communication preferences, delegation roles and MCP tool selections. A missing identity blocks work instead of selecting another agent.

`agentRosterV4` in `mate_settings` holds the custom agent roster and retired IDs. GitOps controls the GitHub App credentials, checkout repository and `MATE_GITHUB_OPERATOR_ACTIONS_WRITE` setting.

## Saved automations

Crew checks the creator's access tier and agent grants before dispatch. An automation can narrow permissions, never widen them. Members can schedule automations that require no cluster, SSH, Talos, vault or GitHub credentials. Each local date has one scheduled slot. Catch-up ends that day. Manual runs do not consume the slot.

Automations and jobs share one execution slot. They cannot take an interactive thread's worker.

## Recall

With recall access, `recall_threads` lists your threads over a window of up to 30 days. `recall_thread` includes tool calls and results. Crew redacts before clipping so a partial secret cannot escape detection through truncation.

## Wakes

Crew checks `mate_wakes` for a due [wake](../mate.md#wakes) each minute. A restart between accepting a wake and starting its turn can lose it. Check the thread before rescheduling.

## Household workspace

`kthx-engine-web` authenticates the caller via WebAuthn passkey session cookie and forwards a projected ServiceAccount JWT (`audience: mate`) plus verified identity headers to `mate`. Keep explicit registry profiles and linked Discord IDs in `clusters/offsite/apps/crew/people.sops.yaml`. [Registry changes](../../runbooks/add-a-person-to-mate.md) take effect on restart. Retain the origin checks for writes and WebSocket upgrades because browsers send the session cookie automatically.

## Inbound messages

Crew checks thread access again when a queued turn starts. Web access to Discord threads requires a matching root author. Web replies go to the original channel.

Discord replays missed events only if its gateway session resumes. After an outage, check for a reply before repeating a request.

## Voice

The Discord owner uses `/join`, `/voice` and `/leave`. For voice-only servers, grant View Channel, Connect and Speak. Add the server to `MATE_VOICE_GUILD_IDS` and restart Crew.

`/voice-transcript` controls copying to the home call thread. Turning it off leaves live transcription, provider retention and task posts unchanged. Private home calls can still appear in the owner's web history.

Discord Realtime combines active microphones. Speaker labels cannot authenticate the person speaking. Shared calls offer room-safe tools. Private calls run direct voice tools and can start background tasks.

Admins set limits under Agents → Voice → Capabilities. Limits narrow direct voice tools, not chat permissions. Browser tasks go to the current chat. Discord tasks use the home call thread or a personal web chat through the caller’s account link. Turn off delegation to prevent new tasks and status checks. New restrictions block subsequent tool calls, not work in progress. Reconnect to refresh tool lists.

By default, realtime has no server confirmation gate. Other modes require a yes unless the model marks work read-only. To cover every task, require confirmation. Say “confirm” and the four-digit code within one minute for the same task. This checks the transcript, not identity. It does not cover direct tools, personal instruction commands, slash commands or button speakers.

### Trace a Discord realtime reply

In [Grafana](../../runbooks/query-grafana-as-mate.md), check `sum by (stage) (increase(mate_discord_voice_events_total[15m]))` and the `mate_discord_voice_first_audio_milliseconds` histogram. The counter tracks transitions, not audio frames, except that `send_drop` counts each failed binary send. IDs appear only in logs.

1. Search Old School logs for "voice: sequence" in the call window. Filter by `voiceCall`, then sort by `order` within each `voiceSession` for sequence and playback events. The relay has its own order. A provider reconnect or voice switch starts a new session. Check reconnect delay, `reconnectFrames` (input lost during backoff) and `beforeReady` (input before provider readiness). Bridge adoption starts a new call ID.
2. Expect `commit → created → first_audio → audio_end → done`. Turn counts commits and response counts creations; neither implies a one-to-one pairing. Check tool durations, injection queue depth at `queued` and `drain`, and explicit requests. After an interrupt or cancel, `suppressed` means Crew ignores audio. `late_audio` means audio outside the active response or a provider ID mismatch; Crew can still forward it. Each anomaly counter on a response reports its running total, not a delta. Without provider IDs, overlap and stale completions are ambiguous.
3. Match "voice: playback" to "voice: relay" by session and stream at end or hush. Compare `sent` and `received` at end. A missing control message leaves the raw stream without that match. Use `relay` and `batch` for "voice: player": start age includes queue and jitter delay. Check depth, underruns and retire before idle. On input, compare cumulative gate, overflow and link drop counts. Player start does not prove anyone hears audio.

Test voice shows local mic level, interruptions and time from the latest provider speech commit to first audio at Crew, not speaker latency. Missing samples show as unavailable. The preview has no tools and does not join a room.

## A turn

![Sequence of a Crew workspace turn through Agent Substrate, atenet-router WebSocket tunneling, atenet-egress, and synchronous snapshots](../../assets/crew-turn-lifecycle.svg)

Each workspace turn creates or resumes an Agent Substrate actor, enforces its egress policy, and connects over WebSocket inside mTLS CONNECT before clearing credentials and suspending.

1. Crew calls the model. Conversation alone needs no worker.
2. The first workspace tool leases an Agent Substrate actor in the `crew` atespace, applies per-actor `EgressPolicy` through `atenet-egress`, and connects to `mate-hands --serve` over WebSocket inside mTLS CONNECT via `atenet-router` (`atenet-router.ate-system.svc:8444`, `--route-timeout=1h`). Crew supplies the turn's credentials.
3. At turn end, Crew clears credential files, revokes GitHub tokens and closes the executor session.

If the worker dies, the tool fails. The next call can start a new worker.

## Workspace snapshots

Interactive workers run on Agent Substrate with durable `home` (`/home/agent`) and `workspace` (`/workspace`) directories. Suspending an actor captures an asynchronous memory and filesystem snapshot (`DURABILITY_MODE_ASYNCHRONOUS`) in Agent Substrate object storage; resuming restores that snapshot. Subagent work runs in isolated ephemeral actors.

## Worker shape

Three worker pools serve Crew in `ate-workers` on Old School:

- `clusters/offsite/agent-substrate/workers/workerpool-crew.yaml` defines `WorkerPool/crew`, running gVisor workers on `hotrod` for standard workspaces (`1 CPU / 2.5 GiB`, 20 slots). `MATE_MAX_SANDBOXES` reserves three standard slots for ephemeral subagent bursts.
- `clusters/offsite/agent-substrate/workers/workerpool-crew-heavy.yaml` defines `WorkerPool/crew-heavy`, running microVM workers (`SandboxConfig/microvm`, assets in Garage bucket `substrate-assets`) on `oldschool` for heavy builds (`2 CPU / 4 GiB`, 2 slots with host-disk `virtiofs` workspaces).
- `clusters/offsite/agent-substrate/workers/workerpool-crew-admin.yaml` defines `WorkerPool/crew-admin`, running a reserved gVisor worker on `oldschool` independent of normal `crew` contention (1 slot).

Admins tune default per-turn resource limits under Settings → Workers; changes apply to new actor templates.

## Turn meter

[Analytics](../mate.md#settings-and-administration) groups turns by start hour in UTC. CPU measures the change during a turn. Peak memory can include earlier turns on a reused worker. Missing readings do not count as zero. Subagent costs appear separately.

## Model routing

A web model choice overrides the agent default. It applies to subsequent replies without interrupting the current turn. Voice and sidebar titles use separate settings.

For Codex, `apps/mate/src/route.ts` tries ChatGPT first. A failure before any text, reasoning or tool call can send the same request to `MATE_FALLBACK_MODEL`. Cancellation and context overflow do not trigger fallback.

Threads share the wait before retry. One request tests recovery while others stay on the fallback. A manual [pause](../../runbooks/operate-the-rowbutt-model-fallback.md#pause-and-resume) survives a restart.

## MCP gateway

![Standalone agentgateway MCP routing and authorization on Old School and Folly](../../assets/crew-mcp-routing.svg)

Both clusters run standalone `agentgateway` on port `3000` at `/mcp` with strict JWT validation (`audience: agentgateway`). The gateway strips the caller's `Authorization` header, enforces CEL `mcpAuthorization` rules, and prefixes tool names with `<target>_`.

Old School connects directly to ElevenLabs with owner OAuth. The grant stays in Crew. Only private owner chats can use these tools.

Per-agent MCP tool selections set each custom agent's allowed tool set, and per-chat MCP toggles (`mcpTools` on `mate_threads`) let callers narrow or enable tools for a thread within those grants. Removing a tool from the connection blocks it for every agent and chat.

Add new MCP backends and authorization rules in `clusters/offsite/agentgateway/configmap.yaml` and `clusters/folly/agentgateway/configmap.yaml`. Allow egress in the matching `network-policy.yaml` file and allow ingress from `agentgateway` on in-cluster targets.

## UniFi diagnostics

`apps/mate/src/unifi-read.ts` exposes the read-only `unifi_network` tool inside `mate` on Old School when `MATE_UNIFI_ORIGIN`, `MATE_UNIFI_SITE_ID` and `MATE_UNIFI_API_KEY_FILE` are configured. It performs TLS-verified `GET` requests against the UniFi Network Integration API to inspect site summaries, devices, wired and wireless clients, WLANs and recent events without mutating controller state.

## Credentials

The model key, GitHub App key, UniFi API key and database credentials stay in Crew's pod. Short-lived sandbox credentials expire according to `MATE_CREDENTIAL_TTL_SECONDS` (1800 seconds on Old School).

| Grant | Boundary |
| --- | --- |
| GitHub and kthx sites | `mate-hands` requests short-lived tokens for the permitted repositories or site identity. |
| Kubernetes | Both clusters accept the Old School token with audience `api` bound to `ClusterRole/mate-sandbox-lab` and enforced by [Cluster guard](#cluster-guard). A copy can outlive the turn until expiry. |
| SSH | `rowbutt` has passwordless sudo. Anchor hosts use `MATE_SANDBOX_LAB_JUMP`, normally capsule. |
| Talos | `/home/agent/.talos/config` carries only `os:reader`. See [Issue a talosconfig](../../runbooks/issue-a-talosconfig.md). |
| 1Password Connect | Restrict the token to Agent Sandbox. Commands can read anything the vault permits. |

Limit `serviceaccounts/token` in `clusters/offsite/apps/crew/rbac.yaml` to `crew-sandbox-admin` and `crew-sandbox-reader`. Keep the lab and reader accounts distinct. The reader receives no SSH, Talos, GitHub or vault credentials.

## Cluster guard

`ClusterRole/mate-sandbox-lab` in `clusters/base/apps/mate-sandbox-lab/rbac.yaml` grants cluster-wide read access across pods, logs, nodes, namespaces, events, workloads, CRDs, Flux, Cilium, CloudNativePG, Gateway API, monitoring and Agent Substrate resources, excluding Secrets. It grants workload mutations (`create`, `update`, `patch`, `delete`, `exec`, `attach`, `portforward`) so Crew can debug, restart, scale and experiment in workload namespaces without holding `cluster-admin`.

`ValidatingAdmissionPolicy/mate-sandbox-cluster-guard` and its binding in `clusters/base/apps/mate-sandbox-lab/cluster-guard.yaml` enforce hard cluster boundaries on both Old School (`system:serviceaccount:crew:crew-sandbox-admin`) and Folly (`federated:system:serviceaccount:crew:crew-sandbox-admin`):

- Denies `CREATE`, `UPDATE`, `DELETE` and `CONNECT` (`pods/exec`, `pods/attach`, `pods/portforward`) in protected system namespaces (`kube-system`, `kube-public`, `kube-node-lease`, `flux-system`, `cert-manager`, `external-secrets`, `ate-system`, `cilium`, `tailscale`).
- In `crew`, denies all `CONNECT` operations and all mutations on control and stateful resources, while allowing `DELETE` on `pods` alongside read and log access.
- Denies `CREATE`, `UPDATE` and `DELETE` on cluster-scoped infrastructure resources (`nodes`, `namespaces`, `clusterroles`, `clusterrolebindings`, `validatingadmissionpolicies`, `validatingadmissionpolicybindings`, `mutatingwebhookconfigurations`, `validatingwebhookconfigurations`, `customresourcedefinitions`).

The `crew-sandbox-reader` account has read-only bindings and lacks mutation and `CONNECT` verbs everywhere.

## Network

Each actor receives a per-actor `EgressPolicy` built by `buildEgressRules` in `apps/mate/src/substrate-sandboxes.ts` and enforced by `atenet-egress`. The policy permits the read-only HTTP smart-git mirror (`crew-git-mirror.crew.svc.cluster.local:8080`), the npm cache (`:4873`), and the Turborepo cache (`:3000` read-write for writer profiles, `:3001` read-only for reader profiles). `clusters/offsite/apps/crew/` network policies admit `ate-system/atenet-egress` to those services. The mirror polls every 30 seconds.

`atenet-egress` proxies HTTP, HTTPS, and TLS-SNI traffic only. Raw TCP protocols such as SSH, Talos API, and Postgres fall outside `atenet-egress`.

Use the [Grafana query proxy](../../runbooks/query-grafana-as-mate.md) for retained logs and metrics. Read-only access to the Kubernetes API does not imply safe access to every service's GET endpoints.

## Session store

`clusters/offsite/apps/crew/database.yaml` declares two Postgres instances. Keep Flux pruning off. Deleting the Cluster can delete the volumes. `mate_threads` links to the sessions in `pi_entries`. `mate_credentials` holds the ChatGPT sign-in.

- `database-barman.yaml` archives base backups and write-ahead logs to Garage. Treat these as credentials.
- `database-backup.yaml` sends a nightly dump to Cloud Storage without `mate_credentials` data. After a dump restore, [sign in again](../../runbooks/sign-rowbutt-in-to-chatgpt.md).

## Turn recovery

Reconnecting a browser replays the display, not commands. A server restart can resume a turn with an interrupted command's outcome unknown. Check effects before retrying. Restoring a workspace checks its identity and permissions.

## Subagents and handoffs

[Delegation](../mate.md#subagents) stops after one level. No child can exceed its parent's grants. Writers with the same profile can share a worker through separate git worktrees. Named peers run in isolated ephemeral Agent Substrate actors even when permissions match.

A background handoff updates the assignment without starting a Coordinator turn. Use `subagent_wait` to include the result in the current answer.

## Rules

- Keep one replica with `strategy: Recreate`. Two instances can spend the same ChatGPT refresh token. Do not point a local instance at `mate-db`.
- Keep `/healthz` readiness-only. A liveness restart during Discord's session limit consumes another attempt.
- Keep `MATE_TURN_MINUTES` below 55 with the GitHub App enabled. Preserve at least 45 seconds of shutdown grace for outstanding turns and credential writes.
- Upgrade pi-durable, pi-ai and chord together while no turn runs. The next version reads stored sessions.

## Where it lives

- `apps/mate/src/`: Crew, access tiers, custom agents, direct voice/radio/UniFi tools and worker management
- `apps/mate-voice/`: Discord audio
- `packages/mate-hands/`: executor
- `packages/pi-store-postgres/`: session storage
- `clusters/base/apps/mate-sandbox-lab/`: `mate-sandbox-lab` ClusterRole and `mate-sandbox-cluster-guard` ValidatingAdmissionPolicy

## Reference

- [Crew operations](../mate.md#operate)
- Deployment: `clusters/offsite/apps/crew/helm-release.yaml`
- Alerts: `clusters/offsite/monitoring/mate-rules.yaml`
