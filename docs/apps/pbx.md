---
title: PBX
description: Asterisk connects the office phone to voip.ms on Folly and routes calls to ElevenLabs on Old School.
status: live
---

The office phone, cathy, registers four lines with the Asterisk phone switch on Folly. Each line has its own voip.ms sub-account. A second switch on Old School sends callers to the [ElevenLabs](elevenlabs.md) troll agent.

## Use it

| Site | Connection | Runbook |
| --- | --- | --- |
| folly | SIP on port 5060 and `/cathy.xml` over HTTP at `PBX_SIP_VIP`, only from `CATHY_IP` | [Operate the office phone](../runbooks/operate-the-office-phone.md) |
| Old School | Outbound registration to voip.ms for `168847_elevenlabs` | [Operate the Old School PBX](../runbooks/operate-the-offsite-pbx.md) |

## Limits

- Every office line, including 911, depends on folly. A restart drops calls and clears the emergency callback exemption. Wait until all calls end and at least an hour after a 911 call before merging.
- Keep one replica per site. A second registration can divert incoming calls.
- Each site independently allows two simultaneous agent calls and twenty answered calls per day. The sites can exceed the agent's limits together.

## How it works

On line 4, contacts ring through. Unknown callers press 5 to ring or go to the agent. Folly handles calls locally while `PBX_TROLL_EXTENSION` is empty. See [Screen callers](../runbooks/screen-callers-on-the-office-phone.md).

Old School refuses calls the agent cannot take before answering. Otherwise voip.ms reports a successful transfer and Folly skips its fallback.

Both sites use TLS and encrypted media for voip.ms. Keep `externalTrafficPolicy: Local` on folly's handset Service. The access rules need the handset's source address.

## Operate

Dialplan changes and `pbx-secrets` rotations restart the pod. Changes to `pbx-elevenlabs` or the handset addresses take effect on restart. `mise run pbx:check oldschool` checks only the Old School overlay. Keep `mise run pbx:check` isolated on loopback. Invalid registrations can block all lines.

`PBXDown` means missing metrics. `PBXTrunkNotRegistered` covers carrier registration and `PBXHandsetOffline` covers folly's phone. The dashboard and Smiirl show folly only. Vector redacts SIP credentials before storage, but raw pod logs can expose them.

## Reference

- Manifests: `clusters/base/apps/pbx/`, `clusters/folly/apps/pbx/`, `clusters/offsite/apps/pbx/`
- Addresses: `clusters/folly/config/cluster-settings.yaml` ([Topology](../reference/topology.md#rules))
- Image: `nix/images/asterisk.nix`
- Alerts: `clusters/folly/monitoring/pbx-rules.yaml`, `clusters/offsite/monitoring/pbx-rules.yaml`
