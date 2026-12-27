---
title: Crew
description: A coding and operations assistant for the household in the kthx console and Discord.
status: live
---

Crew is the household's coding and operations assistant. A thread keeps the conversation. A turn is one prompt and the agent's answer.

## Use it

| Channel | Address | Who can reach it |
| --- | --- | --- |
| Web | `https://kthx.<tailnet>/mate` or `https://kthx-folly.<tailnet>/mate` | [Registered people](../runbooks/add-a-person-to-mate.md) on the [tailnet](../hosts/index.md#reach-a-host) |
| Web | `https://kthx.lolwtf.ca/mate` | The enrolled owner |
| Discord | `#general` in `homelab` | `MATE_ALLOWED_USER_IDS` |

Choose Personal chat, a named [agent](#agents) or a [Team](#teams). In Discord, mention Crew to start a thread. Put `+agent-id` or `+team:team-id` immediately after the mention to choose a target. Reply without a mention. A thread keeps its target.

- Search All sessions by repository or PR number. If a shared chat is read-only, choose Fork chat to continue privately.
- Paste or attach PNG, JPEG or WebP images on the web, up to 4 MiB combined. The model receives them and the thread retains them.
- Send a follow-up during a turn to queue it. Changing views leaves it queued.
- Choose Stop or reply `stop` to cancel the turn and pending [wake](#wakes). Crew checks Stop and Reply permissions separately.

## Preview audio

In a private web chat, the Audio icon appears beside Sites when the agent attaches an MP3. Select it to preview the takes in this chat. Type `/audio` to open your private library, find older MP3s in this chat or upload an MP3 up to 4 MiB and 10 minutes long.

Seek, compare two takes with A/B or download a take. Saved takes appear in your library across private chats. Deleting the original thread deletes its takes. Shared chats have no audio panel. Crew does not send preview audio to the model.

Crew accepts up to four embedded MP3 blocks per ElevenLabs result and never fetches audio URLs. In an authorized studio chat, ask to listen by radio inbox ID. A pending proposal replaces the Audio icon with a radio icon. Select Review radio programming to inspect the proposal. Publishing or rolling back requires explicit owner confirmation. Each proposal expires after 30 minutes.

## Open a Rex terminal

The owner needs agent management access. Open Terminal, choose a host and start or resume a session. Auto tries a direct Tailscale connection for Rex and Tallboy and uses the server for fleet hosts. Detach leaves the shell running.

Open `https://crew.kthx.dev` on a device signed in to Tailscale as the owner. Select Direct to test without fallback. On fleet hosts, [Tailscale Serve](../platform/network/remote-access.md#grants) passes the connection to the login server. The owner's Rex user service checks the browser origin.

WSL keeps the running Rex service across upgrades. After an origin change in `nix/images/wsl.nix`, save your work before `systemctl --user restart rex`. A restart ends active sessions. [Windows](../hosts/tallboy.md#quirks) has separate service flags.

Set the default under Settings → Workers & Rex hosts. Disabling a host here leaves network permissions intact.

In a private owner chat, `/rex <command>` or `/rex @<host> <command>` submits one line to a fresh shell. Check Terminal for output. Crew receives none. Keep secrets out of the command because it stays in chat history.

## Schedule a session

Admins open Agents → Automations → New Automation. Choose a named agent, prompt, schedule and time zone. A model override applies to scheduled and manual runs. Run now opens a separate private session.

Superadmins can [run workflows](../runbooks/run-crew-workflows.md). Publishing a version does not start it. The owner can [follow and verify a delivery](../runbooks/verify-a-crew-delivery.md) across runs.

## Settings and administration

- In People & Access, the [installation owner](kthx/security.md#household-console) selects one person to review grants, change access or check recent changes. Reload after a conflict and review the current grants before saving. Superadmins can use all agents. Removing that role restores the person’s individual grants.
- Models & routing shows provider health, fallback controls and title generation. Policies & guardrails contains standing instructions and links to the template for new assistants. Changes to the template do not overwrite anyone’s personal copy.
- Voice & channels shows channel status and tool connections. Admins use Agents → Voice for the shared realtime persona, voice models, Discord name and transcript copying. Conversation tuning applies to new ElevenLabs realtime sessions in the browser and Discord, not turn-based calls or device speakers. Speech interrupts replies by default. End of turn uses semantic detection, not a silence timer: private calls start at balanced and shared Discord waits longer. Pace and reply length guide the model without hard limits. Save tuning and persona separately. Use Test voice to try both drafts with your microphone and a browser voice. Stop the test before trying new edits. Tests use realtime audio without saving the persona, creating a chat, running tools or joining Discord.
- Analytics shows [worker usage](mate/how-it-works.md#turn-meter), tokens, tools and costs. ChatGPT estimates use API rates, not subscription charges.

Crew reaches MCP tool servers through standalone `agentgateway` at `http://agentgateway.agentgateway.svc.cluster.local:3000/mcp` using a projected ServiceAccount token (`audience: agentgateway`). The gateway exposes `weather_*` tools on both clusters and `kthx_*` tools on Old School for the `mate` ServiceAccount.

For [ElevenLabs](elevenlabs.md), the owner connects on `kthx.lolwtf.ca` and saves a tool selection. Both the connection and the agent must allow each tool. Generations spend workspace credits.

## Personal SOUL.md

Edit your preferences under Settings → My assistant. Use Preview to check the Markdown before saving. If instructions change elsewhere, copy any edits you want to keep before reloading. Personal chat and private calls share this copy across linked accounts. In Discord, `instructions set` followed by text replaces the preferences section. `instructions clear` removes it.

Choose a chat model separately from the [call voice](mate/how-it-works.md#voice). Start a browser call from a web thread to continue its conversation.

## Agents

Personal chat uses your authorization, instructions and private memory. Choose a named agent for shared editing. The Agents inspector shows whether you can chat with it. Editing an agent does not assign it to you.

The installation owner manages Personal chat repositories under Settings → Voice & channels. Sign in with the owner login, refresh the GitHub App list, choose Read, Triage or Contribute, then save. Discovery grants nothing. Choose No access to revoke a grant. Changes apply on the next turn, including in open chats, without changing the checkout. Actions write requires Contribute on the checkout and [deployment approval](mate/how-it-works.md#agents).

In Agents → Agent Builder, managers choose a persona, model, tools and [skills](mate/how-it-works.md#scoped-skills-and-repository-trust).

- A new agent goes live immediately. For existing agents, Save draft and restoring a version leave live behavior unchanged until Publish. Library links copy settings, not permissions.
- Playground and Replay send test content to the selected provider and can incur charges. Redact sensitive text first. Neither runs tools.
- Choose GitHub permissions per repository. Discovery grants nothing. Save work before changing repositories, skills or setup scripts. These changes can replace the checkout.
- Select all tools includes hidden search results, but excludes future tools. All including future tracks changes. Individual owner grants for kthx and ElevenLabs require private owner web chats.
- Before deletion, reassign sites and remove dependencies. Deletion clears version history but reserves the ID and preserves chats.

## Alerts

Ask Crew to check [active alerts](../platform/observability/alerting.md). Include the cluster and alert name.

## Context Inspector

Open Context for the latest turn or select a reply's context ring. Counts show available skills and tools, not execution or credentials. Checkpoints and Runtime describe the worker.

## Teams

In Agents → Team Builder, choose a Coordinator and members from the roster. Save a draft, preview it and publish. Membership grants no permissions. The Coordinator's peer list still applies. Removing a member blocks new work but cannot undo a running tool call.

The Coordinator uses the Team note instead of personal, agent or shared memory. A superadmin reviews proposed edits. Restoring Team settings leaves the note unchanged.

## Scoped memory

Open Settings → Privacy & memory to review, add, edit, pause or delete private memories. Crew uses active memories only in your own unshared personal web chat. Type `/remember` followed by a fact in personal web chat to queue your exact text for review instead of sending it to the model. Approve or dismiss each suggestion in Privacy & memory. Your original private note stays together and keeps its pause state. Pause or deletion does not change earlier replies, conversation history or a turn in progress.

Superadmins can edit agent and workflow notes. Anyone using an agent can receive answers informed by its note. Forget note leaves earlier replies intact.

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
> Commands run without an approval prompt. The deployment binding can grant `cluster-admin` on both clusters and passwordless sudo through `rowbutt`. The [fence](mate/how-it-works.md#fence) prevents accidents, not deliberate access.

GitHub permissions can allow merges and Atlantis applies. Require explicit authorization for production deploys and merges. Instructions cannot restrict a token.

Other grants cover [kthx](kthx.md) sites and apps, [weather](weather.md) and [Switchboard](switchboard.md) calls. Switchboard limits destinations and calls.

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

## Evals

[Evaluate the Crew models](../runbooks/evaluate-the-rowbutt-models.md) compares recorded tool choices. Replay sends context to the candidate and measures agreement, not correctness.

## Operate

| Alert | Runbook |
| --- | --- |
| `MateGitHubCredentialBroken`, `MateGitHubTokenMintFailing` | [Repair the GitHub credential](../runbooks/repair-the-rowbutt-github-credential.md) |
| `MateChatGPTSignedOut`, `MateChatGPTTokenNotRefreshing` | [Sign in](../runbooks/sign-rowbutt-in-to-chatgpt.md) |
| `MateModelPrimaryFailing` | [Operate the fallback](../runbooks/operate-the-rowbutt-model-fallback.md) |
| `MateStoreFailing`, `MateDatabaseDown`, `MateDatabaseVolumeFilling`, `MateDatabaseBackupFailing` | [Operate Postgres](../runbooks/operate-postgres.md) |

Set `replicas` to `0` in `clusters/offsite/apps/mate/deployment.yaml` to stop chat.

> [!WARNING]
> Do not roll back to an image that ignores stored agent IDs. It can run a restricted thread under the deployment identity.

## Reference

- Source: `apps/mate/`, `images/mate-sandbox/`, `packages/mate-hands/` and `packages/pi-store-postgres/`
- Manifests: `clusters/offsite/apps/mate/`, `clusters/folly/apps/mate/`, `clusters/offsite/agent-substrate/workers/workerpool-crew.yaml`, `clusters/offsite/agentgateway/` and `clusters/folly/agentgateway/`
- [Deckhand](../runbooks/connect-deckhand.md) and [kthx access](../runbooks/connect-an-agent-to-kthx.md#give-crew-a-token)
