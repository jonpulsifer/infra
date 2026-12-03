---
title: Tidbyt apps decisions
description: The constraints behind the rackstat aggregator and its Pixlet app, each with the file it governs.
---

These are the constraints behind the Tidbyt apps, each with the file it governs.

## Data collection

- Rackstat reads Flux resources through a raw REST client on the in-cluster service account mount, because client-go is a heavy dependency for two GET requests. `apps/rackstat/kube.go`
- Rackstat probes the data path with TCP dials to the WAN, the offsite cluster and a local load balancer address. Session-state metrics miss a gateway that reports BGP as healthy but programs no routes. `apps/rackstat/main.go`
- Rackstat requires only the node list and the PBX endpoint query to succeed. A failed enrichment query leaves its fields empty, and an absent PBX renders as every line off, not an error. `apps/rackstat/pbx.go`

## Snapshot shape

- Rackstat serializes probes as an empty array and never as null, because the Pixlet app iterates the field directly. `apps/rackstat/main_test.go`
