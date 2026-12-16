---
title: Connect Crew Helm
description: Assign console shortcuts and Crew sessions to the sixteen lights and switches on a Pimoroni Keybow 2040.
---

Crew Helm links a Keybow 2040 to the desktop [Crew](../apps/mate.md) sidebar over Web Serial. Sign in as an admin of both kthx and Crew.

## Try the virtual keys

1. Open Helm in the sidebar. Select a key, then choose an action or pin a session. Launch key opens its destination.
2. Choose a base colour and turn Pulse on or off. Drag one key onto another to swap them. The browser saves both decks locally for your account.
3. Select the other deck to edit it. Switch deck changes decks from the keypad when the editor is closed.

A session key pulses blue for a running turn, amber for a turn in the queue or pink for a call. A closed session shows grey. Idle sessions use the base light. An unavailable session goes dark.

## Prepare the Keybow

1. Back up the contents of the CIRCUITPY drive before you replace any files. If you use other firmware, keep its installer and configuration for recovery.
2. If the board needs CircuitPython, get the stable [Keybow 2040 build](https://circuitpython.org/board/pimoroni_keybow2040/). Hold BOOTSEL as you plug in USB. Copy the UF2 file to RPI-RP2. Wait for CIRCUITPY.
3. Copy `lib/pmk` from [Pimoroni PMK](https://github.com/pimoroni/pmk-circuitpython) to `CIRCUITPY/lib/pmk`. From the [Adafruit library bundle](https://circuitpython.org/libraries) for your CircuitPython major version, copy `adafruit_is31fl3731` and `adafruit_bus_device` into `CIRCUITPY/lib/`.
4. Expand Keybow 2040 setup in Helm. Download `boot.py` and `code.py` from the panel and copy both to the root of CIRCUITPY. The sources are in `apps/kthx-engine/keybow/`. Eject the drive and reconnect USB. The board exposes a data port in place of the serial console.
5. In desktop Chrome or Edge over HTTPS, choose Connect Keybow and select the board's serial port. With USB at the top, press the top left and bottom right keys. The editor selects 01 and 16. Close Helm and try a session key.

## Disconnect or recover

Keep the console tab visible. A hidden tab ignores presses and stops sending light updates. The board clears its lights after two seconds without an update. Reconnect through Helm after a page reload.

If Helm reports no signal, check the port and library folders. To recover the serial console, remove Helm's `boot.py` and reconnect USB. Restore your backup to return to your own layout.
