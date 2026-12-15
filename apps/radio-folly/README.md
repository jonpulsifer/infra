# Radio Folly

`radio.py` serves the radio controls to homepi4 and plays the audio on radiopi0.
The household site plays in a browser instead. The two players are independent.
The radio does not need a kthx session, an ElevenLabs key or a working `phatbeatd`.

## Release layout

Use the Raspbian card on radiopi0, not the NixOS image. The runtime is Python
3.7 with `audioop`, `RPi.GPIO`, `phatbeat`, `mpg123` and `aplay`. Run `python3
-m unittest` in this directory. Tests open a loopback port and use no GPIO or audio.

For an authorized install, stage this directory from git under `/opt/radio-folly`.
Export the `radio-folly` household quick site's current files into `air/` next to
`radio.py` (decode binary files from base64). Keep that export out of git. The
player reads `index.html`, three numbered tracks `0.mp3` through `2.mp3`, and
`pip`, `morning`, `afternoon`, `evening`, `rain`, `cold` and `wind` MP3s.
The service needs read access only. Use root-owned files and directories.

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

The radio starts silent. Play toggles the music; stopping releases the DAC and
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
