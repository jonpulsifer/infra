---
title: Weather Hub decisions
description: The constraints behind the Weather Hub's build, display, polling and parsing, each with the file it governs.
---

These are the constraints behind the Weather Hub, each with the file it governs.

## Build and reload

- The build ID hashes the pruned inputs, not the clock, so a rebuild of unchanged sources reloads no kiosk. `apps/hub/Dockerfile`
- The build runs through Bun's filter because turbo's strict env mode drops the build ID. `apps/hub/Dockerfile`
- Vite evaluates its config once for both bundles, so the client and the server share one build ID. `apps/hub/vite.config.ts`
- The reload limit of once every 5 minutes stops a rolling deploy from causing a reload loop. `apps/hub/app/hooks/use-weather.ts`

## Display

- A caret marks the leading station for a metric, not a colour. Palette hues identify stations, and a reading change must not recolour a panel. `apps/hub/app/components/metric-cell.tsx`
- A station's accent follows the station, never its rank. `apps/hub/app/lib/station-accent.ts`
- The three accents are checked for colour-blind separation on the dark ground, and a fourth station gets a neutral accent. `apps/hub/app/lib/station-accent.ts`
- The sparkline stretches its SVG with `preserveAspectRatio` set to none and draws markers as HTML over it, since the stretch squashes SVG circles. `apps/hub/app/components/sparkline.tsx`
- The sparkline SVG is absolutely positioned because a percentage height against an indefinite parent resolves to auto. `apps/hub/app/components/sparkline.tsx`
- Times use the h23 hour cycle. The `hour12: false` option can select h24, which writes midnight as 24:00. `apps/hub/app/lib/format-time.ts`
- The apple-touch icon is not pre-rounded because iOS masks the home-screen icon itself, and a rounded icon is rounded twice. `apps/hub/scripts/icons.ts`

## Polling and history

- Observations poll twice as often as stations report, so the display is at most about 30 seconds behind. `apps/hub/app/lib/weatherflow/config.ts`
- History is a full 24 hour refetch, so it runs less often and keeps 96 points to hold the snapshot to a few KB. `apps/hub/app/lib/weatherflow/config.ts`
- The 24-hour rain is the sum of per-interval rain accumulation, which differs from the local-day total in the latest observation. `apps/hub/app/lib/weatherflow/history.ts`
- History omits feels-like because the API derives it for the latest observation only. `apps/hub/app/lib/weatherflow/history.ts`

## BurnSafe

- The BurnSafe page changes twice a day, so the hub polls it every 10 minutes. That is at most 10 minutes late and about 144 requests a day to the province. `apps/hub/app/services/burnsafe.server.ts`
