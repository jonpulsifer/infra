---
title: Rowbutt decisions
description: The constraints behind Rowbutt, mate and its voice bridge and web app, each with the file it governs.
---

These are the constraints behind Rowbutt, each with the file it governs. Break one and a build, a boot, a credential boundary or a call fails.

## Builds and images

- Renovate pins pi-durable, pi-ai and chord exactly and bumps them as one manual change, because `mate-db` holds sessions in pi-durable's storage format and an open run resumes on the new version. Merge a bump while no turn runs. `.github/renovate.json5`
- The mate image copies the agent profile (persona, owner `AGENTS.md`, memory, skills) from the raw build context, because `turbo prune` leaves those files out. `apps/mate/Dockerfile`
- The mate-web image builds with the repo root as its context, because `turbo prune` reads the root lockfile. The Ingress sends `/api` to mate and `/talk` to mate-voice. `apps/mate-web/Dockerfile`
- The mate-voice image build runs a smoke check that loads the native DAVE and WASM Opus pieces, so an image whose `davey` binary does not load never ships. `apps/mate-voice/src/smoke.ts`
- The backup image keeps the same Postgres major as the CNPG server, or `pg_dump` refuses the server. `clusters/offsite/apps/mate/database-backup.yaml`

## Configuration and startup

- mate rejects a turn timeout at or above 55 minutes while a GitHub App is configured, because installation tokens last 60 minutes and the token cache reserves 5 for the final push. `apps/mate/src/config.ts`
- mate reads the GitHub App private key from a file, because an environment variable exposes it in `/proc/self/environ`. `apps/mate/src/config.ts`
- A bad GitHub App id or key is not a config error, because the single mate replica failing to boot takes down both chat surfaces. A checkout URL that is not on GitHub is one. `apps/mate/src/config.ts`
- Extra GitHub repositories are bare names, not `owner/name`, because one installation token covers the repositories of a single owner. `apps/mate/src/config.ts`
- mate validates cluster and jump host names before use. A cluster name is also a path segment and a kubeconfig name, and a host name carries no user, port or option into `ssh_config`. `apps/mate/src/config.ts`
- mate refuses to start when the read-only Kubernetes service account is the same as the admin one, so a deploy typo cannot hand read-only profiles the admin. `apps/mate/src/config.ts`
- mate clears global Discord commands at boot. Global commands belong to the application, so any that an earlier user of the bot token registered stay until overwritten. `apps/mate/src/commands.ts`
- mate starts telemetry before it creates any meter, because an instrument created ahead of the SDK stays a no-op for the life of the process. `apps/mate/src/main.ts`
- mate's shutdown flush budget exceeds the telemetry export timeout, so a slow collector still gets the last export, which carries the fatal-close count. `apps/mate/src/main.ts`

## Secrets and identity

- mate keeps secrets out of its sandbox config, such as the GitHub App key, SSH key, talosconfig, MCP tokens and jump host key, because the sandbox manifest is built from that config. `apps/mate/src/config.ts`
- The 1Password vault is the security boundary for a mate sandbox. The agent's commands are auto-allowed, so it can read anything the vault holds, and the Connect token reads only the Agent Sandbox vault. `clusters/offsite/apps/mate/external-secret.yaml`
- Switchboard fixes the phone number and the call caps server-side. The token a mate sandbox holds can only ask it to ring. `apps/mate/src/config.ts`
- mate mints a bound ServiceAccount token per turn for the sandbox identity and uses no long-lived one. folly admits the same token through the Talos federation patch. `clusters/offsite/apps/mate/sandbox-rbac.yaml`
- A sandbox on offsite administers folly with its per-turn offsite token, which folly's API server admits as a federated user bound in this file. `clusters/folly/apps/mate-sandbox/rbac.yaml`
- mate's right to create ServiceAccount tokens is limited with `resourceNames` to the sandbox accounts. Without it mate could mint a token for any ServiceAccount in the namespace, its own included. `clusters/offsite/apps/mate/rbac.yaml`
- mate's model key is mounted as a file that only mate's pod reads. The kubelet reads the Secret, so mate's Role grants no access to it. `clusters/offsite/apps/mate/external-secret.yaml`
- mate's ExternalSecrets key a 1Password item by its id when the title contains a colon. 1Password returns the sandbox SSH key as PKCS#8, and mate rewrites it in OpenSSH format on read. `clusters/offsite/apps/mate/external-secret.yaml`
- Reloader restarts mate when the sandbox talosconfig or the kthx agent token changes, but not when the Secret first appears, so the runbook restarts mate after the first sync. `clusters/offsite/apps/mate/external-secret.yaml`
- The mate and Alertmanager bearer tokens go through a template that strips characters outside the token alphabet, because a pasted newline in an `Authorization` header breaks every request. `clusters/offsite/apps/mate/external-secret.yaml`
- A sandbox with the kthx grant deploys through a projected token that Google exchanges for the kthx deployer account. The organization policy forbids service-account keys, so the credential document holds no secret. `clusters/offsite/apps/mate/kthx-deployer.yaml`
- The HMAC key for the ElevenLabs Speech Engine JWT is the SHA-256 of the API key that owns the engine, the reconciler's write key. mate receives only the hex hash. `clusters/offsite/apps/mate/external-secret.yaml`

