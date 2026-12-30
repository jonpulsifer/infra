---
title: Ownership and security
description: Who controls kthx, which credentials each caller needs and how the engine protects builds.
---

The owner manages [kthx](../kthx.md) infrastructure through git and [built apps](built-apps.md#concepts) through the engine.

## Who owns what

| Controller | Resources | Source |
| --- | --- | --- |
| OpenTofu through Atlantis | Vessels, tunnels, signing keys | `terraform/` |
| Flux | Engine, installation ConfigMap, sites, Target permissions, image policy | `clusters/` |
| Engine | App namespaces, releases, DNS, Datastores, discovered connector health | ConfigMap + observed DB state |

The engine deletes only namespaces labelled `app.kubernetes.io/managed-by: kthx-engine`. Target permissions exclude Secrets. External Secrets delivers Postgres credentials. Valkey relies on ingress policy alone.

## Identities

| Caller | Credential | Access |
| --- | --- | --- |
| Owner | Tailscale or fallback passkey | All console actions |
| Agent on `/mcp` | Bearer token or verified [Crew](../mate.md) identity | `role`, optional `allowedApps` and `allowedCommands` |
| Crew | `system:serviceaccount:agentgateway:agentgateway` via `agentgateway` (`KTHX_ENGINE_AGENT_SUBJECTS`) | Requires `jwt.sub == "system:serviceaccount:mate:mate"` at `agentgateway`. Discovery cannot execute tools. |
| `kthx-bot` | Private GitHub App on `jonpulsifer` | Connected repositories and workflows |

Agents cannot mint tokens, replace installation settings, connect Targets or probe clusters. Console sign-out leaves agent tokens valid.

## Secrets

[Install kthx](../../runbooks/install-kthx.md#write-the-installation-secret) lists the installation keys. Rotate the GitHub App key in `clusters/offsite/apps/kthx-engine/secret.sops.yaml`, 1Password and `nix/secrets/bosun.sops.yaml` before revocation.

Use `setBuildSecrets` for build credentials. Dispatch reads the values. Keep plaintext out of workflow inputs and build arguments: readers can see the inputs and artifacts can contain the arguments. BuildKit uses secret mounts. Rotation leaves runtime config unchanged and triggers no Deploy.

Dispatch rejects routes that cannot carry build secrets or registry credentials. GitHub Actions requires `sealPublicKey`. Restrict access to Cloud Build steps and Kubernetes Jobs: readers can see their environment values.

## Household console

`KTHX_ENGINE_OWNER_LOGIN` binds the installation owner account in `spindrift` Postgres. Only the owner manages enrolment recovery, credentials and super-admin delegation. Re-enrolment replaces the owner's passkeys and invalidates the owner's sessions without deleting household members.

Household members join through one-time invite links minted by an admin in Settings → Account. Each invite expires after 24 hours and enrols a WebAuthn passkey bound to `crew.kthx.dev`. `kthx-engine-web` authenticates the session cookie directly, strips inbound proxy headers, rejects `cf-connecting-ip` on console requests, and supplies audience-bound projected ServiceAccount tokens to `mate` and `kthx`.

### Privacy layers on `crew.kthx.dev`

1. Both Old School and Folly Cloudflare Tunnels match `crew.kthx.dev` to `http_status:404` before `*.kthx.dev`.
2. The `HTTPRoute` attaches only to the HTTPS 443 listener (`kthx-apps-tls-kthx-dev`), never the HTTP 80 tunnel listener.
3. `kthx-engine` and `kthx` reject console requests carrying `cf-connecting-ip`.
4. `crew` is reserved, and `__Host-kthx_session`, `__Host-kthx_me`, and `__Host-kthx_hh` are host-locked cookies.

### Test member access

Settings → People & Access → Impersonate gives the owner one non-admin view for 15 minutes. Edits and messages are real. Logs identify both people. Choose Stop impersonating to exit. Starting another view or restarting Crew also ends it.

## Site trust

`kthx-engine-web` asserts identity headers to `kthx` only after verifying the WebAuthn browser session and attaching its projected ServiceAccount token (`audience: kthx`). `KTHX_ADMIN_LOGINS` can delete every site. Agents need [site grants](sites.md#use-it) even with engine admin access.

## Federation

Old School's `kthx-engine/kthx-engine` ServiceAccount uses separate projected tokens:

- GCP: `kthx-engine-controller@bluenose` through `fml-pool` (`terraform/gcp/projects/bluenose/iam.tf`).
- folly: `federated:system:serviceaccount:kthx-engine:kthx-engine` (`clusters/folly/talos/patches.tf`).
- Sites: audience `kthx`, which neither Kubernetes API accepts.

Vercel and Cloudflare require [stored tokens](#secrets).

## Supply chain

The engine verifies provenance against the source bundle before signing image digests with Cloud KMS in `trusted-builds`. Rollbacks recheck signatures and minimum build levels.

Kyverno needs registry access to verify signatures on pods labelled `kthx.dev/deploy`. Cloud Run requires Binary Authorization attestations.

## Reference

- Token audiences: `clusters/offsite/apps/kthx-engine/helm-release.yaml` and `clusters/offsite/apps/kthx/helm-release.yaml`
- Offline JWKS ConfigMaps: `clusters/offsite/apps/{kthx-engine,mate,kthx}/oidc-jwks.yaml`
- Image admission: `clusters/base/platform/kthx-engine-policy/verify-images.yaml`
