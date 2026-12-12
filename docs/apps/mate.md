---
title: Crew
description: A coding and operations assistant, administered from its web app on the tailnet and reachable as a chat bot in Discord and Slack, whose tools run in a sandbox on the offsite cluster.
status: live
---

Crew is a coding and operations assistant in the kthx console, Discord and Slack. It stores each thread’s conversation in a database. The executor runs commands and file edits in the thread’s worker, a sandbox pod on the offsite [Kubernetes](../platform/kubernetes.md) cluster with a clone of this repository. A turn is one prompt and the agent's answer.

## Use it

| Channel | Address | Who can reach it |
| --- | --- | --- |
| Web (primary) | `https://kthx.<tailnet>.ts.net` and `https://kthx.lolwtf.ca` | People registered in `clusters/offsite/apps/mate/people.sops.yaml`, and the enrolled operator on `kthx.lolwtf.ca` |
| Discord | `#general` in the `homelab` server | The user in `MATE_ALLOWED_USER_IDS` |
| Slack | `#general` and `#chatops` in the Folly Mountain Laboratories workspace | The user in `MATE_SLACK_ALLOWED_USER_IDS` |

Open Crew in the kthx console to chat, join a shared thread or voice room, and view daily custodian and nightly dream threads. Select the builder profile to create a quick site and preview it beside the conversation. On Discord and Slack, mention Crew in an allowed channel to open a thread, and reply in it with no mention. Crew ignores messages from every other user.

Crew reacts 👀 on a message it has taken, and swaps the reaction for ✅, ⚠️ or ⏹️ when the turn ends, on both chat channels. On Slack the reaction needs the app's `reactions:write` scope.

Start the opening message with `+investigator` after the mention (or select a profile in the web app) to open a read-only thread. A thread keeps the profile it opened with, and Crew refuses a `+name` that is unknown, cannot open from chat, disagrees with the thread's, or is not the first word.

