---
title: Lookout decisions
description: The constraints behind Lookout's release, agent management, metrics and tray, each with the file it governs.
---

These are the constraints behind Lookout, each with the file it governs.

## Release

- The MSI is unsigned, so the update policy pins each release's URL and SHA256, and a released version is never replaced. `.github/workflows/lookout.yml`
- Lookout builds with WiX 6 because it is MIT licensed, while WiX 7 requires a maintenance-fee EULA. `.github/workflows/lookout.yml`
- The agent starts msiexec for its own update without waiting. The install stops the service, replaces the files and starts it again, so the pass that began it never returns. `apps/lookout/src/Lookout.Core/AgentUpdater.cs`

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

- The textfile metrics carry one HELP line and one TYPE line for each metric name, because the Prometheus text parser rejects a second pair. `apps/lookout/src/Lookout.Core/StatusReport.cs`

## Tray and flyout

- The flyout ignores a tray icon click that arrives within a short window of its deactivation. Windows deactivates an open flyout before the icon click arrives, so the click would reopen it. `apps/lookout/src/Lookout.Tray/Flyout.xaml.cs`
- The flyout applies its own backdrop after the first render, because the WPF theme sets a backdrop of its own on first render. `apps/lookout/src/Lookout.Tray/Flyout.xaml.cs`
- The tray opens its menu from an invisible window that takes focus. A WPF menu closes on an outside click only while a window of the app is active, and the tray has none. `apps/lookout/src/Lookout.Tray/TrayIcon.cs`
- Notifications use the AppUserModelID that the installer puts on the Start menu shortcut, which an unpackaged app needs. `apps/lookout/src/Lookout.Tray/Toasts.cs`

## Tooling

- The .NET SDK and pwsh run with invariant globalization for Lookout, because NixOS has no ICU package. Linting needs no locale data. `mise.toml`
