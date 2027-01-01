# Radio Folly

`radio.py` serves the radio controls to homepi4 and plays the audio on radiopi0.
The household site plays in a browser instead. The two players are independent.
The radio does not need a kthx session, an ElevenLabs key or a working `phatbeatd`.

## Agent controls

An agent with `radio_publish` can [publish the feed](#one-time-owner-setup) without shell
access. Publishing changes the catalogue, not the software on either Pi.
Crew no longer has a Terminal access panel or Rex playback tools.

Run `radioctl` and `mise run radio:deploy` from a checkout with authorized
SSH access through capsule. The Crew sandbox egress proxy does not carry
raw SSH. Refreshing the kiosk reloads the local page from radiopi0, not the
household site.

### Export a household instrumental

Use the installation owner login in a private web chat with a publishing agent.
Enable the scoped site read and write tools. Grant the agent’s identity
Editor on the household `radio-folly` site and Viewer on the private source.

Ask for one export at a time, for example: “Export `records.js` track 0 from
`my-preview` to `vol2/new-cut.wav`.” `site_export_wav` runs the existing
self-contained worker in the sandbox. It must post `{wav: ArrayBuffer}`
within 90 seconds. Omit the track for a worker that starts on its own.
The limits are 64 KiB of source and 32 MiB of WAV audio. Check the verified
path, duration and SHA-256. A collision never replaces a file. If verification
fails, inspect the destination before retrying. The export uses no ElevenLabs
credits and does not edit playlists or publish to the rack speaker.

## Updating the household browser

Import completed recordings one at a time with `site_import_audio`. It uses the
existing site write and ElevenLabs run status permissions. Supply `site`, a new
relative `filename`, `flow_id`, `session_id` and `generation_id`. Check the
verified path, duration and SHA-256 before changing any playlist. For local
browser renders, export the recording and use the site’s Upload file control
with a new name. Decline any replacement prompt.

A browser already playing the site keeps its loaded page. To offer a refresh,
wire a button to the **browser** player's state, never the rack controls. Pass a
synchronous `stoppedAndIdle` that returns true only after an explicit stop or
before first play, with no music, speech, ads, pending starts or transitions.
Call the returned function on each player state change. A muted or buffering
player, a paused track and the gap between tracks all count as busy.

```js
function bindRefresh(button, stoppedAndIdle) {
  const sync = () => { button.disabled = stoppedAndIdle() !== true; };
  button.type = 'button';
  button.onclick = () => {
    sync();
    if (!button.disabled) location.reload();
  };
  sync();
  return sync;
}
```

The first installation requires a manual browser reload while stopped. No
recording import triggers a reload or restarts either player.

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
  `on_air` is the file stem and `now_playing` is the kiosk subtitle. `catalogue` is 2 when a verified V2 cache is available. `songs` and
  `volumes` describe available content, not proof of playback.
- `GET /stations` lists IDs and names. IDs match the numbered MP3s.
- `POST /cmd/album/mack` and `/cmd/album/vol2` play a complete volume, then enter standby.
- `POST /cmd/station/{id}` selects a station without changing play or standby.
- `POST /cmd/start`, `/cmd/stop` and `/cmd/vol/{0..100}` set absolute values.
  Stop also cancels Pip. These and station selection are safe to repeat.
- `POST /cmd/{play|talk|next|prev|up|down}` mirrors the buttons. Play and talk toggle.
- `GET /levels` streams normalized mono levels (0–1) as server-sent events
  about every 50 ms during playback. The kiosk falls back to `/state` on a stall.

Unknown actions and out-of-range values return 400. A wrong Host or POST
Origin returns 403. Other source addresses cannot connect.

## Update the rack speaker and kiosk

Run the release from a reviewed checkout of `main` with SSH access to the
Pis and capsule. Each phase tests an archive from fetched `main` on radiopi0.
Keep the player in standby without an album, speech or error. Leave the
controls idle during installation. Neither phase publishes a feed.

1. Confirm the reader is provisioned, the intended programme is published and
   at least 1 GiB is free. Check the service, timer and standby marker.
2. Preview with `mise run radio:deploy -- --receiver`. Check the receiver
   modules and systemd units. Use the printed hash-bound command to install
   these files, run the authenticated pull and enable the timer. This phase
   leaves the player running. Skip it if the receiver and units already match
   and the timer and last pull are healthy.
3. Preview with `mise run radio:deploy`. The receiver checks the current slot
   against a fresh authenticated manifest and decodes every recording. Check
   the reported digest and counts against the approved release. The hash binds
   the installed and staged files, cache metadata and catalogue check. Expect
   `air/index.html` from `studio.html` on a screen change. Use only this
   preview's install command. Unchanged player files skip both restarts.
4. The player restarts in standby. The task compares the served page digest
   from homepi4, restores station and gain, and restarts the kiosk. Check the
   display itself, both meter paths after retuning, WAV playback and the
   closing sequence through standby. Service status and HTTP alone cannot
   confirm what the household sees or hears.

A file activation failure restores the phase's files. A failed player
activation leaves the service stopped to prevent autoplay. After any error,
inspect the printed backup, `/run/radio-folly-standby`, service and timer
status and `./radioctl state` before recovery. A failed pull leaves the last
verified catalogue available. A later health failure can leave the new files
installed. Do not repeat an apply with an old hash.

For file rollback, stop the content timer and service and the player. Restore
only the affected phase's files from the root-owned backup to their original
paths. The page backup is `index.html`; its destination is `air/index.html`.
Restore receiver units under `/etc/systemd/system/` and reload systemd.
Check the saved state pair before reverting receiver versions. Keep all media.
Check whether the restored player starts music on restart. Verify the page
and controls before clearing the standby marker and restarting `cage-tty1`.

## First install and household page

Use the Raspbian card on radiopi0, not the NixOS image. The runtime is Python
3.7 with `audioop`, `RPi.GPIO`, `phatbeat`, `mpg123` and `aplay`. Run `python3
-m unittest` in this directory. Tests use loopback and decode synthetic silence with `mpg123` without GPIO or speakers.

The release targets the existing Raspbian installation in `/opt/radio-folly`.
Keep the local `pip`, `morning`, `afternoon`, `evening`, `rain`, `cold` and
`wind` MP3s under `air/`. The service reads the installed `air/index.html`
and these recordings. The household browser page has a separate release.
Do not copy it to the kiosk or render the rack page into the household site.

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

The radio starts music only with a complete V2 cache and no standby marker. Play toggles the music; stopping releases the DAC and
retuning starts the next recording at the beginning. The arrows select a station,
volume changes in steps of five, and the on/off button toggles Pip's voice.
The mixer caps output at 18% of full scale. The display meter follows the mix.

The two pHAT BEAT bars mirror the mono mix in 50 ms windows. `meter.py` uses
`hw_ptr` in `/proc/asound/card0/pcm0p/sub0/status` to match the music at the
speaker, not the audio waiting in the pipe to `aplay`. The bars measure before
the volume cap, go dark on mute or stop, and need no ALSA meter plugin. After
an update, check that both bars move with the same beats and clear on stop.

On live radio, Pip breaks in on the hour from 08:00 to 20:00 Atlantic time.
The player checks the Weather Hub each minute. A rise in today's precipitation,
freezing temperature or brisk wind selects a matching recorded line. If the
observation is missing or over ten minutes old, Pip uses a time-of-day line.
No weather data goes to a voice service.

## Music, ads and alert cues

The V2 manifest orders the station cuts, assigns daytime tracks (08:00 to
21:00 Atlantic), pairs songs with Mack's introductions and controls ad and
link spacing. A song already announced plays across the cutoff. Live breaks
yield to Pip and pending alert cues. The hourly weather waits for a break to
finish. Volumes follow their own order and `pauseAfter` timing. They exclude
voice and alert overlays and wait for the speaker to drain before standby.

The radio polls Folly's existing HTTPS Alertmanager every 30 seconds. On
live radio, changes in the highest active severity play a descending warning,
a tense alternating critical cue, or a rising recovery cue. These are level
changes, not a separate break for each alert. The first reading establishes a
baseline; a failed read plays nothing and does not mean the cluster is clear.
The radio stays silent when stopped or muted. `/state` exposes the alert level
and currently playing file stem; no webhook listener or token is needed.

## Household feed for the rack speaker

The rack plays digest-named MP3 and WAV files from `/var/lib/radio-folly`.
The feed cannot start playback, run commands or replace files under `air/`.
The receiver preserves existing recordings. Monitor free storage.

### Sync the household catalogue

Keep the inbox private and grant the publisher Viewer there. The inbox owner
pins the reviewed household site generation as a string in `household.json`
(`{"generation":"123"}`). This pins the whole release, not just `program.json`.
Do not copy the recordings or publish the inbox. The publisher needs read access to
both sites. Verify the feed service before publishing. The receiver needs a published catalogue before its first pull.

Preview with `action: "preview", household: true` without a `program` argument.
Review the manifest, then publish with `action: "publish", household: true`,
`expected` and `preview` from that preview. Any household edit needs a new
pin and preview. Each read selects one recording (32 MiB per recording,
256 MiB total). Use MP3 or mono/stereo integer PCM WAV. Reserve 1 GiB free
on the Pi for the current, previous and incoming generations.

Tap either volume on the touchscreen or use `./radioctl album/mack` or
`./radioctl album/vol2`. Retune to leave a volume early. Never republish
an unchanged catalogue to refresh the rack software.

### One-time owner setup

1. Release the console proxy and Crew from git. Crew migration 40 stores the
   latest two programs with their audio in Postgres. The receiver can only
   GET `/api/mate/radio-folly/manifest.json` and the current program's
   `blobs/<sha256>` on `https://crew.kthx.dev`. Verify that radiopi0 can
   resolve and validate that host's TLS certificate. Never disable verification.
2. Jonathan bootstraps the reader and enables the verifier as below.
   No agent needs vault access or an SSH key for this.
3. Keep `radio-folly-inbox` private and use the reviewed household pin above.
4. With the installation owner login, open the agent’s Tools & skills.
   Check who can run the agent before selecting `radio_publish`.
   Publish the definition. Anyone who can run the agent in chat can request feed
   changes, including in shared chats, without further approval. Delegated
   tasks and schedules cannot publish. The permission grants no shell,
   playback control or private listening. The separate private approval
   tool and direct publishing cannot be enabled together. To require review
   instead, leave publishing off and select `radio_folly` as the sole tool
   on a scoped agent without other grants. Review each proposal in the
   private owner chat’s audio panel within 30 minutes.
5. Once the authenticated feed is ready, use the receiver and player release
   phases above. The timer runs two minutes after boot and five minutes after
   each pull.

### Reader bootstrap (owner only)

On radiopi0 first provision the dedicated account if absent:
`sudo useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin radio-content`.
Check that its group is private and it has no supplementary groups.
Use a trusted workstation with Python 3, the owner's 1Password CLI v2 signed
into the account containing Connect's `homelab` vault, and SSH as for
`radio:deploy`. Verify and pin the host keys for capsule and radiopi0 out of
band first. The Pi needs noninteractive sudo; do not grant that to an agent.
Use only an approved checkout, without session recording or sudo input logging.

From the root run **`mise run radio:bootstrap-reader`** once, serially. It checks
both SSH hops, hostname and account, creates `homelab` Password item
`radiopi0 radio reader` if absent, reads it back and sends the 32 random bytes
as 64 lowercase hex characters over SSH stdin. The Pi installs
`/etc/radio-folly/reader` as root:radio-content 0640 under a 0750 directory
with the same ownership. No service starts. Retry the same command after a
transport failure; after an uncertain create confirm vault sync first. It reuses
only a uniquely named, marked item and never replaces a file or edits an item.
Stop on duplicates, mismatches or unexpected permissions; investigate ownership
and reconcile privately. Preserve both copies.
Offline tests: `python3 -B scripts/test_radio_reader.py`.

After success, confirm the item is available to Connect. In a separate PR
add `- radio-reader.yaml` under `resources:` in `clusters/offsite/apps/crew/kustomization.yaml`.
Until then Flux requests nothing. ESO writes only the SHA-256 hex digest of the
ASCII token without a newline to `crew-radio-reader` key `sha256`. After Flux
syncs, run `kubectl --context offsite -n crew wait --for=condition=Ready externalsecret/crew-radio-reader --timeout=2m`.
Crew reads the optional mount at startup. Reloader watches updates; don't assume
it restarts on first creation. If no new pod starts after Ready, change a pod
template annotation on `crew` via a follow-up Git PR. Check
`kubectl --context offsite -n crew rollout status deployment/crew` and verify
with the first pull below. To revoke, remove the resource entry through Git,
confirm the Secret disappears and roll Crew again through Git.

### Programming and verification

Use `radio_publish` (or `radio_folly` for private approval) with
`action: "status"` to read the feed revision. On the
receiver, check `radio-content.service` and `radio-content.timer`. From the
installed directory `sudo -u radio-content python3 -EsB sync_radio.py --check`
compares the current manifest with the authenticated feed and verifies the
recordings. The player reads the cache at tune and song boundaries, never
between an introduction and its song. `/state` uses the `studio-` prefix
for catalogue cuts. A feed revision cannot confirm playback.

For offline rollback, stop the timer and service. From `/opt/radio-folly`,
run `sudo -u radio-content python3 -EsB sync_radio.py --rollback`. This
requires a complete previous V2 catalogue. Keep the timer off until the
published feed is safe. No legacy playlist runs if both slots fail.