To stop a turn, use the web app's Stop control, Discord's Stop button, or Slack's stop control, or reply `stop`. Each also cancels the thread's pending [wake](#wakes).

Open **All sessions** in the sidebar to search the web sessions, automation, and recent Discord and Slack conversations you can access. **Workspace → Workers** shows admins which workers belong to sessions and which are available in warm pools. A ready worker can be idle between turns. Session links appear only for conversations you can access. Crew admins open **Automations** to see schedules and recent runs, pause a schedule, or run it on demand.

## Schedule a session

Open **Automations → New Automation** as a Crew admin. Give the automation a name and prompt, choose a profile within your grants, and set a daily or weekly time and time zone. Each run opens a private web session under your account and uses the automation lane. On **Automations**, edit a saved schedule to pause or resume it, use **Run now** to start a separate session, or open a recent run.

Crew checks due schedules every minute and catches up later on the same local day, not on later days. If you save a schedule after its time, it starts at the next occurrence. To replace a built-in schedule, save the replacement with **Enabled** off, pause the built-in, then enable the replacement.

## Settings and administration

Open **Settings** in the web sidebar to manage preferences and administration:

- **General** (every registered person): browser appearance, personal response instructions, and account turn limits.
- **Limits** (admins): session defaults (turns per thread and 24-hour global interactive turns), per-principal super-admin/unlimited flags and daily/thread overrides, and per-profile turn budgets (persisted in `mate-db`). Principals carrying `jonathan@pulsifer.ca` (and `operator` passkey sessions through `kthx-proxy`) default to super-admin with no turn limits.
- **Connections** (admins): OpenAI Codex / ChatGPT device-code sign-in, connection test, sign-out, model routing status, fallback pause/resume, and OpenCode Go provider status. [Sign Crew in to ChatGPT](../runbooks/sign-rowbutt-in-to-chatgpt.md) and [Operate the Crew model fallback](../runbooks/operate-the-rowbutt-model-fallback.md) have the steps.
- **Controls** (admins): a toggle for Discord voice transcript copying and editors for shared memory and the realtime voice persona (persisted in `mate-db`).
- **Worker config** (admins): worker shape, concurrency caps, and turn metrics.
- **Channels** (admins): live status for the web interface, Discord and Slack channels, database, GitHub App, MCP servers, and concurrency limits.

Chat commands (`chatgpt login`, `chatgpt status`, `chatgpt logout`, `chatgpt pause [minutes]` and `chatgpt resume`) remain available on Discord and Slack as a fallback while `MATE_MODEL` is a ChatGPT model; otherwise the model answers them as prompts.

## Personal instructions

Open **Settings → General** in the web sidebar to view or edit your response preferences. Crew uses them on the web and for the Discord and Slack accounts linked to your household profile. Preferences apply to interactive turns and private voice calls under the current profile's permissions.

In a Crew thread on Discord or Slack, send `instructions set` followed by the full text to replace your saved preferences. On a private web or Discord call, say “Crew, instructions set” followed by the text. Use `instructions clear` to remove them.

Paste a screenshot into the web composer or attach it with the paperclip. A web message accepts one PNG, JPEG, or WebP image up to 4 MiB. The selected chat model receives the image, and it stays in the owner's thread history. Slack replies still accept only text from the web composer.

Web chat and settings follow the browser's Back and Forward buttons. Unsent text stays with its chat or the personal instructions form in the same browser tab. Send a follow-up during a turn to queue it on Crew; changing views does not stop or remove an accepted follow-up.

Send a message to reopen a closed web chat while its history is still available. Choose the **Chat model** before sending the first message of a new chat. That choice stays with the thread and does not change the separate model that talks on calls.

The **Voice** switcher selects which ElevenLabs voice speaks on browser calls, configured through `MATE_VOICES` in `clusters/offsite/apps/mate/deployment.yaml` (entries formatted as `id:Label=voiceId`). You can switch voices from the web switcher before or during a call, use `/voice` or `/join voice:` on Discord, or ask live during a web or Discord voice call and Crew calls `switch_voice` to swap immediately mid-conversation. Without an explicit selection, browser calls use the person's voice or `MATE_WEB_VOICE_ID`. The switcher marks the voice in use. While Crew is in a Discord voice call, the session page carries a live banner naming the voice, and the switcher shows that voice and stays disabled, since the web cannot change a Discord call's voice.

Start a web call from an existing web thread to continue with its recent conversation. If you hang up and call back in the same thread while a voice task runs, Crew can report the result on the new call.

## Profiles

A profile sets what a thread may do. `apps/mate/src/profiles.ts` declares them, and Crew refuses to start with a bad one.

| Profile | Mode | Started by | Cluster identity | Other access | Budget |
| --- | --- | --- | --- | --- | --- |
| `operator` | interactive | The owner's mention | `mate-sandbox-admin` | Everything in [What the agent can do](#what-the-agent-can-do) | The process limits, and the shared interactive day |
| `builder` | interactive | A household member within their profile grants | None | Native quick-site tools | See `apps/mate/src/profiles.ts` |
| `custodian` | job | The daily check | `mate-sandbox-admin` | As `operator` | 10 turns a UTC day of its own |
| `investigator` | interactive | A mention starting `+investigator` | `mate-sandbox-reader`, read-only on both clusters | GET on Prometheus and Alertmanager, Grafana queries, and the `weather_*` tools | 20-minute turns, 10 a thread, and the shared interactive day |
| `responder` | job | An Alertmanager notification (inactive) | As `investigator` | As `investigator` | 20-minute turns, 10 a thread, 30 a UTC day of its own |
| `dreamer` | job | The nightly dream | None | Repository reads and the `recall_*` tools | 30-minute turns, 5 a thread, 5 a UTC day of its own |

- Interactive: the owner's threads, which share the turn slots and the daily count.
- Automation: a trusted trigger's thread, which runs one turn at a time and closes after 30 quiet minutes.
- Job: an automation thread that releases its sandbox and closes when its turn ends.

## Daily custodian

Crew starts a daily homelab check at 18:00 `America/Halifax`. The web thread appears under **Automations**. The surface is set by `MATE_CUSTODIAN_CHANNEL` (`web`, or an allowed Slack channel ID) in `clusters/offsite/apps/mate/deployment.yaml`. It checks the clusters, Flux, alerts, backups, hosts and PR status. The report opens with a numbered list of what needs the owner, each with the reason, its evidence and a proposed action.

It then lists what Crew fixed, with PR links, and any check it could not run. A day with nothing for the owner and nothing fixed is one line. The assignment can fix clear problems through branches and PRs and merge understood PRs once required checks pass and reviews do not block.

It does not bypass protections, make live infrastructure changes by hand or apply Atlantis plans without the owner's approval. It runs under the `custodian` profile in job mode, with operator's access and 10 turns a UTC day of its own.

Crew records the day and thread identifier in `mate-db` and posts the assignment into the thread. The thread's row is the attempt, so a refused or failed check is said once in its thread, and a reply runs it again. A reply to the report, such as `fix 2`, runs a `custodian` turn with the report in its session.

Each reply is its own job turn: it counts toward the 10 a day and runs in a new sandbox that Crew releases when it ends, so work left uncommitted does not reach the next reply. Crew releases the sandbox when the report is done.

A restart resumes an interrupted turn. `apps/mate/src/custodian.ts` owns this schedule; toggle it in **Automations** in the web app, or unset `MATE_CUSTODIAN_CHANNEL` to disable it at boot.

## Alert responder

Both clusters' Alertmanagers post directly to Slack `#alerts` through `clusters/base/monitoring/alertmanager-slack.yaml`. Mention the bot in a reply to an alert and include your request: the mention opens an `operator` turn in that alert's thread, with the access to investigate and make a fix through GitOps. A reply without a mention does not open a turn until Crew owns the thread. [Alerting](../platform/observability/alerting.md) describes the route.

The read-only webhook responder in `apps/mate/src/responder.ts` is inactive: `MATE_RESPONDER_CHANNEL` is unset and no Alertmanager selects a `mate` receiver. The `responder` profile remains available for existing alert threads.

## Memory and dreams

Crew stores shared memory in its database and uses it in every profile. **Settings → Controls → Shared memory** lets admins edit the Markdown; save only durable facts, not instructions, credentials or private details. Until the first save, Crew uses the seed in `apps/mate/profile/memory.md`. Local pi still reads that file from its checkout and does not sync with the web editor.

Each night at 03:00 `America/Halifax`, Crew opens a dream thread that appears under **Automations**. The dreamer reads threads active since the previous dream, or the last 24 hours on the first run and at most 7 days after a gap. It suggests memory changes as a Markdown draft and lists skill or docs corrections separately. It does not save changes, open pull requests or post to Slack.

Reply in the dream thread to refine a draft, then edit or paste the facts worth keeping into **Shared memory** and save. The dreamer has no GitHub, cluster, host, 1Password or phone access. Toggle the job or run it on demand in **Automations**. Set `MATE_DREAMS_CHANNEL` to `web` to enable the job at boot or leave it unset to disable it.

Under `operator` and `dreamer`, the `recall_threads` tool lists Crew's threads whose last message falls in a window of at most 30 days, newest first, with each thread's key, profile, turns and opening ask, and `recall_thread` reads one as a transcript: the owner's messages, Crew's replies, its tool calls and their results, each with anything shaped like a secret redacted and then clipped, in pages of 24,000 characters.

The tools read `mate-db` from Crew itself; no sandbox reaches the database. A dream thread never appears in a listing. `apps/mate/src/recall.ts` owns them.

## Wakes

Under `operator` and `custodian`, the agent's `wake` tool continues the thread later in a new turn. A wake fires after 5 to 1,440 minutes. A wake for a pull request fires once the PR is merged or closed, or every GitHub Actions run on its head has finished, or at the deadline. Crew polls GitHub each minute with the App's token and spends no model turn while it waits.

It reads Actions runs only, not Atlantis's status, and a head with no run 15 minutes after the wake was set counts as finished. A thread holds one wake, and a new one replaces it. Crew posts `⏰` lines when a wake is set, when it fires and when it is cancelled.

The woken turn runs as a reply from whoever set the wake, so it counts toward the same limits. Replies leave the wake pending. `apps/mate/src/wakes.ts` owns this, with the rows in `mate_wakes`.

## What the agent can do

The agent runs every command without approval. The allowlist in [Use it](#use-it) is the only gate on what it can do. Under `operator` and `custodian` it has this access. The read-only cluster token row in [How Crew works](mate/how-it-works.md#credentials) gives `investigator`'s.

| Access | Scope |
| --- | --- |
| Repository | `main`, with `AGENTS.md` and the repository skills |
| GitHub | Pushes branches, opens pull requests and merges the pull requests it opened once their required checks pass, as `jonpulsifer[bot]`. The [daily custodian](#daily-custodian) assignment's own merge rule replaces that limit with pull requests it understands. The system prompt sets these limits; the token can merge any pull request. Its comments can plan and apply OpenTofu changes through Atlantis. |
| offsite and folly clusters | `cluster-admin` on both, through the contexts `offsite` and `folly` |
| Hosts | SSH as `rowbutt`, the host user for Crew, which has passwordless sudo on every NixOS host. It reaches both sites' nodes, and folly's Anchor network hosts through capsule. weatherpi4 and oldboy have no route from the sandbox. |
| Internet | Every host on ports 80 and 443 |
| [kthx](kthx.md) | Quick sites, through the `kthx` CLI on `kthx.lolwtf.ca`; a sandbox deploys as the Google service account `kthx-deployer`, through a federated ServiceAccount token. Built apps, through the `kthx_*` tools that Crew bridges from the kthx MCP server, when Secret `mate-kthx-agent` holds an agent token. |
| Weather | Canadian weather and the family Tempest stations, through the `weather_*` tools that Crew bridges from the [Weather API](weather.md) at `MATE_WEATHER_MCP_URL`. The server takes no token. |
| Phone | Rings the owner's cell through [Switchboard](switchboard.md) with a one-line reason, and sends the mission caller, in the owner's voice, after an allow-listed family member with a word to get out of them; Switchboard fixes the numbers and caps the calls. |
| Memory | Shared memory from `mate-db` in the system prompt, and the `recall_threads` and `recall_thread` tools over Crew's own threads in `mate-db` ([Memory and dreams](#memory-and-dreams)) |

[The fence](mate/how-it-works.md#fence) keeps `pods/exec` out of `mate`, which holds Crew's own credentials and every sandbox. It guards against accidents only: as `cluster-admin` and root on the hosts, the agent can read Crew's Secrets or remove the fence.

## Limits

- A turn runs at most 45 minutes. A thread has 30 turns, and all interactive threads share 120 in a rolling day. An investigator turn runs at most 20 minutes, with 10 per thread.
- At most two interactive turns run at once, and other threads wait in a queue. Automation and job profiles run one turn at a time and have their own daily caps in `mate-db`.
- At most two threads hold a sandbox at once. A turn that needs one takes the sandbox of a thread idle for 5 minutes, which deletes that thread's uncommitted work, or waits. An automation turn never takes an interactive thread's sandbox, but it can take a free one, so while the custodian runs the owner's threads share one fewer.
- An investigator reads pod logs with `kubectl logs` and searches retained logs and metrics through [Grafana](../runbooks/query-grafana-as-mate.md). Direct VictoriaLogs access stays blocked.
- Credentials and background processes last only for the turn. A [wake](#wakes) is the way back to a thread later.
- After 30 quiet minutes, Crew deletes the sandbox with any uncommitted work and archives the Discord thread. Crew keeps the conversation, so a reply continues it in a new sandbox, across restarts too.
- Slack retries a message for about six minutes, so one sent while Crew is down for longer gets no answer.
- Discord does not replay a message sent while Crew is disconnected, so it gets no answer and nothing counts it.
- The agent sees a file on a message only as its name, type and size.

## How it works

Crew is one Bun process, and its ingress admits only the node it runs on and Alertmanager. It runs the agent loop on pi, a TypeScript agent library, against the model in `MATE_MODEL` on the owner's ChatGPT subscription. When ChatGPT cannot answer, the OpenCode Go model in `MATE_FALLBACK_MODEL` answers, and Crew holds its key.

It keeps each thread's session in the Postgres database `mate-db`, the [session store](mate/how-it-works.md#session-store), with a nightly dump. The first tool call of a turn leases the thread's `Sandbox`, which the agent-sandbox controller runs on [hotrod](../hosts/hotrod.md), the sandbox node, and writes the short-lived GitHub and cluster tokens and the `rowbutt` SSH key that its profile grants into it.

A turn that only talks creates no sandbox. If Crew restarts mid-turn, it resumes the turn in a new message. [How Crew works](mate/how-it-works.md) has the details.

## Evals

Each recorded step in the session store names the model that answered it, so `bun run evals` in `apps/mate` reads what the turns show about each model: steps, tool calls, failed tools, errors, the median time to a step and the cost. With `--model` it replays the recorded tool decisions against a candidate model, with the recorded context in front of it, and scores whether the candidate picked the same tool and the same action; it measures agreement with the recorded model one step at a time, not correctness.

It reads `mate-db` alone and never Crew's ChatGPT sign-in. [Evaluate the Crew models](../runbooks/evaluate-the-rowbutt-models.md) has the steps, and `apps/mate/src/evals.ts` owns the scoring.

## Operate

| Alert | Meaning | Runbook |
| --- | --- | --- |
| `MateGitHubCredentialBroken`, `MateGitHubTokenMintFailing` | Crew cannot mint GitHub tokens, so sandboxes cannot push | [Repair the Crew GitHub credential](../runbooks/repair-the-rowbutt-github-credential.md) |
| `MateChatGPTSignedOut`, `MateChatGPTTokenNotRefreshing` | Crew holds no working ChatGPT sign-in, or its token refreshes keep failing | [Sign Crew in to ChatGPT](../runbooks/sign-rowbutt-in-to-chatgpt.md) |
| `MateModelPrimaryFailing` | ChatGPT fails Crew's requests for a reason other than its usage limit or the sign-in, so the fallback model answers | [Operate the Crew model fallback](../runbooks/operate-the-rowbutt-model-fallback.md) |
| `MateStoreFailing`, `MateDatabaseDown`, `MateDatabaseVolumeFilling`, `MateDatabaseBackupFailing` | Crew cannot reach the session store, or the store is down, past 80% of its volume, or has no dump from the last 36 hours | [Operate Postgres](../runbooks/operate-postgres.md) |

The other alerts are in `clusters/offsite/monitoring/mate-rules.yaml`, and each `description` names its fix.

To take Crew off the web, Discord and Slack, set `replicas` to `0` in `clusters/offsite/apps/mate/deployment.yaml`. To keep turns off ChatGPT for a window, pause ChatGPT in **Settings → Connections** in the web app (persisted in `mate_settings` across restarts), or set `MATE_MODEL` to the fallback's model and `MATE_FALLBACK_MODEL` to `none`, as [Operate the Crew model fallback](../runbooks/operate-the-rowbutt-model-fallback.md) says.

To disable GitHub, cluster, host, Talos API or phone access, unset `MATE_GITHUB_APP_ID`, `MATE_SANDBOX_KUBE_SA`, `MATE_SSH_KEY_FILE`, `MATE_TALOSCONFIG_FILE` or `MATE_SWITCHBOARD_URL`. To disable read-only cluster access, unset `MATE_SANDBOX_KUBE_READER_SA`. To keep the agent off folly, unset `MATE_SANDBOX_KUBE_PEERS`. Alert notifications go directly through the `slack` receiver selected by each cluster's `kube-prometheus.yaml`.

The inactive webhook responder reads the bearer from `mate-alertmanager` in `mate`; the selected Slack route uses the Crew Slack bot token instead. Rotate that token through the `mate-slack` item and the `alertmanager-slack` ExternalSecret on both clusters. To disable kthx quick sites or built apps, unset `MATE_KTHX_ORIGIN` or `MATE_KTHX_MCP_URL`, and unset `MATE_KTHX_GCP_AUDIENCE` to deploy without the Google identity.

To disable the weather tools, unset `MATE_WEATHER_MCP_URL`. [Connect an agent to kthx](../runbooks/connect-an-agent-to-kthx.md#give-crew-a-token) gives Crew its built-apps token. [Rotate the Crew Slack token](../runbooks/rotate-the-rowbutt-slack-token.md) replaces the Slack App-Level Token when Crew warns that Slack splits its events.

> [!WARNING]
> An image from before profiles runs every thread as operator. It never sees a read-only sandbox (`lolwtf.ca/minted-by=mate-reader`, its own name), but a reply in an investigator thread runs as operator in a fresh operator sandbox. Before rolling back, delete the read-only sandboxes with `kubectl --context offsite -n mate delete sandboxes -l lolwtf.ca/minted-by=mate-reader` and leave investigator threads closed.

## Reference

- Source: `apps/mate/`, `images/mate-sandbox/`, `packages/mate-hands/` and `packages/pi-store-postgres/`
- Memory seed: `apps/mate/profile/memory.md`
- Manifests: `clusters/offsite/apps/mate/`, and the alert route in `clusters/base/monitoring/alertmanager-slack.yaml`
- Items in the `homelab` vault: `mate alertmanager token`, the bearer Alertmanager's posts carry
- Images: `ghcr.io/jonpulsifer/mate`, `ghcr.io/jonpulsifer/mate-sandbox`
- Decisions: [Crew decisions](mate/decisions.md)
