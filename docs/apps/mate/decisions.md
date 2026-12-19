---
title: Crew decisions
description: The constraints behind Crew, Crew and its voice bridge and web app, each with the file it governs.
---

These are the constraints behind Crew, each with the file it governs. Break one and a build, a boot, a credential boundary or a call fails.

## Builds and images

- Renovate pins pi-durable, pi-ai and chord exactly and bumps them as one manual change, because `mate-db` holds sessions in pi-durable's storage format and an open run resumes on the new version. Merge a bump while no turn runs. `.github/renovate.json5`
- The Crew image copies the agent profile (persona, memory, and bundled skills) from the raw build context, because `turbo prune` leaves those files out. `apps/mate/Dockerfile`
- The mate-voice image build runs a smoke check that loads the native DAVE and WASM Opus pieces, so an image whose `davey` binary does not load never ships. `apps/mate-voice/src/smoke.ts`
- The backup image keeps the same Postgres major as the CNPG server, or `pg_dump` refuses the server. `clusters/offsite/apps/mate/database-backup.yaml`

## Configuration and startup

- Crew rejects a turn timeout at or above 55 minutes while a GitHub App is configured, because installation tokens last 60 minutes and the token cache reserves 5 for the final push. `apps/mate/src/config.ts`
- Crew reads the GitHub App private key from a file, because an environment variable exposes it in `/proc/self/environ`. `apps/mate/src/config.ts`
- A bad GitHub App id or key is not a config error, because the single Crew replica failing to boot takes down both chat channels. A checkout URL that is not on GitHub is one. `apps/mate/src/config.ts`
- Repositories come from dynamic discovery across Crew's GitHub App installations (bounded by `MATE_GITHUB_ALLOWED_REPOS` when set), with explicit per-repo permission presets and automation-only narrowing. `apps/mate/src/github-policy.ts`
- Crew validates cluster and jump host names before use. A cluster name is also a path segment and a kubeconfig name, and a host name carries no user, port or option into `ssh_config`. `apps/mate/src/config.ts`
- Crew refuses to start when the read-only Kubernetes service account is the same as the admin one, so a deploy typo cannot hand read-only profiles the admin. `apps/mate/src/config.ts`
- Crew clears global Discord commands at boot. Global commands belong to the application, so any that an earlier user of the bot token registered stay until overwritten. `apps/mate/src/commands.ts`
- Crew starts telemetry before it creates any meter, because an instrument created ahead of the SDK stays a no-op for the life of the process. `apps/mate/src/main.ts`
- Crew's shutdown flush budget exceeds the telemetry export timeout, so a slow collector still gets the last export, which carries the fatal-close count. `apps/mate/src/main.ts`

## Secrets and identity

- Crew keeps secrets out of its sandbox config, such as the GitHub App key, SSH key, talosconfig, MCP tokens and jump host key, because the sandbox manifest is built from that config. `apps/mate/src/config.ts`
- The 1Password vault is the security boundary for a Crew sandbox. The agent's commands are auto-allowed, so it can read anything the vault holds, and the Connect token reads only the Agent Sandbox vault. `clusters/offsite/apps/mate/external-secret.yaml`
- Switchboard fixes the phone number and the call caps server-side. The token a Crew sandbox holds can only ask it to ring. `apps/mate/src/config.ts`
- Crew mints a bound ServiceAccount token per turn for the sandbox identity and uses no long-lived one. folly admits the same token through the Talos federation patch. `clusters/offsite/apps/mate/sandbox-rbac.yaml`
- A sandbox on offsite administers folly with its per-turn offsite token, which folly's API server admits as a federated user bound in this file. `clusters/folly/apps/mate-sandbox/rbac.yaml`
- Crew's right to create ServiceAccount tokens is limited with `resourceNames` to the sandbox accounts. Without it Crew could mint a token for any ServiceAccount in the namespace, its own included. `clusters/offsite/apps/mate/rbac.yaml`
- Crew's model key is mounted as a file that only Crew's pod reads. The kubelet reads the Secret, so Crew's Role grants no access to it. `clusters/offsite/apps/mate/external-secret.yaml`
- Crew's ExternalSecrets key a 1Password item by its id when the title contains a colon. 1Password returns the sandbox SSH key as PKCS#8, and Crew rewrites it in OpenSSH format on read. `clusters/offsite/apps/mate/external-secret.yaml`
- Reloader restarts Crew when the sandbox talosconfig or the kthx agent token changes, but not when the Secret first appears, so the runbook restarts Crew after the first sync. `clusters/offsite/apps/mate/external-secret.yaml`
- The Crew and Alertmanager bearer tokens go through a template that strips characters outside the token alphabet, because a pasted newline in an `Authorization` header breaks every request. `clusters/offsite/apps/mate/external-secret.yaml`
- Crew keeps `kubernetes-sigs/agent-sandbox` (`v1.0.14`) with two-tier filesystem snapshots (`Sandbox.spec.operatingMode` PVC suspension plus scrubbed `tar`/`zstd` Garage S3 archives) rather than migrating to Agent Substrate or attempting CRIU memory checkpoints, because Talos Linux nodes do not carry CRIU and Crew tears down `mate-hands` child process trees at turn end. `apps/mate/src/sandboxes.ts`, `apps/mate/src/snapshot-archive.ts`
- Snapshot archives exclude `.github-token`, `.mate-git-credentials`, `.gitconfig`, `.netrc`, `.kube`, `.talos`, `.ssh`, `.mate-hands*`, and Chromium caches, and manual capture refuses running turns, because snapshots persist beyond per-turn credential TTLs and must never serialize active tokens or keys. `apps/mate/src/snapshot-archive.ts`
- Crew's pod alone connects egress to Garage S3 on node port 3900 (`toEntities: [host, remote-node]`), and ExternalSecret `mate-snapshots-s3` supplies Garage keys only to Crew; sandboxes never receive S3 credentials or port 3900 egress. `clusters/offsite/apps/mate/network-policy.yaml`, `clusters/offsite/apps/mate/external-secret.yaml`
- Crew assigns each agent (`<agent>-agent@kthx.dev`) and automation (`automation-<slug>-agent@kthx.dev`) a distinct principal identity and brokers short-TTL GitHub and `kthx` CLI credentials over the `mate-hands` Unix socket so persistent GitHub token files stay off sandbox disks when `credSocket` is active, revoking minted tokens on turn completion and TTL expiry. `apps/mate/src/identity.ts`, `packages/mate-hands/src/cred-broker.ts`, `apps/mate/src/credentials.ts`
- A sandbox with `KTHX_API_URL` configured deploys quick sites over the scoped HTTP API without mounting `mate-sandbox-kthx` GCP credentials, falling back to GCP workload identity only when `KTHX_API_URL` is unset. `apps/mate/src/sandbox-shape.ts`, `clusters/offsite/apps/mate/kthx-deployer.yaml`
- The HMAC key for the ElevenLabs Speech Engine JWT is the SHA-256 of the API key that owns the engine, the reconciler's write key. Crew receives only the hex hash. `clusters/offsite/apps/mate/external-secret.yaml`

