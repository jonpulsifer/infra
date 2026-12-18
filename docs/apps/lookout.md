---
title: Lookout
description: A Windows tray for process monitoring and optional Deckhand keys. The MSI adds a service that keeps monitoring agents current.
status: live
---

Lookout shows the monitoring agents on a Windows desktop. [tallboy](../hosts/tallboy.md) runs the service. The tray can drive a Keybow through [Deckhand](../runbooks/connect-deckhand.md).

## Use it

Verify the MSI hash against the release notes. Run the tray as your usual user. For the portable build:

```sh
dotnet publish apps/lookout/src/Lookout.Tray -c Release -o apps/lookout/out/portable
```

| File | What it does |
| --- | --- |
| `Lookout.Tray.exe` | Runs without installation. Without the service, Overview checks process names every 30 seconds. A running process does not prove health or version. |
| `Lookout.msi` | Starts the tray at sign-in and installs the service. It manages the agents in [Install Windows monitoring](../runbooks/install-windows-monitoring.md). |

Left-click for Overview or right-click for Actions. Choose Deckhand for USB and deck controls. Escape hides the panel. Exit tray releases USB and leaves the service running.

With the service, the badge shows green for healthy, amber for attention and red for down. Grey means no report. The tray notifies on changes. Actions opens Grafana, Event Viewer and `C:\ProgramData\Lookout\status.json`. A pause holds the schedule for an hour. Sync now runs through a pause.

## How it works

The WPF panel follows the Windows theme and accent. Acrylic falls back to a solid background with high contrast, transparency off or no backdrop support.

The tray talks to the LocalSystem service over the named pipe `lookout`. The service reads [the policy](lookout/decisions.md#policy-and-convergence) from git. It checks the MSI hash before starting its own update.

## Limits

- Both files are unsigned. SmartScreen may ask for confirmation.
- Notifications have no click action. Delivery on tallboy is unconfirmed.
- Memory Integrity blocks the sensor driver. See [Check Memory Integrity](../runbooks/install-windows-monitoring.md#check-memory-integrity).

## Operate

See `clusters/folly/monitoring/windows-exporters.yaml` for stale, drift and health alerts. The health alert covers Vector.

To change an agent version, edit `policy.json` and merge. The service converges on its next pass. To test a policy before merging, put its raw URL in `policyUrl` in `C:\ProgramData\Lookout\settings.json` and restart the `Lookout` service.

For a release, raise `Version` in `apps/lookout/Directory.Build.props` and merge. The workflow publishes the MSI and hash. For a service rollout put that version, the MSI URL and the MSI hash in the `agent` entry of `policy.json` and merge again.

## Reference

- Source: `apps/lookout/`
- Policy: `apps/lookout/policy/policy.json`
- Tests and build: `mise run lookout:test`; the MSI builds and releases in `.github/workflows/lookout.yml`
- Releases: `lookout-v<version>` on the repository's releases page
- Grafana: the Windows Desktops dashboard, `clusters/folly/monitoring/grafana-dashboards/windows.json`
- Decisions: [Lookout decisions](lookout/decisions.md)
