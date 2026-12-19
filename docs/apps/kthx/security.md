---
title: Ownership and security
description: Which system owns each part of kthx, the identities and federation each part uses, and how built images are signed and admitted.
---

OpenTofu, Flux and the kthx engine each own part of [kthx](../kthx.md). [Built apps](built-apps.md#concepts) defines the nouns.

## Who owns what

| Part | Owner | Source of truth |
| --- | --- | --- |
| Vessels, tunnels and signing keys | OpenTofu, applied by Atlantis | `terraform/` |
| The engine, quick sites, Target RBAC and the image policy | Flux | `clusters/` |
| App namespaces, releases, DNS records and Datastores | The engine, through Target APIs | Its database |
| Engine settings, such as Targets and build routes | The engine | Its database, exported from the console's Settings page |

The engine deletes only namespaces labelled `app.kubernetes.io/managed-by: spindrift`. Target RBAC cannot touch Secrets, so Datastore credentials reach Apps through External Secrets.

## Identities

| Caller | Credential | Can |
| --- | --- | --- |
| The owner | Household Tailscale identity or a fallback console passkey | Every console and MCP action |
| An agent on `/mcp` | A scoped `kthx_at_*` token (`role`, optional `allowedApps`, `allowedCommands`) or Crew's OIDC proxy identity (`KTHX_ENGINE_AGENT_SUBJECTS`) with forwarded agent principal headers | Read-only discovery on an unscoped identity (`viewer`), or commands and apps allowed by the token or forwarded Crew turn role. Never mints tokens, replaces engine settings, or connects or probes a Target. |
| kthx on GitHub | The private GitHub App `kthx-bot` (ID `4576122`), installed on `jonpulsifer` only | Push branches, open pull requests and run workflows in connected repositories |
| A quick-site principal | A Google ID token, tailnet login, or scoped `kthx_st_*` site token checked against `site_grants` (or bucket write access in legacy ADC mode) | Read (`viewer`), deploy (`editor`), or delete and manage grants/tokens (`admin`) on granted sites |
| The engine, at quick sites | A projected ServiceAccount token with audience `kthx`, sent to `/api/engine/*` on the control host (passing caller principal/kind headers) | Manage quick-site permissions and metadata within the caller's principal bounds; when `x-kthx-principal-kind: agent`, global admin bypass is off |
| [Crew](../mate.md) | A projected ServiceAccount token for `system:serviceaccount:mate:mate` (audience `kthx-engine`, with fallback to Secret `mate-kthx-agent`) plus on-demand brokered `kthx` CLI tokens over `MATE_HANDS_SOCKET` | Calls `/mcp` as each agent's or automation's resolved `@kthx.dev` principal and configured engine role/apps, and brokers scoped quick-site CLI calls without mounting bucket credentials in sandboxes |

## Secrets

`clusters/offsite/apps/kthx-engine/secret.sops.yaml` holds the engine's secrets under their `KTHX_ENGINE_` names.

| Secret | Also in | If missing |
| --- | --- | --- |
| Enrolment token | | Nobody can enrol a passkey |
| Vercel and Cloudflare tokens | | Their Targets cannot connect |
| GitHub App key | 1Password and `nix/secrets/bosun.sops.yaml`. Update all three before you delete an old key. | kthx has no GitHub App until the console creates one |
| `KTHX_ENGINE_GITHUB_WEBHOOK_SECRET` | | The engine refuses every GitHub webhook |

## Household console

`kthx-proxy --mode=console` fronts `kthx.<tailnet>`, `kthx-folly.<tailnet>` and `kthx.lolwtf.ca`. The Tailscale Ingress supplies the login, and the proxy looks up the person in Crew's registry (falling back to a mounted `people.json` copy on folly). Admins manage the platform, and members use Crew and their quick sites within their grants.

`KTHX_OWNER_LOGIN` in `clusters/base/cluster-settings.yaml` supplies the engine, Crew, quick sites and folly's Rex proxy. Crew binds `MATE_OWNER_LOGIN` to one registry entry. An operator agent assignment alone grants no console role. Only the owner can delegate super-admin access. That access grants administration and unlimited turns, not ownership.

The engine binds `KTHX_ENGINE_OWNER_LOGIN` to one account. Tailscale and a passkey on `kthx.lolwtf.ca` use the same account ID, passkeys and agent tokens. Only the owner manages those credentials. The proxy checks the passkey session's login against Crew's registry for Crew and quick-site requests.

When the owner opens the tailnet console, the engine saves the display name from Tailscale Serve on the same account. The proxy uses the registry name if Serve supplies no name. Passkeys, Crew and quick-site handoffs use the display name, never as proof of identity.

The proxy strips client identity headers and supplies its own identity and projected ServiceAccount token to each upstream. The engine, Crew and kthx verify the token issuer (`https://oidc.lolwtf.ca/offsite` and `https://oidc.lolwtf.ca/folly`), audience and subject. Crew uses its own token with audience `kthx` for site tools.

### Crew browser sign-in

Crew OIDC is off unless `CREW_OIDC_ENABLED=true`. Set `CREW_HOST` to a dedicated HTTPS hostname, separate from the tailnet console and control host, and `CREW_OIDC_ISSUER` to the exact tsidp discovery issuer. Register `https://<crew-host>/internal/auth/tailscale/callback` on the dedicated client. The proxy uses authorization code, S256 PKCE and client-secret POST; the browser must reach tsidp over the tailnet to authorize. Discovery, the token exchange and signing keys must be reachable from the proxy at the same HTTPS issuer host. The [tsidp v0.0.18 authorization handler](https://github.com/tailscale/tsidp/blob/v0.0.18/server/authorize.go) rejects Funnel authorization, even when discovery and token exchange are available over Funnel.

The proxy uses the signed `email` claim as the registry login and binds the session to that registry entry's person ID. tsidp appends its hostname to GitHub and passkey pseudo-addresses; the registry must match the actual claim. A fresh registry lookup checks the binding and explicit Crew role on each request, using a short cache. Crew cookies are host-only and never go upstream. The five-minute login cookie and eight-hour session work across replicas with shared keys. Sign-out clears the browser cookies; removing the registry binding revokes access when the cache refreshes. Owner passkeys, tailnet access and quick-site management remain on their existing hosts.

The offsite proxy runs in `kthx`, whereas `clusters/offsite/apps/kthx-engine/crew-oidc-secret.yaml` syncs into `kthx-engine`. For activation, declare a namespace-local ExternalSecret in `kthx` referencing the same authorized provider item and a separate sync for two independent base64-encoded 32-byte cookie keys. Mount only those keys and client credentials read-only in the proxy, and set `CREW_OIDC_CLIENT_ID_FILE`, `CREW_OIDC_CLIENT_SECRET_FILE`, `CREW_COOKIE_AUTH_KEY_FILE` and `CREW_COOKIE_ENCRYPTION_KEY_FILE` to the mounted paths. Do not grant the proxy Kubernetes Secret read access or copy the Secret object across namespaces. Restart both replicas on credential or key rotation; cookie key rotation ends existing Crew sessions.

### Test member access

In **Settings → Identity**, the owner can choose **Impersonate** beside a non-admin member. The banner shows the member and expiry. **Stop impersonating** returns to the owner's account. Messages and edits are real. Other tabs keep their own identity.

Crew holds one view for up to 15 minutes. A new view or Crew restart ends it. The proxy checks the owner and view on every request and forwards only the member's identity to the console, Crew and quick-site APIs. Crew and proxy logs identify both people. The view grants no passkeys, tokens, terminal, voice calls or site sign-ins. An invalid view refuses requests rather than running them as the owner.

## Quick-site trust

Quick sites trust `Tailscale-User-Login` only on [`kthx.<tailnet>`](../../hosts/index.md#reach-a-host), where `KTHX_ADMIN_LOGINS` can delete every site and free its name. Names the engine reserves for built apps stay taken. Network policies `kthx` and `kthx-gateway` admit only the Tailscale proxy, Gateway, kubelet and namespace pods. Rate limits key reliably only on traffic that arrives through Cloudflare.

The console shares an origin with kthx's `/api` and `/cli` on `kthx.lolwtf.ca`, so kthx's same-origin write guard trusts console script.

The engine's read of quick sites includes each owner login. That login is no secret inside the cluster: any cluster-admin, Crew's sandbox included, can mint the engine's token or read `kthx-db`. Keeping it from agents is hygiene, and it is no security boundary.

## Federation

The engine runs as ServiceAccount `kthx-engine/kthx-engine` on offsite, with no GCP or cluster key.

- GCP: The `offsite` provider of the `fml-pool` workload identity pool lets it impersonate `kthx-engine-controller@bluenose` (`terraform/gcp/projects/bluenose/iam.tf`).
- folly: The API server accepts its token as user `federated:system:serviceaccount:kthx-engine:kthx-engine` (`clusters/folly/talos/patches.tf`).
- kthx: The quick-site server accepts a token from offsite's issuer with audience `kthx` and subject `system:serviceaccount:kthx-engine:kthx-engine` (`clusters/offsite/apps/kthx/helm-release.yaml`). It reads the issuer's keys from `https://oidc.lolwtf.ca/offsite`, and neither API server accepts that audience. The engine sends kthx only that projected token, set by `serviceAccount.token.kthxAudience` in `clusters/offsite/apps/kthx-engine/helm-release.yaml`. Its other tokens never reach kthx.
- Vercel and Cloudflare: none. The engine uses [stored tokens](#secrets).

Quick sites run as `kthx-server@bluenose`, which reaches only bucket `bluenose-kthx`.

## Supply chain

- The engine verifies each Build's provenance, then signs the image digest with a KMS key in the trusted-builds GCP project.
- Kyverno policy `kthx-engine-verify-images` rejects an App pod without that signature. It matches pods labelled `kthx.dev/deploy` on both clusters (`clusters/base/platform/kthx-engine-policy/verify-images.yaml`).
- Kyverno reads the image signature from GHCR. A private package without registry access prevents pod admission.
- On Cloud Run, the Vessel's Binary Authorization policy admits only attested images.
- `github-actions` builds reach GCP through the `homelab` workload identity pool as the workflow `kthx-engine-build.yml` on `main`.

## Reference

- Decisions: [Ownership and security decisions](security/decisions.md)
