---
title: Ownership and security
description: Who controls kthx, which credentials each caller needs and how the engine protects builds.
---

The owner manages [kthx](../kthx.md) infrastructure through git and [built apps](built-apps.md#concepts) through the engine.

## Who owns what

| Controller | Resources | Source |
| --- | --- | --- |
| OpenTofu through Atlantis | Vessels, tunnels, signing keys | `terraform/` |
| Flux | Engine, sites, Target permissions, image policy | `clusters/` |
| Engine | App namespaces, releases, DNS, Datastores, Targets, build routes | Database (export settings from the console) |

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

`KTHX_OWNER_LOGIN` in `clusters/base/cluster-settings.yaml` binds both sign-ins to one owner. Only the owner manages credentials and delegates super-admin access. Re-enrolment replaces passkeys and invalidates sessions and agent tokens.

The proxy checks Crew's registry, replaces identity headers and supplies per-service tokens. Each service checks issuer, audience and subject.

### Crew browser sign-in

The private proxy signs browsers in through Tailscale for 24 hours. The shared proxy keeps `CREW_OIDC_ENABLED=false`. The tsidp callback is `https://crew.kthx.dev/internal/auth/tailscale/callback`. Restart private proxy replicas after client rotation.

Crew uses the console site API for collections, files, uploads, grants and private site handoffs. The sites service accepts the private proxy’s `crew-kthx` token only for human site requests and grant reads. A member session never inherits global admin rights from the login list. Site ownership and explicit grants still apply.

Use the household console for installation owner actions, impersonation and local Rex. Crew sign-in does not issue a passkey session, CLI credential or device identity.

### Test member access

Settings → People & Access → Impersonate gives the owner one non-admin view for 15 minutes. Edits and messages are real. Logs identify both people. Choose Stop impersonating to exit. Starting another view or restarting Crew also ends it.

## Site trust

Only listed proxies on [`kthx.<tailnet>`](../../hosts/index.md#reach-a-host) can assert `Tailscale-User-Login`. `KTHX_ADMIN_LOGINS` can delete every site. Agents need [site grants](sites.md#use-it) even with engine admin access.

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

- Crew client: `clusters/offsite/apps/kthx-engine/crew-oidc-secret.yaml`
- Token audiences: `clusters/offsite/apps/kthx-engine/helm-release.yaml` and `clusters/offsite/apps/kthx/helm-release.yaml`
- Image admission: `clusters/base/platform/kthx-engine-policy/verify-images.yaml`
