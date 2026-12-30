---
title: kthx
description: The lab's hosting product for sites and built apps on the internet or lab network.
status: live
---

The owner and agents use kthx to host apps on the internet or the lab network. The site server and kthx engine run on the Old School [Kubernetes](../platform/kubernetes.md) cluster.

| Kind | You give it | You get |
| --- | --- | --- |
| [Site](kthx/sites.md) | A directory | A site with a database, WebSocket rooms, visitor IDs and file storage |
| [Built app](kthx/built-apps.md) | A GitHub repository or archive | A deployment on Kubernetes, Cloud Run, Firebase Hosting, Vercel or Cloudflare Pages |

[Ownership and security](kthx/security.md) covers access and deployment permissions.

## Use it

| Surface | Address | Who can reach it |
| --- | --- | --- |
| Sites | `https://<name>.kthx.dev` | Anyone for public and unlisted sites. Internal and private sites require [sign-in](kthx/sites.md#use-it). |
| Directory, SDK, agent reference and CLI | `https://kthx.dev` | Anyone |
| Unified console and Crew | `https://crew.kthx.dev` (`10.89.0.69`) | Enrolled household members with a WebAuthn passkey on LAN, Site Magic or the tailnet |
| Built apps over Model Context Protocol (MCP) | `https://mcp.kthx.dev/mcp` | Internet clients with an agent token |

- Settings → Account shows your sign-in, access and activity. Use My assistant for instructions and the default model, and Appearance for theme and avatar.
- Settings → Privacy & memory manages [private memories](mate.md#scoped-memory). Shared knowledge keeps agent, workflow and lab notes separate from your own.
- Overview shows Target health. The owner can inspect each Target's checks in Settings → Deployment targets.
- Settings → Build infrastructure checks bucket metadata and registry reachability. Neither check proves a build can upload files or push images.
- Settings → Voice & channels shows channel and gateway status. MCP backends and authorization rules live in `clusters/offsite/agentgateway/configmap.yaml` and `clusters/folly/agentgateway/configmap.yaml`. Listing an endpoint in `KTHX_ENGINE_EXTERNAL_MCP_APPS` grants no tools or payment rights.

## How it works

Sites share the kthx Apps tunnel (`kthx-engine`) and `kthx-apps` Gateway on Old School. Built apps on `kthx.dev` publish exact `DNSEndpoint` records pointing at whichever site hosts them (Old School or Folly). The `kthx-engine-web` server serves `https://crew.kthx.dev` directly, authenticates household members with built-in WebAuthn passkeys, and proxies Crew (`/api/mate/*`, `/talk`, `/talk/device`) and sites (`/api/kthx-sites/*`, `/cli/*`) inside Old School.

Flux installs sites from git and the engine from an OCI chart. The engine deploys Apps and reports drift. Correcting drift requires another Deploy. [Build and release](../platform/build-and-release.md#rules) covers chart changes.

The two Old School CloudNativePG clusters, `kthx-db` and `spindrift`, have asynchronous standbys on Folly (`clusters/folly/apps/kthx-standby/`). If the engine loses its database, `/readyz` fails without forcing a restart.

## Operate

| Alert | What to check |
| --- | --- |
| `KthxEngineDeployFailed` | Read the diagnosis on the console's Deploys page. |
| `KthxEngineDeployLost` | Check Deploys for a retry and the reconciler pod's logs for a restart or stall. |

[Site alerts](kthx/sites.md#operate) · [Install kthx](../runbooks/install-kthx.md) · [Connect an agent to kthx](../runbooks/connect-an-agent-to-kthx.md) · [Operate Postgres](../runbooks/operate-postgres.md)

## Reference

- Sites: `apps/kthx/`, `packages/kthx/`, `packages/charts/kthx/`, `clusters/offsite/apps/kthx/`. Image `ghcr.io/jonpulsifer/kthx`.
- Built apps: `apps/kthx-engine/`, `packages/charts/crew/`, `packages/charts/kthx-engine/`, `packages/charts/kthx-app/`, `clusters/offsite/apps/kthx-engine/`, `clusters/base/platform/kthx-engine-target/`. Image `ghcr.io/jonpulsifer/kthx-engine`.
- Proxy: `apps/kthx-proxy/` (GCS static-site edge for `kthx-sites`) and `apps/kthx-engine/src/web/console-proxy.ts` (in-process console routing)
- Cloud: `terraform/network/cloudflare/kthx.dev.tf`, `terraform/network/cloudflare/kthx-engine.tf`, `terraform/gcp/projects/bluenose/`
