---
title: Observability
description: The metrics, logs, traces, dashboards and alerts on each Kubernetes cluster, the hosts and Windows desktops they watch, and the daily k6 check.
---

Each [Kubernetes](kubernetes.md) cluster runs a monitoring stack in `monitoring`. It collects metrics, logs and traces from the cluster, lab hosts and Windows desktops.

## Parts

| Part | Job | Where it runs |
| --- | --- | --- |
| Prometheus, Alertmanager, Grafana | Metrics for 30 days or 16 GB, alerts, dashboards | The `prom-stack` HelmRelease |
| Vector, VictoriaLogs | Collect pod, node and UniFi logs and store them for one month | Each node, each cluster |
| OpenTelemetry Collector, Tempo | Receive traces over OTLP, the OpenTelemetry protocol, and store them | Each cluster |
| node exporter | Host metrics | Each node, and NixOS hosts with `homelab.fleet.metrics` |
| Zeek, Suricata | Log and inspect the traffic that crosses folly's uplink, from a switch mirror port | none, while the capture NIC has no node; [Network sensor](observability/network-sensor.md) |

## Use it

Clients that route to a cluster's load-balancer range reach its addresses.

| Surface | Address | Sign-in |
| --- | --- | --- |
| folly Grafana | `https://grafana.lolwtf.ca` | Grafana |
| folly Prometheus and Alertmanager | `https://prom.lolwtf.ca`, `https://am.lolwtf.ca` | None |
| folly log write endpoint | `https://logs.lolwtf.ca/insert` | None |
| Old School Grafana | `https://grafana-offsite.lolwtf.ca` | Grafana |

## Alerts and logs

Neither cluster sends general notifications. On Old School, Switchboard calls the owner for firing `critical` alerts. [Alerting](observability/alerting.md) has the routes, the selector rules and who can post an alert.

Filter logs by `cluster` and `job`. Vector receives Talos logs on each node’s loopback. It redacts credentials from `pbx` and `elevenlabs` pod logs.

In Grafana Explore, select VictoriaLogs and search `job:="unifi"`. To find firewall entries for a client, add `(src:="192.0.2.1" OR dst:="192.0.2.1")` with its address.

Each site's `unifi-syslog` receiver accepts UDP 514 at `UNIFI_SYSLOG_VIP` from `ROUTER_IP` only. Syslog packets can be lost and carry plaintext. Treat client activity and debug logs as private.

Query VictoriaLogs in Grafana or send `AccountID: 1` directly. Without that header, queries read an empty tenant. In Grafana, keep the header value a string and increase the data source `version` on each change.

## Targets outside Kubernetes

folly scrapes lab hosts and Windows desktops through EndpointSlices. `PrometheusTargetMissing` reports silent lab hosts. `TargetDown` excludes desktops. `WindowsAgentDown` reports one silent agent while another answers. `WindowsDesktopUnseen` reports seven days of silence.

## k6

At 09:17 local time each day, `k6-scenarios` recreates the `scenarios` TestRun on folly. Its Job checks the kthx console, a built app and the 404 page for an unclaimed name. It sends metrics to Prometheus. A failed threshold fires `KubeJobFailed` even when the TestRun shows `finished`.

## Rules

- Label each ServiceMonitor and PrometheusRule, and each PodMonitor on Folly, `release: prom-stack`, or Prometheus ignores it. Old School selects every PodMonitor. On Folly, `CNPGBackupStale` depends on a labelled database PodMonitor.
- Route only `/insert` of VictoriaLogs out of the cluster. It has no authentication, so another path exposes every log.
- Keep Prometheus, VictoriaLogs and Tempo off folly’s control plane. Their writes compete with etcd for disk access.
- Run `mise run k8s:check-rules` after a rule change, or a broken rule fails CI.

## Where it lives

- `clusters/base/monitoring/`: the shared parts, rules and dashboards
- `clusters/<site>/monitoring/`: `kube-prometheus.yaml` and the rules of one cluster. folly's also holds its scrape targets and `grafana-dashboards/`.
- `clusters/base/monitoring-crds/`: install the Prometheus Operator CRDs before `monitoring` or its ServiceMonitor dry-run fails. Upgrade the CRDs and `kube-prometheus-stack` together.
- `clusters/folly/apps/k6/`: the k6 operator, CronJob and test script
- `clusters/folly/config/anchor-topology.json`: the host and desktop addresses

## Related

- [Install Windows monitoring](../runbooks/install-windows-monitoring.md)
- [Apply a Kubernetes change](../runbooks/apply-a-kubernetes-change.md)