## Web identity

- The console proxy supplies the household identity with a token scoped to Crew. The web port admits the proxy pod. `clusters/offsite/apps/mate/network-policy.yaml`
- The bookmark listener accepts reads and redirects them to a fixed console URL. `clusters/offsite/apps/mate/deployment.yaml`

## Sandbox network and RBAC

- The sandbox fence is a separate kustomization so the parent's namespace transformer does not add a namespace to cluster-scoped kinds. `clusters/offsite/apps/mate/fence/kustomization.yaml`
- Agent commands run auto-allowed, and the default runtime is `runc`, which shares the node's kernel. The operator sandbox is `cluster-admin`, so a microVM is not the boundary that matters, and `kata-clh` holds every page its guest touches. `kata-clh` stays a choice in the sandbox shape. No runtime isolates the network. The sandbox network policy keeps the cluster-admin sandbox away from Crew and Alertmanager by accident, not against intent. `clusters/offsite/apps/mate/sandbox-network-policy.yaml`
- A baseline policy holds every Crew sandbox to DNS-only egress when its own policy is missing. A selector that matches nothing fails open, so a test checks that the label `sandboxes.ts` stamps matches the policy name. `clusters/offsite/apps/mate/sandbox-network-policy.yaml`
- A CIDR rule never matches this cluster's own nodes while Cilium's `policy-cidr-match-mode` is unset, so sandbox SSH and Talos API access to nodes use the host and remote-node entities. `clusters/offsite/apps/mate/sandbox-network-policy.yaml`
- The read-only profile depends on manifests that match the code stamping its sandboxes. A CiliumNetworkPolicy whose selector matches nothing fails open, and RBAC cannot subtract a grant added by mistake, so a test checks both. `apps/mate/test/policy.test.ts`
- The read-only sandbox ClusterRole lists API groups one by one with get, list and watch, because RBAC cannot subtract and core `*` includes Secrets. It never grants secrets, `pods/exec`, `pods/attach`, `pods/portforward`, `nodes/proxy` or `serviceaccounts/token`. `clusters/base/apps/mate-sandbox-reader/rbac.yaml`
- Read-only sandboxes reach Prometheus and Alertmanager through the API server, whose proxy takes its verb from the HTTP method, so `get` refuses a POSTed alert or silence. VictoriaLogs stays out because it changes state on GET when no auth key is set. `clusters/base/monitoring/mate-sandbox-reader.yaml`
- The read-only account's monitoring RoleBinding lives in the monitoring directory, because offsite's apps Kustomization does not wait for that namespace and Crew's namespace transformer would move it into Crew. `clusters/offsite/monitoring/mate-sandbox-reader.yaml`
- The grafana-mate query sidecar matches the original request URI against an allow-list, so encoded paths, traversal and query arguments cannot reach other Grafana API operations. It passes no caller identity, and the API server authenticates callers and authorizes `services/proxy`. `clusters/base/monitoring/grafana-mate/network-policy.yaml`
- The operator profile's prompt tells the model it may comment `atlantis apply`. Atlantis decides through its own policy whether that comment applies a change. `apps/mate/test/policy.test.ts`

