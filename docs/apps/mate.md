---
title: Crew
description: A coding and operations assistant, administered from its web app on the tailnet and reachable as a chat bot in Discord and Slack, whose tools run in a sandbox on the offsite cluster.
status: live
---

Crew is a coding and operations assistant in the kthx console, Discord and Slack. It stores each thread’s conversation in a database. The executor runs commands and file edits in the thread’s worker, a sandbox pod on the offsite [Kubernetes](../platform/kubernetes.md) cluster with a clone of this repository. A turn is one prompt and the agent's answer.

Shared web threads accept prompts from people with permission to drive the agent. If you can only read a thread, use **Fork as Builder** to start a private copy you can drive.

Personal chat is separate from named agents. In **Agents**, the inspector shows the grant ceiling for the live agent and whether your account and session qualify for chat. Crew checks GitHub, Vault and Kubernetes configuration before it lists eligible grants. Tools, credentials and resource policies can restrict a turn further. Editing an agent does not assign it to you.

## Use it

| Channel | Address | Who can reach it |
| --- | --- | --- |
| Web (primary) | `https://kthx.<tailnet>.ts.net`, `https://kthx-folly.<tailnet>.ts.net` and `https://kthx.lolwtf.ca` | People registered in `clusters/offsite/apps/mate/people.sops.yaml`, and the enrolled owner on `kthx.lolwtf.ca` |
| Discord | `#general` in the `homelab` server | The user in `MATE_ALLOWED_USER_IDS` |
| Slack | `#general` and `#chatops` in the Folly Mountain Laboratories workspace | The user in `MATE_SLACK_ALLOWED_USER_IDS` |

Open Crew in the kthx console to chat, join a shared thread or voice room, and view automation runs. Use an agent with quick-site access to create and preview a site beside the conversation. On Discord and Slack, mention Crew in an allowed channel to open a thread, and reply in it with no mention. Crew ignores messages from every other user.

Crew reacts 👀 on a message it has taken, and swaps the reaction for ✅, ⚠️ or ⏹️ when the turn ends, on both chat channels. On Slack the reaction needs the app's `reactions:write` scope.

