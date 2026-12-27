---
name: switchboard
requires: [bash, grant:switchboard]
resources: [request.sh]
description: Ring the owner, rehearse an approved mission call or edit a Switchboard phone persona.
---

# Switchboard

From `.agents/skills/switchboard/` (scoped workspace: `.mate-skills/switchboard/`), run `bash request.sh <action> [id]`. Pass one JSON object on stdin for writes. See `docs/apps/switchboard.md` for limits.

- `ring`: only when asked to call the owner. Send `{"reason":"one short, non-sensitive line"}`.
- `rehearse`: send the approved `target` key, `keyword`, `scenario` and simulated `callee`. Check the result for fair play. Never seek personal details. Only on explicit request, use `dial` once with the same target, keyword and scenario. For a pending result use `score <conversationId>`; never redial.
- `persona <name>`: read before an explicitly requested live `patch <name>`. Send only changed fields, including the full prompt if it changes. Check with `simulate <name>` using `caller` and any `dynamic_variables`.

Report the status or score, not raw transcripts or persona text. Never retry a failed call or switch to another provider.
