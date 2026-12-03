---
title: Alerting decisions
description: The constraints behind the alert rules and the Alertmanager routes, each with the file it governs.
---

These are the constraints behind the alert rules and the Alertmanager routes, each with the file it governs.

## Routing

- The Slack route posts with `chat.postMessage` and not an incoming webhook, so the owner can mention Rowbutt in an alert's thread. `clusters/base/monitoring/alertmanager-slack.yaml`
- The Slack AlertmanagerConfig sets matcher strategy `None`, because the default limits its route to alerts from the monitoring namespace. `clusters/folly/monitoring/kube-prometheus.yaml`
- The operator makes each AlertmanagerConfig a `continue: true` sub-route, so a critical alert reaches both Slack and Switchboard. Matcher strategy `None` stops the default from pinning a route to its own namespace. `clusters/offsite/monitoring/kube-prometheus.yaml`
- The switchboard route repeats every 15 minutes, so a page held over quiet hours rings soon after they end. Switchboard dedupes a placed call until the alert resolves, so a firing alert rings once. `clusters/offsite/monitoring/alertmanager-switchboard.yaml`

## Counters and restarts

- A counter created at its first refusal shows no increase to alert on. fleetd exports the time of the newest check verdict beside each counter. `apps/fleetd/attest/metrics.go`
- Counter alert rules carry a second arm for a series born at 1, which `increase()` reads as 0 after a restart. `clusters/offsite/monitoring/kthx-engine-rules.yaml`
- The mate rules ignore the `pod` and `instance` labels, because the collector's labels change on each roll. `clusters/offsite/monitoring/kthx-engine-rules.yaml`
- Velero failure alerts read the failure counters and not `velero_backup_last_status`, because the schedule controller resets that gauge to 1 every minute. `clusters/base/monitoring/backup-rules.yaml`

## Signal sources

- The etcd latency alert reads the API server's etcd request duration, which both clusters expose, because offsite's etcd listens on loopback only. `clusters/base/monitoring/etcd-rules.yaml`
- Slow etcd crashes single-replica controllers that recover before the crash-loop alert holds, so the latency alert fires first. `clusters/base/monitoring/etcd-rules.yaml`
- A wedged Gateway controller leaves every condition True, so alerts compare each route's and gateway's generation with its `observedGeneration`. `clusters/base/monitoring/gateway-api-generation.yaml`
- The `PBXDown` alert pairs a grouped `up` check with `absent()` so both arms share one label set. Asterisk exports the trunk alert's series, so only `absent()` sees a PBX that is gone. `clusters/offsite/monitoring/pbx-rules.yaml`

## Expected silence

- A Windows desktop that is off is normal, so `TargetDown` leaves the windows-exporter job out. A separate alert fires only when one agent on a desktop that is on stops answering. `clusters/folly/monitoring/windows-exporters.yaml`
- The mate wait and queue alerts count only the interactive lane. An automation turn never takes an interactive thread's sandbox and waits out the quiet timer by design. `clusters/offsite/monitoring/mate-rules.yaml`
