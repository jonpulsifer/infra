---
title: Observability decisions
description: The constraints behind the monitoring stack, each with the file it governs.
---

These are the constraints behind the monitoring stack, each with the file it governs.

## Prometheus Operator and CRDs

- The Prometheus Operator CRDs install from their own Kustomization and HelmRepository outside `monitoring`. Its dry-run fails on its own ServiceMonitor until the CRDs exist, and a shared repository deadlocks a fresh cluster. `clusters/base/monitoring-crds/helm-repository-prometheus-crds.yaml`
- The prometheus-operator-crds chart and kube-prometheus-stack carry the same operator version, so a bump changes both together. `clusters/base/monitoring-crds/prometheus-operator-crds.yaml`
- Renovate bumps the CRDs chart and kube-prometheus-stack together. Offsite takes its CRDs from the crds release and its operator from the stack, and a split bump pairs an operator with a schema it was not built for. `.github/renovate.json5`

## Prometheus scraping

- CNPG renders its own PodMonitor and has no way to add the `release: prom-stack` label, so offsite's Prometheus selects every PodMonitor. `clusters/offsite/monitoring/kube-prometheus.yaml`
- CNPG PodMonitors in the kthx chart carry no release label, so they rely on offsite's Prometheus selecting every PodMonitor. `packages/charts/kthx/templates/database.yaml`
- CNPG databases on folly use their own PodMonitor with the `prom-stack` release label, which folly's Prometheus selects. CNPG's built-in PodMonitor lacks the label, and `CNPGBackupStale` reads this scrape. `clusters/folly/apps/tally/database.yaml`
- Prometheus on folly sets `retentionSize` to 16GB, because its disk also holds media and every local-path volume, and the cap stops it filling that disk. `clusters/folly/monitoring/kube-prometheus.yaml`
- Folly does not scrape Cilium's Envoy metrics and drops agent internal series that no dashboard uses, because the TSDB runs near its retention ceiling and Hubble metrics cover the same view. `clusters/folly/networking/cilium/helm-release.yaml`
- The Cilium agent ServiceMonitor drops the hive, k8s client, workqueue and API process-time metric families, which are about 45% of each agent's series and appear on no dashboard. Both clusters apply the same trim. `clusters/offsite/networking/cilium/helm-release.yaml`

## Grafana

- Grafana ignores a provisioned data source whose version is not above the stored one, so each change to a data source raises its version. `clusters/folly/monitoring/kube-prometheus.yaml`
- Offsite raises a data source version on each change for the same reason. `clusters/offsite/monitoring/kube-prometheus.yaml`
- The VictoriaLogs data source sends `AccountID` 1 as a string header, because log shippers write to that tenant and a query with no header reads the empty tenant. `clusters/folly/monitoring/kube-prometheus.yaml`
- Offsite's VictoriaLogs data source sends `AccountID` 1 because Vector writes tenant 1, and header values are strings because the plugin rejects integers. `clusters/offsite/monitoring/kube-prometheus.yaml`
- Grafana's `init-chown-data` container keeps the `DAC_READ_SEARCH` capability, because without it the chown fails with permission denied on restart. `clusters/folly/monitoring/kube-prometheus.yaml`

## Vector and logs

- The Vector agent runs on the host network and binds 127.0.0.1 only, because Talos sends service and kernel logs to loopback and a host process cannot reach a pod address. `clusters/base/monitoring/vector.yaml`
- Vector redacts secrets that the pbx and elevenlabs namespaces log in clear, such as SRTP keys, SIP digest responses, bearer tokens, API keys and webhook URLs. Its program avoids `$` because Flux substitution runs over the file. `clusters/base/monitoring/vector.yaml`
- The Vector loki sink appends `/loki/api/v1/push` itself, so the VictoriaLogs endpoint is configured without it, and a full path gets a 400. `clusters/base/monitoring/vector.yaml`

## Falco

- Falco's web UI is disabled, because its bundled Redis keeps every event with no TTL or memory bound and the loki output already stores the events. `clusters/folly/apps/falco/helm-release.yaml`

## Telemetry in the kthx engine

- The OpenTelemetry metrics API has no proxy provider, so the kthx engine re-mints an instrument created before a MeterProvider is registered. `apps/kthx-engine/test/telemetry/instruments.test.ts`
