---
title: Built apps
description: How the owner and agents build, configure and deploy apps with kthx.
status: live
---

The owner and agents use [kthx](../kthx.md) to deploy GitHub repositories or archives through the console or MCP.

## Concepts

| Noun | Meaning |
| --- | --- |
| App | A source and its Components |
| Component | A `service`, `website` or `job` |
| Vessel | A cluster, cloud project, team or account |
| Target | A runtime on a Vessel |
| Build | A run that produces an Artifact (image digest or files) |
| Deploy | An Artifact and config on a Target |
| Datastore | Postgres or Valkey instance |
| Function | Standalone JavaScript `fetch` handler on Workers or Cloud Run |

![Supply chain: Source, Build, Artifact, Deploy](../../assets/supply-chain.svg)

## Targets

![Vessels and their Targets](../../assets/spindrift-vessels.svg)

| Target | Vessel | A Deploy creates |
| --- | --- | --- |
| `kubernetes` | Folly or Old School | Flux HelmRelease for `app-<app>` |
| `cloudrun` | bluenose | Service or job |
| `static` | bluenose | Firebase Hosting release |
| `vercel` | Vercel team | Prebuilt deployment |
| `cloudflare-pages` | Cloudflare account | Public Pages deployment |

Connectors and target order are declared in the `installation` ConfigMap rendered from `clusters/offsite/apps/kthx-engine/helm-release.yaml`. The reconciler inspects live cluster, GCP, Cloudflare, and Vercel topology automatically.

Datastores must share their App's Vessel and survive App deletion. Firebase reserves deleted site IDs permanently. Redeploy under a different App or Component name.

## Builds

Each scope's `kthx.yaml` overrides detection. kthx checks `spindrift.yaml` next and proposes `kthx.yaml` if neither exists. Auto-deploy on push is opt-in.

Pin a route or use the first eligible route in Settings. Targets require SLSA (Supply-chain Levels for Software Artifacts) build level 2 by default.

| Route | Level | Runs on |
| --- | --- | --- |
| `github-actions` | 2 | `.github/workflows/kthx-engine-build.yml` |
| `cloud-build` | 3 | Cloud Build |
| `in-cluster` | 1 | `kthx-build` Job on [hotrod](../../hosts/hotrod.md) via `nodeSelector` and `tolerations` |
| `bosun` | 2 | [Bosun](../bosun.md) (parked) |

Website config becomes plain build arguments. Treat the output as public. Use [build secrets](security.md#secrets) for credentials.

## Addresses and config

Set `reach` to `none`, `private` or `public`. Pin a compatible [DNS zone](../../platform/network/ingress-and-dns.md) or use the first match. `auth: proxy` admits only the owner's GitHub login.

- Websites and exposed services can add a vanity label to their canonical `<app>-<component>.<zone>` address. `@` selects the apex, which kthx cannot update or delete.
- If names collide, only the older Component can deploy.
- The engine reserves site names before vanity or zone changes and each Deploy. App deletion releases only current placements' names, and none if workloads remain.

Rollback restores a release's Artifact and pinned [Secret Manager](../../platform/secrets.md) versions. It locks the App but keeps current reach, authentication and Datastore attachments.

Function previews run with engine privileges. Cloud Run project readers can see Function environment values.

## Reference

- Scope schema: `apps/kthx-engine/src/domain/detection/kthx-file.ts`
- Names: `apps/kthx-engine/src/commands/apps/names.ts` and `apps/kthx-engine/src/commands/apps/kthx-names.ts`
- Workers token scopes: `terraform/network/cloudflare/kthx-engine.tf`
