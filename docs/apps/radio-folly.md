---
title: Radio Folly
description: The household radio on radiopi0, its homepi4 controls and the pHAT BEAT level meter.
status: live
---

Radio Folly plays music and Pip's weather breaks through the pHAT BEAT speaker on [radiopi0](../hosts/radiopi0.md). The [homepi4](../hosts/homepi4.md) kiosk and the buttons on the radio control the same player. The household website plays audio in the browser independently.

## Use it

The radio starts silent. Play toggles the music, the arrows change stations and the on/off button toggles Pip's voice. Only the kiosk can reach the local controls at `http://radiopi0.lolwtf.ca:8077/studio`.

`apps/radio-folly/radioctl state` reads the player over SSH through homepi4. `apps/radio-folly/README.md` describes the private HTTP API. Direct station selection and the `/levels` stream need a manual release on radiopi0. The kiosk still polls `/state` for its meter.

The rack speaker plays produced ads between songs. While music plays, notes signal changes in Folly’s highest active alert level: descending for warning, alternating for critical, and rising when clear. Stopping or muting the radio silences the cues.

## How the meter works

Radio Folly sends audio straight to `hw:0,0`. This bypasses the ALSA `pivumeter` plugin. The kiosk shows the mix level, even when nothing drives the physical LEDs.

`apps/radio-folly/meter.py` measures the mix in 50 ms windows before the speaker volume cap. It uses the sound card's playback position (`hw_ptr`) to select the window at the speaker. Both eight-LED bars show the same mono signal. Mute and stop clear the bars.

## Limits

- The [pHAT BEAT Python library](https://github.com/homelab-ng/phat-beat) defines the button pins and LED wiring. Its `show()` also registers button interrupts through sysfs. The service sandbox makes sysfs read-only, so Radio Folly polls the buttons and writes LED frames directly to the library's data and clock pins.
- The separate CloudEvents receiver handles light effects. During playback the meter checks its local `status` action once a second. An effect can overlap the meter until the next check. An active effect or a failed check suspends meter writes.

## Operate

The Raspbian card runs the Python files in `apps/radio-folly/` from `/opt/radio-folly/`. The Python files and the kiosk page need a manual release. `apps/radio-folly/README.md` covers the install and playback checks. Keep the media in `/opt/radio-folly/air/` and the CloudEvents receiver intact.

If the kiosk meter moves but the LED bars stay dark, check the volume and the CloudEvents receiver's `status` response. The meter needs `alive` to be `false`.

For a blank control screen, see [Repair a kiosk](../runbooks/repair-a-kiosk.md).
