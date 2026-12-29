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

## Household website studio for Disco

Disco can stage changes to the browser player for Jonathan to approve. The
player adds songs and ads before the stock rotations, keeps the selected
station and gives Pip priority over the DJ lamp. The website requires the
household release of the kthx server, Crew and the console. It needs no Pi
reader or inbox. The optional Pi feed below has separate setup and limits.

### Install the website overlay once (owner only)

1. Save a fresh private backup of the household site's `index.html` outside
   Git. Record the site generation and check that visibility is `household`.
2. From this directory, render and review the diff privately:

   ```sh
   python3 render_household.py < "$private/index.html" > "$private/preview.html"
   diff -u "$private/index.html" "$private/preview.html"
   ```

3. Stop if the renderer rejects the page or the diff changes anything beyond
   the overlay and player hooks. Get Jonathan's approval for the diff.
4. Recheck generation and household visibility before writing. If either
   changed, stop and repeat the review from a fresh copy. Patch only
   `index.html`. Keep all other files and visibility unchanged.
5. To undo the installation, recheck the live page and visibility. Restore
   only the backed-up `index.html` if no intervening edits would be lost.

### Stage a website release

Jonathan must use his direct owner login in a private web chat and own
`radio-folly` or be a site admin. Configure the scoped `disco-studio` profile
with `tools: ["radio_folly"]`, `readonlySubagents: false` and no other grants.
Use `target: "household"` on every `radio_folly` call for the website.

- `action: "takes"` lists the UUIDs of `/audio` takes in this chat.
  `action: "status"` shows the current revision and release history.
- `action: "preview"` takes a complete draft. Include `assets`, three
  `stations` lists in player order, `links` from song IDs to DJ IDs, `ads`,
  `dayOnly`, `songsPerBreak` (2–12) and `ui` with `headline` and `accent`
  (`mint`, `peach` or `gold`). Each asset needs `id`, `kind` (`music`, `dj`
  or `ad`), `title` and either `take` (chat UUID) or `sha256` from the live
  program. Limit the draft to 64 assets, 2 MiB each and 20 MiB total.
- `action: "publish"` takes the same draft, `expected` as the current
  revision string and `preview` as the preview hash. Preview again if the
  draft or revision changes.
- `action: "rollback"` takes `expected` as the current revision string and
  `restore` as the desired revision string. Use `"0"` for stock programming.

Publish and rollback only stage a request. Jonathan must approve it in the
private audio panel within 30 minutes. Neither action changes site visibility.
The household API serves only the current program and its audio. kthx
Postgres retains immutable releases and audio across site access epochs,
with limits of 4,096 releases and 256 MiB of unique audio per site.

## Optional studio feed for Jonathan

The rack speaker works without the feed. The household site, kiosk page,
numbered tracks, local rotation and Pip recordings remain independent. The
studio adds songs before each local rotation, adds spots before local ads and
links recorded DJ introductions to studio songs. It cannot switch on the
speaker, run a command or replace anything in `air/`.

### One-time owner setup

1. Release the console proxy and Crew from git. Crew migration 40 stores the
   latest two programs with their audio in Postgres. The receiver can only
   GET `/api/mate/radio-folly/manifest.json` and the current program's
   `blobs/<sha256>` on `https://crew.kthx.dev`. Verify that radiopi0 can
   resolve and validate that host's TLS certificate. Never disable verification.
2. Jonathan bootstraps the reader and enables the verifier as below.
   No agent needs vault access or an SSH key for this.
3. Create a **private**, owner-controlled site `radio-folly-inbox` for
   approved MP3s only. Grant `disco-studio-agent@kthx.dev` **viewer** on that
   site only. Keep all files at most 2 MiB each, including files outside the
   rotation: the site reader loads the whole site. Use lowercase root-level
   names like `harbour.mp3`. At 64 kb/s mono, a four-minute song fits.
   The studio cannot upload or edit the inbox; the owner stages the audio.
4. Inspect the scoped Crew registry and confirm the intended identity before
   creating or changing anything. Only the owner can opt the scoped profile
   `disco-studio` into the exact `radio_folly` tool. Set `tools` to
   `["radio_folly"]`, `readonlySubagents` to `false`, and no source site,
   teammates, repositories, setup or other grants. Use a private web thread
   under the direct owner login. Aliases, shared threads, schedules and
   subagents cannot publish. Do not grant a shell, site tools or credentials.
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
and reconcile privately rather than deleting either copy. This is not rotation.
Offline tests: `python3 -B scripts/test_radio_reader.py`.

After success, confirm the item is available to Connect. In a separate PR
add `- radio-reader.yaml` under `resources:` in `clusters/offsite/apps/mate/kustomization.yaml`.
Until then Flux requests nothing. ESO writes only the SHA-256 hex digest of the
ASCII token without a newline to `mate-radio-reader` key `sha256`. After Flux
syncs, run `kubectl --context offsite -n mate wait --for=condition=Ready externalsecret/mate-radio-reader --timeout=2m`.
Crew reads the optional mount at startup. Reloader watches updates; don't assume
it restarts on first creation. If no new pod starts after Ready, change a pod
template annotation on `mate` via a follow-up Git PR. Check
`kubectl --context offsite -n mate rollout status deployment/mate` and verify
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
scoped tool, viewer grant and reader verifier if retiring the integration.