## Web identity

- Only mate's web port believes the `Tailscale-User-Login` header, and only from the configured trusted proxies. With no trusted proxies the web surface stays off. `apps/mate/src/config.ts`
- The port believes the header only from peers in the trusted proxy CIDR where the tailnet Ingress proxy runs. Without the people file or the CIDR the port stays closed. `clusters/offsite/apps/mate/deployment.yaml`
- The tailscale operator's Ingress proxy overwrites any client copy of the header. A gateway route would let a LAN client forge it, and a Funnel request carries no login. `clusters/offsite/apps/mate/tailnet-ingress.yaml`

## Sandbox network and RBAC

- The sandbox fence is a separate kustomization so the parent's namespace transformer does not add a namespace to cluster-scoped kinds. `clusters/offsite/apps/mate/fence/kustomization.yaml`
- Agent commands run auto-allowed, and `kata-clh` isolates the kernel but not the network. The sandbox network policy keeps the cluster-admin sandbox away from mate and Alertmanager by accident, not against intent. `clusters/offsite/apps/mate/sandbox-network-policy.yaml`
- A baseline policy holds every mate sandbox to DNS-only egress when its own policy is missing. A selector that matches nothing fails open, so a test checks that the label `sandboxes.ts` stamps matches the policy name. `clusters/offsite/apps/mate/sandbox-network-policy.yaml`
- A CIDR rule never matches this cluster's own nodes while Cilium's `policy-cidr-match-mode` is unset, so sandbox SSH and Talos API access to nodes use the host and remote-node entities. `clusters/offsite/apps/mate/sandbox-network-policy.yaml`
- The read-only profile depends on manifests that match the code stamping its sandboxes. A CiliumNetworkPolicy whose selector matches nothing fails open, and RBAC cannot subtract a grant added by mistake, so a test checks both. `apps/mate/test/policy.test.ts`
- The read-only sandbox ClusterRole lists API groups one by one with get, list and watch, because RBAC cannot subtract and core `*` includes Secrets. It never grants secrets, `pods/exec`, `pods/attach`, `pods/portforward`, `nodes/proxy` or `serviceaccounts/token`. `clusters/base/apps/mate-sandbox-reader/rbac.yaml`
- Read-only sandboxes reach Prometheus and Alertmanager through the API server, whose proxy takes its verb from the HTTP method, so `get` refuses a POSTed alert or silence. VictoriaLogs stays out because it changes state on GET when no auth key is set. `clusters/base/monitoring/mate-sandbox-reader.yaml`
- The read-only account's monitoring RoleBinding lives in the monitoring directory, because offsite's apps Kustomization does not wait for that namespace and mate's namespace transformer would move it into mate. `clusters/offsite/monitoring/mate-sandbox-reader.yaml`
- The grafana-mate query sidecar matches the original request URI against an allow-list, so encoded paths, traversal and query arguments cannot reach other Grafana API operations. It passes no caller identity, and the API server authenticates callers and authorizes `services/proxy`. `clusters/base/monitoring/grafana-mate/network-policy.yaml`
- The operator profile's prompt tells the model it may comment `atlantis apply`. Atlantis decides through its own policy whether that comment applies a change. `apps/mate/test/policy.test.ts`

