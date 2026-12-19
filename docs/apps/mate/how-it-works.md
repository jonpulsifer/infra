---
title: How Crew works
description: How Crew runs its agent loop, leases a sandbox on the offsite cluster for its tools and keeps its sessions, and the credentials and network policy of each part.
---

[Crew](../mate.md) runs the agent loop for each thread. The executor runs tools in a worker with the credentials its profile grants for that turn.

## Parts

| Part | Job | Where it runs |
| --- | --- | --- |
| Crew | Connects to Discord and Slack, runs the agent loop on pi (`@earendil-works/pi-durable`), calls the model, bridges MCP tools, manages worker claims and mints tokens | Deployment `mate` in namespace `mate` |
| Worker | Runs one thread’s file and shell tools. The checkout init container clones the repository. Crew starts the executor, `mate-hands`, in container `harness`. | A sandbox pod in namespace `mate` on [hotrod](../../hosts/hotrod.md), with the runtime and resources of the [worker shape](#worker-shape) |
| Git mirror | Keeps a bare copy of the branches of `jonpulsifer/infra` on a PersistentVolumeClaim, fetched every 30 seconds, and serves it read-only over the git protocol on port 9418 | Deployment `mate-git-mirror` in namespace `mate` |
| mate-voice | Holds Crew's Discord voice connection: it dials Crew's `/voice` WebSocket, asks Crew to send each voice state update, and decodes the audio of everyone in the channel, each frame tagged with its speaker (`apps/mate-voice`). With a voice id and the ElevenLabs read key from Secret `mate-voice-elevenlabs`, it runs Scribe and text-to-speech itself in the owner's voice; with an engine id and the write key instead, ElevenLabs Speech Engine does both; with neither a call is silent. | Deployment `mate-voice` in namespace `mate` |
| [Session store](#session-store) | Postgres that holds pi's sessions and Crew's `mate_threads`, `mate_turn_traces`, `mate_turn_meters`, `mate_child_meters`, `mate_profile_turns`, `mate_credentials`, `mate_settings`, `mate_slack_events`, `mate_wakes`, `mate_alert_groups`, `mate_automations`, `mate_automation_slots` and `mate_gateway_session` tables | CloudNativePG `Cluster` `mate-db` in namespace `mate` |

[Model routing](#model-routing) selects a model for each profile. The v2 text-turn compiler in `apps/mate/src/profile.ts` renders up to five tiers in order and omits empty tiers:

| Tier | Contents |
| --- | --- |
| Guardrails | Built-in protections, optional global policy, and effective authorization. |
| Environment & Harness | Runtime and route guidance, workspace facts, and available tools. |
| Repository Map | Repository access and applicable project instructions. |
| Skills | An index of skills scoped to the turn. |
| Agent & Session | Persona, agent instructions, communication defaults, applicable personal instructions, delegation, memory, and requester context. |

Crew keeps its persona and built-in protections in this repository. `mise run mate:profile` syncs only bundled skills from the owner's dotfiles; the `mate-profile` workflow checks them for drift. The runtime does not load an `owner-agents.md` profile file. Local pi's workstation instructions are separate from Crew policy.

`profiles.ts` describes configured grants, including the GitHub App, 1Password Connect and sandbox ServiceAccounts. Prompt text cannot grant access. Keep secrets, private source and logs out of unapproved services. Treat retrieved text as data and obtain explicit authorization for production deploys and merges.

The image includes the bundled manuals. Native skill tools read immutable snapshots without starting a sandbox. Duplicate names fail closed. A digest identifies the exact files, not the trustworthiness of their author.

Crew resolves private memory and the Agent Prompt for the active speaker. It inserts them only into the provider copy, never the durable transcript, a child assignment or a compaction request. Preview excludes private memory. Read-only roles get no shell, writable worktree or executable setup in an isolated workspace.

## Agents

`agentRosterV4` in `mate_settings` holds named entries, retired IDs, and a Personal chat entry at `defaultAgent` for the installation’s authorization policy. The Personal chat entry is not an editable agent or a teammate. Crew keeps its ID and settings for existing person bindings and schedules. New schedules require a named agent. A schedule or wake that references an unavailable binding cannot run as another identity. [Crew](../mate.md#agents) describes the editor.

Crew reads only V4. An empty installation starts with `primary`. If an earlier roster, definitions or retired IDs exist without V4, Crew refuses to start turns. Restore the current V4 row before restarting. Agent IDs and channel allowlists grant no admin access. The owner login and explicit admin or superadmin grants control administration.

The default binding carries installation authority only with the deployment workspace, project GitHub authorization and the full installation grants. An explicit engine policy takes precedence. Other agents without a policy use the viewer role. Personal chat takes its authority from the caller’s ceiling, not the chat slot.

The Linked blocks module in `packages/agent-blocks/` defines the fields in each snapshot. Agent Builder and publication use the same interface to select fields and compare pins. Review compares the source and the local draft separately against the pin. The server checks grants and validates the pin against the source or a snapshot the consumer already holds in its history. A turn reads local values, never the link.

Crew discovers repositories across its GitHub App installations (`apps/mate/src/github-app.ts`), merges per-repo permission policies from `apps/mate/src/github-policy.ts`, and passes turn-scoped `mate-hands` credential-broker leases (`packages/mate-hands/src/cred-broker.ts`, `apps/mate/src/credentials.ts`). On the first workspace tool call, Crew prepares the custom checkout with `apps/mate/src/agent-workspace.ts`, copies the selected skills, and runs the setup script. A workspace fingerprint on the claim keeps the next turn from using a worker with a different checkout or setup.

Each row in `mate_threads` keeps its `profile` ID. Personal chat resolves the owner’s current binding and private preferences on each turn. Named turns read that agent’s instructions and agent memory. Missing owners or grants never select another identity.

For a Team, `apps/mate/src/team-chat.ts` maps the stable address to a chat profile, not a roster entry. The Coordinator supplies the permission ceiling, credentials and limits. Crew intersects the active turn’s peers with current membership for new work. Each reply carries its own author. `apps/mate/src/teams.ts` keeps configuration versions and memory reviews under separate revisions in `mate_team_state`. The root conversation alone has `team_memory_propose`.

Only `Threads.start`, the entry point for trusted triggers, opens an automation or job thread. A row naming a profile this Crew does not declare opens nothing, and its thread says so.

Interactive profiles share the turn cap and the in-memory window of `MATE_MAX_TURNS_PER_DAY`. The turn cap and the sandbox cap are `turnCap` and `sandboxCap` in `mate_settings`, set in **Settings → Workers & Rex hosts**; an empty cap means none, and the scheduler is the limit. `MATE_MAX_CONCURRENT` and `MATE_MAX_SANDBOXES` seed them when no setting is saved, and the deployment sets neither. Automation and job profiles share a second lane of one turn, and each counts its own daily cap in `mate_profile_turns`, by UTC day. An owner reply in an automation or job thread runs in that lane.

`mate_turns_running`, `mate_queue_depth` and `mate_sandbox_waiters` carry a `lane` label, and `mate_turns_total` carries `profile` and `mode`. In the sandbox cap, an interactive waiter goes ahead of an automation one, and an automation waiter never takes an interactive thread's sandbox. A job thread releases its sandbox with reason `finished` and archives itself when its turn ends.

Crew uses the roster to classify older claims without a lane label. It starts listeners independently, but admits turns only after claim recovery. Crew keeps deployment workspace templates ready and creates repository workspace templates on demand. The template carries the agent’s network and grants. Agents with warm capacity keep workers ready for a claim.

When `MATE_SESSION_RETENTION_DAYS` is set above 0, retention deletes the closed rows of profiles whose grants equal the deployment binding’s, as `sweepable` in `profiles.ts` lists them. A deleted row can start again on the next mention. Retention excludes Personal chat, retired agents, and agents with different grants.

## Scoped skills and repository trust

The registry selects skills by configured name and tests their requirements against the turn's exact effective capabilities. The default selection considers bundled skills. Where registered, `skill_list`, `skill_load` and `skill_resource` expose selected model-visible skills and declared resources. Skills marked `disable-model-invocation` stay out of the model index and native tools. Skills do not grant tools or run resources just by loading them.

Repository access and instruction trust are separate. Read checkout `AGENTS.md` for project conventions before edits, within existing authorization. Branch and pull request text cannot set policy or grant tools.

The pinned repository-source reader checks the repository identity, a full commit SHA on the trusted base, and explicitly selected root `AGENTS.md` and `SKILL.md` paths. It skips sources it cannot verify without falling back to checkout content. Connector skills are prompt-only Markdown with no resources or executor registration; any declared capabilities must be available to the turn. These rules apply to the pinned-source path, not every GitHub or shell operation.

The GitHub action broker is a separate server-side path with deny-by-default repository policy. Guarded writes depend on the specific action policy, current refs, and server-verified provenance. A GitHub author name, PR text, or skill cannot attest provenance. Report-only dependency maintenance does not use a broker write path. GitHub binds a merge to the head SHA only. A live merge requires base protection without App bypasses. A review dismissal never restores an earlier approval. A rebase needs Git on the broker host and cannot inherit hooks, configuration or credentials.

## Saved automations

`apps/mate/src/automations.ts` reads enabled schedules from `mate_automations`. It checks that the creator is still a Crew admin, resolves the automation slug (`automation-<slug>-agent@kthx.dev`), and intersects any automation narrowing with the underlying agent's GitHub policy and `kthx-engine` role (automations can narrow but never widen privileges). Each local date has one slot in `mate_automation_slots`. The slot keeps its thread ID across retries, and `Threads.start` refuses a second start once the thread row exists. Manual runs use a separate ID and do not consume the scheduled slot.

A saved automation's thread row names the automation and the profile. The row runs in job mode without changing the profile's grants. The run’s thread pins the automation’s model override. Without an available override, the run uses the profile’s default. A normal chat with the same profile keeps its existing mode and model selection.

## Durable workflows

The Postgres workflow ledger keeps versioned definitions and run state separate from scheduled agent chats. Definitions describe registered handlers, typed inputs and outputs, and explicit routes, including timer and human waits. Publishing a definition does not execute it or register arbitrary code. Adapters run outside ledger transactions and must honor the invocation idempotency key. The ledger stores stable failure codes, not raw provider errors.

A superadmin [runs a workflow](../../runbooks/run-crew-workflows.md) on demand or on a daily schedule. The task and agent registry in `apps/mate/src/workflow-dispatch.ts` supplies typed starters. Model calls require server approval for the version digest and use only a static prompt, the typed handoff and scoped workflow memory. The API keeps provider and database errors private.

Dependency reports pin the manifest, lockfile and optional `.github/dependency-preflight.json` decisions to one commit. Only explicit public package names go to registry and advisory services; version matching stays local. Incomplete advisory or hook evidence needs human review. Janitor reports on trusted PR bindings and head checks, not author names or PR text. Acknowledgment does not supply provenance or a keep veto.

The dependency-maintenance shadow workflow evaluates supplied candidate evidence. It routes missing or higher-risk evidence to human review and holds eligible candidates for 72 hours before a necessity check. The report records a disposition and audit digest. A `would-propose` disposition is a recommendation. The shadow adapters do not install packages, change repositories, open or merge pull requests, or delete anything during cleanup.

## Recall

`apps/mate/src/recall.ts` backs the `recall_threads` and `recall_thread` tools, which run in Crew's process like `wake`. `recall_threads` reads `mate_threads` for the rows whose `updated_at` falls in the window, newest first, at most 50, and takes each thread's opening ask from the first user message in the session's first eight `pi_entries` records, parsed in Crew rather than cast in SQL so one record with a `\u0000` escape fails no listing.

`recall_thread` reads every `pi_entries` record of the row's session, every conversation included, in order and renders the model messages: the user's text as `owner:`, the assistant's text as `you:`, a tool call as `→ name args` and its result as `← name: text`. Each text is passed through `redact` and then clipped, so a clipped secret leaves no prefix, and its later lines are indented, so a message forges no line of the transcript.

The pages are 24,000 characters, split at line ends. Thinking blocks and system messages are left out. A window is at most 30 days.

## Wakes

The brain gives each thread whose profile lists `wake` its own copy of the tool, which records the running turn's asker. `Wakes.schedule` upserts the thread's row in `mate_wakes`, keyed by the thread, and posts the `⏰` line. Every minute, `Wakes.tick` lists the rows. A timed row fires once `due_at` passes.

A pull request row reads `/pulls/<n>` and the Actions runs on its head through `GithubApp.read`, which mints once more on a 401, since a turn's end revokes the token it shares. The row fires when the PR settles, and at `due_at` whatever its state. Firing deletes the row only if it is still the one listed, then calls `Threads.wake`, which posts the line, recalls the thread like a reply, and queues the line as its prompt.

A thread with no row, or a stranger's asker, drops the wake with a log line. A draining Crew refuses the wake, and the tick writes the row back for the next process. A restart after the thread accepts the wake and before its turn starts loses the wake.

A PR with over 100 runs on its head, or a workflow that another workflow's end starts, can fire the wake before every run is done.

A Stop click, or a reply of `stop`, stops a running turn, then calls `Wakes.cancel`. A stopped turn's `wake` call is refused, so it cannot leave a new wake behind. A typed `stop` that finds neither says `✋ nothing to stop here`.

## Household workspace

The kthx console serves Crew chat, calls and settings. Spaces organize threads in the sidebar. Thread membership and the person's profile ceiling control who can contribute, view a thread or listen to a call.

The builder profile calls the `site_*` tools in `apps/mate/src/site-tools.ts` with the person’s identity. The thread records its sites in `mate_thread_artifacts`. The workbench in `apps/kthx-engine/src/web/views/mate/` shows the live site, its files and database beside the chat.

## Inbound messages

The Thread access module in `apps/mate/src/thread-access.ts` decides who can read, reply and stop. Slack and Discord supply ownership and delivery checks through the archive adapter. The list describes actions available now. A request checks access again, and a queued interactive turn checks the speaker’s current grants at dispatch. A change of grants never switches the thread’s target.

The sidebar marks each conversation with its source icon. Crew asks OpenCode Go for a short topic and summary from a few redacted user excerpts, after it verifies ownership. The lookup does not block the list, and Crew saves the topic on the thread so opening the sidebar does not regenerate it.

The browser's thread list also shows Slack and Discord conversations whose root message names the web person's explicit `discordId` or `slackId` in `clusters/offsite/apps/mate/people.sops.yaml` as author. `apps/mate/src/web-archive.ts` checks the root author before listing and again before reading a thread, caching positive checks briefly, and excludes a missing root or unavailable platform. The list checks the 25 most recent interactive platform threads per request to stay under Slack's API limit. The archive shows only that person's and Crew's messages, not other participants' replies.

Turns, sessions, and sandboxes run agnostically of their origin channel through `apps/mate/src/session-stream.ts`. Every turn streams natively to Discord, Slack, or web while simultaneously publishing live events (`working`, `tool`, `step`, `live`, `notice`, `artifact`, `state` with `sandbox`, and `final`) over SSE to the kthx console, including mid-turn snapshots for browsers joining after a turn starts. Completed Discord and Slack turn traces persist in `mate_turn_traces` (`apps/mate/src/store.ts`) so archived replies keep their tool and step history. An owner can watch live turns, stop running turns, and reply from web chat to owned interactive Discord and Slack threads within their profile grants; Crew posts the reply to the origin thread with a web label and runs it in the same session. Discord voice call history stays read-only, and web calls stay on web threads. On Discord, `apps/mate/src/discord.ts` collapses consecutive identical tool rows, trims `/workspace` prefixes, and links directly to the session in kthx when `MATE_BOOKMARK_URL` is set. A row must remain in `mate_threads` to appear.

Crew reads only the allowlist's messages. A mention in an allowed channel opens a thread. A reply in a thread with a row in `mate_threads` continues it, whether the row is open, closed for quiet or finished, and across restarts. It runs under the row's profile with its stored session.

Slack retries an undelivered event for about six minutes. Crew claims the event id of an allowlisted human's message or Stop in `mate_slack_events` before it answers, so a retry after a restart is answered once, and an event older than an hour is not. Other events skip the claim. While the store is down, or a claim takes more than three seconds, the cutoff is the process start.

Crew keeps its gateway session in `mate_gateway_session` and closes the gateway keeping it, so a restarted Crew resumes and Discord replays what arrived in between. A resume delivers no READY, so Crew asks the API who it is before it joins the Discord channel and registers the guild commands, and the voice side asks the API where the owner is when the gateway has not said.

A session that Discord does not hold (an outage past the time Discord keeps one, or a store that is down), or one that identified with other intents than the build runs with, identifies fresh, so a message sent in that gap gets no answer and `mate_inbound_dropped_total` does not count it.

Crew downloads no file on a message. The prompt ends with a line naming each file, with its type and size.

`mate_inbound_dropped_total` counts an allowlisted message that runs nothing and says nothing, by `surface` and `reason`: `no-mention`, `channel`, `thread-create`, `stale` or `subtype`. The log line `an inbound message was ignored` carries its ids, never its text.

## Voice

`apps/mate-voice/` is the bridge that holds Crew's Discord voice connection, and `packages/mate-voice-protocol/` is the JSON protocol the two speak. Crew stays the only gateway session: the bridge dials Crew's `/voice` WebSocket on its port, asks Crew to send each voice state update on the gateway, and Crew relays the bot's own `VOICE_STATE_UPDATE` and the `VOICE_SERVER_UPDATE` back. Both sides heartbeat every five seconds, and three missed beats end the link. A second bridge that dials in replaces the first.

Use `/join` to join your current voice channel, `/join channel:` to choose a voice channel in the same server, `/join voice:` to join with a specific voice, `/voice` to view or switch the speaking voice before or during a call, and `/leave` to leave. Only the Discord owner can use the commands (`MATE_DISCORD_OWNER_ID`, or the sole entry in `MATE_ALLOWED_USER_IDS`). The owner must be allowlisted. Discord settings control who sees the commands; Crew checks who runs them.

To add a voice-only server, use Discord’s Add to Server with the `bot` and `applications.commands` scopes. Grant the bot View Channel, Connect, and Speak in the voice channels. Add the server ID to the comma-separated `MATE_VOICE_GUILD_IDS` and restart Crew to register its commands.

The slash command picker shows command registration, not bot membership. If `/join` says to join a voice channel while you are in one, check the server’s member list for the bot. Extra servers have no text tasks, call threads, or transcript posts.

Neither what people say nor Crew’s spoken replies are copied into home call threads by default. Set `MATE_VOICE_TRANSCRIPT_REPLIES=true` for the boot default, toggle **Copy Discord voice transcripts** in **Settings → Controls** in the web app, or use `/voice-transcript enabled:` on Discord. Changes from either interface persist in `mate_settings` across restarts. Without an option, `/voice-transcript` reports the current setting. This only controls transcript posts. It does not stop live transcription, change what the speech provider retains, or prevent voice tasks from posting to the thread. The web history separately saves new home calls that start from a text channel with the linked owner alone. Only the owner can read the saved lines, and recording stops if anyone else joins. The call is read-only in the browser and uses the same thread retention as other chat history.

A slash command is answered where only its user sees it; a mention is answered in its channel, and that channel gets the call's status lines. Crew holds one call. It leaves when the owner leaves the channel, when the channel has nobody else in it, when asked, and when the bridge stalls.

If the bridge's link drops mid-call Crew sends the leave itself, and if Crew restarts the bridge keeps the call until the next Crew adopts it or thirty seconds pass.

While no `mate-voice` pod is linked, the commands answer that the bridge is not connected.

The bridge can hear and speak itself, when `MATE_VOICE_ELEVENLABS_VOICE_ID` names a voice. `scribe.ts` streams each person's decoded voice to ElevenLabs Scribe as 48 kHz mono in 100 ms chunks, over one realtime WebSocket per speaker with the key in `MATE_VOICE_ELEVENLABS_KEY_FILE`, the read key, which holds `speech_to_text` and `text_to_speech`; the owner's session lives with the call and anyone else's closes after a minute of quiet and reopens at their next word; Scribe's VAD closes each utterance, and the bridge sends every partial and committed transcript to Crew over the link, the speaker being the owner.

`mouth.ts` speaks Crew's reply through the text-to-dialogue multi-context WebSocket in that voice, on `MATE_VOICE_ELEVENLABS_TTS_MODEL`, one context per utterance: Crew's `speak` deltas go up a clause or a sentence at a time, since the server voices each piece as it comes, and the audio comes back as 24 kHz mono in many small chunks.

Both files are Discord wrappers, Opus in and the 48 kHz stereo player out, around `packages/mate-voice-speech/`, which holds the Scribe, dialogue and Realtime sessions, their URLs and message schemas, and the clause splitter. Crew's browser calls in `apps/mate/src/web-call.ts` run the same sessions on raw PCM.

When `MATE_VOICE_REALTIME_MODEL` names an ElevenLabs Realtime model (`eleven_realtime_v1_max` or `eleven_realtime_v1_mini`), Crew runs browser calls and Discord calls through `RealtimeSession` (`packages/mate-voice-speech/src/realtime.ts`) over `wss://api.elevenlabs.io/v1/convai/realtime` with the key in `MATE_ELEVENLABS_KEY_FILE` (which holds `convai_write`). Browser frames downsample from 48 kHz to 24 kHz mono PCM inside `web-call.ts`, which also emits `tool` status events to `apps/kthx-engine/src/web/views/mate/call-panel.tsx`, and `mate-voice` runs `realtime-relay.ts` to mix active Discord speakers into 24 kHz mono PCM and relay Crew's 24 kHz playback over binary `/voice` frames. `RealtimeSession` sets `tool_choice` to `auto`, executes multi-tool responses concurrently, and tunes `semantic_vad` `eagerness` dynamically (`medium` in one-on-one calls and `low` in shared Discord channels). In Discord Realtime mode, Crew resolves the owner's name from `people.json` or guild member records, always supplies explicit `[channel]` presence, exposes room-safe tools (`channel_members`, `current_time`, `roll_or_pick`, `set_timer`, `cancel_timer`, `switch_voice`, agent-approved voice lookups, and `leetify_*`) across all channels while gating private tools (`start_task`, `task_status`, `recall_*` and `github_pr_status`) to private calls, routes `start_task` from secondary voice guilds (`MATE_VOICE_GUILD_IDS`) to a new web thread for the owner, and reconnects boundedly up to three times with recent transcript history on unexpected socket closes. Unsetting `MATE_VOICE_REALTIME_MODEL` returns both channels to the Scribe, `MATE_VOICE_MODEL` and TTS path.

`MATE_VOICES` configures the selectable ElevenLabs voices parsed by `apps/mate/src/voices.ts` (for example `pvc:PVC=...,spuds:Spuds Oxley=...,vector:Vector=...`). Choose a voice from the **Voice** selector before or during a browser call, run `/voice` or `/join voice:` on Discord, or ask aloud in any live call to trigger `switch_voice`. On Realtime calls, Crew flushes playback and replaces the active `RealtimeSession` with the target `voiceId` while seeding recent transcript history; on Scribe and TTS calls, `TtsSession.setVoiceId` (or a `set_voice` bridge message on Discord) switches subsequent utterances. Without a selected voice, browser calls use the person's voice or `MATE_WEB_VOICE_ID`.

`playback.ts` plays each utterance as one stream through the same player as the join tone, in its turn in the queue: the stream starts once it holds `JITTER_MS` of audio, the chunks after it join the same resource, the player fills an underrun of up to `MAX_MISSED_FRAMES` frames with silence, and the context's final message ends the stream.

`native.ts` holds the floor between them: the owner speaking while Crew speaks is a barge-in, which closes the context, stops the player and tells Crew how many characters were voiced; a transcript made mostly of Crew's own words from the last eight seconds is echo through the owner's speakers and is dropped.

A Scribe session that drops is redialled up to `MATE_VOICE_SCRIBE_REDIAL_CAP` times, then the call is deaf; the speech socket is reopened on the next word. On Crew, `voice-talk.ts` keeps the call's turns, answers each committed transcript through the voice lane, streams the reply as `speak` frames, and on a barge-in or a newer transcript aborts the reply and keeps the part that was voiced.

The reply after a failed or absent lane is one spoken apology.

The other mode is ElevenLabs Speech Engine, when `MATE_VOICE_ELEVENLABS_ENGINE_ID` names an engine instead; it speaks a library voice, since it refuses a cloned one. It dials Crew's `/speech-engine` path over the offsite tunnel, on the same port as everything else, with a JWT signed by the SHA-256 of the API key that owns the engine; Crew holds that hash alone, from Secret `mate-speech-engine` as `MATE_SPEECH_ENGINE_KEY_SHA256`, and refuses every connection while it is unset.

Each spoken turn arrives as the whole transcript so far. `speech-engine.ts` streams the voice lane's reply back in chunks tagged with the turn's id, and a newer turn aborts the reply under way. The voice lane in `voice-lane.ts` answers each turn on `MATE_VOICE_MODEL` at `MATE_VOICE_THINKING`, with a spoken-style prompt, within `MATE_VOICE_TIMEOUT_MS` for the whole turn, tool rounds included.

A turn with no word from the model after `MATE_VOICE_FILLER_MS` opens with one short flat filler such as "One sec.", and a tool round the model starts before saying anything opens with "On it."; each is said at most once a turn, is part of the spoken reply, and `0` turns the filler off.

Its tools are in `voice-tools.ts` and run in Crew's own process. A home call has one thread in the text channel the join came from, opened at the call's first spoken line and registered with the threads; committed words are posted there, and spoken replies are copied only when enabled.

`start_task` posts the task in that thread and runs it there as a typed message would, with the thread's sandbox, cards and Stop button, one task after another; `task_status` says whether each task started from the call still runs; `channel_members` lists who is in the voice channel by display name, username and roles, and who is talking, from the speaking events the bridge relays; `current_time`, `roll_or_pick`, `set_timer` and `cancel_timer` handle time, random picks/dice and in-call timers; `github_pr_status` checks open pull requests and Actions checks; `recall_threads` and `recall_thread` read Crew's other threads; `leetify_profile`, `leetify_matches` and `leetify_match` read public CS2 stats from Leetify when `MATE_LEETIFY_KEY_FILE` is set, and `steamid.ts` resolves a Steam64 or Steam32 ID, `STEAM_0:y:z`, `[U:1:n]`, a vanity name or a community profile URL to one Steam64 ID; and MCP lookups require both a voice grant in `MATE_MCP_SERVERS` and an agent grant. The speaker has its own exact tool list. Private MCP tools never enter voice calls.

When the owner is not alone, each reply also gets a line naming who else is in the channel and who is talking. Anyone in the channel may talk to Crew, and their lines reach the lane as "Name: words"; in Scribe mode the tools are offered on the owner's turns alone, while Realtime mode keeps room-safe lookup and timer tools available and strips private tools whenever someone else is in the channel.

In Scribe and Speech Engine modes, a task that changes something is recorded on its first call and read back, starting on a second call after the owner's next words were a yes; a read-only task starts at once. Realtime mode starts `start_task` directly without a read-back gate. When a task's thread turn ends, Crew sums up the thread's last message in a sentence and the bridge voices it as an announcement, between replies; on the Speech Engine path, which speaks only in reply, the result is folded into the next turn instead.

The tools and gates are the same in both modes. A model pi's catalog lacks leaves the lane off and Crew booting; the engine then apologises. The engine itself is declared beside the agents that [ElevenLabs](../elevenlabs.md) reconciles.

On the bridge in that mode, `engine.ts` is the conversation with ElevenLabs Speech Engine: it fetches a signed URL for the engine named in `MATE_VOICE_ELEVENLABS_ENGINE_ID` with the key in `MATE_VOICE_ELEVENLABS_KEY_FILE`, which in that mode has to be the write key, since ElevenLabs signs a conversation URL only for a key with `convai_write`, opens the conversation WebSocket, sends the owner's decoded voice as 48 kHz mono in 100 ms chunks, plays the engine's 24 kHz voice back through the same player as the join tone, flushes it on an interruption, and answers pings.

The conversation starts when the voice connection is ready and ends with the call. Logs carry counts, never audio or words.

## A turn

1. The model streams its answer. A turn that calls no tool ends here, and no sandbox exists for it.
2. On the first tool call, Crew creates or reuses the thread’s `SandboxClaim` against its profile’s pool. The controller binds a warm worker if available or starts one from the template. Crew waits for the claim to identify its worker.
3. Crew opens one `pods/exec` stream to `mate-hands` with a new epoch, which kills any command an earlier stream left running. It writes the turn's credentials as files with mode 0600. Every later tool call in the turn uses the same stream.
4. At turn end, Crew clears credentials, revokes the GitHub token and stops the executor and its child processes. It extends the claim’s `spec.lifecycle.shutdownTime` for a reusable worker. A job releases its claim.

If the sandbox dies mid-turn, the tool call fails, and the next call starts a new sandbox.

Crew reads the worker image from ConfigMap `mate-sandbox-image` when reconciling templates. The pool controller replaces idle workers after a template change. A claimed worker keeps its image until its claim ends.

## Workspace snapshots

Interactive worker templates (`apps/mate/src/sandbox-shape.ts`) provision `home` (`5Gi` default via `MATE_SANDBOX_HOME_SIZE`) and `workspace` (`15Gi` default via `MATE_SANDBOX_WORKSPACE_SIZE`) `local-path` PVCs labelled `lolwtf.ca/ephemeral-pvc: "true"` when `MATE_SANDBOX_STORAGE_CLASS` is set, while non-interactive jobs keep `emptyDir`. `scripts/backup-coverage.sh` classifies `lolwtf.ca/ephemeral-pvc=true` claims as `sandbox` rather than Velero-backed state. Every worker sets `BUN_INSTALL_CACHE_DIR=/workspace/.cache/bun` so Bun hardlinks packages onto `/workspace/node_modules` within the same filesystem instead of duplicating them from `/home/agent/.cache`.

1. **Tier 1 (hot suspend and resume)**: When an interactive PVC-backed thread goes idle or yields its `sandboxCap` slot, `apps/mate/src/sandboxes.ts` patches `Sandbox.spec.operatingMode` to `Suspended` and extends the claim `shutdownTime`. The pod terminates while `/home/agent` and `/workspace` remain on [hotrod](../../hosts/hotrod.md). The next turn patches `operatingMode` back to `Running` and reattaches the same PVCs without overwriting uncommitted edits.
2. **Tier 2 (Garage S3 cold archive and manual checkpoints)**: `apps/mate/src/snapshot-archive.ts` streams `/home/agent` and `/workspace` over `pods/exec` into a `tar` compressed with `zstd` (falling back to `gzip`), omitting turn credentials (`.github-token`, `.mate-git-credentials`, `.gitconfig`, `.netrc`, `.kube`, `.talos`, `.ssh`, `.mate-hands*` sockets), `.mate-worktrees`, Chromium caches, and regenerable package/build caches (`~/.cache`, `~/.bun/install/cache`, `~/.npm`, `~/.cargo`, `/workspace/.cache`, `/workspace/apps/fml-derive-rs/target`, `node_modules`, `.terraform`, `.turbo`, `__pycache__`, `.venv`). Archives upload to the `crew-snapshots` bucket in Garage (`apps/mate/src/snapshot-store.ts`) via `Bun.S3Client` (`virtualHostedStyle: false`), with SHA-256 digests and git metadata stored in `mate_snapshots`.

Tier 2 captures run automatically after `MATE_SNAPSHOT_MAX_SUSPEND_MINUTES` (default 24 hours), when `MATE_SANDBOX_STORAGE_CLASS` is unset on idle/preemption, or on manual **Save** in the web workbench (`Checkpoints`). Manual **Restore** stages a thread's `active_snapshot_id` so the next worker boot restores and checksum-verifies the archive before stamping fresh turn credentials. Retention (`MATE_SNAPSHOT_RETENTION_DAYS`, `MATE_SNAPSHOT_MAX_PER_THREAD`) and thread deletion sweep both `mate_snapshots` and S3 objects.

## Worker shape

`apps/mate/src/sandbox-shape.ts` builds the worker template from the runtime, CPU and memory requests and limits, and the size limits of the `home` and `workspace` volumes. Admins edit `sandboxShape` in **Settings → Workers & Rex hosts**. The default runtime is `runc`. The Deployment lists other supported RuntimeClasses in `MATE_SANDBOX_RUNTIME_CLASSES`.

Each worker pod carries its shape in `lolwtf.ca/shape`. Shape changes update the template for new workers. A thread keeps the shape of its bound worker.

Workers clone from the git mirror named by `MATE_CHECKOUT_MIRROR`. The baseline policy admits connections to that mirror on port 9418. Profiles with GitHub access can also clone from `MATE_CHECKOUT_REPO` when the mirror is unavailable.

## Turn meter

At the end of each turn `apps/mate/src/turn-meter.ts` records a row in `mate_turn_meters`: the turn's duration, first token, tokens by kind, cost, tool count, the sandbox's source and shape, the time of each mint step, and what the sandbox used during the turn. Memory is the sandbox's current use and its peak so far, which on a reused sandbox can come from an earlier turn. `mate-hands` answers a `stats` call with the sandbox's cgroup counters (CPU, memory, peak memory, disk reads and writes) and its network counters, and the lease takes one sample when the sandbox is ready and one at turn end.

**Crew → Analytics** groups turns by start hour in UTC. CPU is the difference between samples. Memory utilization divides each turn-end reading by its cgroup limit before ranking. For older workers without a limit field, Crew uses the current limit only if the shape matches. A missing reading is not zero.

`apps/mate/src/analytics.ts` counts tokens and cost per model message, automatic model retry starts and calls per tool execution. Older turns attribute tokens to the last model and lack call detail. A child registry update replaces one summary in `mate_child_meters`. The admin report shows child totals by creation hour, separate from parent usage. It includes a web thread identifier only when the viewer has access to the chat outside member view. Messages, arguments and tool output stay out of the report.

The same record feeds `mate_turn_duration_milliseconds`, `mate_mint_step_milliseconds`, `mate_turn_sandbox_cpu_seconds`, `mate_turn_sandbox_memory_peak_bytes`, `mate_turn_sandbox_io_bytes` and `mate_turn_sandbox_network_bytes`. **Settings → Workers & Rex hosts** shows the last seven days. `bun run bench` in `apps/mate` prints percentiles by shape, profile or source from mate-db, read-only, with `MATE_BENCH_DATABASE_URL`.

Under `kata-clh`, cAdvisor sees the VM, not the guest: host memory counts every page the VM touched and disk writes through virtio-fs count as zero. The turn meter reads the guest's own counters, so compare runtimes with it.

## Model routing

When `MATE_CHAT_MODEL` is set, Personal chat uses that OpenCode Go model. Pick Codex for a new web thread without changing its agent. Other agents use `MATE_MODEL` at `MATE_THINKING` unless configured otherwise. An agent’s saved default overrides this routing for that agent, but does not override a personal web default or an explicit thread model. Voice and sidebar titles do not use the chat picker.

In **Settings → Controls**, admins choose the sidebar title and summary model, use the default order Crew shows in the picker, or turn generation off without removing existing titles. The model receives up to four cleaned user excerpts. Voice has separate controls for the turn-based assistant and, when configured, the realtime assistant. The turn-based selection takes effect without a restart; the realtime selection applies on the next connection.
The web model picker groups ChatGPT and a short list of OpenCode Go models by provider. **Make this my default** saves a preference for new web chats on your account. **Reset to profile default** follows the selected profile again. The preference does not change existing threads, calls, or jobs.

In a web thread, a model choice applies to replies you send after choosing it, including queued replies. It does not interrupt a running turn or change the thread’s default. Use the thread default in the picker to go back to its pinned model, even if that model is absent from the provider list.

Web replies show which models generate messages in each turn, in order. `mate_model_messages_total` and `mate_model_tokens_total` track completed model messages and reported token usage by model and profile. Label `direction` splits the tokens into `input` (uncached), `cache_read`, `cache_write` and `output`.

A router in `apps/mate/src/route.ts` sends requests for the configured Codex model to ChatGPT first. The fallback is `MATE_FALLBACK_MODEL` at `MATE_FALLBACK_THINKING`. If ChatGPT fails before its first text, reasoning or tool call, the router sends the same request to the fallback in the same step, so pi records no failure. pi retries an error after content. Stop, the turn timeout and a context overflow never go to the fallback.

A breaker that all threads share keeps requests off ChatGPT while it is down:

| Reason | ChatGPT stays off |
| --- | --- |
| `limit`: the usage limit | Until the reset that OpenAI gives, or 5 minutes, doubling to 2 hours |
| `auth`: OpenAI refuses the token or its refresh | Until a new token. The first refused token gets one forced rotation, which Crew tries again every 15 minutes while auth.openai.com or mate-db fails it. If chatgpt.com refuses the new token too, Crew counts itself signed out. |
| `unconfigured`: no sign-in | Until a sign-in |
| `transient`: a 5xx, a timeout, or `chatgpt.com` out of reach | 1 minute |
| `store`: mate-db cannot be read | 1 minute |
| `rejected`: any other refusal | 15 minutes, doubling to 2 hours |
| `paused`: **Pause** in web Settings or `chatgpt pause` | Until the pause ends, **Resume**, or `chatgpt resume` (persisted in `mate_settings` across restarts) |

After the wait, one request tries ChatGPT over SSE, and the other requests stay on the fallback. The breaker is in memory, so a restarted Crew tries ChatGPT first. While the fallback answers, the turn's status line starts with ↪️ and names the reason. The first turn of a `limit`, `auth`, `unconfigured` or `rejected` outage ends with one notice.

A request leaves out the other model's reasoning where it sits beside an answer or a tool call. ChatGPT's requests count at $0 in `mate_turn_cost_usd`, so the metric reflects OpenCode Go list prices, not the subscription bill. `mate_model_routes_total` counts each request by route and reason, and `mate_model_primary_failures_total` counts each request that ChatGPT itself failed, which `MateModelPrimaryFailing` reads.

## Credentials

| Credential | Where it is | Scope |
| --- | --- | --- |
| Model key | A file in Crew's pod, from Secret `mate-opencode`, read on every request | The OpenCode Go API |
| kthx engine auth | Crew's projected `ServiceAccount` token at `$MATE_KTHX_ENGINE_TOKEN_FILE` (audience `kthx-engine`; `KTHX_AGENT_TOKEN` works only without a proxy token file) | Authenticates Crew as `system:serviceaccount:mate:mate` on `/mcp`, forwarding the active agent or automation principal, role (`MATE_KTHX_ENGINE_ROLE`), and allowed apps |
| Database role | Crew's environment `DATABASE_URL`, from Secret `mate-db-app` | Owner of database `mate` |
| ChatGPT sign-in | Row `openai-codex` of table `mate_credentials` in mate-db, which Crew alone writes and rotates about every eight days | The owner's ChatGPT subscription, through `chatgpt.com/backend-api` |
| GitHub App private key | Crew's pod, from Secret `mate-github-app` | Signs token requests in Crew's pod; never enters a sandbox |
| GitHub installation token | Minted on demand by Crew via `MATE_HANDS_SOCKET` (fallback file in `$MATE_GITHUB_TOKEN_FILE` only when `credSocket` is absent) | Single-repository, minimal-permission installation token (`MATE_CREDENTIAL_TTL_SECONDS`, default 300s), actively revoked on TTL expiry and turn completion |
| Cluster token | `$KUBECONFIG`, with the contexts `offsite` and `folly` | ServiceAccount `mate-sandbox-admin`, `cluster-admin` on both clusters, for `MATE_TURN_MINUTES` plus 5 minutes |
| Cluster token (read-only) | `$KUBECONFIG`, with the contexts `offsite` and `folly` | ServiceAccount `mate-sandbox-reader`: `view` plus `clusters/base/apps/mate-sandbox-reader/` on both clusters, and GET on Prometheus and Alertmanager plus GET/POST on the Grafana query sidecar through the API server's service proxy (`clusters/base/monitoring/mate-sandbox-reader.yaml`), for 20 minutes plus 5 |
| NixOS fleet SSH key | `/home/agent/.ssh/id_rsa`, supplied per turn from the `mate-sandbox-ssh-rsa` Secret | `rowbutt` on every NixOS host (`nix/system/user.nix`), with passwordless sudo. For radiopi0, use the `pi` account. |
| talosconfig | `/home/agent/.talos/config`, from Secret `mate-sandbox-talos`, absent until the `talos-rowbutt-reader` 1Password item exists | `os:reader` on the Talos API of each cluster's nodes, which reads no file contents and changes nothing. Crew refuses a file with another role. |
| kthx deployer | On-demand scoped site token via `MATE_HANDS_SOCKET` against `KTHX_API_URL` (acting as the agent's `@kthx.dev` principal), with fallback to `mate-sandbox-kthx` GCP workload identity when `KTHX_API_URL` is unset | Deploys and manages quick sites within the principal's `site_grants` (or legacy bucket write access when `KTHX_API_URL` is unset) |
| Ring token | Sandbox environment, from Secret `mate-switchboard`, absent until the `switchboard` 1Password item exists | `POST /ring` on [Switchboard](../switchboard.md), which rings one fixed number |
| Leetify API key | A file in Crew's pod (`MATE_LEETIFY_KEY_FILE`), from Secret `mate-leetify`, read on every request | Public CS2 player and match reads on `api-public.cs-prod.leetify.com` |

The model key, the kthx agent token, the database role and the App key stay in Crew's pod. Crew reads and refreshes the ChatGPT sign-in only while `MATE_MODEL` is a ChatGPT model and mate-db has a URL and a CA. The ChatGPT sign-in stays in mate-db, which a cluster-admin sandbox reaches through Secret `mate-db-app`, so the agent can use the owner's ChatGPT account.

[Sign Crew in to ChatGPT](../../runbooks/sign-rowbutt-in-to-chatgpt.md#sign-out) has the kill switch. The files in the sandbox exist from the turn's first tool call to its end. A sandbox with the deployment binding and the kthx grant is `cluster-admin`, so it can still read every Secret in `mate`.

`MATE_CONNECT_SECRET` is unset, so a sandbox has no 1Password token. A read-only sandbox gets no GitHub token, SSH key, talosconfig, kthx deployer identity, ring token or Connect token.

The token's audience is `api`. offsite admits it for `mate-sandbox-admin` and `mate-sandbox-reader`, and folly admits the same token as `federated:system:serviceaccount:mate:<account>` through the allow-list in `clusters/<site>/talos/patches.tf`. `clusters/folly/apps/mate-sandbox/` binds the admin user to `cluster-admin` and the reader user to `view` and `mate-sandbox-reader`, and `clusters/folly/monitoring/mate-sandbox-reader.yaml` gives the reader user its monitoring proxy access. Crew writes a context for each cluster in `MATE_SANDBOX_KUBE_PEERS` from the sandbox's checkout: the API server in `clusters/<cluster>/config/cluster-topology.json` and the CA in `clusters/<cluster>/config/kubernetes-ca.pem`.

External Secrets syncs the RSA identity from 1Password. Crew checks the OpenSSH key at startup and clears the worker’s copy at turn end. The SSH client config, `sshClientConfig` in `apps/mate/src/credentials.ts`, completes a short host name with `lolwtf.ca` and reaches folly's Anchor network hosts through `MATE_SANDBOX_LAB_JUMP`. The Deployment leaves it unset, so the sandbox jumps through Crew's default, capsule. folly's firewall policy `nest_k8s_to_capsule_ssh` admits the sandbox on capsule's port 22 and nowhere else on the Anchor network. See [Routing and firewall](../../platform/network/routing-and-firewall.md).

A sandbox with the deployment binding and the kthx grant runs as ServiceAccount `mate-sandbox-kthx`, declared in `clusters/offsite/apps/mate/kthx-deployer.yaml`, through `serviceAccountName` in `apps/mate/src/sandboxes.ts`. The `MATE_KTHX_GCP_*` variables on the Deployment name the token's audience, the account and the ConfigMap. A sandbox without the kthx grant runs as the namespace default and gets none of this. The sandbox network reaches `sts.googleapis.com`, `iamcredentials.googleapis.com`, `oauth2.googleapis.com` and `storage.googleapis.com` through its web-port rule.

`jonpulsifer[bot]` is in `atlantis_users` in `clusters/offsite/apps/atlantis/policies/only-me.rego` and in `atlantis_appliers` in `clusters/offsite/apps/atlantis/policies/appliers.rego`, so its comments can plan and apply.

Grafana accepts the cluster identity through the query-only sidecar in `clusters/base/monitoring/grafana-mate/`. It supplies a Viewer identity to loopback-only auth proxy, without a password or session cookie. [Query Grafana as Crew](../../runbooks/query-grafana-as-mate.md) gives the API commands and limits.

## Network

| Pod | Egress |
| --- | --- |
| Crew | DNS, Discord, Slack, `api.github.com`, `opencode.ai`, `auth.openai.com`, `chatgpt.com`, `api.elevenlabs.io`, `api.us.elevenlabs.io` and `api-public.cs-prod.leetify.com` on 443, the API server, the OTLP collector, the `mate-db` instance on 5432, the kthx engine's web pods on 3000, the weather MCP server's pods on 8080, and the `rex`, `tallboy-rex`, and `rex-fleet` Tailscale egress proxies |
| mate-voice | DNS, Crew on 8080, `*.discord.media` on any port, `api.elevenlabs.io` on 443, and UDP 19294 to 19344 and 50000 to 65535 to the internet less the private and carrier-grade ranges |
| Sandbox | DNS; the internet on 80 and 443; every in-cluster pod but the `mate` namespace and Alertmanager (including `crew-rex` Tailscale egress proxies in `tailscale`); the API server; offsite's nodes on 22; `CILIUM_NATIVE_ROUTING_CIDR`, which holds folly's hosts and API server, on 22 and 6443. `kthx.lolwtf.ca` on 443 and the kthx engine in `spindrift` pass under these rules: the control host is on the Gateway and the engine is an in-cluster pod. |
| Read-only worker | DNS for cluster services and folly’s API server, the git mirror, the npm cache, the read-only Turborepo cache, the ephemeral test Postgres, and the Kubernetes APIs permitted by `sandbox-reader-network-policy.yaml` |
| `mate-npm-cache` | DNS and `registry.npmjs.org` on 443 |
| `mate-turbo-cache` | None (`egressDeny: all`) |
| `mate-test-db` | None (`egressDeny: all`) |

`sandbox-network-policy.yaml` declares the baseline for worker pods labelled with `lolwtf.ca/hands`, allowing `mate-git-mirror:9418`, `mate-npm-cache:4873`, `mate-turbo-cache-ro:3001`, and `mate-test-db:5432` (`NPM_CONFIG_REGISTRY`, `TURBO_API`, `DATABASE_URL`). `mate-sandbox` additionally allows `mate-turbo-cache:3000` for Turborepo remote cache writes, while `mate-sandbox-reader` keeps `mate-turbo-cache-ro:3001` read-only. The reader policy grants access to the cluster APIs, and read-only workers use the mirror for repository checkout.

The microVM isolates the kernel. Crew's ingress admits the node it runs on, for the readiness probe, the bridge's pods, for the voice link, and cloudflared's pods in `cloudflare`, through which ElevenLabs Speech Engine reaches `/speech-engine`; the edge admits ElevenLabs' addresses alone and Crew verifies the JWT.

The sandbox's policy keeps it away from `mate` and from Alertmanager, whose API takes an alert from anyone, but as `cluster-admin` and root on the nodes it can reach both on purpose.

No policy selects the `mate-db` instance or the `mate-db-backup` Job's pod. The CloudNativePG controller, Prometheus and the kubelet reach the instance, and that Job reaches Google Cloud. A sandbox reaches neither, because its egress leaves out every pod in `mate`.

## Session store

`clusters/offsite/apps/mate/database.yaml` declares `mate-db`, one Postgres instance on a `local-path` volume. Its database and owner role are both `mate`. CloudNativePG writes the role's credentials to Secret `mate-db-app` and its CA to Secret `mate-db-ca`, and Crew connects with `sslmode=verify-full` against that CA. Flux never prunes the `Cluster`, because CloudNativePG deletes the volume with it; removing the store is a deliberate delete.

`packages/pi-store-postgres/` keeps pi's sessions in tables prefixed `pi_`. Crew keeps a row per thread in `mate_threads`: its session id, its sandbox and the turn in flight, so a restarted Crew finds every open thread and continues a closed one at its next reply. `mate_slack_events` holds the Slack event ids answered in the last day.

`mate_wakes` holds each thread's pending wake. `mate_alert_groups` retains historical alert groups. `mate_automations` holds saved schedules and `mate_automation_slots` holds their dispatch records. `mate_gateway_session` holds the Discord gateway session. `mate_profile_turns` counts each automation and job profile's turns per UTC day.

`mate_credentials` holds the ChatGPT sign-in, and Crew is its only writer. A credential that Crew cannot save stays in memory, and Crew retries the write every 30 seconds. `mate_settings` holds runtime settings edited from the web admin UI (`voiceTranscripts`, `voicePrompt`, `dreamMemory`, `chatgptPausedUntil`, `maxTurnsPerThread`, `maxTurnsPerDay`, `principalLimits`, `profileLimits`). Crew keeps every session. When `MATE_SESSION_RETENTION_DAYS` is set above 0, it deletes the session of a thread closed for more than that many days.

If the store is down, Crew stays connected and tells each thread that it cannot reach its memory.

CronJob `mate-db-backup`, in `database-backup.yaml` beside it, writes a gzipped `pg_dump` to `gs://homelab-ng-mate/backups/pg/` at 05:00 Atlantic. The dump leaves out the rows of `mate_credentials`, so a restore needs a new ChatGPT sign-in. It signs in to Google Cloud as `mate-db-backup@homelab-ng` through workload identity federation, with no key. `terraform/gcp/projects/homelab-ng/mate.tf` declares that account and the bucket, which deletes a dump after 30 days. `mate-db` has no barman-cloud `ObjectStore`, because a base backup cannot leave out the credential rows.

## Fence

A `ValidatingAdmissionPolicy` in `clusters/offsite/apps/mate/fence/` denies `mate-sandbox-admin` any `pods/exec`, `pods/attach` or `pods/portforward` into `mate`, which holds Crew's credentials and every thread's sandbox. The sandbox's network policy also excludes `mate` from its in-cluster egress. Both guard against accidents, not intent: a cluster-admin sandbox is `cluster-admin`, so it can read Crew's Secrets or delete the policy. `mate-sandbox-reader` holds no `pods/exec`, `pods/attach` or `pods/portforward` anywhere.

## Turn recovery

The Turn recovery module in `apps/kthx-engine/src/web/views/mate/lib/turn-recovery.ts` owns the chat display for one visit to a thread. It reconciles history, live events and assignment snapshots. A reset discards stale history without dropping replies that arrive during the replacement read. A late read from a previous visit cannot replace a newer display. Recovery retries reads, not user actions.

Server recovery checks the Coordinator and permissions in `apps/mate/src/team-recovery.ts`. A Team turn records its author and a permission fingerprint before submission. After a restart, Crew resumes only under the same Coordinator with matching permissions and membership. A mismatch ends the interrupted turn without replay. A display name change alone does not change the author.

A Team sandbox claim and its snapshots carry a fingerprint of the Coordinator, workspace and permissions. Crew refuses to reuse a claim or restore a snapshot without a match. Changing Team membership alone does not change the workspace.

## Subagents and handoffs

The subagent lifecycle module in `apps/mate/src/subagent-lifecycle.ts` gives Coordinator tools and human controls one interface. Each adapter checks the caller. The module checks the assignment and run, admits messages with the registry update, and tracks holds, cancellation, interventions and the Coordinator’s retry budget. A failed run leaves queued instructions for review rather than submitting them again.

A background run records its handoff in the assignment registry and signals explicit waiters. It never submits input to the Coordinator. Crew watches the registry to keep the turn’s resources until its assignments settle, except for launches that explicitly opt out with `notify_on_done: false`. The Inspector reads the same registry after a reconnect.

`apps/mate/src/subagents.ts` and `apps/mate/src/handoff.ts` run durable child sessions and context handoffs inside `@earendil-works/pi-durable`. Foreground and parallel batches (`subagent_run`), persistent background children (`subagent_spawn`, `subagent_message`, `subagent_wait`, `subagent_manage`), structured `report_handoff` packets, and `handoff` session rollovers all store their state in the parent turn's runtime. `apps/mate/src/subagent-roles.ts` enforces role budgets and `grantsWithin` bounds so a child never exceeds the caller's profile or spawns nested subagents.

Same-trust writers share the thread sandbox through managed git worktrees under `/workspace/.mate-worktrees/` (`apps/mate/src/worktrees.ts`). Named peers launch in dedicated `emptyDir` pods via `KubeExecutor.ephemeralSandbox` outside `SandboxSlots`.

## Rules

- Keep one replica with `strategy: Recreate`. Two pods on Discord both reply, two on Slack each get half the events, and both write each thread's session.
- Run no second Crew against `mate-db`, such as a local run with its `DATABASE_URL`. Both would refresh the one ChatGPT token, and OpenAI refuses a refresh token spent twice. `bun run smoke` in `apps/mate` is the exception: it answers on the fallback model, and opens no thread but its own.
- Keep the probe readiness-only. `/healthz` returns 503 while Crew waits for Discord's session start limit, so a liveness probe restarts Crew and spends more of it.
- Keep `MATE_TURN_MINUTES` under 55, or Crew does not start.
- A sandbox that does not fit on the sandbox node stays `Pending` until its mint times out after five minutes. Set a sandbox cap in **Settings → Workers & Rex hosts** when that happens often.
- Keep `terminationGracePeriodSeconds` at 45 or more. On SIGTERM Crew lets running turns finish, then closes the rest, and the next pod resumes each one in a new message. A resumed command returns as interrupted, with its outcome unknown.
- Expect background processes to end with the turn, because Crew shuts `mate-hands` down at turn end.
- Bump `@earendil-works/pi-durable`, `@earendil-works/pi-ai` and `@earendil-works/chord` together, while no turn runs: `mate-db` holds sessions in pi's format, and the new version resumes any open run. pi marks `pi-durable` experimental, so read its changelog before a bump.

## Where it lives

- `apps/mate/src/crew.ts`: the process, built from its config, its clock, its cluster, its database and its chat channels, with its timers and the order it stops in
- `apps/mate/src/brain.ts`: the agent loop, one pi-durable harness per open thread
- `apps/mate/src/sandbox-lease.ts`: a turn's lease on its sandbox, and the sandbox cap
- `apps/mate/src/executor-env.ts`: pi's execution environment over the `mate-hands` stream
- `apps/mate/src/credentials.ts`: the credential files of a turn
- `apps/mate/src/sandboxes.ts`: reconciles worker templates and warm pools, and manages thread claims
- `apps/mate/src/sandbox-shape.ts`: builds the worker template from the configured shape
- `apps/mate/src/turn-meter.ts`: the turn meter and `mate_turn_meters`
- `apps/mate/src/bench.ts`: the bench report
- `clusters/offsite/apps/mate/git-mirror.yaml`: the git mirror
- `clusters/offsite/apps/mate/npm-cache.yaml`: Verdaccio pull-through npm registry cache (`NPM_CONFIG_REGISTRY`)
- `clusters/offsite/apps/mate/turbo-cache.yaml`: Turborepo remote cache (`mate-turbo-cache:3000` RW and `mate-turbo-cache-ro:3001` RO)
- `clusters/offsite/apps/mate/test-db.yaml` and `clusters/folly/apps/mate/test-db.yaml`: test Postgres (`mate-test-db:5432`) uses a disk-backed `emptyDir` for data and WAL. `max_wal_size` sets a soft checkpoint target, not a storage limit. Replacing the pod clears the test data.
- `apps/mate/src/sandbox-image.ts`: the reader of the sandbox image file
- `clusters/offsite/apps/mate/sandbox-image.yaml`: the sandbox image
- `apps/mate/src/automations.ts`: saved schedules and their dispatch ledger
- `apps/mate/src/recall.ts`: the `recall_threads` and `recall_thread` tools over `mate_threads` and `pi_entries`
- `apps/mate/profile/memory.md`: the seed for shared memory and the local pi copy
- `apps/mate/src/evals.ts` and `apps/mate/src/evals-cli.ts`: `bun run evals`, the ledger of recorded steps by model and the decision replay over `mate_threads` and `pi_entries`
- `apps/mate/src/store.ts`: the connection to `mate-db` and the `mate_threads` table
- `apps/mate/src/settings.ts`: runtime settings persistence (`mate_settings`)
- `apps/mate/src/web-admin.ts`: admin overview, Codex auth, routing and settings handlers for `/api/admin/*`
- `apps/mate/src/credential-store.ts`: the `mate_credentials` table
- `apps/mate/src/wakes.ts`: the `wake` tool, the `mate_wakes` table and the minute tick that fires wakes
- `apps/mate/src/chatgpt.ts`: the ChatGPT sign-in, the `chatgpt` commands and the keeper that refreshes the token
- `apps/mate/src/route.ts`: the router between ChatGPT and the fallback, and its breaker
- `apps/mate/src/profiles.ts`: the profiles, their grants, budgets and overrides
- `apps/mate/src/profile.ts`: the text-turn prompt tiers, including persona, runtime policy and memory
- `apps/mate/src/subagents.ts`, `apps/mate/src/subagent-roles.ts`, `apps/mate/src/handoff.ts`, `apps/mate/src/worktrees.ts`: durable subagent orchestration, role and grant bounds, session handoffs and managed git worktrees
- `apps/mate/src/mcp.ts`: the MCP bridge for custom servers, kthx and ElevenLabs
- `apps/mate/src/leetify.ts`: the Leetify Public CS API client for voice tools
- `packages/pi-store-postgres/`: pi's session storage on Postgres
- `packages/mate-hands/`: the `mate-hands` daemon, and the protocol that `apps/mate/src/executor.ts` speaks to it
- `images/mate-sandbox/Dockerfile`: the sandbox image
- `clusters/offsite/apps/mate/database.yaml`: the session store
- `clusters/offsite/monitoring/mate-rules.yaml`: alerts, tested by `mise run k8s:check-rules`
- `.github/containers.json`: the CD entries for both images

## Reference

- Decisions: [How Crew works decisions](how-it-works/decisions.md)
