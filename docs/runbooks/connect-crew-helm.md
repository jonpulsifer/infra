---
title: Connect Crew Helm
description: Assign console shortcuts and Crew sessions to the sixteen lights and switches on a Pimoroni Keybow 2040.
---

[Helm](https://helm.lolwtf.dev) is a private kthx app for the Pimoroni Keybow 2040. Sign in with the owner’s GitHub account. The editor works without a device or a [Crew](../apps/mate.md) session.

## Try the virtual keys

1. Open Helm and select Edit. Select a key, then choose an action. Launch key opens a console tab that the keypad can reuse.
2. Choose a base colour and turn Pulse on or off. Drag one key onto another to swap them. The browser saves both decks locally.
3. Select Play to launch keys directly. Switch deck changes decks from the keypad.

## Pin a Crew session

1. Sign in as a Crew admin at [the console](https://kthx.lolwtf.ca). Open Helm from its own address, not a console preview.
2. Choose Link Crew in Helm, then Share status in the Crew window. Keep the window open. Closing it stops sharing.
3. In Edit, choose a key and select a session under Action. The Crew window shares session IDs, titles, turn states and call indicators with the Helm tab. Only the browser sees this feed. The board receives light settings.

A session key pulses blue for a running turn, amber for a turn in the queue or pink for a call. A closed session shows grey. Idle sessions use the base light. An unavailable session goes dark.

## Prepare the Keybow

1. Back up the contents of the CIRCUITPY drive before you replace any files. If you use other firmware, keep its installer and configuration for recovery.
2. If the board needs CircuitPython, get the stable [Keybow 2040 build](https://circuitpython.org/board/pimoroni_keybow2040/). Hold BOOTSEL as you plug in USB. Copy the UF2 file to RPI-RP2. Wait for CIRCUITPY.
3. Copy `lib/pmk` from [Pimoroni PMK](https://github.com/pimoroni/pmk-circuitpython) to `CIRCUITPY/lib/pmk`. From the [Adafruit library bundle](https://circuitpython.org/libraries) for your CircuitPython major version, copy `adafruit_is31fl3731` and `adafruit_bus_device` into `CIRCUITPY/lib/`.
4. Open Setup in Helm. Download `boot.py` and `code.py` from the panel and copy both to the root of CIRCUITPY. The sources are in `apps/helm/keybow/`. Eject the drive and reconnect USB. The board exposes a data port in place of the serial console.
5. In desktop Chrome or Edge over HTTPS, choose Connect Keybow and select the board's serial port. With USB at the top, press the top left and bottom right keys. The editor selects 01 and 16. Select Play and try a shortcut.

## Disconnect or recover

Keep Helm visible or enable background keys for this tab. By default a hidden tab ignores presses and stops sending light updates. The board clears its lights after two seconds without an update. Reconnect through Helm after a page reload.

If Helm reports no signal, check the port and library folders. To recover the serial console, remove Helm's `boot.py` and reconnect USB. Restore your backup to return to your own layout.
