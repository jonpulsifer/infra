---
title: Alerting
description: How to check alerts, which alerts ring the owner and who can post an alert.
---

Neither cluster’s [monitoring stack](../observability.md) sends general notifications. Old School routes firing `critical` alerts to [Switchboard](../../apps/switchboard.md), which rings the owner.

## Routes

Run `mise run alerts` to check active alerts across both clusters.

The `inhibit_rules` in `kube-prometheus.yaml` allow an info alert only while a warning or critical alert fires in its namespace.

On Old School, `switchboard` repeats firing critical alerts every 15 minutes to retry calls that quiet hours or the cap prevent. Switchboard remembers calls until resolution or restart. A pod roll can ring the owner again.

## Who can post an alert

Alertmanager has no authentication. Old School admits Prometheus, Grafana, the API server and host-network pods on its node. `mise run alerts oldschool` includes the `offsite` cluster and any rows that match the worker name. `mise run alerts` uses the API server’s service proxy. Crew’s sandbox has no direct egress to Alertmanager, but its node and cluster privileges allow it to post alerts ([How Crew works](../../apps/mate/how-it-works.md#network)).

## Rules

- Set `alertmanagerConfigMatcherStrategy.type` to `None` in both clusters. The default limits each route to alerts from its own namespace.
- Add `switchboard` to Old School’s `alertmanagerConfigSelector` in a separate merge after a pod is Ready. Remove it before parking the Deployment. Otherwise `AlertmanagerClusterFailedToSendAlerts` can ring the owner when the pod returns.

## Where it lives

- `clusters/<site>/monitoring/kube-prometheus.yaml`: the selector and the inhibit rules
- `clusters/offsite/monitoring/alertmanager-switchboard.yaml`: the switchboard receiver
- `clusters/offsite/monitoring/alertmanager-network-policy.yaml`: who reaches Alertmanager on Old School

## Reference

For counter alerts, see `clusters/offsite/monitoring/kthx-engine-rules.yaml`. Check for a new series that starts at one. `increase()` alone misses that first event.
