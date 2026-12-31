# Radio Folly

`radio.py` serves the radio controls to homepi4 and plays the audio on radiopi0.
The household site plays in a browser instead. The two players are independent.
The radio does not need a kthx session, an ElevenLabs key or a working `phatbeatd`.

## Disco Studio controls

In Crew, sign in as the installation owner and open Agents → Disco Studio →
Access. Under Terminal access, select `homepi4` and publish the definition.
The host must be enabled in Rex. Choose one of these permissions:

- Refresh display only: `radio_reload_ui` checks that the studio page returns
  HTTP 200 and the kiosk is running, then restarts `cage-tty1.service` on
  homepi4. The display briefly blanks. Playback continues on radiopi0.
- Playback + display: adds `radio_playback` for station, volume, voice and
  transport controls. Ask for the physical player's state first. If a command
  result is uncertain, check state before issuing another command.

Anyone allowed to run Disco can request these actions in chat, including
shared chats. Neither option requires shell access or a slash command.
[Feed publishing](#one-time-owner-setup) is a separate permission.

### Export a household instrumental

Use the installation owner login in a private web chat with `disco-studio`.
Enable the scoped site read and write tools. Grant `disco-studio-agent@kthx.dev`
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

The task updates `radio.py`, `programming.py`, `content.py`, `sync_radio.py`,
`meter.py` and `air/index.html`.
It leaves the service unit, MP3s and CloudEvents receiver alone. Avoid changing
controls during the release. Playback restarts from a track boundary, with the
station, volume and play state from the start of the task. The task checks the
served page from homepi4 before restoring playback and restarting Firefox.

An install or restart-command failure restores the prior files. If a later
health check fails, inspect `radio-folly.service` and `./radioctl state` before
retrying. To roll back on radiopi0, stop the content timer and service if in
use. Restore the Python files from the printed rollback directory into
`/opt/radio-folly/` and its `index.html` into `air/`. Remove `content.py` and
`sync_radio.py` if they are absent from the backup.
Restart `radio-folly.service`, verify `/studio` from homepi4, then restart
`cage-tty1.service` on homepi4. A manual restart starts music.

## First install and household page

Use the Raspbian card on radiopi0, not the NixOS image. The runtime is Python
3.7 with `audioop`, `RPi.GPIO`, `phatbeat`, `mpg123` and `aplay`. Run `python3
-m unittest` in this directory. Tests use loopback and decode synthetic silence with `mpg123` without GPIO or speakers.

For an authorized install, stage this directory from git under `/opt/radio-folly`.
Export the `radio-folly` household site's current files into `air/` next to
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

## Optional studio feed for the rack speaker

The rack speaker works without the feed. The household site, kiosk page,
numbered tracks, local rotation and Pip recordings remain independent. The
studio adds songs before each local rotation, adds spots before local ads and
links recorded DJ introductions to studio songs. It cannot switch on the
speaker, run a command or replace anything in `air/`.

### Sync the household catalogue

Keep the inbox private and grant Disco Studio Viewer there. The inbox owner
pins the reviewed household site generation as a string in `household.json`
(`{"generation":"123"}`). This pins the whole release, not just `program.json`.
Do not copy the recordings or publish the inbox. Disco needs read access to
both sites. Deploy kthx, Crew and the player before publishing.

Preview with `action: "preview", household: true` without a `program` argument.
Review the manifest, then publish with `action: "publish", household: true`,
`expected` and `preview` from that preview. Any household edit needs a new
pin and preview. Each read selects one recording (32 MiB per recording,
256 MiB total). Use MP3 or mono/stereo integer PCM WAV. Reserve 1 GiB free
on the Pi for the current, previous and incoming generations.

The catalogue replaces the local rotations, not the local files. Pip still
uses the local weather clips. Tap the rack meter or use `./radioctl album/mack`
or `./radioctl album/vol2` to play a volume in order, including pauses, then
return to the selected station. Retune to leave a volume early. The legacy
MP3 overlay workflow below remains available for older programs.

### One-time owner setup

1. Release the console proxy and Crew from git. Crew migration 40 stores the
   latest two programs with their audio in Postgres. The receiver can only
   GET `/api/mate/radio-folly/manifest.json` and the current program's
   `blobs/<sha256>` on `https://crew.kthx.dev`. Verify that radiopi0 can
   resolve and validate that host's TLS certificate. Never disable verification.
2. Jonathan bootstraps the reader and enables the verifier as below.
   No agent needs vault access or an SSH key for this.
3. Use a private, owner-controlled `radio-folly-inbox` site for approved
   MP3s. Grant `disco-studio-agent@kthx.dev` Viewer, not Editor, on that site.
   Stage the MP3s at the site root with lowercase names like `harbour.mp3`.
   Keep each file within 2 MiB. At 64 kb/s mono, a four-minute song fits.
   Household WAV exports do not enter this inbox automatically.
4. With the installation owner login, open Agents → Disco Studio → Access.
   Check who can run `disco-studio` before enabling Radio Folly publishing.
   Publish the definition. Anyone who can run Disco in chat can request feed
   changes, including in shared chats, without further approval. Delegated
   tasks and schedules cannot publish. The permission grants no shell,
   playback control or private listening. The separate private approval
   tool and direct publishing cannot be enabled together. To require review
   instead, leave publishing off and select `radio_folly` as the sole tool
   on `disco-studio` without other grants. Review each proposal in the
   private owner chat’s audio panel within 30 minutes.
5. Install the player code with the normal preview and approved release above.
   Install `radio-content.service` and
   `radio-content.timer` from this directory as root-owned 0644 files under
   `/etc/systemd/system/`. Reload systemd. The timer runs independently of the
   player, first after two minutes and then five minutes after each pull.
   Do not enable it until the first program is ready.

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

Use `radio_folly` with `action: "status"` for the feed revision, or
`action: "preview"` with a complete `program`, for example:

```json
{
  "assets": [
    {"id":"harbour","kind":"music","title":"Harbour"},
    {"id":"mic","kind":"dj","title":"DJ intro"},
    {"id":"cafe","kind":"ad","title":"Cafe"}
  ],
  "stations": [["harbour"], [], []],
  "links": {"harbour":"mic"},
  "ads": ["cafe"],
  "dayOnly": [],
  "songsPerBreak": 4
}
```

IDs start with a lowercase letter and contain up to 48 lowercase letters,
digits or hyphens. The three station lists use kiosk order. Use `dayOnly` for
music restricted to 08:00–21:00 Atlantic. Include only referenced assets,
up to 64 and 32 MiB total; music lasts at most ten minutes and ads and DJ
clips at most two. Choose 2–12 songs per spot. Preview checks MP3 frames and
binds the program and media hashes. After review, use `action: "publish"`
with the **same input program**, `expected` set to the preview's `revision`
string and `preview` set to its hash. A race or changed recording requires a
fresh preview. A blank program (empty assets, lists and links, three empty
station lists and cadence 4) restores the local rotation.

After the first publication, start `radio-content.service` once, check its
status, then enable and start `radio-content.timer`. The Pi stages bounded,
digest-named files under `/var/lib/radio-folly`, checks size and SHA-256,
decodes each recording and atomically replaces `state.json`. Allow at least
96 MiB plus filesystem headroom. The player reads this local state at tune
and song boundaries, not between a DJ intro and its song. Verify with
`./radioctl state` (`on_air` uses the `studio-` prefix). Feed status alone
does not confirm playback. A failed pull keeps the prior rotation.

For a feed rollback, use `action: "rollback"` and `expected` equal to the
current revision when `status` lists a previous revision. For offline rollback,
stop the timer and service and, in `/opt/radio-folly`, run
`sudo -u radio-content python3 -EsB sync_radio.py --rollback`. This swaps the
last two local states, including the stock rotation on first install. Keep
the timer off until the feed is safe. To remove the overlay entirely, disable
the timer, stop the sync service and move `state.json` aside. Revoke the
publishing permission, Viewer grant and reader verifier if retiring the integration.
