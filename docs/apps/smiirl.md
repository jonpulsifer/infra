---
title: Smiirl counter
description: A Go service on the folly Kubernetes cluster that replaces Smiirl's cloud, so the owner sets what the Smiirl counter shows from a web page.
status: live
---

The Smiirl counter is a five-drum split-flap display. A web app on the folly [Kubernetes](../platform/kubernetes.md) cluster replaces Smiirl's cloud and controls the display.

## Use it

| Surface | Address | Who can reach it |
| --- | --- | --- |
| Web page and API | `https://smiirl.lolwtf.ca` or `https://counter.lolwtf.ca` | Clients that route to folly's load-balancer range, with no sign-in |
| Counter protocol | `http://api.smiirl.com` | The counter, through the DNS servers on [capsule](../hosts/capsule.md) and [spore](../hosts/spore.md) |

The counter shows one mode at a time, in `Canada/Atlantic` time.

| Mode | The counter shows |
| --- | --- |
| `number` | A number from 0 to 99999, with an optional daily step that also runs in other modes. After downtime, it catches up to 366 missed days. |
| `clock` | Hours, stripes, minutes, in 24-hour or 12-hour form |
| `date` | Month, stripes, day |
| `days` | Days until or since a date |
| `countdown`, `countup` | Hours and minutes until or since a moment, up to 99:59 |
| `github` | Public commits or pull requests of a GitHub login |
| `robocalls` | Calls the folly [PBX](pbx.md) screened today, from VictoriaLogs |
| `cycle` | Two or more modes in turn, 5 minutes each by default |

## Limits

- Every change turns the drums one full revolution. `tick` (1 to 60 minutes, default 1) limits `clock`, `countdown` and `countup` to one change every `tick` minutes.
- The app waits at least 10 seconds between values. A value sent sooner leaves the drums offset. [Calibrate the drums](../runbooks/operate-the-smiirl-counter.md#calibrate-the-drums) corrects it.
- GitHub refreshes at most every five minutes and `robocalls` every minute.

## How it works

The stock firmware polls `GET /<mac>/number` over plain HTTP. Each poll waits up to 12 seconds for a change. Keep the writable API off `api.smiirl.com`: every device on the IoT network resolves that name.

CoreDNS and the Gateway must agree on the address. See `nix/services/coredns-sinkhole.nix`, `clusters/folly/apps/smiirl/04-gateway.yaml` and `LB_RANGE` in `clusters/folly/config/cluster-topology.json`.

`apps/smiirl/vlogs.go` counts screened calls since local midnight. Keep the `AccountID` header at 1. Without it, [VictoriaLogs](../platform/observability.md) queries the empty default tenant.

## Operate

State lives in `number.json` on the worker's `smiirl-data-local` volume. Updates stop if the worker fails. Velero backs up the volume nightly. See [Operate the Smiirl counter](../runbooks/operate-the-smiirl-counter.md).

## Reference

- Source and API contract: `apps/smiirl/`
- Manifests: `clusters/folly/apps/smiirl/`
- Image: `ghcr.io/jonpulsifer/smiirl`