## Backups

- The `mate-db-backup` ServiceAccount name is fixed because terraform federates that exact principal for the GCP backup bucket. `clusters/offsite/apps/mate/database-backup.yaml`
- The dump excludes the `mate_credentials` table data, so the ChatGPT sign-in stays out of the bucket and a restore signs in again. `clusters/offsite/apps/mate/database-backup.yaml`
- `gcloud` ignores `GOOGLE_APPLICATION_CREDENTIALS`, so the backup job hands it the ADC document with `auth login --cred-file`. `clusters/offsite/apps/mate/database-backup.yaml`

## Voice bridge

- The bridge has no gateway session, so Crew holds the shard and relays the two voice dispatches. The bridge holds a server update until a state update has been delivered, because `@discordjs/voice` otherwise stays in signalling for good. `apps/mate-voice/src/adapter.ts`
- The bridge reads close codes off the library's networking instance, because the library rejoins after every close but 4014. The call caps those rejoins and ends on 4014, 4021 and 4022, the codes that mean Discord wants the bot gone. `apps/mate-voice/src/call.ts`
- The bridge attributes audio to a speaker by Discord's SSRC map, which is not authentication. Whatever a microphone picks up comes through its owner's stream. `apps/mate-voice/src/ears.ts`
- The bridge bounds every dial to Crew with a timer, because Bun's WebSocket has no connect timeout. It also treats a quiet link as a lost one. `apps/mate-voice/src/link.ts`
- The bridge logs counts and codes, never audio or transcript text, so a log line can carry a frame count but not what was said. `apps/mate-voice/src/log.ts`
- In native voice mode the owner speaking over Crew is a barge-in: the bridge hushes the mouth and tells Crew how much was voiced. It drops a transcript as echo when most of its words are Crew's own recent words. `apps/mate-voice/src/native.ts`
- The player ends each stream on a complete 20 ms frame, because the encoder drops a partial one. It then adds a few silent frames so the listener's decoder does not smear the end. `apps/mate-voice/src/playback.ts`
- The bridge hears and speaks itself with the owner's cloned voice. The ElevenLabs Speech Engine mode refuses a cloned voice, and multi-stream input rejects the v4 Turbo model, so TTS stays on the Flash default. `clusters/offsite/apps/mate/voice-deployment.yaml`
- Discord's voice servers choose their own WebSocket port, so the voice egress sets no port rule. Voice media is UDP to an address no FQDN rule can match, so it is allowed on public ranges only. `clusters/offsite/apps/mate/voice-network-policy.yaml`

## Web app

- A browser call starts from a user gesture so Safari can open the audio context. `apps/kthx-engine/src/web/views/mate/voice/call.ts`
- The player queues only a short interval of audio, so it can stop promptly when the caller speaks. `apps/kthx-engine/src/web/views/mate/voice/playback.ts`

## Tests

- The test suite fails when no Postgres server is reachable, because a skipped suite passes CI while testing nothing. `apps/mate/test/db.ts`
- Test servers bind IPv4 loopback because Bun's fetch resolves AAAA records first and does not fall back to IPv4. `apps/mate/test/fakeapi.ts`

## Subagents and orchestration

- A thread addresses a Team, not a copy of its Coordinator. Resolving references on each turn preserves history without freezing grants. Configuration and memory have independent revisions so restoring one cannot change the other. [Teams](../mate.md#teams)
- Turn recovery owns what the user sees. The subagent lifecycle owns what Crew can execute. Keeping those modules separate means reconnecting can replay a display without replaying a command. [Turn recovery](how-it-works.md#turn-recovery)
- Same-profile writers use managed git worktrees in the thread sandbox. Named peers use isolated `emptyDir` pods outside `SandboxSlots`, even when grants match. This keeps credentials separate and avoids slot deadlocks. `apps/mate/src/subagent-roles.ts`, `apps/mate/src/sandboxes.ts`
- Snapshot archives exclude `.mate-worktrees` and `worktrees.ts` writes `.mate-worktrees/` to `.git/info/exclude`, so scratch subagent worktrees never pollute repository status or bloat S3 checkpoints. `apps/mate/src/snapshot-archive.ts`, `apps/mate/src/worktrees.ts`
- Orchestration (`mate-orchestration`) attaches only to the root conversation and delegation stays single-hop, while `report_handoff` uses `deferred: true` plus `control: { terminate: true }` with plain-text fallback so child subagents finish cleanly without spawning unbounded worker trees. `apps/mate/src/brain.ts`, `apps/mate/src/subagents.ts`
