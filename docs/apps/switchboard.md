---
title: Switchboard
description: A Bun service on Old School that places phone calls through ElevenLabs.
status: live
---

Switchboard rings the owner for Crew and Old School Alertmanager. Crew can also send a mission caller to an approved number or edit an [ElevenLabs](elevenlabs.md) persona.

## Use it

Use `http://switchboard.elevenlabs.svc.cluster.local:8080` with the bearer token for that operation.

| Caller | Route | Action |
| --- | --- | --- |
| Crew | `POST /ring` | Deliver one message to the owner |
| Alertmanager | `POST /alertmanager` | Ring for firing critical alerts except `Watchdog` |
| Crew | `POST /mission` | Ask the caller to get `target` to say `keyword` first |
| Crew | `GET /mission/:conversationId` | Read the score and transcript after a 202 response |

Set `wait: true` to wait for scoring. Omit `scenario` to let the agent invent a cover story. Test with `POST /mission/rehearse` or `POST /persona/:name/rehearse`. Rehearsals use text and never dial.

## Personas

`GET /persona` lists editable agents. Read `GET /persona/:name` before `PATCH /persona/:name`. Send only changed fields, but include the complete prompt if editing it. The change is live and survives reconciliation.

## Limits

- Rings and alerts each allow three attempts per 24 hours. Missions allow five. Attempts within each group must be ten minutes apart. Failures count. Do not retry a 502.
- Alerts and missions pause from 23:00 to 08:00 Halifax time. Ring and mission refusals return 429 with a reason.
- Keep one replica with `Recreate`. Counters, alert fingerprints and the last 50 mission results live in memory. A restart clears them and can repeat an alert.

## The mission item

In the `mission targets` item, each target key maps to an E.164 number. Keep the leading `+`. Only the outbound request strips it for voip.ms. The `token` field authorizes missions.

## Unpark it

Check the carrier restrictions in [ElevenLabs](elevenlabs.md#limits) and look for `outbound trunk set with credentials` in the reconcile log. Check that the `switchboard` item supplies the owner's number and both ring and alert tokens. Set `replicas: 1` through Git.

## Operate

For a mission 503, check `switchboard-mission`, the target list and the `pbx-mission` agent name. Rings work independently. Remove the [Alertmanager route](../platform/observability/alerting.md) before parking. Enable it only after the pod is Ready.

## Reference

- Source and limits: `apps/switchboard/src/`
- Deployment and token mappings: `clusters/offsite/apps/elevenlabs/switchboard.yaml`
