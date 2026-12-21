---
title: kthx
description: The lab's hosting product for quick sites and built apps on the internet or lab network.
status: live
---

The owner and agents use kthx to host apps on the internet or the lab network. The quick-site server and kthx engine run on the Old School [Kubernetes](../platform/kubernetes.md) cluster.

| Kind | You give it | You get |
| --- | --- | --- |
| [Quick site](kthx/sites.md) | A directory | A site with a database, WebSocket rooms, visitor IDs and file storage |
| [Built app](kthx/built-apps.md) | A GitHub repository or archive | A deployment on Kubernetes, Cloud Run, Firebase Hosting, Vercel or Cloudflare Pages |

[Ownership and security](kthx/security.md) covers access and deployment permissions.

## Use it

| Surface | Address | Who can reach it |
| --- | --- | --- |
| Quick sites | `https://<name>.kthx.dev` | Anyone for public and unlisted sites. Internal and private sites require [sign-in](kthx/sites.md#use-it). |
| Directory, SDK, agent reference and CLI | `https://kthx.dev` | Anyone |
| Fallback console | `https://kthx.lolwtf.ca` | The owner with a passkey on the lab or Old School LAN |
| Household console, Crew and quick sites | [`https://kthx.<tailnet>`](../hosts/index.md#reach-a-host) and `https://kthx-folly.<tailnet>` | Household registry members |
| Built apps over Model Context Protocol (MCP) | `https://kthx-engine.lolwtf.dev/mcp` | Internet clients with an agent token |

- Settings → Account controls theme and chat preferences.
- Settings → Memory shows the personal note, its last editor and the last request context that includes it when Crew has a record. Inclusion does not imply influence. Pause skips the note on new personal chat turns, even after edits. Resume restores inclusion. Forget removes the note. Neither pause nor forget changes earlier transcripts, recall or turns in progress. Agent, workflow, team and global notes have separate audiences and controls.
- Overview shows Target health. The owner can inspect each Target's checks.
- Settings → Build infrastructure checks bucket metadata and registry reachability. Neither check proves a build can upload files or push images.
- Settings → Connections & channels shows channel and gateway status. MCP backends and authorization rules live in `clusters/offsite/agentgateway/configmap.yaml` and `clusters/folly/agentgateway/configmap.yaml`. Listing an endpoint in `KTHX_ENGINE_EXTERNAL_MCP_APPS` grants no tools or payment rights.

## How it works

Quick sites and built apps share the kthx Apps tunnel (`kthx-engine`) and `kthx-apps` Gateway on Old School. The console proxy routes household requests to the engine, Crew and quick sites. On Folly it also handles Rex WebSockets locally.

Flux installs quick sites from git and the engine from an OCI chart. The engine deploys Apps and reports drift. Correcting drift requires another Deploy. [Build and release](../platform/build-and-release.md#rules) covers chart changes.

The two Old School CloudNativePG clusters, `kthx-db` and `spindrift`, have asynchronous standbys on Folly (`clusters/folly/apps/kthx-standby/`). If the engine loses its database, `/readyz` fails without forcing a restart.

## Operate

| Alert | What to check |
| --- | --- |
| `KthxEngineDeployFailed` | Read the diagnosis on the console's Deploys page. |
| `KthxEngineDeployLost` | Check Deploys for a retry and the reconciler pod's logs for a restart or stall. |

[Quick-site alerts](kthx/sites.md#operate) · [Install kthx](../runbooks/install-kthx.md) · [Connect an agent to kthx](../runbooks/connect-an-agent-to-kthx.md) · [Operate Postgres](../runbooks/operate-postgres.md)

## Reference

- Quick sites: `apps/kthx/`, `packages/kthx/`, `packages/charts/kthx/`, `clusters/offsite/apps/kthx/`. Image `ghcr.io/jonpulsifer/kthx`.
- Built apps: `apps/kthx-engine/`, `packages/charts/kthx-engine/`, `packages/charts/kthx-app/`, `clusters/offsite/apps/kthx-engine/`, `clusters/base/platform/kthx-engine-target/`. Image `ghcr.io/jonpulsifer/kthx-engine`.
- Proxy: `apps/kthx-proxy/`, `clusters/offsite/apps/kthx-engine/proxy.yaml`, `clusters/folly/apps/kthx-proxy/deployment.yaml`
- Cloud: `terraform/network/cloudflare/kthx.dev.tf`, `terraform/network/cloudflare/kthx-engine.tf`, `terraform/gcp/projects/bluenose/`
