---
title: netbench decisions
description: The constraints behind netbench and its iperf3 servers that a maintainer must keep.
---

These are the constraints behind netbench, each with the file it governs.

## Test path

- The iperf3 DaemonSet runs on the host network so tests cross the real wire, the VLAN router and the site tunnel, not the Cilium overlay. `clusters/base/apps/iperf3/iperf3-daemonset.yaml`
- The iperf3 namespace enforces the privileged Pod Security level because the DaemonSet uses the host network. `clusters/base/apps/iperf3/namespace.yaml`
