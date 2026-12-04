---
title: ElevenLabs decisions
description: The constraints behind the ElevenLabs reconciler, its namespace and its network policy.
---

These are the constraints behind the ElevenLabs reconciler and its namespace, each with the file it governs.

## Namespace

- Only the reconciler and Switchboard run in the `elevenlabs` namespace. The write key they share can re-point the phone number and place outbound calls, so it reaches no other workload. `clusters/offsite/apps/elevenlabs/namespace.yaml`

## Network

- Cilium `toFQDNs` matches only names its DNS proxy saw resolved through the rule, and musl stops a lookup at the first refused search domain. The reconciler and Switchboard pods set `ndots` to 1 so lookups skip the search domains. `clusters/offsite/apps/elevenlabs/network-policy.yaml`

## Reconciler

- The reconciler never retries a POST, because a retried create makes a second agent. `clusters/offsite/apps/elevenlabs/reconcile.sh`
- The reconciler pages through every agent and Speech Engine and matches names exactly, because the list search is fuzzy and a missed entry is created again on every run. Two live agents of one name fail the run. `clusters/offsite/apps/elevenlabs/reconcile.sh`
- The API resets any trunk field that a partial config omits, so every write run re-sends the full inbound and outbound trunk. A trunk whose password git cannot re-send is a trunk git cannot own. `clusters/offsite/apps/elevenlabs/reconcile.sh`
