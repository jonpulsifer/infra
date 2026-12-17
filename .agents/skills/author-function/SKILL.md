---
name: author-function
requires: [bash, read]
resources: [serve.ts]
description: Use when a session drafts, tests, or publishes a kthx HTTP function. Run the draft as a sandbox dev server and publish through the existing kthx function deployer.
---

# Author a function

1. Keep the draft in the session workspace as a JavaScript module with `export default { fetch(request, env) }`. Use Web APIs supported by the intended production target. For an existing function, read its source and target with `kthx_getFunction` before editing.
2. Run `bun --watch <skill-directory>/serve.ts ./function.js` in the session sandbox. Use the loopback URL printed by the command to test with curl. Keep named requests and expectations in a `*.test.ts` file with `bun:test` so they can be rerun after edits. Cover a normal request and a rejected request. Dev server logs stay in the sandbox.
3. The runner passes an empty bindings object and does not import saved kthx secrets. It is a dev server, not a security boundary: run only source you trust with the session's access. Do not use real credentials in fixtures. Bun preview is not proof of provider compatibility. Do not expose the loopback server publicly to share it.
4. Publish only when asked. Confirm the name, target, and reachability; read the tested file again and send those exact bytes to `kthx_saveFunction`. Check the returned function's `error` and `url`, not just tool success. Probe a known route on the live URL and report the draft's test result separately from live status.
