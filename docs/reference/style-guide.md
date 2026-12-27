---
title: Style guide
description: The rules for writing and reviewing wiki pages, runbooks and code comments in this repository.
---

Writers and reviewers apply these rules to wiki pages and code comments. The readers are the owner, then agents, then the public.

Open every page with what the thing is and who uses it. Define each lab-specific term on first use. The wiki is public, so never put a decrypted secret on a page.

## Sections

| Directory | What goes there |
| --- | --- |
| `docs/apps/` | One page per running first-party service, and one per parked app |
| `docs/platform/` | Shared systems that apps and hosts depend on |
| `docs/hosts/` | One sheet per machine |
| `docs/runbooks/` | Step-by-step procedures |
| `docs/reference/` | Lookup pages |

File names are lowercase kebab-case. List every page in `docs/nav.yaml`, or the build fails.

| Page | File name | Title |
| --- | --- | --- |
| App | Its main directory under `apps/`, or its product name | The name people see (`mate.md` is Crew) |
| Host | The host name | The host name |
| Runbook | The title in kebab-case | An imperative verb first, as in Deploy a NixOS host |

The product in `apps/kthx-engine/` is kthx, and its engine is the kthx engine. Write `spindrift` only where a path, an image or a Kubernetes object still carries it, such as a migration under `apps/kthx-engine/src/db/migrations/`.

Document what runs today. A parked app gets a short page with `status: parked`. `STATUSES` in `apps/wiki/build.ts` lists the valid `status` values.

## What to keep

Explain how the system works, how to operate it and what can go wrong. Do not restate the code.

Keep a reason only if it prevents a specific mistake. State the constraint beside the action it affects. Explain what breaks in one sentence.

Do not add decision pages or sections. Leave past alternatives and change history to Git.

## Voice

Keep sentences to about 25 words. Pages have word budgets: app page 400, platform page 450, runbook 800, host sheet 120. Frontmatter and code blocks do not count. Cut repetition before you split a page. Split only for a distinct reader task.

Reviewers reject the patterns below. Only this page may quote them.

| Rule | Reject |
| --- | --- |
| Say what it is | "This is not X. It's Y.", "Not a X. Not a Y. A Z.", "rather than" |
| Start with the claim | "Here's the thing", "Let me be clear", "What most people get wrong", "Think about it:", "The key point is", "As you can see", "In other words" |
| Use colons for lists, labels and quotes | "The detail that makes it work: a separate agent grades it." |
| Prefer is and has | "serves as a centralized hub", "plays a vital role", "stands as a testament" |
| Cut trailing -ing clauses | "…, highlighting the need for review" |
| Name the source | "Experts agree", "studies show" |
| Repeat the right word | node, machine and box for one thing |
| Write complete sentences | "Small. And fast. And local.", a question you answer yourself |
| End on the last concrete point | "In conclusion", "Ultimately", a closing metaphor |
| Plain formatting | Emoji in headings, bold in a sentence, bold as a heading |
| Present tense, no process diary | "formerly", "used to be", "previously", "no longer", "migrated from", dates, "measured on riptide", incidents, PR or ticket numbers, `§N`, `.agent/` paths |
| At most one sentence of why, after the fact | A paragraph of rationale |
| Point at the tree and the source-of-truth key | A list of the `apps/` directories, or an IP, CIDR or ASN copied from `clusters/<site>/config/cluster-topology.json` |
| Literal words, such as boundary and applies | "door", "seam", "hold latch", "desk", "outer ring", "stamp", "lands", "wedge" |
| No intensifiers or stock frames | "whole", "exactly", "actually", "simply", "deliberately", "on purpose", "honest", "load-bearing", "fully capable", "self-healing", "entirely", "is what makes", "never … only …" |
| "Owner" is the human, and each controller has its own name | "The operator applies it" for Flux |

## Make pages easy to read

Use the simplified-English rules below throughout the wiki, as guidance rather than a claim of certified ASD-STE100 compliance.
Keep technical names, commands and safety conditions precise.

- Give each paragraph one topic. Use two to four short sentences.
- Put the normal behavior before exceptions and recovery details.
- Use numbered lists for sequences and bullets for independent rules.
- Use tables to compare parts, states or failure cases. Keep each cell short.
- Add a descriptive heading when the topic changes. Do not use bold text as a heading.
- Define an unfamiliar abbreviation before using it in an explanation.
- Link to a runbook for commands and recovery steps. Keep the app page focused on purpose, behavior and limits.
- Put detailed protocols and security analysis on reference pages. Link to them from the overview.
- Use a diagram when readers need to follow a flow or understand relationships. Explain its result in nearby text.

