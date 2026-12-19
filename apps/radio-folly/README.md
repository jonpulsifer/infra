# Radio Folly

`radio.py` serves the radio controls to homepi4 and plays the audio on radiopi0.
The household site plays in a browser instead. The two players are independent.
The radio does not need a kthx session, an ElevenLabs key or a working `phatbeatd`.

## Private control API

Run `./radioctl` here with SSH access to `rowbutt@homepi4.lolwtf.ca`. It runs
curl on the kiosk and returns JSON. It opens no listener or tunnel.

```sh
./radioctl state
./radioctl stations
./radioctl station/1
./radioctl vol/30
./radioctl start
./radioctl stop
```

From homepi4, use `http://radiopi0.lolwtf.ca:8077` as the base URL and the
`Origin` header on POST. Commands take no body and return the resulting state.

- `GET /state` reads playback, station, volume, voice, weather, level and errors.
  `on_air` is the file stem and `now_playing` is the kiosk subtitle. The original
  numbered tracks use the station description instead.
- `GET /stations` lists IDs and names. IDs match the numbered MP3s.
- `POST /cmd/station/{id}` selects a station without changing play or standby.
- `POST /cmd/start`, `/cmd/stop` and `/cmd/vol/{0..100}` set absolute values.
  Stop also cancels Pip. These and station selection are safe to repeat.
- `POST /cmd/{play|talk|next|prev|up|down}` mirrors the buttons. Play and talk toggle.
- `GET /levels` streams normalized mono levels (0–1) as server-sent events
  about every 50 ms during playback. The kiosk falls back to `/state` on a stall.

Unknown actions and out-of-range values return 400. A wrong Host or POST
Origin returns 403. Other source addresses cannot connect.

## Update the rack speaker and kiosk

From the repo root with SSH access to both Pis and capsule, run
`mise run radio:deploy`. It tests the player from `origin/main` in a temporary
directory on radiopi0 and renders the meter against the kiosk's own page.
The preview lists changed files. Check any unexpected differences before
running the printed `--apply` command. The hash binds the preview to both
sets of files. An unchanged release skips both restarts.

The task updates `radio.py`, `programming.py`, `meter.py` and `air/index.html`.
It leaves the service unit, MP3s and CloudEvents receiver alone. Avoid changing
controls during the release. Playback restarts from a track boundary, with the
station, volume and play state from the start of the task. The task checks the
served page from homepi4 before restoring playback and restarting Firefox.

An install or restart-command failure restores the prior files. If a later
health check fails, inspect `radio-folly.service` and `./radioctl state` before
retrying. To roll back on radiopi0, copy the three Python files from the printed
rollback directory into `/opt/radio-folly/` and its `index.html` into `air/`.
Restart `radio-folly.service`, verify `/studio` from homepi4, then restart
`cage-tty1.service` on homepi4. A manual restart leaves playback off.

## First install and household page

Use the Raspbian card on radiopi0, not the NixOS image. The runtime is Python
3.7 with `audioop`, `RPi.GPIO`, `phatbeat`, `mpg123` and `aplay`. Run `python3
-m unittest` in this directory. Tests open a loopback port and use no GPIO or audio.

For an authorized install, stage this directory from git under `/opt/radio-folly`.
Export the `radio-folly` household quick site's current files into `air/` next to
`radio.py` (decode binary files from base64). Keep that export out of git. The
player reads `index.html`, three numbered tracks `0.mp3` through `2.mp3`, and
`pip`, `morning`, `afternoon`, `evening`, `rain`, `cold` and `wind` MP3s.
The service needs read access only. Use root-owned files and directories.

The household site has a separate release. Render from its own current copy,
not the kiosk page. The two can have different music rotations. From this directory:

```sh
python3 render_meter.py < index.html > preview.html
diff -u index.html preview.html
```

Check that only the final meter script and the optional `s.now_playing`
subtitle change. Update only the site's `index.html` with the result. Keep
household visibility. The 80 segments show mix level and a peak marker on the
kiosk, or 80 frequency bands for browser playback.

Install `radio-folly.service` under `/etc/systemd/system/`, reload systemd and
enable and start the unit. Verify `/state` and `/studio` from homepi4 before
pointing the kiosk at `http://radiopi0.lolwtf.ca:8077/studio`. This is local
HTTP, restricted to the kiosk's Wi-Fi address at startup, not a secure remote
control. Do not expose or proxy it. Restart the unit after DNS or page changes.
To back out, return the kiosk to Weather Hub and disable and stop the unit.
Keep the CloudEvents receiver running. The meter checks its loopback `status`
action once a second during playback and yields to active effects. If the check
fails, the meter stops writing to the LEDs. Audio and buttons stay independent.

## Controls

The radio plays music on startup. Play toggles the music; stopping releases the DAC and
retuning starts the next recording at the beginning. The arrows select a station,
volume changes in steps of five, and the on/off button toggles Pip's voice.
The mixer caps output at 18% of full scale. The display meter follows the mix.

The two pHAT BEAT bars mirror the mono mix in 50 ms windows. `meter.py` uses
`hw_ptr` in `/proc/asound/card0/pcm0p/sub0/status` to match the music at the
speaker, not the audio waiting in the pipe to `aplay`. The bars measure before
the volume cap, go dark on mute or stop, and need no ALSA meter plugin. After
an update, check that both bars move with the same beats and clear on stop.

While playing, Pip breaks in on the hour from 08:00 to 20:00 Atlantic time.
The player checks the Weather Hub each minute. A rise in today's precipitation,
freezing temperature or brisk wind selects a matching recorded line. If the
observation is missing or over ten minutes old, Pip uses a time-of-day line.
No weather data goes to a voice service.

## Music, ads and alert cues

Keep the numbered tracks as the original station cuts. Put the optional tracks
and produced spots named in `programming.py` in `air/` with `.mp3` extensions.
`quiet-blocks.mp3` is the original preview's synth arrangement. Keep the
unmixed takes and strong-language variants out of the rack-speaker rotation.
The player skips missing optional media. `STATIONS` orders the songs. Between
08:00 and 21:00 Atlantic, Porch Lights and Sleepy Circuits include the rap and
house cuts in `DAY_ONLY`. Kettle & Keys stays mellow. The player chooses at
song boundaries and finishes a song that Mack introduces across the cutoff.

`LINKS` pairs a song with a short recording of Mack. The first visit to each
station can open with its intro. After that at least two songs separate intros.
A spot from `ADS` takes priority every four songs. Neither kind of
break counts as a song. Both yield to Pip or a pending alert cue. The hourly
weather waits for a break to finish. Manual talk skips to the queued song.

The radio polls Folly's existing HTTPS Alertmanager every 30 seconds. While
music is on, changes in the highest active severity play a descending warning,
a tense alternating critical cue, or a rising recovery cue. These are level
changes, not a separate break for each alert. The first reading establishes a
baseline; a failed read plays nothing and does not mean the cluster is clear.
The radio stays silent when stopped or muted. `/state` exposes the alert level
and currently playing file stem; no webhook listener or token is needed.
