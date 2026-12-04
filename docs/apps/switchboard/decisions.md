---
title: Switchboard decisions
description: The constraints behind the Switchboard ringer, each with the file it governs.
---

These are the constraints behind the Switchboard ringer, each with the file it governs.

## ElevenLabs calls

- The agent lookup reads every page of the agent list and compares names itself, because the list search is fuzzy. No match, or more than one, is a failure whose error never carries the URL or key. `apps/switchboard/src/agent.ts`
- The outbound-call request gets 75 seconds, because the endpoint answers only once the callee picks up or the ring times out. `apps/switchboard/src/elevenlabs.ts`
- The number sent to ElevenLabs has its leading plus stripped, because the voip.ms trunk routes 11 digits and answers 404 to a plus. The config and the allow-list stay E.164. `apps/switchboard/src/elevenlabs.ts`
- The outbound number is a SIP-trunk number whose number string is the voip.ms sub-account, because voip.ms requires the INVITE From user to be that sub-account. The DID number stays the inbound one. `clusters/offsite/apps/elevenlabs/switchboard.yaml`
- A mission sends the scenario variable only when the caller gives one, because an empty value blanks the agent's own placeholder, which tells it to invent a cover story. `apps/switchboard/src/server.ts`

## GitHub snapshots

- Each installation token is requested with only contents and pull request write, so the token stays narrow whatever the App is granted later. `apps/switchboard/src/github.ts`
- The App key is parsed with `node:crypto` at boot, because the WebCrypto pkcs8 import refuses the PKCS#1 key GitHub hands out. `apps/switchboard/src/github.ts`
- GitHub errors carry the status and never the response body, because the body can echo a token and the message reaches the log. `apps/switchboard/src/github.ts`

## Limits and roles

- The limiter counts attempts, not successes, so a call that fails at ElevenLabs still spends the cap and starts the cooldown. A stuck key or a bad number cannot be retried for free. `apps/switchboard/src/limiter.ts`
- An unset `SWITCHBOARD_ROLE` runs the ring role, so the offsite Deployment, which names no role, keeps working. `apps/switchboard/src/role.ts`

## Deployment

- One replica runs with a Recreate strategy, because the daily caps and the cooldown live in the process and two pods would double them. `clusters/offsite/apps/elevenlabs/switchboard.yaml`
- Only mate's sandboxes and Alertmanager may reach the pod, because any other pod could spend the daily call caps. The pod reaches only the ElevenLabs API and the GitHub API. `clusters/offsite/apps/elevenlabs/switchboard.yaml`
