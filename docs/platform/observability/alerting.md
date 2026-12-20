---
title: Alerting
description: How Alertmanager routes alerts to Slack, rings the owner for critical Old School alerts, and who can post an alert.
---

Alertmanager in each cluster's [monitoring stack](../observability.md) routes alerts to Slack `#alerts`. On Old School it also routes a firing `critical` alert to [Switchboard](../../apps/switchboard.md), which rings the owner.

## Routes

The `slack` AlertmanagerConfig sends all alerts except `Watchdog` and `InfoInhibitor` to `#alerts` with Crew’s bot token from 1Password. Each alert names its cluster. Repeats and resolutions update the original message. Mention Crew in the thread to request an action. Crew ignores unowned threads without a mention.

The `inhibit_rules` in `kube-prometheus.yaml` allow an info alert only while a warning or critical alert fires in its namespace.

On Old School, `switchboard` repeats firing critical alerts every 15 minutes to retry calls that quiet hours or the cap prevent. Switchboard remembers calls until resolution or restart. A pod roll can ring the owner again.

Both clusters send to Slack independently. Crew’s read-only webhook responder is disabled.

## Who can post an alert

Alertmanager has no authentication. Old School admits Prometheus, Grafana, the API server and host-network pods on its node. `mise run alerts oldschool` includes the `offsite` cluster and any rows that match the worker name. `mise run alerts` uses the API server’s service proxy. Crew’s sandbox has no direct egress to Alertmanager, but its node and cluster privileges allow it to post alerts ([How Crew works](../../apps/mate/how-it-works.md#network)).

## Rules

- Set `alertmanagerConfigMatcherStrategy.type` to `None` in both clusters. The default limits each route to alerts from its own namespace.
- Add `switchboard` to Old School’s `alertmanagerConfigSelector` in a separate merge after a pod is Ready. Remove it before parking the Deployment. Otherwise `AlertmanagerClusterFailedToSendAlerts` can ring the owner when the pod returns.
- In each `alertmanagerConfigSelector`, select `slack` only once Secret `alertmanager-slack` exists. A missing token makes the operator reject the receiver. The Slack app must remain a member of `#alerts`.

## Where it lives

- `clusters/base/monitoring/alertmanager-slack.yaml`: the Slack route
- `clusters/<site>/monitoring/kube-prometheus.yaml`: the selector and the inhibit rules
- `clusters/offsite/monitoring/alertmanager-switchboard.yaml`: the switchboard receiver
- `clusters/offsite/monitoring/alertmanager-network-policy.yaml`: who reaches Alertmanager on Old School

## Reference

For counter alerts, see `clusters/offsite/monitoring/kthx-engine-rules.yaml`. Check for a new series that starts at one. `increase()` alone misses that first event.
