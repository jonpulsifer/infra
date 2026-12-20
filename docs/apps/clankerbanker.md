---
title: clankerbanker
description: A public pay-per-call API at clankerbanker.ca, a kthx built app on Old School, that sells fortunes, dice rolls, storage and model answers to bots for USDC over x402.
status: live
---

clankerbanker charges bots per request. Callers pay in USDC on Base or Solana through [x402](https://x402.org), which carries payments in HTTP headers. The Banque Clanker page shows prices and a public ledger.

## Use it

| Surface | Address | Who can reach it |
| --- | --- | --- |
| Web page | `https://clankerbanker.ca` | Anyone |
| Ledger | `https://clankerbanker.ca/ledger` | Anyone |
| Paid routes | `https://clankerbanker.ca/<route>` | Anyone who pays |
| Model Context Protocol (MCP) server | `POST https://clankerbanker.ca/mcp` | Any MCP client that pays for each tool call |

`apps/clankerbanker/src/prices.ts` lists each route, its price and what it returns. The page and the paywall both read that table. A call without a payment returns 402 and the quote.

```bash
curl -si https://clankerbanker.ca/fortune
```

A person can also scan a QR code on the web page and send USDC from a phone. Those deposits do not appear on the ledger.

## Limits

- If a route handler returns 4xx or 5xx, the payment is cancelled, and the caller pays nothing.
- `POST /account` sells a 24-hour bearer token that skips the paywall. It does not cover `/account`, `/ask`, `/roast`, `PUT /kv` or `GET /tip/:name/:amount`.
- `/ask` and `/roast` need an OpenAI-compatible model endpoint in `LLM_BASE_URL` and `LLM_MODEL`. Without one, they answer 503 before payment.
- `PUT /kv/:key` stores up to 4 KiB for each payer and key.

## How it works

The quote in `PAYMENT-REQUIRED` uses `PUBLIC_ORIGIN`. Keep it HTTPS because x402 clients reject the plain HTTP URL behind the tunnel. PayAI verifies and settles payments. If neither `PAY_TO_EVM` nor `PAY_TO_SOLANA` is set, paid routes return 503.

The [kthx built app](kthx/built-apps.md) runs on Old School as `clankerbanker-web` in `app-clankerbanker`. The `clankerbanker` Datastore holds the ledger, stored values and bearer tokens.

Cloudflare holds the `clankerbanker.ca` zone. The [kthx Apps tunnel](../platform/network/ingress-and-dns.md#public-names) carries the apex and `*.clankerbanker.ca` to the Old School Apps Gateway. `www` redirects to the apex.

## Operate

Auto-deploy is off. Start a Build in kthx after merge. No alerts watch clankerbanker. `GET /healthz` returns `ok`.

## Reference

- Source: `apps/clankerbanker/`
- Zone: `terraform/network/cloudflare/clankerbanker.ca.tf`
- Tunnel rules: `terraform/network/cloudflare/kthx-engine.tf`
- Gateway listener: `clusters/offsite/apps/kthx-engine/gateway.yaml`