The wiki supports Markdown images, tables, notices and headings with a page contents list.
Store images under `docs/assets/`. Run `mise run docs:diagrams` and commit the SVGs with their D2 sources. The wiki build has no D2 renderer.
Use descriptive image text so the diagram has a useful text alternative.

## Page templates

Copy the skeleton, replace each `<placeholder>`, and leave out empty sections. The runbook skeleton is under [Runbooks](#runbooks).

### App page

````markdown
---
title: <Name people see>
description: <What it is and who uses it, in one sentence.>
status: live
---

<What it is and who uses it.>

## Use it

| Surface | Address | Who can reach it |
| --- | --- | --- |

## Limits

## How it works

<150 words or fewer.>

## Operate

| Alert | Meaning | Runbook |
| --- | --- | --- |

## Reference

- Source: `apps/<dir>/`
- Manifests: `clusters/<site>/apps/<dir>/`
- Image: `ghcr.io/jonpulsifer/<image>`
````

### Platform page

````markdown
---
title: <Name>
description: <What it is, in one sentence.>
---

<What it is and what depends on it.>

## Parts

| Part | Job | Where it runs |
| --- | --- | --- |

## Rules

- <Constraint.> <What breaks when you ignore it.>

## Where it lives

- `<path>`: <what is there>
- `<source-of-truth file>`: `<key>`

## Related
````

### Host sheet

````markdown
---
title: <hostname>
description: <The machine and its job, in one sentence.>
specs:
  vendor: <vendor>
  model: <model>
  serial: <serial>
  cpu: <cpu>
  ram: <ram>
  storage: <storage>
  os: <os>
---

<What the machine is and its job.>

## What it runs

## Reach

## Quirks

<Three or fewer.>
````

## Runbooks

Runbooks follow [ASD-STE100 Simplified Technical English](https://www.asd-ste100.org/) as guidance.

- Keep steps to 20 words or fewer and other sentences to 25 or fewer.
- Write one instruction in each sentence, in the imperative and the active voice. Keep "the" and "a".
- Put the condition first: "If the pod restarts, read its logs."
- Write "make sure" in place of "verify", "ensure" and "confirm".
- Do not use phrasal verbs such as "set up". In steps, do not use -ing verb forms or contractions.
- Technical verbs such as run, commit, deploy, apply, reconcile, restart and sign in are allowed.
- Put a notice before the step it applies to.
- After a step that prints output, add a result line.
- Put reasons in the purpose sentence or a notice, not in steps.

| Notice | Use it for |
| --- | --- |
| `[!WARNING]` | Data loss, credential exposure, or damage you cannot undo |
| `[!CAUTION]` | An outage, or a failure you can recover from |
| `[!NOTE]` | Information, never an instruction |

A runbook has every skeleton section, in order. It has the WARNING only if it changes live state by hand, which breaks the [GitOps rule](../platform/how-changes-ship.md).

````markdown
---
title: <Verb> <object>
description: <What the procedure does, in one sentence.>
---

<What the procedure does and when to use it.>

> [!WARNING]
> This procedure changes live state by hand. It is an exception to the GitOps rule because <reason>.

## Before you start

- <Access, tools and state the procedure needs.>

## <Procedure>

1. <Instruction.>

   ```bash
   <command>
   ```

   Result: <what the command prints>.

## If something goes wrong

| Symptom | Cause | Action |
| --- | --- | --- |

## Related
````

## Code comments

Code carries no comments. Express constraints in names, types or tests. Apply [what to keep](#what-to-keep) before moving anything to the wiki.

- `mise run comments:check` enforces the ban with a ratchet. `packages/comments/baseline.json` lists the comment lines each file may still hold, and a count can only shrink.
- Review `mise run comments:list <path>` before `mise run comments:strip <path>`. Strip removes every counted comment under the path. Keep non-obvious constraints in tests or the relevant runbook. If a comment tracks unfinished work, follow `docs/agents/issue-tracker.md` before you remove it.
- Review the diff for changes to strings and directives. Run `mise run comments:update` to tighten the baseline, then `mise run comments:check`.
- A comment that a tool reads is a directive, and the ratchet ignores it: `biome-ignore`, `@ts-expect-error`, `shellcheck disable`, build tags, `# renovate:` annotations, the version label after a pinned digest, and shebangs. `DIRECTIVES` in `packages/comments/comments.ts` lists them.
