---
title: Connect Deckhand
description: Set up a Pimoroni Keybow 2040 as a Windows macro pad with RGB status and optional Crew session keys.
---

[Deckhand](https://deckhand.lolwtf.dev) is a private configurator for the Pimoroni Keybow 2040. Sign in with the owner’s GitHub account. The Windows tray app owns USB and runs macros without a browser or WSL. Only one program can open the port at a time.

## Prepare the Keybow

1. Back up the CIRCUITPY drive and keep the installer and configuration for your current firmware.
2. If the board needs CircuitPython, get the stable [Keybow 2040 build](https://circuitpython.org/board/pimoroni_keybow2040/). Hold BOOTSEL as you plug in USB. Copy the UF2 file to RPI-RP2. Wait for CIRCUITPY.
3. Copy `lib/pmk` from [Pimoroni PMK](https://github.com/pimoroni/pmk-circuitpython) to `CIRCUITPY/lib/pmk`. From the [Adafruit library bundle](https://circuitpython.org/libraries) for your CircuitPython major version, copy `adafruit_is31fl3731` and `adafruit_bus_device` into `CIRCUITPY/lib/`.
4. Choose **Setup** in Deckhand. Save `boot.py` and `code.py` to the root of CIRCUITPY. Eject the drive and reconnect USB. The board exposes a serial data port and disables keyboard emulation. The source is in `apps/helm/keybow/`.

## Choose one Windows tray

For one icon, run [Lookout](../apps/lookout.md) and choose **Deckhand → Enable Deckhand**. If Deckhand runs separately, clear **Start at sign-in** there and exit it first. Lookout shares the profile and port. The Lookout key toggles Overview. Choose **Disable Deckhand** to release the board and stop automatic reconnection. Continue at step 2 in the Deckhand tab.

1. For the standalone tray on [tallboy](../hosts/tallboy.md), open **Windows** in Deckhand. Download `Deckhand.exe` and its SHA256 file. Compare `Get-FileHash .\Deckhand.exe` with the checksum. The executable is unsigned. Keep it in a permanent folder and run it as your usual Windows user.
2. Open the Deckhand tab or right-click the standalone icon. Choose **Keybow port** and the COM port that appears when you connect the board. The standalone tray offers **Start at sign-in**. The app waits for a Deckhand greeting and reconnects to the same port after unplugging.
3. In the editor, select a key and choose its tap, double tap and hold actions, colour and pulse. Drag keys to swap them. The browser saves changes locally.
4. Under **Windows**, enter game process names and choose **Save Windows profile**. In the tray, choose **Import profile** and select `deckhand.json`. Repeat after edits. The app keeps its copy in `%LOCALAPPDATA%\Deckhand`. Profiles can contain session IDs. Keep them private.
5. Close the browser. With USB at the top, try volume down and up on Desktop keys 05 and 06. A double tap allows 280 ms between taps. Hold for 600 ms and release.

**Follow game** switches to Gaming while a game in the list has focus and Desktop otherwise. **Switch deck** cycles through Desktop, Gaming and Operations and pins the selection. Choose **Follow game** to resume. Lookout shows green, amber or red from [Lookout](../apps/lookout.md) and grey for stale or missing data. Tailscale shows adapter health. Rex opens the terminal without sending commands.

## Assign an HTTPS action

1. Choose **Open local folder** in the tray. Create `hooks.json` with only the slots you trust, for example `{"api1":"https://example.org/button"}`. Replace the example with your endpoint. Keep secrets out of URLs. For bearer authentication set the matching Windows user environment variable, such as `DECKHAND_API1_TOKEN`. Use a token for just that action.
2. Assign **API 1** through **API 4** in the editor. Import the profile and confirm the slots. A physical press sends one HTTPS POST with `{}`. The app ignores repeat requests while the slot is busy and refuses redirects. A tap binding shows amber during the request, then green for success or red for failure.

## Preview and link Crew

Choose **Pause USB** in the tray before **Connect Keybow** in desktop Chrome or Edge. Edit selects keys and Play previews taps. Windows actions require the tray. The board clears its lights after two seconds without updates.

Sign in as a Crew admin at [the console](https://kthx.lolwtf.ca). Choose **Link Crew** then **Share status**. Leave the window open. Assign a session under Tap. The browser receives IDs, titles, activity and call flags. Running pulses blue, queued amber and calls pink. The tray opens session links without reading Crew data.

## Recover

Disconnect browser USB before you resume the tray. For the serial console remove `boot.py` and reconnect. Restore your backup to return to your own layout. To remove the standalone tray, clear **Start at sign-in**, choose **Exit** and remove the executable. Keep the folder and token variables if Lookout uses them.
