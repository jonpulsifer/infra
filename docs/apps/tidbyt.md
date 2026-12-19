---
title: Tidbyt apps
description: The Pixlet apps that Tronbyt renders for the lab's Tidbyt displays.
status: live
---

Tronbyt on the folly [Kubernetes](../platform/kubernetes.md) cluster renders Pixlet apps for the lab's 64 × 32 pixel displays. Each display gets its app rotation from Tronbyt's database, not Git.

## Apps

| App | Shows | Data |
| --- | --- | --- |
| `apps/rackstat/` | Alerts, nodes, Flux, network, PBX and CPU. Problems appear first. Live calls interrupt the rotation. | rackstat aggregator |
| `apps/tempest/` | Current conditions, three-day forecast and 24-hour temperatures | WeatherFlow, with a station ID and token in Tronbyt |
| `apps/wishin/` | Gift, user and claim counts | `https://www.wishin.app/api/stats` |
| `apps/callerid/` | Name, number or verdict | Tronbyt's `push_app` API. Without a sender it cycles demo screens. |
| `apps/burnsafe/` | Fire restrictions for two Nova Scotia counties | [BurnSafe](https://novascotia.ca/burnsafe/) |
| `apps/flameboss/` | Pit and meat probe temperatures, graph and alarms | [Flame Boss exporter](flameboss.md), `/api/cook` |

## Use it

| Surface | Address | Who can reach it |
| --- | --- | --- |
| Tronbyt web UI | `https://tronbyt.lolwtf.ca` | Clients that route to folly's load-balancer range, with a Tronbyt sign-in. New users cannot register. |
| rackstat snapshot | `http://rackstat.tronbyt:8080/api/rackstat` | Pods in folly |

## Limits

- Pixlet rejects `load()` outside the app directory. Keep helpers with each app.
- An unreachable API stops the render. An error response can appear on the display.
- rackstat shows `STALE` for errors or snapshots over five minutes old. A frozen clock points to Tronbyt or folly.
- flameboss hides between cooks unless `show_idle` is on. It shows at most two alerts per rotation and reserves a slot for PULL IT.
- callerid can show a verdict without a number.

## How it works

rackstat caches a snapshot of Prometheus, Flux, PBX and TCP probe results for 15 seconds. Keep the probes in `clusters/folly/apps/tronbyt/07-rackstat-deployment.yaml` even when BGP looks healthy. A session can stay up while the gateway has no routes.

## Operate

CloudNativePG archives the database to folly's Garage. Velero backs up Tronbyt's local volume nightly. To move the pod to another node, [restore the volume](../runbooks/restore-a-volume.md).

The `pixlet-preview` workflow posts a render of each changed app on the pull request.

## Reference

- Manifests: `clusters/folly/apps/tronbyt/`
- Images: `ghcr.io/jonpulsifer/rackstat` and `ghcr.io/tronbyt/server`
- Previews: `.github/workflows/pixlet-preview.yml`
