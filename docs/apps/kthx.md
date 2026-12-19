---
title: kthx
description: The lab's hosting product on the offsite cluster, which the owner and agents use to serve a directory at <name>.kthx.dev or to build a repository and deploy it to a cluster or a cloud.
status: live
---

kthx is the lab's hosting product. The owner and agents use it to put apps on the internet or on the lab network. Its quick-site server and built-app engine run on the offsite [Kubernetes](../platform/kubernetes.md) cluster, and each built app runs on its Target. It has two kinds of app.

| Kind | You give it | You get |
| --- | --- | --- |
| [Quick site](kthx/sites.md) | A directory | `https://<name>.kthx.dev`, with a database, a websocket, a visitor ID and a file store |
| [Built app](kthx/built-apps.md) | A GitHub repository or an uploaded archive | A signed build, deployed to a cluster, Cloud Run, Firebase Hosting, Vercel or Cloudflare Pages |

[Ownership and security](kthx/security.md) says which system owns each part and what it can reach.

## Use it

| Surface | Address | Who can reach it |
| --- | --- | --- |
| Quick sites | `https://<name>.kthx.dev` | Public and unlisted sites accept internet visitors. Internal sites need console sign-in. Private sites admit the signed-in owner and platform admins. |
| Public site showcase, read-only directory, SDK, agent reference and CLI | `https://kthx.dev` | Anyone |
| Console | `https://kthx.lolwtf.ca` | Fallback for the owner on the lab or offsite LAN. This address needs a passkey. |
| Household console, Crew and quick sites | [`https://kthx.<tailnet>`](../hosts/index.md#reach-a-host) and `https://kthx-folly.<tailnet>` | Members of the household registry |
| MCP endpoint for built apps | `https://kthx-engine.lolwtf.dev/mcp` | The internet, with an agent token |

## How it works

`apps/kthx-proxy/` runs in two modes. The console proxy routes household traffic to the engine, Crew and quick sites from both offsite (`clusters/offsite/apps/kthx-engine/proxy.yaml`) and folly (`clusters/folly/apps/kthx-proxy/deployment.yaml`), where it also terminates Rex Server WebSocket connections locally. The edge proxy reads site files from Google Cloud Storage and forwards site API calls to kthx. The kthx engine in the `kthx-engine` namespace builds and deploys built apps. The engine is a `web` process for the console, API and MCP, a `reconciler` that builds and deploys, and their CloudNativePG database. Both `kthx-db` and `spindrift` run two-instance CloudNativePG clusters on offsite (`retrofit` and `oldschool`), with async warm-standby replicas in `clusters/folly/apps/kthx-standby/` pulling base backups and WAL from offsite Garage.

The Settings gear opens **Account**. Every user can change their theme, edit their chat preferences and manage personal memory. The owner manages chat and platform settings. **Overview** shows target health to everyone with access; the owner can open a target there to inspect its checks.

In **Settings → Build infrastructure**, a source bucket check reads bucket metadata. A registry check tests reachability. Neither proves that a build can upload an object or push an image.

**Settings → Connections & channels** shows the built-in kthx MCP server and external servers. The owner connects public endpoints through **Add custom MCP** in [Crew](mate.md). An installation can also supply a directory of public app endpoints with `KTHX_ENGINE_EXTERNAL_MCP_APPS`. A directory entry gives Crew no tools or payment rights.

Quick sites and the engine share the Cloudflare tunnel named `kthx-engine`, called the kthx Apps tunnel, and the `kthx-apps` Gateway on offsite. They also share the archive reader in `packages/archive/` and the bluenose GCP project, and each has its own database and bucket.

Flux deploys quick sites from `packages/charts/kthx/` in git. It deploys the engine, and the engine its Apps, from the OCI charts that `.github/workflows/spindrift-charts.yml` publishes. [Build and release](../platform/build-and-release.md#rules) has the rule for a chart change.

## Operate

| Alert | Meaning | Runbook |
| --- | --- | --- |
| `KthxEngineDeployFailed` | A deploy ended FAILED. The console's Deploys page shows the reason. | |
| `KthxEngineDeployLost` | A reconciler stopped during a deploy. Read its pod's logs. | |

[Quick sites](kthx/sites.md#operate) lists its alerts. [Install kthx](../runbooks/install-kthx.md) installs the engine, and [Connect an agent to kthx](../runbooks/connect-an-agent-to-kthx.md) gives an agent the MCP endpoint. [Operate Postgres](../runbooks/operate-postgres.md) covers both databases.

## Reference

- Quick sites: `apps/kthx/`, `packages/kthx/`, `packages/charts/kthx/` and `clusters/offsite/apps/kthx/`. Image `ghcr.io/jonpulsifer/kthx`.
- Built apps: `apps/kthx-engine/`, `packages/charts/kthx-engine/`, `packages/charts/kthx-app/`, `clusters/offsite/apps/kthx-engine/` and `clusters/base/platform/kthx-engine-target/`. Image `ghcr.io/jonpulsifer/kthx-engine`.
- Cloud: `terraform/network/cloudflare/kthx.dev.tf`, `terraform/network/cloudflare/kthx-engine.tf` and `terraform/gcp/projects/bluenose/`
- Decisions: [kthx decisions](kthx/decisions.md)
