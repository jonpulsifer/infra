---
title: Weather Hub
description: A web dashboard on Old School that shows the owner's WeatherFlow Tempest weather stations, on the kiosk displays and on phones.
status: live
---

The Weather Hub shows the owner's Tempest stations on the [weatherpi4](../hosts/weatherpi4.md) kiosk and on phones. It runs on the Old School [Kubernetes](../platform/kubernetes.md) cluster.

## Use it

| Surface | Address | Who can reach it |
| --- | --- | --- |
| Dashboard | `https://hub.lolwtf.ca` | Clients that route to Old School's load-balancer range, with no sign-in |
| Kiosk | The display of weatherpi4 | People at the display |
| Snapshot API | `GET https://hub.lolwtf.ca/api/weather` | Same as the dashboard |

The dashboard compares current readings with each station's 24-hour range. A caret marks the leader. Colours identify stations, not rank. Rain 24h sums the last 24 hours. Without history, Rain today shows the total since local midnight.

## Limits

- The dashboard is up to about a minute behind WeatherFlow. The 24-hour lows and highs refresh every 5 minutes.
- Restart App needs no sign-in. Keep the hub off public tunnels. See [Restart access](#restart-access).
- The hub hides the station IDs in `TEMPESTWX_IGNORE_STATIONS` in the HelmRelease.
- The fire restriction is up to 10 minutes behind [BurnSafe](https://novascotia.ca/burnsafe/). BurnSafe has no API, so a change to the page's county table hides the restriction until the parser in `apps/hub/app/lib/burnsafe.ts` follows it.

## How it works

The server polls WeatherFlow every 30 seconds and BurnSafe every 10 minutes. `BURNSAFE_COUNTIES` maps station IDs to counties. Without it, the hub skips BurnSafe. The `hub-env` ExternalSecret reads `TEMPESTWX_TOKENS` from 1Password.

Displays poll the same snapshot every 30 seconds. When its build ID differs from the page's, the display reloads. A five-minute limit prevents reload loops during a rollout. Offline, the service worker serves the last cached page.

## Restart access

`POST /api/exit` accepts LAN, tailnet and loopback callers. `apps/hub/app/lib/exit-guard.ts` trusts only the last `X-Forwarded-For` entry, which the Old School Gateway appends. A caller can forge earlier entries. Missing addresses, cross-site requests and `GET` fail. Narrow access with `EXIT_ALLOWED_CIDRS` in the HelmRelease.

## Operate

No alert rule is specific to the hub. The default kube-prometheus-stack rules on Old School cover its pod. If a kiosk shows an error page or a blank screen, see [Repair a kiosk](../runbooks/repair-a-kiosk.md).

## Reference

- Source: `apps/hub/`
- Manifests: `clusters/offsite/apps/hub/`
- Chart: `packages/charts/app/`
- Kiosk URL: `hubUrl` in `nix/lib/fleet.nix`
- Image: `ghcr.io/jonpulsifer/hub`
