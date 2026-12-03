---
title: clankerbanker decisions
description: The constraints behind the clankerbanker pay-per-call API, each with the file it governs.
---

These are the constraints behind [clankerbanker](../clankerbanker.md), each with the file it governs.

## Dependencies

- The @x402 packages are pinned to exact versions and Renovate bumps them as one group. They are the scheme and transport packages of one protocol on top of `@x402/core`. `.github/renovate.json5`

## Paywall

- Request guards run before the paywall, so a bad request costs nothing. The server refuses a second copy of an in-flight payment and releases the lock when settlement fails without throwing. `apps/clankerbanker/src/server.ts`
- The public origin is the resource URL in each quote. The tunnel delivers plain http, and x402 clients refuse a quote for an http resource. `apps/clankerbanker/src/server.ts`
- A bearer pass skips the paywall except on account, on routes that cost the bank per call, and on tips. Each tip path has its own paywall because the tip price comes from the URL. `apps/clankerbanker/src/server.ts`
- Request bodies are capped with headroom over the largest accepted body, a small kv value. Bun refuses a larger body before it buffers it. `apps/clankerbanker/src/server.ts`

## Dice

- The dice roll seeds from the payment the payer signed, so the roll is provably fair to them. A pass holder signed nothing and gets a random seed. `apps/clankerbanker/src/server.ts`

## Web page

- The page renders amount boxes that match the boxes its client script builds. The script repaints only boxes whose glyph changed. `apps/clankerbanker/src/page.ts`
