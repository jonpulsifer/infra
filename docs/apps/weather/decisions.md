---
title: Weather API decisions
description: The constraints behind the Weather API's handling of MSC data, Tempest stations, places and upstream calls.
---

These are the constraints behind the Weather API, each with the file it governs.

## MSC data quirks

- Alerts for a point come from a small bounding box around it, not true containment, because an alert drawn a kilometre away is still worth reading. `apps/weather/src/msc.ts`
- Some MSC collections ignore filters: the AQHI forecast ignores `datetime`, and the climate records ignore the city code. The API sorts newest first, or finds the area by bounding box and confirms it with the code. `apps/weather/src/msc.ts`
- The MSC feed carries a stale wind chill or humidex in the wrong weather. The API reports wind chill only at 0 °C and below, and humidex only at 20 °C and above. `apps/weather/src/msc.ts`

## Stations and reports

- The nearest SWOB station must have reported in the last two hours. The SWOB list includes retired stations, and a fresh report is the only proof of life. `apps/weather/src/msc.ts`
- Minute, hourly and NAV CANADA reports name one measurement over different windows, so the API takes the first one present. It leaves out any value MSC flags suspect with a negative `-qa`. `apps/weather/src/msc.ts`
- NAV CANADA reports name the ICAO id, while MSC's own reports name the transport code, which is the ICAO id without its leading C. Partner stations have neither. `apps/weather/src/msc.ts`
- The API reads the station that weather.gc.ca uses for a place's city page, so answers match the page a person checks. It falls back to the nearest reporting station. `apps/weather/src/operations.ts`

## Tempest

- Tempest station distances round to the nearest 5 km, so distances from chosen points never locate a home. `apps/weather/src/operations.ts`
- Each Tempest token reaches the stations of one account and stays inside the Tempest module, so no returned URL or error carries it. `apps/weather/src/tempest.ts`

## Places and upstream calls

- Place resolution is not cached as a whole. Each upstream call caches itself, so a place resolved while Tempest discovery fails does not outlive the outage. `apps/weather/src/places.ts`
- Every upstream request has a timeout, because Bun's fetch has no happy-eyeballs fallback and an unanswered AAAA route hangs forever. `apps/weather/src/upstream.ts`
- Responses are cached so a chatty agent costs a provider one request per TTL. `apps/weather/src/upstream.ts`
