---
title: Crew
description: A coding and operations assistant for the household in the kthx console and Discord.
status: live
---

Crew is the household's coding and operations assistant. A thread keeps the conversation. A turn is one prompt and the agent's answer.

## Use it

| Channel | Address | Who can reach it |
| --- | --- | --- |
| Web | `https://crew.kthx.dev/mate` (`10.89.0.69`) | Enrolled household members with a passkey on LAN, Site Magic or the tailnet |
| Discord | `#general` in `homelab` | `MATE_ALLOWED_USER_IDS` |

Choose Personal chat or a named [agent](#agents). In Discord, mention Crew to start a thread. Put `+agent-id` immediately after the mention to choose a target. Reply without a mention. A thread keeps its target.

- Search All sessions by repository or PR number. If a shared chat is read-only, choose Fork chat to continue privately.
- Paste or attach PNG, JPEG or WebP images on the web, up to 4 MiB combined. The model receives them and the thread retains them.
- Send a follow-up during a turn to queue it. Changing views leaves it queued.
- Choose Stop or reply `stop` to cancel the turn and pending [wake](#wakes). Crew checks Stop and Reply permissions separately.

## Preview audio

In a private web chat, the Audio icon appears beside Sites when the agent attaches an MP3. Select it to preview the takes in this chat. Type `/audio` to open your private library, find older MP3s in this chat or upload an MP3 up to 4 MiB and 10 minutes long.

Seek, compare two takes with A/B or download a take. Saved takes appear in your library across private chats. Deleting the original thread deletes its takes. Shared chats have no audio panel. Crew does not send preview audio to the model.

Crew accepts up to four embedded MP3 blocks per ElevenLabs result and never fetches audio URLs. In an authorized studio chat, ask to listen by radio inbox ID. A pending proposal replaces the Audio icon with a radio icon. Select Review radio programming to inspect the proposal. Publishing or rolling back requires explicit owner confirmation. Each proposal expires after 30 minutes.

## Schedule a session

Admins open Agents → Automations → New Automation. Choose a named agent, prompt, schedule and time zone. A model override applies to scheduled and manual runs. Run now opens a separate private session.

## Settings and administration

- Access tiers map `MATE_OWNER_LOGIN` and registered admins to `owner`, `*@pulsifer.ca` passkey logins (`MATE_MEMBER_DOMAINS`) to `member`, and other enrolled logins to `guest`. See [Access tiers](mate/how-it-works.md#access-tiers).
- Models & routing shows provider health, fallback controls and title generation. Policies & guardrails contains standing instructions and links to the template for new assistants. Changes to the template do not overwrite anyone’s personal copy.
- Voice & channels shows channel status and tool connections. Admins use Agents → Voice for the shared realtime persona, voice models, Discord name and transcript copying. Conversation tuning applies to new ElevenLabs realtime sessions in the browser and Discord, not turn-based calls or device speakers. Speech interrupts replies by default. End of turn uses semantic detection, not a silence timer: private calls start at balanced and shared Discord waits longer. Pace and reply length guide the model without hard limits. Save tuning and persona separately. Use Test voice to try both drafts with your microphone and a browser voice. Stop the test before trying new edits. Tests use realtime audio without saving the persona, creating a chat, running tools or joining Discord.
- Analytics shows [worker usage](mate/how-it-works.md#turn-meter), tokens, tools and costs. ChatGPT estimates use API rates, not subscription charges.

Crew reaches MCP tool servers through standalone `agentgateway` at `http://agentgateway.agentgateway.svc.cluster.local:3000/mcp` using a projected ServiceAccount token (`audience: agentgateway`). The gateway exposes `weather_*` tools on both clusters and `kthx_*` tools on Old School for the `mate` ServiceAccount. Toggle MCP tools per custom agent or per chat thread within those grants.

For [ElevenLabs](elevenlabs.md), the owner connects on `crew.kthx.dev` and saves a tool selection. Both the connection and the agent must allow each tool. Generations spend workspace credits.

## Personal SOUL.md

Edit your preferences under Settings → My assistant. Use Preview to check the Markdown before saving. If instructions change elsewhere, copy any edits you want to keep before reloading. Personal chat and private calls share this copy across linked accounts. In Discord, `instructions set` followed by text replaces the preferences section. `instructions clear` removes it.

Choose a chat model separately from the [call voice](mate/how-it-works.md#voice). Start a browser call from a web thread to continue its conversation.

## Agents

Personal chat uses your access tier, instructions and private memory. Choose a named custom agent for focused prompts, model defaults and tool toggles.

In Agents → Agent Builder, configure a custom agent with its access tier (`Owner` or `Member`, defaulting to `Owner`), model, instructions, communication preferences, delegation roles and tool/MCP selections. Changes apply immediately on save. Before deletion, reassign sites and remove dependencies. Deletion reserves the ID and preserves chats.

## Alerts

Ask Crew to check [active alerts](../platform/observability/alerting.md). Include the cluster and alert name.

## Context Inspector

Open Context for the latest turn or select a reply's context ring. Counts show available skills and tools, not execution or credentials. Checkpoints and Runtime describe the worker.

## Scoped memory

Open Settings → Privacy & memory to review, add, edit, pause or delete private memories. Crew uses active memories only in your own unshared personal web chat. Type `/remember` followed by a fact in personal web chat to queue your exact text for review instead of sending it to the model. Approve or dismiss each suggestion in Privacy & memory. Your original private note stays together and keeps its pause state. Pause or deletion does not change earlier replies, conversation history or a turn in progress.

Admins can edit agent notes. Anyone using an agent can receive answers informed by its note. Forget note leaves earlier replies intact.

## Shared memory

Admins edit shared lab memory under Settings → Shared knowledge. Deployment agents use it. Save durable facts, not credentials, instructions or private details. [Recall](mate/how-it-works.md#recall) reads conversations separately.

## Subagents

A Coordinator with delegation access assigns work to [subagents](mate/how-it-works.md#subagents-and-handoffs). Configure roles in Agent Builder. Choose Inspector in the Workbench or type `/inspect`. What’s active shows the chat identity, controls and latest model snapshot, not grants. In a private chat, expand Private memory & base tool exclusions to see whether the model receives your memory and which base tools the profile omits. Only the chat owner sees these details live. History and replay show unknown. Assignments shows active work first, with routine results under History. Review transcripts, handoffs and costs there.

- Use `/steer` to redirect an active run. A follow-up waits for the run to end.
- Hold tools blocks new calls, not running calls, charges or timeouts. Resume tools checks permissions again.
- Stop unconfirmed means delivery is uncertain. Stopping blocks new work. Stopped ends execution without reversing effects. Stop entire Turn also cancels other assignments and the wake.
- After failure, check effects and unsent messages. Queued messages do not carry over. Include any needed instructions in Preview retry, then choose Confirm retry. Retrying continues the conversation and can repeat actions or costs. The Coordinator can retry once. Further retries require a human. Stopped assignments cannot restart.

## Wakes

Ask an authorized agent to resume in 5 to 1,440 minutes. Each thread holds one wake. A new wake replaces it. Replies leave it pending.

A PR wake can fire earlier on merge, closure or completion of GitHub Actions. If no runs appear within 15 minutes, Crew treats the checks as complete. Check Atlantis separately.

## What the agent can do

> [!WARNING]
> Commands run without an approval prompt. Owner turns can mutate workload namespaces on both clusters under `mate-sandbox-lab` and use passwordless sudo through `rowbutt`. [Cluster guard](mate/how-it-works.md#cluster-guard) blocks mutations in protected system namespaces, control resources in `crew` and cluster-scoped infrastructure objects.

GitHub permissions can allow merges and Atlantis applies. Require explicit authorization for production deploys and merges. Instructions cannot restrict a token.

Other grants cover [kthx](kthx.md) sites and apps, [weather](weather.md), [UniFi network inspection](../runbooks/inspect-the-unifi-network.md) via the Agent Sandbox vault, read-only Talos inspection and [Switchboard](switchboard.md) calls. Switchboard limits destinations and calls.

### Screenshots of app previews

The sandbox includes headless Chromium. With the app running on port 3000, capture its local preview:

```bash
profile=$(mktemp -d)
timeout 30s chromium --headless --no-sandbox --disable-dev-shm-usage \
  --user-data-dir="$profile" --window-size=1440,900 \
  --screenshot=/tmp/preview.png http://127.0.0.1:3000/
rm -rf "$profile"
```

Use `attach_image` with `/tmp/preview.png` to share the result with thread readers. Use this command only for trusted local pages. `--no-sandbox` disables Chromium's page isolation.

## Limits

- `MATE_TURN_MINUTES` limits a turn to 45 minutes. Check Settings for thread, daily and worker limits.
- Background processes end with the turn. Save work outside the worker before it expires. [Checkpoints](mate/how-it-works.md#workspace-snapshots) exclude subagent worktrees.
- After a restart, inspect the effects of interrupted commands before retrying.

## How it works

![Crew architecture across Old School, Folly, agentgateway, and Agent Substrate](../assets/crew-architecture.svg)

Crew keeps conversations in [Postgres](mate/how-it-works.md#session-store). The first workspace tool leases an Agent Substrate actor on Old School (`WorkerPool/crew`, gVisor). [How Crew works](mate/how-it-works.md) covers [MCP routing](mate/how-it-works.md#mcp-gateway), credentials and recovery.

## Operate

| Alert | Runbook |
| --- | --- |
| `MateGitHubCredentialBroken`, `MateGitHubTokenMintFailing` | [Repair the GitHub credential](../runbooks/repair-the-rowbutt-github-credential.md) |
| `MateChatGPTSignedOut`, `MateChatGPTTokenNotRefreshing` | [Sign in](../runbooks/sign-rowbutt-in-to-chatgpt.md) |
| `MateModelPrimaryFailing` | [Operate the fallback](../runbooks/operate-the-rowbutt-model-fallback.md) |
| `MateStoreFailing`, `MateDatabaseDown`, `MateDatabaseVolumeFilling`, `MateDatabaseBackupFailing` | [Operate Postgres](../runbooks/operate-postgres.md) |

Set `assistant.replicas` to `0` in `clusters/offsite/apps/crew/helm-release.yaml` to stop chat.

> [!WARNING]
> Do not roll back to an image that ignores stored agent IDs. It can run a restricted thread under the deployment identity.

## Reference

- Source: `apps/mate/`, `images/mate-sandbox/`, `packages/mate-hands/` and `packages/pi-store-postgres/`
- Manifests: `clusters/offsite/apps/crew/`, `clusters/offsite/agent-substrate/workers/workerpool-crew.yaml`, `clusters/offsite/agentgateway/` and `clusters/folly/agentgateway/`
- [Deckhand](../runbooks/connect-deckhand.md) and [kthx access](../runbooks/connect-an-agent-to-kthx.md#give-crew-a-token)
