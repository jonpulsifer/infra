---
name: author-function
requires: [bash, read]
resources: [serve.ts]
description: Preview a kthx HTTP function on loopback and verify the tested source before publishing.
---

# Preview a kthx function

1. For an existing function, read its source and target with `kthx_getFunction`. Use `export default { fetch(request, env) }` and the target's Web APIs.
2. Run `bun --watch .agents/skills/author-function/serve.ts ./function.js` (scoped workspace: `.mate-skills/author-function/serve.ts`). Test the printed loopback URL and save success and rejection cases with `bun:test`.
3. Bindings are empty, but code runs with your session's access. Run only trusted source, use fake fixtures and keep the server local. Bun cannot prove provider compatibility.
4. Publish only on request. Confirm the name, target and reachability. Re-read the tested file, send those bytes to `kthx_saveFunction`, check `error` and `url`, and probe a known route. Report local and live results separately.
