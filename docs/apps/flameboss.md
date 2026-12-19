---
title: Flame Boss exporter
description: A Go exporter on folly that reads barbecue cooks from Flame Boss's cloud into Prometheus, for a Grafana dashboard and cook alerts in Slack.
status: live
---

The Flame Boss barbecue controller regulates the pit temperature and monitors three meat probes. The exporter on the folly [Kubernetes](../platform/kubernetes.md) cluster reads the cook from Flame Boss's cloud for Prometheus and the Tidbyt displays.

## Use it

| Surface | Address | Who can reach it |
| --- | --- | --- |
| Dashboard | Flame Boss, at `https://grafana.lolwtf.ca/d/flameboss-cook` | Clients that route to folly's load-balancer range, with a Grafana sign-in |
| Alerts | Slack `#alerts`, through Alertmanager on folly | The owner's Slack channel |
| Metrics | `/metrics` on port `8080` of the `flameboss` Service in `monitoring` | Prometheus, or `kubectl port-forward` |
| Cook snapshot | `/api/cook` on the same port, as JSON | Pods in folly, such as Tronbyt |
| Tidbyt app | `flameboss`, described in [Tidbyt apps](tidbyt.md) | The displays that Tronbyt shows it on |
| Cook log | `https://myflameboss.com/en/cooks/<cook_id>` | Anyone with the cook ID, with no sign-in |

## Limits

- The exporter cannot change the set temperature or silence an alarm. Never cache `/api/cook` between the exporter and the display.
- Restarts erase the graph, elapsed time, reached-set flag and lid and alarm events. Probe names and settings return with the next controller update.
- After five minutes without readings, `flameboss_cook_active` drops to zero. After 30 minutes the cook disappears from metrics and the snapshot.
- Slack receives cook start and wrap point notices. Vent advice reaches Slack only alongside a warning or critical alert in `monitoring`.

## How it works

The cloud directs the exporter to the controller's current server. Keep connections within the broker's domain because each login sends account credentials. Subscribe to explicit topics. The broker accepts a wildcard but sends nothing.

Flux supplies `flameboss-credentials` from `clusters/folly/config/cluster-secrets.sops.yaml`. Reloader restarts the exporter on rotation.

## Operate

Keep service links off. Kubernetes otherwise sets `FLAMEBOSS_PORT` to a URL where the exporter expects a port number.

`FlameBossCloudUnreachable` fires after 15 minutes without a connection. [Operate the Flame Boss exporter](../runbooks/operate-the-flame-boss-exporter.md) covers the alerts and their Fahrenheit thresholds.

## Reference

- Source, protocol, metrics and the Tidbyt app: `apps/flameboss/`
- Manifests: `clusters/folly/monitoring/flameboss.yaml`
- Alerts: `clusters/folly/monitoring/flameboss-rules.yaml`, tested by `clusters/folly/monitoring/flameboss_test.yaml`
- Dashboard: `clusters/folly/monitoring/grafana-dashboards/flameboss.json`
- Image: `ghcr.io/jonpulsifer/flameboss`
