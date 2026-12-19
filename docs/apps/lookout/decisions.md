---
title: Lookout decisions
description: The constraints behind Lookout's release, agent management, metrics and tray, each with the file it governs.
---

These are the constraints behind Lookout, each with the file it governs.

## Release

- The MSI is unsigned, so the update policy pins each release's URL and SHA256, and a released version is never replaced. `.github/workflows/lookout.yml`
- Lookout builds with WiX 6 because it is MIT licensed, while WiX 7 requires a maintenance-fee EULA. `.github/workflows/lookout.yml`
- The agent starts msiexec for its own update without waiting. The install stops the service, replaces the files and starts it again, so the pass that began it never returns. `apps/lookout/src/Lookout.Core/AgentUpdater.cs`

## Policy and convergence

The policy is git. `apps/lookout/policy/policy.json` names each agent's version, download URL, SHA256 and, for OhmGraphite and Vector, the URL of its config file in `apps/lookout/windows/monitoring/`. The service fetches the policy from `main` on every pass and keeps the last copy in `C:\ProgramData\Lookout\`, so a desktop that is offline converges to the policy it last saw.

Each pass observes the three agents, converges the ones that drifted, waits for a restarted agent's port to answer, then observes again. A version is compared without a `v` prefix or build metadata, so windows_exporter's `v0.31.8` and OhmGraphite's `0.38.0+<commit>` match the declared `0.31.8` and `0.38.0`.

| Agent | Drift means | Convergence |
| --- | --- | --- |
| `windows_exporter` | Another version, or other collectors on the service command line | Remove the installed product, then install the MSI with the declared collectors; a flag on the command line beats `config.yaml`, and Windows Installer refuses to reconfigure an installed version |
| OhmGraphite | Another version, a different config, or no firewall rule | Unpack the zip, rewrite the config, register and restart the service, open the port |
| Vector | Another version, a different config, or no scheduled task | Remove the old product, install the MSI, write the config, register and start the SYSTEM task at boot |

## Agent and service

- The named pipe lets authenticated users read and write, because the service runs as SYSTEM and the tray runs as the signed-in user. `apps/lookout/src/Lookout.Agent/PipeServer.cs`

## OhmGraphite

- OhmGraphite runs as a LocalSystem service so LibreHardwareMonitor can load its driver. `apps/lookout/src/Lookout.Core/OhmGraphiteReconciler.cs`
- The unpack restores the default Graphite config, so Lookout rewrites the declared config whenever it differs. `apps/lookout/src/Lookout.Core/OhmGraphiteReconciler.cs`

## Vector

- Vector runs from a SYSTEM scheduled task at startup, because `vector.exe` never calls StartServiceCtrlDispatcher and the service manager kills it with error 1053. `apps/lookout/src/Lookout.Core/VectorReconciler.cs`
- Every Vector MSI shares one ProductCode and has no upgrade table, so Lookout removes the old version before it installs a new one. `apps/lookout/src/Lookout.Core/VectorReconciler.cs`
- Lookout reads the installed Vector version by running `vector --version`, because `vector.exe` has no version resource and its ProductVersion is empty. `apps/lookout/src/Lookout.Core/VectorReconciler.cs`

## windows_exporter

- Windows Installer treats an install of the same version as a reconfiguration that this MSI fails with 1603, so Lookout removes the product first. `apps/lookout/src/Lookout.Core/WindowsExporterReconciler.cs`

## Metrics

The service writes `lookout.prom` into the exporter's `textfile_inputs` directory. Vector ships Application events from source `Lookout` to VictoriaLogs.

- The textfile metrics carry one HELP line and one TYPE line for each metric name, because the Prometheus text parser rejects a second pair. `apps/lookout/src/Lookout.Core/StatusReport.cs`

## Tray and flyout

WPF resolves a specific culture for data bindings during layout. The tray overrides invariant globalization in `apps/lookout/src/Lookout.Tray/Lookout.Tray.csproj`. The package build opens Actions and Overview in the published executable before WiX runs.

WiX builds the MSI from `apps/lookout/packaging/Lookout.wxs`. The installer writes the tray's logon entry to the Run key and adds a Start menu shortcut. The shortcut carries the AppUserModelID `lolwtf.Lookout`. The tray falls back to a balloon tip if toast registration fails.

- The flyout ignores a tray icon click that arrives within a short window of its deactivation. Windows deactivates an open flyout before the icon click arrives, so the click would reopen it. `apps/lookout/src/Lookout.Tray/Flyout.xaml.cs`
- The flyout applies its own backdrop after the first render, because the WPF theme sets a backdrop of its own on first render. `apps/lookout/src/Lookout.Tray/Flyout.xaml.cs`
- The portable and MSI trays share one session mutex. Deckhand takes the standalone app's mutex only on opt-in, so only one tray owns USB. `apps/lookout/src/Lookout.Tray/DeckhandHost.cs`
- USB, profile import and hooks stay in the user's session. Only the tray links `apps/helm/windows/Controller.cs`. The service runs as LocalSystem.
- Notifications use the AppUserModelID that the installer puts on the Start menu shortcut, which an unpackaged app needs. `apps/lookout/src/Lookout.Tray/Toasts.cs`

## Tooling

- The .NET SDK and pwsh run with invariant globalization for Lookout, because NixOS has no ICU package. Linting needs no locale data. `mise.toml`
