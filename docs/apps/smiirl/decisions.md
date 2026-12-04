---
title: Smiirl counter decisions
description: The constraints behind the Smiirl counter service, each with the file it governs.
---

These are the constraints behind the Smiirl counter service, each with the file it governs.

## Counter protocol

- The internet check answers a literal `1` with no trailing newline, an explicit `Content-Length` and the same `Content-Type` as Smiirl's cloud, because the firmware checks them. `apps/smiirl/main.go`
- A plain number goes out as an int, and blank or striped flaps go out as the cells string. `apps/smiirl/main.go`
- On the device hostname, unknown paths and `/api/` answer 200 with `{"api":"front"}` as the cloud does, so the writable API is not reachable there. `apps/smiirl/main.go`

## Timeouts

- The app holds a device poll for 12 seconds, under the 15 second default route timeout of Envoy that applies when the HTTPRoute timeout is ignored. `apps/smiirl/main.go`
- The API route sets a 30 second request timeout, because a poll can last 12 seconds and Envoy's 15 second default is too tight. `clusters/folly/apps/smiirl/04-gateway.yaml`

## Gateway and DNS

- The Gateway pins its address because the lab CoreDNS answers `api.smiirl.com` with that literal, and the counter firmware speaks only plain HTTP to that name. `clusters/folly/apps/smiirl/04-gateway.yaml`
- Every `iot` VLAN client resolves `api.smiirl.com`, so the route on it serves only the firmware routes, never the page or the writable API. `clusters/folly/apps/smiirl/04-gateway.yaml`

## Runtime environment

- The app sends a `User-Agent` header on every GitHub API request, because GitHub rejects a request that has none. `apps/smiirl/github.go`
- The app imports the Go time zone database because its distroless image ships no zoneinfo. `apps/smiirl/main.go`
- The service worker caches the app shell so it opens offline, and never caches the counter state, because a stale number is worse than none. `apps/smiirl/sw.js`

## VictoriaLogs queries

- Queries send the `AccountID` header with tenant 1, because Vector ships pod logs under that tenant and a query with no header reads the empty tenant 0 and sees zero hits. `apps/smiirl/vlogs.go`
- A stats query with no `by()` always answers one JSON line, even at zero hits, and VictoriaLogs sends the count as a string. `apps/smiirl/vlogs.go`
