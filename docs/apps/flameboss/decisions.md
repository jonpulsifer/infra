---
title: Flame Boss exporter decisions
description: The constraints behind the Flame Boss exporter, each with the file it governs.
---

These are the constraints behind the Flame Boss exporter, each with the file it governs.

## Cook snapshot

- The json tags of the snapshot are the `/api/cook` contract with the Tidbyt display. `apps/flameboss/api.go`
- A temperature is null when its probe is unplugged or unread. A setting or event time is null until the controller reports it. `apps/flameboss/api.go`
- The exporter computes the `/api/cook` document on every request. Nothing between the exporter and the display may cache it. `apps/flameboss/api.go`

## Cloud connection

- The exporter subscribes to the Flame Boss cloud brokers with the account's credentials, because the controller does not publish to the lab. `apps/flameboss/main.go`
- A device moves between servers and the entry host is a load balancer, so only connected messages from the control plane locate a device. `apps/flameboss/relay.go`
- The exporter dials only servers under the broker's domain, because each dial sends the account credentials. A bare-hostname broker has no domain to compare and accepts any server it is told. `apps/flameboss/relay.go`
- Each MQTT connection uses a unique client id. Two clients that share an id kick each other off the broker in a loop. `apps/flameboss/relay.go`
- The exporter subscribes to explicit send subtopics. The broker ACL accepts a send wildcard subscription and delivers nothing on it. `apps/flameboss/relay.go`

## Message handling

- Lid state comes from the opened and closed messages the firmware publishes when the lid moves. The spec deprecates those names in favour of `open_pit`, which is the lid-pause setting. `apps/flameboss/relay.go`
- The first copy of an uplink with an unconfirmed wire format is logged only for an allow-listed message name. The wifi message may carry the network key, and these logs are stored. `apps/flameboss/relay.go`
- Uplinks are counted per message name, so a message the exporter does not model still shows up. The send/data topic carries alarm and lid messages only when they change. `apps/flameboss/state.go`

## Health and alerts

- The health check reports process liveness only. The barbecue is off most of the week, so cook or cloud state would keep the pod unready for days. `apps/flameboss/main.go`
- The exporter pod disables service links, because a service link sets `FLAMEBOSS_PORT` to a tcp URL that the exporter reads as its MQTT port and exits on. `clusters/folly/monitoring/flameboss.yaml`
- Controller alarm alerts hold for 15 minutes, because the controller never publishes the end of an alarm. `clusters/folly/monitoring/flameboss_test.yaml`
