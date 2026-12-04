---
title: Switchboard board decisions
description: The constraints behind the Switchboard board, each with the file it governs.
---

These are the constraints behind the Switchboard board, each with the file it governs.

## ARI access

- The board polls the ARI lists and opens no events socket, because that socket also takes REST requests from the client, which no network policy can see into. `apps/switchboard/src/board/ari.ts`
- The ARI credential travels in an Authorization header, never in a URL, and no log line carries it. `apps/switchboard/src/board/ari.ts`
- The `pbx-ari` policy admits only exact GET paths, because ARI's variable endpoint runs functions such as `SET()` that can send a live call through a trunk. Tests keep the list equal to the requests the board makes. `clusters/folly/apps/pbx/switchboard.yaml`

## Privacy

- The board logs one line per finished call. The caller's number and name, and the number a handset dialled, stay on the page. `apps/switchboard/src/board/main.ts`
- The page writes every value with `textContent`, never as HTML, because caller names come from the carrier. The page is self-contained. `apps/switchboard/src/board/page.ts`

## Event stream

- Bun's idle timeout is 60 seconds, so an idle event stream outlives the 15 second heartbeat. `apps/switchboard/src/board/main.ts`
- The response sends `x-accel-buffering: no`, because Envoy and other proxies buffer a response unless told it streams. `apps/switchboard/src/board/main.ts`
- The HTTPRoute sets a request timeout of `0s`, because `/events` is a long-lived stream that Envoy's 15 second default cuts. The heartbeat keeps the idle timer quiet. `clusters/folly/apps/pbx/switchboard.yaml`

## Health

- `/healthz` answers once the port opens, whether or not the PBX does, because the page is how an unreachable PBX gets noticed. `clusters/folly/apps/pbx/switchboard.yaml`