## Backups

- The `mate-db-backup` ServiceAccount name is fixed because terraform federates that exact principal for the GCP backup bucket. `clusters/offsite/apps/mate/database-backup.yaml`
- The dump excludes the `mate_credentials` table data, so the ChatGPT sign-in stays out of the bucket and a restore signs in again. `clusters/offsite/apps/mate/database-backup.yaml`
- `gcloud` ignores `GOOGLE_APPLICATION_CREDENTIALS`, so the backup job hands it the ADC document with `auth login --cred-file`. `clusters/offsite/apps/mate/database-backup.yaml`

## Voice bridge

- The bridge has no gateway session, so mate holds the shard and relays the two voice dispatches. The bridge holds a server update until a state update has been delivered, because `@discordjs/voice` otherwise stays in signalling for good. `apps/mate-voice/src/adapter.ts`
- The bridge reads close codes off the library's networking instance, because the library rejoins after every close but 4014. The call caps those rejoins and ends on 4014, 4021 and 4022, the codes that mean Discord wants the bot gone. `apps/mate-voice/src/call.ts`
- The bridge attributes audio to a speaker by Discord's SSRC map, which is not authentication. Whatever a microphone picks up comes through its owner's stream. `apps/mate-voice/src/ears.ts`
- The bridge bounds every dial to mate with a timer, because Bun's WebSocket has no connect timeout. It also treats a quiet link as a lost one. `apps/mate-voice/src/link.ts`
- The bridge logs counts and codes, never audio or transcript text, so a log line can carry a frame count but not what was said. `apps/mate-voice/src/log.ts`
- In native voice mode the owner speaking over mate is a barge-in: the bridge hushes the mouth and tells mate how much was voiced. It drops a transcript as echo when most of its words are mate's own recent words. `apps/mate-voice/src/native.ts`
- The player ends each stream on a complete 20 ms frame, because the encoder drops a partial one. It then adds a few silent frames so the listener's decoder does not smear the end. `apps/mate-voice/src/playback.ts`
- The bridge hears and speaks itself with the owner's cloned voice. The ElevenLabs Speech Engine mode refuses a cloned voice, and multi-stream input rejects the v4 Turbo model, so TTS stays on the Flash default. `clusters/offsite/apps/mate/voice-deployment.yaml`
- Discord's voice servers choose their own WebSocket port, so the voice egress sets no port rule. Voice media is UDP to an address no FQDN rule can match, so it is allowed on public ranges only. `clusters/offsite/apps/mate/voice-network-policy.yaml`

## Web app

- The mate-web content security policy stops answers rendered from model output from loading anything off the origin, because an image URL alone is enough to carry a conversation away. `apps/mate-web/nginx.conf`
- Vite names every mate-web asset by content hash, so assets get a year-long immutable cache. The headers carry `always` so a missing asset is not cached for a year. `apps/mate-web/nginx.conf`
- nginx returns 404 for `/api/` and the talk path. The Ingress routes those to mate and mate-voice, so a request that lands here is misrouted and the SPA index would only hide it. `apps/mate-web/nginx.conf`
- The composer input uses a 16px font size so iOS Safari does not zoom the page on focus. `apps/mate-web/src/styles.css`
- A browser call is constructed inside the click handler, because Safari starts an `AudioContext` only from a user gesture. A muted gain node keeps the capture worklet running, since a worklet runs only while the audio graph pulls on it. `apps/mate-web/src/voice/call.ts`
- The talk port judges what the browser has played from what it sent. The player hands only a short horizon of audio to the audio clock, so a barge-in has little to cut and nothing still queued has been heard. `apps/mate-web/src/voice/playback.ts`

## Tests

- The test suite fails when no Postgres server is reachable, because a skipped suite passes CI while testing nothing. `apps/mate/test/db.ts`
- Test servers bind IPv4 loopback because Bun's fetch resolves AAAA records first and does not fall back to IPv4. `apps/mate/test/fakeapi.ts`
