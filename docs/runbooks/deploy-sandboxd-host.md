---
title: Deploy a standalone sandboxd host
description: Run sandboxd on a Tailscale-reachable host so Crew can execute tools outside Kubernetes.
---

Standalone `sandboxd` (`v1.0.15`) gives [Crew](../apps/mate.md) the same REST (`:8080`) and gRPC (`:9090`) execution surface on non-Kubernetes hosts over Tailscale that it uses inside `agent-sandbox` pods on Old School.

## Before you start

- Enroll the host on the tailnet and tag it `tag:sandboxd-host`.
- Allow `tag:crew` to reach `tag:sandboxd-host` on TCP ports `8080` and `9090` in Tailscale ACL policy.
- Place a dedicated bearer token in `/etc/sandboxd/token` with mode `0600`.

## Install and run

Bind `sandboxd` to the host's Tailscale IP so it never listens on public or LAN interfaces:

```ini
[Unit]
Description=sandboxd remote execution daemon
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/sandboxd \
  --listen-host=<tailscale-ip> \
  --rest-port=8080 \
  --grpc-port=9090 \
  --root-dir=/ \
  --auth-token-file=/etc/sandboxd/token
Restart=on-failure
RestartSec=3s

[Install]
WantedBy=multi-user.target
```

Enable and verify the service:

```bash
systemctl enable --now sandboxd
curl -sf -H "Authorization: Bearer $(cat /etc/sandboxd/token)" http://<tailscale-ip>:8080/v1/health
```

## Register the host in Crew

Set `MATE_SANDBOXD_HOSTS` in `clusters/offsite/apps/crew/helm-release.yaml` (or supply the token through External Secrets) as a JSON array:

```json
[
  {
    "name": "forge",
    "host": "100.x.y.z",
    "restPort": 8080,
    "grpcPort": 9090,
    "tokenFile": "/run/secrets/sandboxd-forge-token",
    "description": "Forge build host"
  }
]
```

Owner profiles with SSH access receive `remote_hands_list`, `remote_hands_exec`, and `remote_hands_file` tools for registered hosts.

## Related

- [Crew](../apps/mate.md)
- [How Crew works](../apps/mate/how-it-works.md)