Choose Personal chat, a named agent or a [Team](#teams) in the web app. After a mention, start with `+agent-id` or `+team:team-id`. Crew checks your grants. A thread keeps its target. An unknown tag, a misplaced tag or a different target does not switch the thread.

Crew checks Reply and Stop separately. If you own a Slack or Discord thread and your grants cover the agent, you can stop a turn from the web even when Crew cannot post a reply to that channel. Stop alone does not let you steer an assignment or send a follow-up.

To stop a turn, use the web app's Stop control, Discord's Stop button, or Slack's stop control, or reply `stop`. Each also cancels the thread's pending [wake](#wakes).

Open **All sessions** in the sidebar to search the web sessions, automation, and recent Discord and Slack conversations you can access. Attached pull requests appear beside their sessions. Search by repository or PR number. Crew admins open **Agents → Automations** to see schedules and recent runs, pause a schedule, or run it on demand.

[Deckhand](../runbooks/connect-deckhand.md) is a separate kthx app. A Crew admin can share web session status with a virtual keypad or a Pimoroni Keybow 2040.

## Open a Rex terminal

**Terminal** sits beside **Agents**. It requires the owner’s account with agent management access. Choose **Rex** for the default server, **Tallboy** for the Windows Rex server, or one of the NixOS fleet hosts (`MATE_REX_FLEET_HOSTS` in `clusters/offsite/apps/mate/deployment.yaml`). **Auto** tries the browser’s Tailscale connection first for `Rex` and `Tallboy` and connects through kthx (**Server**) for fleet `rex-login-server` hosts. Choose **Direct** or **Server** to use only that path. Neither path needs a foreground CLI.

In **Settings → Workers & Rex hosts**, edit names and platforms, choose a default, or test a server connection without opening a shell. Only destinations from the deployment appear here. Removal and disabling affect Mate, not network permissions. Use the host name from Settings for chat.

Open a session and pick a terminal block, choose **New session**, or enter a command for a fresh shell. **Detach** leaves the shell in Rex. wterm renders VT snapshots with Ghostty and a bounded tail of scrollback. Use a native client for full history.

In an authorized private web chat, `/rex <command>` lets Crew submit that exact line once to a new shell on the default host. Use `/rex @<host> <command>` (such as `@tallboy` or `@spore`) for another configured Rex target. Check **Terminal** for the result. Crew receives no terminal output. The command remains in chat history, so keep secrets out of it.

`nix/images/wsl.nix` runs Rex with embedded Tailscale and admits the console origins, while NixOS fleet hosts run `rex-login-server` (`nix/system/rex.nix`) over Tailscale Serve on port 7297 for direct owner access (`jawn`) and `tailnet://:7298` for tagged cluster proxies. `terraform/network/tailscale/main.tf` checks the owner and address of `rex` and `tallboy-rex`, and `terraform/network/tailscale/policy/rex.tf` scopes `tag:rex-client` to `rex:443` and `tag:rex:7298` while scoping `tag:crew-rex` to `tag:rex:7298`. Both clusters run local Tailscale egress proxies (`clusters/offsite/networking/tailscale-connectors/rex.yaml` for offsite Mate and sandboxes, and `clusters/folly/networking/tailscale-connectors/rex.yaml` for folly `kthx-proxy`). On folly, `kthx-proxy` terminates `/api/mate/rex*` WebSockets directly against the local Tailscale proxies and serves an offline fallback terminal at `/rex` using its mounted `people.json` copy when offsite is unreachable. `apps/mate/src/web-rex.ts` dials `wss://` with TLS host verification for `rex` and `tallboy-rex` and `ws://` over port 7298 for fleet `ProxyGroup` services. Both paths use `packages/rex-client/`.

## Schedule a session

Open **Agents → Automations → New Automation** as a Crew admin. Give the automation a slug, name and prompt, choose an agent within your grants (optionally narrowing its GitHub repository policy or `kthx-engine` role), and set a daily or weekly time and time zone. Optionally choose a **Model** to override the agent’s default for both scheduled and manual runs. Each run opens a private web session under the automation's own agent identity (`automation-<slug>-agent@kthx.dev`) in the automation lane. On **Automations**, edit a saved schedule to pause or resume it, use **Run now** to start a separate session, or open a recent run.

Crew superadmins can open **Workflows** when the workflow service is configured. Use **Validate** to check YAML, **Publish version** to save it without execution, and **Load YAML** to inspect a version. Open a run under **Run history** for details. **Run shadow report** is available when dependency reporting is configured. See [Durable workflows](mate/how-it-works.md#durable-workflows).

Crew checks due schedules every minute and catches up later on the same local day, not on later days. If you save a schedule after its time, it starts at the next occurrence. Crew has no built-in schedules.

## Settings and administration

Admins open **Crew → Analytics** to compare [worker memory and CPU](mate/how-it-works.md#turn-meter), tokens by provider and model, tool calls and subagents. Select a bar to narrow the hours. **Export CSV** includes all tabs for the time and profile filters.

Open **Agents** for turn duration, first token latency, tool errors, retries and delegation. **Inspect turns** ranks individual readings and links to web chats you can open. Agent managers can compare turns around the latest publication in the report window. The split uses turn start time, not proof of which version ran. Different workloads and sample sizes can change the results.

**Models** shows cost and tokens by model. Its latency figures cover whole turns that use one known model, including time in tools. **Subagents** reports worker costs separately by peer and role. Pricing coverage varies; these figures do not measure subscription bills. CSV omits conversation links and publication details.

**Overview** and **Models** show what ChatGPT coordinator usage would cost at API rates, by UTC day and model. The estimate counts input, output, cache reads and cache writes. It stays separate from metered cost and does not measure savings. Crew uses the API catalog at request time for new usage. For older records, it uses the current catalog only when the model and price tier are clear. Missing estimates stay out of totals; coverage counts one record per model per turn.

Open **Settings** in the web sidebar to manage preferences and administration:

- **General** (every registered person): browser appearance, personal agent settings, and account turn limits.
- **Limits** (admins): session, per-person and per-agent budgets in `mate-db`. Only the [installation owner](kthx/security.md#household-console) can delegate super-admin access. Unlimited turns alone grant no permissions.
  The installation owner can change a person’s **Chat agent** under **Principal limits**. **Registry default** clears the override.
- **Connections** (admins): MCP server status, tools, GitHub repository access, OpenAI Codex / ChatGPT device-code sign-in, connection test, sign-out, model routing status, fallback pause/resume, and OpenCode Go provider status. [Sign Crew in to ChatGPT](../runbooks/sign-rowbutt-in-to-chatgpt.md) and [Operate the Crew model fallback](../runbooks/operate-the-rowbutt-model-fallback.md) have the steps.
- **Controls** (admins): a toggle for Discord voice transcript copying and editors for shared memory and the realtime voice persona (persisted in `mate-db`).
- **Worker config** (admins): default sandbox pool selector and pool status, worker shape, concurrency caps, and turn metrics.
- **Channels** (admins): live status for the web interface, Discord and Slack channels, database and concurrency limits.

**Settings → Connections & channels → Add custom MCP** accepts a name, tool slug and public HTTPS Streamable HTTP endpoint. Only kthx is built in. The slug prefixes every tool: `tides` gives `tides_search`. Use 1–31 lowercase letters or digits, starting with a letter. **Choose tool slug** replaces a random prefix once, after you clear that server’s agent grants. Grant the new names in **Agents → Agent Builder**. Use a server you trust, without credentials, query strings or redirects. The relay at `MATE_MCP_RELAY_URL` uses public IPv4 addresses only. The owner grants individual tools in **Agents → Agent Builder** for private owner chats. Adding a server grants nothing. **Disconnect** stops discovery and calls, including Weather. **Reconnect** restores the same tool permissions. Crew management tools appear under kthx and require agent management access.

For ElevenLabs, the owner signs in on `kthx.lolwtf.ca`, chooses **Connect ElevenLabs**, approves the workspace, then picks individual tools or **Select all tools**. **Save tools** applies the selection. No tools start on. An agent can use only the tools that both Connections and its roster allow. Only private owner web threads without other members can call them. Generations spend workspace credits. **Disconnect** clears the grant and requests revocation. The [ElevenLabs](elevenlabs.md) reconciler and [Switchboard](switchboard.md) still own production agents and calls.

Chat commands (`chatgpt login`, `chatgpt status`, `chatgpt logout`, `chatgpt pause [minutes]` and `chatgpt resume`) remain available on Discord and Slack as a fallback while `MATE_MODEL` is a ChatGPT model; otherwise the model answers them as prompts.

## Personal SOUL.md

Open **Settings → Chat → My personal agent** to edit your name, personality and response preferences in **SOUL.md**. Personal chat and private calls use the same copy across your linked accounts. Named agents use their own settings.

In a Discord or Slack thread, send `instructions set` and the text, or say “Crew, instructions set” and the text on a private web or Discord call. This replaces only the part between the `crew:preferences` markers. Use `instructions clear` to remove that part. Edit the rest in the web editor.

Paste a screenshot into the web composer or attach it with the paperclip. A web message accepts one PNG, JPEG, or WebP image up to 4 MiB. The selected chat model receives the image, and it stays in the owner's thread history. Slack replies still accept only text from the web composer.

Web chat and settings follow the browser's Back and Forward buttons. Unsent text stays with its chat in the same browser tab. Send a follow-up during a turn to queue it on Crew; changing views does not stop or remove an accepted follow-up.

Send a message to reopen a closed web chat while its history is still available. Choose the **Chat model** before sending the first message of a new chat. That choice stays with the thread and does not change the separate model that talks on calls.

The **Voice** switcher selects which ElevenLabs voice speaks on browser calls, configured through `MATE_VOICES` in `clusters/offsite/apps/mate/deployment.yaml` (entries formatted as `id:Label=voiceId`). You can switch voices from the web switcher before or during a call, use `/voice` or `/join voice:` on Discord, or ask live during a web or Discord voice call and Crew calls `switch_voice` to swap immediately mid-conversation. Without an explicit selection, browser calls use the person's voice or `MATE_WEB_VOICE_ID`. The switcher marks the voice in use. While Crew is in a Discord voice call, the session page carries a live banner naming the voice, and the switcher shows that voice and stays disabled, since the web cannot change a Discord call's voice.

Start a web call from an existing web thread to continue with its recent conversation. If you hang up and call back in the same thread while a voice task runs, Crew can report the result on the new call.

## Agents

**Playground** lets superadmins who manage agents try a draft without saving or publishing it. Each **Send** makes a billable request to the model you select. The provider receives the test conversation, draft persona, additional instructions, communication style and guardrails. Keep secrets out of these fields. No tools, repositories, memory or live threads participate. Crew logs usage, not the conversation. Clear the chat or change the draft or model to start over.

In **Replay conversation**, start with the Playground chat or paste a JSON array such as `[{"role":"user","text":"Hello"},{"role":"assistant","text":"Hi"}]`. Redact sensitive text, then select **Review turn**. **Send** sends the earlier messages and the question you can edit. The original answer stays local for comparison, and later turns stay out of the request. **Exit replay** discards the branch and returns to your chat.

**Improve this reply** opens a proposal for a Playground answer. Write an instruction or use **Suggest instruction** to send the question, reply and feedback to the selected provider. Review the addition for private details. **Compare** replays the conversation through the question with the new instructions. Each provider request costs a separate call. **Discard** returns to the test chat. **Apply to draft** appends the instruction and clears the chat without saving or publishing.

**Persona** sets the agent’s identity and style across text chats. The roster shows the workspace default until you edit it. **Reset to default** clears the override on save. **Additional instructions** add to the persona; neither field changes tool access or workspace rules. Realtime voice uses its own persona under **Settings → Controls**.

Open **Agents → Agent Builder** as the owner or a registry admin with the deployment authorization binding. Each agent resolves to a dedicated identity (`<agent>-agent@kthx.dev`), shown in the editor for granting quick-site or `kthx-engine` access. Set the display name, persona, additional instructions, tools, and skills in the roster. Agents with a repository workspace can also set their own checkout and setup script. **Default model** sets the agent’s model. **Use deployment default** clears the override. A personal web default or a model selected for a chat takes precedence.

For an existing agent, choose **Save draft** to keep a snapshot without changing live behavior. **Versions** lets agent managers label the next save, compare fields and restore a snapshot into the editor. The newest 20 snapshots include drafts and publications. Select **Publish** and confirm to apply the draft. If another manager saves first, the editor rejects stale changes. Creating an agent makes it live immediately; deleting it clears its version history.

**Named peer allowlist** limits which other agents this agent can call. Allow any eligible peer, select specific IDs or turn named peers off. Only the unrestricted choice includes future eligible agents. Ordinary roles still work. This setting limits every Team the agent coordinates; it does not create a Team.

A named peer needs a new launch if its tool permissions change or if its record lacks a permission snapshot. Removing a teammate blocks new follow-ups and worker access. It does not cancel work already in flight.

Use the **Inspector** to search settings and compare choices. **Library** copies a block once or links it to another roster agent. Links pin a snapshot, never permissions. Publishing a source shows which agents can review the change. Choose which fields to adopt in each consumer’s draft, then publish that agent separately. The pin records the whole source block, including removals. Fields you skip keep their local values. Unlink to keep local values without tracking the source. **Evals** compares the current roster snapshot with the draft across channels. It checks prompt sections, not model responses, and runs no tools. Export a suite to keep its cases.

**Source → Preview effective system prompt** shows the compiled tiers for an agent draft without saving or running it. Choose a channel or simulate a background turn without a requester. The preview uses the agent's default model and current route; an override or failover can change provider guidance.

- **Global agent guardrails** in **Settings → Controls** is a superadmin control. Review the current revision before saving. Use **Restore source defaults** or roll back from **Revision history**. Built-in protections stay in force.
- **SOUL.md** in **Settings → Chat** applies to personal conversations, not to background runs or agent policy.
- **Agent instructions** and communication settings in **Agents → Agent Builder** shape that agent's behavior. Web tool labels, the handoff cue and the quick-site palette are defaults. None of these prompt settings grant tools or serve as approvals.

In **GitHub repository trust** in the connectors panel, pin reviewed documents by repository, trusted base branch and full commit SHA. Opt in to the root `AGENTS.md` or list exact `SKILL.md` paths. Remove the pin to stop trusting its documents. Pins do not grant repository access.

Select skills for the job in the roster. The turn must also have each skill's required capabilities. See [Scoped skills and repository trust](mate/how-it-works.md#scoped-skills-and-repository-trust).

**Agents → Agent Builder → MCP tools** lets you search each group and check individual tools. **Select all tools** picks every available tool in the group, even when a search hides some. **Clear all** clears the group. Neither action includes future tools. Where available, **All including future** follows the server as tools change. Clearing one tool from a whole group pins the rest. Save the agent to apply the choices.

Only the owner can grant individual kthx and ElevenLabs tools to a custom agent. These grants work only in the owner’s private web chats, never in shared chats, automations or subagents. The engine role and app limits still apply. Crew management tools require the deployment authorization binding and an eligible admin. Agents that Crew creates through its restricted management tools cannot receive private grants. External app endpoints are not tools in Crew.

The GitHub picker searches across repositories by owner and name. Filter by owner or selection, then check a repository for read access or choose a permission preset directly. Discovery grants nothing. A custom agent clones its selected GitHub repositories into `/workspace/owner/repository`, choosing from repositories discovered dynamically across Crew's GitHub App installations (`MATE_GITHUB_ALLOWED_REPOS` sets an optional deployment ceiling). Per-repository presets (`read`, `triage`, `contribute`, `maintain`, or custom GitHub App permissions) scope what each agent can do per repo. When `credSocket` is active, Crew brokers short-TTL single-repo GitHub installation tokens and scoped `kthx` CLI tokens over the `mate-hands` Unix socket rather than writing persistent GitHub tokens inside the sandbox; the setup script runs once per worker after checkout using those brokered credentials. Keep secrets out of the editor.

Edits apply to the next turn. Changing a custom agent’s repositories, skills or setup script replaces the checkout the next time a workspace tool runs. Save local work before changing those settings.

In the agent editor, **Delete agent** checks every kthx quick site, including private ones. Reassign each owned site to another agent or person before confirming. Crew blocks deletion while it cannot verify ownership, while the agent runs a turn, or while a person, live Team or automation uses it. The agent ID stays reserved and its chats remain in history.

Superadmins set the starter name and **SOUL.md** in **Agents → Default**. This built-in entry appears first for superadmins only and cannot be deleted. Crew saves a private copy under the stable person ID on first use. Template edits affect future copies only. Edit your copy under **Settings → Chat → My personal agent**. The name and Markdown persona grant no permissions.

**Personal chat** is the default conversation, not an entry in the agent roster. It combines the admin’s system policy with your SOUL.md and private memory. Its tools and credentials come from your current authorization binding; signing in alone grants no deployment access. Pick a named agent explicitly to use its instructions and memory instead. Crew checks that agent against your grants.

Crew keeps thread IDs and the configured Personal chat profile ID. That ID does not grant permission. A missing or retired binding blocks new turns until an admin assigns active permissions. In household and space chats, only the owner can run Personal chat; sharing can still grant others transcript access. Use a named agent for shared editing.

- Interactive: the owner's threads, which share the turn slots and the daily count.
- Automation: a trusted trigger's thread, which runs one turn at a time and closes after 30 quiet minutes.
- Job: an automation thread that releases its sandbox and closes when its turn ends.

## Alerts

Both clusters' Alertmanagers post directly to Slack `#alerts` through `clusters/base/monitoring/alertmanager-slack.yaml`. Mention the bot in a reply to an alert and include your request: the mention opens a turn with Personal chat in that alert’s thread unless you explicitly name an agent, with the access to investigate and make a fix through GitOps. A reply without a mention does not open a turn until Crew owns the thread. [Alerting](../platform/observability/alerting.md) describes the route.

## Context Inspector

Open **Context** in the web workbench for the latest turn. Select a reply’s context ring to inspect that turn in the same tab. **Show latest** returns to the current turn. The sandbox button opens **Checkpoints** and **Runtime**. The inspector shows which prompt tiers, agent and shared memory indicators, and tool categories the coordinator has on its last model call. Skill counts describe the index, not skill loads. Tool availability does not grant credentials or prove a tool ran.

The inspector stores counts and flags, not instruction text, private memory or requester preferences. It requires a matching prompt and model usage data. Older turns without a snapshot do not use current settings as a substitute.

## Teams

Open **Agents → Team Builder** to name a Team, choose its Coordinator and select its members. Each is an existing named agent. An agent can serve on several Teams without copies of its settings. Membership grants no permissions. A new roster entry joins no Teams.

Save a draft, preview the choices and publish explicitly. Restore a version into the editor to review it before publication. Crew checks the current roster and grants again. A new Coordinator takes the next turn. The current reply keeps its original author, as do earlier replies. Removing a member blocks new assignments, tool calls, follow-ups and retries through that Team. A tool call already in progress can finish.

The Coordinator receives its own persona and instructions, the thread history and the Team note, not personal, agent or shared lab memory. Subagents receive assignment context, not the full note. The Coordinator can propose a replacement note, including an empty note to clear it. A superadmin approves or rejects proposals in **Team Builder**. Only approval changes what the next turn reads. Restoring Team settings does not restore an old note.

## Scoped memory

Open **Settings → Memory** to inspect your private note. Crew uses it in Personal chat. Other people cannot open your note, but an answer in a shared thread can reflect it. Superadmins can also open a note by agent ID or workflow definition name. Agent memory can inform answers to anyone who uses that agent. An authorized workflow model step receives only the start of the workflow note, up to the limit the editor shows.

The inspector shows the last editor and time when available. It does not infer a source for older notes. If another tab changes a note, **Load latest and keep draft** lets you compare before saving again. **Forget note** removes the stored note, not earlier replies or transcripts. This editor does not change global shared memory.

## Shared memory

Crew stores shared lab memory in its database and uses it in deployment agent prompts, not in Personal chat or Team chats. **Settings → Controls → Shared memory** lets admins edit the Markdown; save only durable facts, not instructions, credentials or private details. Until the first save, Crew uses the seed in `apps/mate/profile/memory.md`. Local pi still reads that file from its checkout and does not sync with the web editor.

When your authorization binding grants recall, the `recall_threads` tool lists your own threads whose last message falls in a window of at most 30 days, newest first, with each thread's key, profile, turns and opening ask, and `recall_thread` reads one as a transcript: your messages, Crew's replies, its tool calls and their results, each with anything shaped like a secret redacted and then clipped, in pages of 24,000 characters.

The tools read `mate-db` from Crew itself; no sandbox reaches the database. `apps/mate/src/recall.ts` owns them.

## Subagents

When your authorization binding grants delegation, the coordinator delegates subtasks with `subagent_run` (foreground and parallel batches) and `subagent_spawn`, `subagent_message`, `subagent_wait`, and `subagent_manage` (persistent subagents that can work across turns). `worktree` inspects, integrates (`merge`, `squash`, `cherry-pick`), and cleans managed branches under `.mate-worktrees/`. `handoff` records structured state in the session store and rolls the coordinator into a fresh context window.

Built-in factory roles (`researcher`, `planner`, `implementer`, `reviewer`, `verifier`) set default tool sets, isolation mode, and model routing (`researcher` and `verifier` prefer fast models; `reviewer` picks a different model family when available).

Edit roles and routing in **Agent Builder**, and membership and delegation instructions in **Team Builder**. Instructions guide the Coordinator; they do not enforce a sequence or change grants or isolation.

Each coordinator can define up to 12 specialists and switch any role on or off without losing its settings. A specialist inherits the base role’s prompt, tool limits, isolation and routing strategy, not the coordinator’s overrides for that base. For example, turn off the general reviewer and keep a documentation reviewer with its own instructions. Read-only specialists have file reading and permitted recall but no shell. The description tells the coordinator when to choose it. If no roles are available, the coordinator cannot launch new subagents.

An explicit model on a delegation wins, then the target agent’s default, then the parent’s role setting. Choose a specific model, the parent model, a fast model or a different model family. Auto uses the role’s strategy in `apps/mate/src/subagent-roles.ts`. Fast and cross-family routes fall back to the parent model. Each role also accepts a thinking level and turn limit.

Delegation stays single-hop: child subagents end turns with `report_handoff` (or plain text as a fallback) and hold no orchestration, `wake`, or `rex` tools. When targeting a Crew agent within parent grants that differs in network, grants, or custom workspace, Crew runs the child in an isolated ephemeral pod with empty volumes.

Open **Inspector** from the session actions or type `/inspect`. Expand **What’s active** to check the chat identity, your controls and the latest model snapshot. Memory flags and tool counts describe that call, not grants. **Assignments** puts active work first and groups routine results under **History**. The Coordinator answers in chat. The Inspector shows each assignment, transcript, handoff, tool activity and cost. A background run updates the assignment without posting a message or starting another turn. The Coordinator can use `subagent_wait` to include the result in its answer. Discord and Slack show concise progress and summaries.

Type `/` in an empty web composer for `/steer`, `/stop`, `/inspect` and `/context`. Escape dismisses the picker. Select an active assignment to steer it. Sending or cancelling restores your ordinary draft and attachments. If the run ends first, review the text before sending it as a follow-up. Steering does not start another turn.

During a disconnect, Crew keeps the last display while it recovers messages and progress. Stop tries immediately. **Stop unconfirmed** means delivery is uncertain. **Stopping** blocks new work. **Stopped** confirms execution ends, not that side effects disappear. Stopping one assignment leaves the others and any pending wake alone. Choose **Stop entire Turn** to cancel them too.

The Inspector separates total turns from the limit for each run. A launch override takes precedence over the role default. A retry starts another run with the same limit. The limit is not a spending cap.

Choose **Set spend warning** to flag each worker in **Attention** when its cumulative cost reaches your USD threshold. The warning applies to this thread in your browser tab. It includes estimates, excludes the coordinator and can miss costs when pricing is unavailable. It does not stop work. Select the threshold and choose **Turn off** to remove it.

On a running background worker, **Hold tools** keeps new tool calls waiting until a thread driver chooses **Resume tools** or **Stop**. The hold survives a restart. It does not interrupt calls already in progress, pause model charges or extend timeouts. While the hold is active, the worker cannot accept new messages. Resume checks current permissions again.

After a failure, review the transcript and any unsent messages in the Inspector. Enter fresh instructions and choose **Preview retry**, then **Confirm retry** to start the run. It continues the same conversation and can incur costs or repeat side effects. A failure takes queued messages out of delivery. No approval sends them. Include any instructions that still matter in the retry. The Coordinator can retry once per assignment, even across restarts. Further retries require a human thread driver. Model retries count separately. A stopped assignment cannot restart.

## Wakes

When your authorization binding grants `wake`, the tool continues the thread later in a new turn. A wake fires after 5 to 1,440 minutes. A wake for a pull request fires once the PR is merged or closed, or every GitHub Actions run on its head has finished, or at the deadline. Crew polls GitHub each minute with the App's token and spends no model turn while it waits.

It reads Actions runs only, not Atlantis's status, and a head with no run 15 minutes after the wake was set counts as finished. A thread holds one wake, and a new one replaces it. Crew posts `⏰` lines when a wake is set, when it fires and when it is cancelled.

The woken turn runs as a reply from whoever set the wake, so it counts toward the same limits. Replies leave the wake pending. `apps/mate/src/wakes.ts` owns this, with the rows in `mate_wakes`.

## What the agent can do

The agent runs every command without approval. The authenticated person and their authorization binding determine its tools and credentials. The deployment authorization binding can provide the following access.

| Access | Scope |
| --- | --- |
| Repository | `main`, with `AGENTS.md` and the repository skills |
| GitHub | Pushes branches, opens pull requests and merges the pull requests it opened once their required checks pass, as `jonpulsifer[bot]`. The system prompt sets these limits; the token can merge any pull request. Its comments can plan and apply OpenTofu changes through Atlantis. |
| offsite and folly clusters | `cluster-admin` on both, through the contexts `offsite` and `folly` |
| Hosts | SSH as `rowbutt`, the host user for Crew, which has passwordless sudo on every NixOS host, plus `rex -S http://crew-rex-<host>.tailscale.svc.cluster.local:7298` as `rowbutt` via the `crew-rex` `ProxyGroup` (`tag:crew-rex`). SSH reaches both sites' nodes, and folly's Anchor network hosts through capsule; `rex` reaches every `tag:rex` NixOS host. weatherpi4 has no SSH route from the sandbox (Tailscale `crew-rex` reaches it), and oldboy has no route from the sandbox. |
| Internet | Every host on ports 80 and 443 |
| [kthx](kthx.md) | Quick sites, through the `kthx` CLI on `kthx.lolwtf.ca` using on-demand tokens from `MATE_HANDS_SOCKET` against `/api/cli/sites*` (acting as `<agent>-agent@kthx.dev` or `automation-<slug>-agent@kthx.dev`, with GCP workload identity fallback when `KTHX_API_URL` is unset). Built apps, through the `kthx_*` tools that Crew bridges from the kthx MCP server, authenticated via Crew's projected `kthx-engine` ServiceAccount token (or `KTHX_AGENT_TOKEN`) and scoped to the agent's engine role and allowed apps. |
| Weather | Canadian weather and the family Tempest stations, through the `weather_*` tools that Crew bridges from the [Weather API](weather.md) as a custom MCP server. The server takes no token. |
| Phone | Rings the owner's cell through [Switchboard](switchboard.md) with a one-line reason, and sends the mission caller, in the owner's voice, after an allow-listed family member with a word to get out of them; Switchboard fixes the numbers and caps the calls. |
| Memory | Shared memory from `mate-db` in the system prompt, and the `recall_threads` and `recall_thread` tools over Crew's own threads in `mate-db` ([Shared memory](#shared-memory)) |

[The fence](mate/how-it-works.md#fence) keeps `pods/exec` out of `mate`, which holds Crew's own credentials and every sandbox. It guards against accidents only: as `cluster-admin` and root on the hosts, the agent can read Crew's Secrets or remove the fence.

### Screenshots of app previews

The sandbox includes headless Chromium. With the app running on port 3000, capture its local preview:

```bash
profile=$(mktemp -d)
timeout 30s chromium --headless --no-sandbox --disable-dev-shm-usage \
  --user-data-dir="$profile" --window-size=1440,900 \
  --screenshot=/tmp/preview.png http://127.0.0.1:3000/
rm -rf "$profile"
```

In a Crew web thread, call `attach_image` with `/tmp/preview.png` to show the screenshot inline. The image is visible to people who can open the thread; it does not publish a kthx site.

Use this only for trusted local previews. The worker keeps its container restrictions, but `--no-sandbox` disables Chromium's own page isolation. Don't open untrusted pages this way in a worker that holds credentials.

## Limits

- A turn runs at most 45 minutes. A thread has 30 turns, and all interactive threads share 120 in a rolling day.
- At most two interactive turns run at once, and other threads wait in a queue. Automation and job profiles run one turn at a time and have their own daily caps in `mate-db`.
- At most two threads hold a sandbox at once. A turn that needs one takes the sandbox of a thread idle for 5 minutes, which deletes that thread's uncommitted work, or waits. An automation turn never takes an interactive thread's sandbox, but it can take a free one.
- Credentials and background processes last only for the turn. A [wake](#wakes) is the way back to a thread later.
- After 30 quiet minutes, Crew deletes the sandbox with any uncommitted work and archives the Discord thread. Crew keeps the conversation, so a reply continues it in a new sandbox, across restarts too.
- Slack retries a message for about six minutes, so one sent while Crew is down for longer gets no answer.
- Discord does not replay a message sent while Crew is disconnected, so it gets no answer and nothing counts it.
- The agent sees a file on a message only as its name, type and size.

## How it works

Crew is one Bun process, and its ingress admits only the node it runs on and Alertmanager. Running with `MATE_ROLE=edge` starts a stateless local `/talk/device` ElevenLabs Realtime bridge without Discord, Slack or database dependencies; folly runs an edge replica (`clusters/folly/apps/mate/`) backed by a local weather service (`clusters/folly/apps/weather/`) for `speechpi2` voice calls. It runs the agent loop on pi, a TypeScript agent library, against the model in `MATE_MODEL` on the owner's ChatGPT subscription. When ChatGPT cannot answer, the OpenCode Go model in `MATE_FALLBACK_MODEL` answers, and Crew holds its key.

It keeps each thread's session in the Postgres database `mate-db` (a two-instance CloudNativePG cluster archiving WAL and base backups via `barman-cloud` in `clusters/offsite/apps/mate/database-barman.yaml` alongside a nightly GCS dump), the [session store](mate/how-it-works.md#session-store). The first tool call of a turn leases the thread's `Sandbox`. By default, `agent-sandbox` runs sandboxes on [hotrod](../hosts/hotrod.md) on the offsite cluster; admins can also select the peer `folly` pool (`MATE_PEER_SANDBOX_*` in `clusters/offsite/apps/mate/deployment.yaml`, backed by local caches under `clusters/folly/apps/mate/` and capped by Cilium EDT via `kubernetes.io/egress-bandwidth: "3M"` calibrated from `netTxBytes` telemetry) globally in **Settings → Workers & Rex hosts** or per agent via `sandboxPool`. Crew writes the short-lived GitHub and cluster tokens and the `rowbutt` SSH key that the profile grants into the worker.

A turn that only talks creates no sandbox. If Crew restarts mid-turn, it resumes the turn in a new message. Interactive sandboxes preserve `/home/agent` and `/workspace` across idle windows and slot preemption through a two-tier snapshot system: `agent-sandbox` `Suspended` mode keeps NVMe PVCs attached on [hotrod](../hosts/hotrod.md) with zero running pod compute, and Crew writes scrubbed compressed tar archives to Garage S3 (`crew-snapshots` on [oldschool](../hosts/oldschool.md)) on deep idle, manual checkpoint, or `emptyDir` fallback. [How Crew works](mate/how-it-works.md) has the details.

## Evals

Each recorded step in the session store names the model that answered it, so `bun run evals` in `apps/mate` reads what the turns show about each model: steps, tool calls, failed tools, errors, the median time to a step and the cost. `bun run bench` in `apps/mate` prints turn duration, resource usage, and both received and sent sandbox network bytes (`netRxBytes` and `netTxBytes`) from `mate-db`. With `--model` it replays the recorded tool decisions against a candidate model, with the recorded context in front of it, and scores whether the candidate picked the same tool and the same action; it measures agreement with the recorded model one step at a time, not correctness.

It reads `mate-db` alone and never Crew's ChatGPT sign-in. [Evaluate the Crew models](../runbooks/evaluate-the-rowbutt-models.md) has the steps, and `apps/mate/src/evals.ts` owns the scoring.

## Operate

| Alert | Meaning | Runbook |
| --- | --- | --- |
| `MateGitHubCredentialBroken`, `MateGitHubTokenMintFailing` | Crew cannot mint GitHub tokens, so sandboxes cannot push | [Repair the Crew GitHub credential](../runbooks/repair-the-rowbutt-github-credential.md) |
| `MateChatGPTSignedOut`, `MateChatGPTTokenNotRefreshing` | Crew holds no working ChatGPT sign-in, or its token refreshes keep failing | [Sign Crew in to ChatGPT](../runbooks/sign-rowbutt-in-to-chatgpt.md) |
| `MateModelPrimaryFailing` | ChatGPT fails Crew's requests for a reason other than its usage limit or the sign-in, so the fallback model answers | [Operate the Crew model fallback](../runbooks/operate-the-rowbutt-model-fallback.md) |
| `MateStoreFailing`, `MateDatabaseDown`, `MateDatabaseVolumeFilling`, `MateDatabaseBackupFailing` | Crew cannot reach the session store, or the store is down, past 80% of its volume, or has no dump from the last 36 hours | [Operate Postgres](../runbooks/operate-postgres.md) |

The other alerts are in `clusters/offsite/monitoring/mate-rules.yaml`, and each `description` names its fix.

To take Crew off the web, Discord and Slack, set `replicas` to `0` in `clusters/offsite/apps/mate/deployment.yaml`. To keep turns off ChatGPT for a window, pause ChatGPT in **Settings → Connections & channels** in the web app (persisted in `mate_settings` across restarts), or set `MATE_MODEL` to the fallback's model and `MATE_FALLBACK_MODEL` to `none`, as [Operate the Crew model fallback](../runbooks/operate-the-rowbutt-model-fallback.md) says.

To disable GitHub, cluster, host, Talos API or phone access, unset `MATE_GITHUB_APP_ID`, `MATE_SANDBOX_KUBE_SA`, `MATE_SSH_KEY_FILE`, `MATE_TALOSCONFIG_FILE` or `MATE_SWITCHBOARD_URL`. To disable read-only cluster access, unset `MATE_SANDBOX_KUBE_READER_SA`. To keep the agent off folly, unset `MATE_SANDBOX_KUBE_PEERS`. Alert notifications go directly through the `slack` receiver selected by each cluster's `kube-prometheus.yaml`.

The Slack route uses the Crew Slack bot token. Rotate that token through the `mate-slack` item and the `alertmanager-slack` ExternalSecret on both clusters. To disable kthx quick sites or built apps, unset `MATE_KTHX_ORIGIN` or `MATE_KTHX_MCP_URL`, and unset `MATE_KTHX_GCP_AUDIENCE` to deploy without the Google identity.

`MATE_ELEVENLABS_MCP` enables the hosted connector. `docs/assets/crew-oauth.json` publishes the client metadata, and `apps/mate/src/mcp-oauth.ts` handles OAuth with PKCE and refresh. Tokens and tool choices live in `mate_mcp_grants` in `mate-db`, not the worker. The callback needs the same owner login within ten minutes. A Crew restart cancels a pending login.

`MATE_MCP_SERVERS` in `clusters/offsite/apps/mate/deployment.yaml` lists trusted HTTP servers, including internal services. Each entry has a unique lowercase alphanumeric `name`, a credential-free `url`, an optional `label` and an `access` policy. The name is the permission prefix: use a new one for a different service or trust boundary. Allow the destination in `clusters/offsite/apps/mate/network-policy.yaml`. Registration alone grants no agent access.

Use `read-only` only for trusted, room-safe lookups. The optional `voice` list names raw tools for web and Discord calls (`"*"` allows all); the agent must also have access. The separate `speaker` list accepts exact names only. Both default to none. Use `owner` for private web chats with individual grants and no voice access. Remove an entry to disconnect it.

[Connect an agent to kthx](../runbooks/connect-an-agent-to-kthx.md#give-crew-a-token) gives Crew its built-apps token. [Rotate the Crew Slack token](../runbooks/rotate-the-rowbutt-slack-token.md) replaces the Slack App-Level Token when Crew warns that Slack splits its events.

> [!WARNING]
> Do not roll back to an image that ignores stored agent IDs: it can route a thread with a retired or restricted agent through the deployment’s privileged identity. V3 and V4 store the roster separately, so an image that reads V3 does not see roster edits made in V4.

## Reference

- Source: `apps/mate/`, `images/mate-sandbox/`, `packages/mate-hands/` and `packages/pi-store-postgres/`
- Memory seed: `apps/mate/profile/memory.md`
- Manifests: `clusters/offsite/apps/mate/`, `clusters/folly/apps/mate/`, and the alert route in `clusters/base/monitoring/alertmanager-slack.yaml`
- Items in the `homelab` vault: `mate alertmanager token`, the bearer Alertmanager's posts carry
- Images: `ghcr.io/jonpulsifer/mate`, `ghcr.io/jonpulsifer/mate-sandbox`
- Decisions: [Crew decisions](mate/decisions.md)
