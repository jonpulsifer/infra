---
title: How changes ship decisions
description: The constraints behind how changes reach the running system, each with the file it governs.
---

These are the constraints behind how changes ship, each with the file it governs.

## Cluster bootstrap

- CoreDNS is part of the flux-bootstrap root because Flux needs cluster DNS to reconcile. `terraform/modules/flux-bootstrap/main.tf`
