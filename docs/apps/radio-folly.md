---
title: Radio Folly
description: The household radio on radiopi0, its homepi4 controls and the pHAT BEAT level meter.
status: live
---

Radio Folly plays the household catalogue on [radiopi0](../hosts/radiopi0.md). The [homepi4](../hosts/homepi4.md) touchscreen and the radio buttons control one speaker. The household website plays independently in the browser.

## Use it

Only homepi4 can reach `http://radiopi0.lolwtf.ca:8077/studio`. The screen shows three stations and two volumes. Selecting a station in standby leaves the speaker silent. Tap Tune in to play it. A volume starts immediately and ends in standby. Retune to leave it early.

The arrows change stations. Play toggles music and the on/off button toggles Pip. Live radio mixes weather breaks and alert cues with music. During a volume the screen shows alerts without interrupting the recording.

`apps/radio-folly/radioctl` calls the private API over SSH through homepi4. Use `state` to check the catalogue, controls and current cut.

## Offline playback

`radio-content.timer` runs the authenticated pull separately from playback. The receiver checks the V2 manifest, file sizes, SHA-256 digests and decoders before switching catalogues. If a pull fails, the player uses the last complete V2 cache. Without one, music stays off. Pip uses seven local recordings.

## How the meter works

`apps/radio-folly/meter.py` measures the mono mix in 50 ms windows. The sound card's playback position selects the window at the speaker. A reset drops stale windows. Both eight-LED bars show the same signal. The kiosk draws 80 segments from `/levels` and uses `/state` if the stream stalls.

If the screen meter moves but the LEDs stay dark, check the volume and the CloudEvents receiver. An active effect or a failed status check suspends LED writes.

## Operate

`mise run radio:deploy -- --receiver` previews the receiver and timer from `main`. `mise run radio:deploy` previews the player and the complete kiosk page after a verified sync. Each install needs its own preview hash. See `apps/radio-folly/README.md` for checks and rollback. Keep `/opt/radio-folly/air/` media and the CloudEvents receiver intact.

Check the screen on homepi4 after release. For a blank screen, see [Repair a kiosk](../runbooks/repair-a-kiosk.md).
