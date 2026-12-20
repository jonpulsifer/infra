---
title: ElevenLabs
description: How the PBX, Switchboard and Crew use ElevenLabs and which settings the reconciler manages.
status: live
---

ElevenLabs hosts voice agents for the [PBX](pbx.md) and [Switchboard](switchboard.md). Every 15 minutes the `elevenlabs-reconcile` CronJob on Old School checks the account against `clusters/offsite/apps/elevenlabs/desired/`.

## Use it

| Connection | Purpose | Configuration |
| --- | --- | --- |
| Inbound SIP | Folly sends screened callers and Old School sends all callers to the troll agent | `phone-number.json` |
| Outbound SIP | Switchboard rings the owner or calls a mission target | `outbound-number.json` |
| Speech Engine | ElevenLabs connects to [Crew](mate/how-it-works.md) over the Old School tunnel | `speech-engines/` |

Edit tools, limits, judges and number bindings in Git. Agent files seed the greeting, closing message, prompt and speech settings only at creation. Edit those through Switchboard. Speech Engines require a library voice, not an Instant Voice Clone.

## Limits

- Limit the write key to the reconciler and Switchboard in the `elevenlabs` namespace. It can redirect calls and spend the balance shared with the office phone.
- Only the Old School PBX should register `168847_elevenlabs`. A second registration can take its calls. For outbound calls, voip.ms requires this sub-account as the SIP From user.
- Switchboard uses UDP and unencrypted media. The PBX registers over TLS. Check both paths after changing the shared account's encrypted SIP setting in voip.ms. Keep premium and international calling off.
- Rotating the inbound credentials restarts the Old School PBX and drops active calls. Folly uses the new credentials on its next restart.

## How it works

`reconcile.sh` matches names exactly across all pages. Never retry a create request blindly. A second request can create a duplicate.

The API clears omitted trunk fields and never returns passwords. Each write must include the complete trunk and credentials. If the inbound trunk reports no credentials after binding, the reconciler unbinds the number.

## Operate

For `KubeJobFailed`, check the field or HTTP status in the Job log. A successful PATCH can leave a field unchanged. Without the write key the Job only reports differences. The outbound trunk waits for `elevenlabs-outbound-trunk`.

## Reference

- Manifests, credentials mapping and reconciler: `clusters/offsite/apps/elevenlabs/`
- Test: `mise run elevenlabs:test`
