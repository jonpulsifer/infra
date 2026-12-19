---
title: Network sensor
description: Zeek and Suricata on a folly node read a copy of the gateway uplink's traffic from a switch mirror port and log to VictoriaLogs.
---

Zeek and Suricata inspect a copy of gateway traffic on a folly [Kubernetes](../kubernetes.md) node. The owner queries the logs in Grafana.

> [!NOTE]
> The sensor is inactive. Its USB network adapter is on shale, outside the cluster.

To resume capture, move the adapter to a folly node, select that node in both Deployments and list `sensor` in `clusters/folly/apps/kustomization.yaml`.

## Parts

| Part | Job | Where it runs |
| --- | --- | --- |
| Mirror port | Copies the uplink's frames, both directions, onto the sensor port, and forwards nothing | The USW 24 PoE switch, `terraform/network/unifi/folly/bootstrap.tf` |
| Zeek | Logs connections and protocols as JSON on stdout, one stream name in `_path` | The `zeek` Deployment in `clusters/folly/apps/sensor/` |
| Suricata | Matches the ET Open rules and writes EVE JSON on stdout; a sidecar refreshes the rules each day | The `suricata` Deployment in `clusters/folly/apps/sensor/` |
| Vector | Ships both pods' stdout to VictoriaLogs | Each node, [Observability](../observability.md) |

## Use it

In Grafana, query VictoriaLogs for job `kubernetes`, namespace `sensor` and container `zeek` or `suricata`. Match flows by community ID.

## Limits

- The uplink carries internet traffic and traffic between networks. The sensor misses traffic that stays on the switch.
- Both directions share one gigabit mirror port. Frames drop when their combined rate exceeds its capacity.
- The pods wait for a USB network adapter. They identify it by bus, not interface name.
- The ASIX AX88179 needs `usb-modem-drivers` and the `worker-g2` class patch in `clusters/folly/talos/talos.tf`.
- Keep the adapter unnumbered and IPv6 off. Mirrored router advertisements can install a route through a port that forwards nothing.

## How it works

Both pods share the host network. The namespace requires privileged Pod Security. `NET_ADMIN` and `NET_RAW` let the sensors enable promiscuous mode and open packet sockets.

Under `clusters/folly/apps/sensor/scripts/`, `zeek-run.sh` uses `-C` to ignore checksums because a sender can offload checksum calculation. `suricata-disable.conf` suppresses signatures that match normal traffic.

`funnel-tripwires.zeek` and `funnel-tripwires.rules` watch [tsidp’s Funnel](../identity.md#when-to-switch-to-the-passthrough). The TLS rules exempt the API server and spore through `FUNNEL_FETCHERS`. The startup scripts check the IPv4 list format so a malformed address cannot silently disable detection.

## Where it lives

- `clusters/folly/apps/sensor/`: the namespace, both Deployments and the scripts
- `terraform/network/unifi/folly/bootstrap.tf`: the `uplink_port` and `sensor_port` locals and the mirror port
- The node with the USB NIC, named in `clusters/folly/apps/sensor/`

## Related

- [Observability](../observability.md)
- [Network](../network.md)
