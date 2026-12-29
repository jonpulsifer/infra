---
title: Connect an agent to kthx
description: Mint an agent token in the kthx console and connect an MCP client, Crew or the owner's workstation to the kthx engine, which serves each console command as a tool.
---

Use this runbook to give an MCP client the commands of the kthx built-apps console. The kthx engine on Old School serves each command in `apps/kthx-engine/src/commands/registry.ts` as a Model Context Protocol (MCP) tool at `https://mcp.kthx.dev/mcp`. The endpoint accepts only an agent token, which you mint in the household console. A token lasts 90 days. The console shows it once, because kthx stores only its SHA-256 hash.

## Before you start

- Sign in as the installation owner ([Install kthx](install-kthx.md#configure-the-console)). The Cloudflare tunnel forwards `/mcp` from the internet.
- Get an MCP client that speaks streamable HTTP, such as Claude Code.

## Mint an agent token

> [!NOTE]
> An agent token cannot mint another token. The browser session cookie does not work as a bearer token.

1. Open the household console from [kthx](../apps/kthx.md#use-it).
2. Go to Settings, then Identity.
3. In the "Agent tokens" card, select "Mint an agent token".

   Result: The card shows the token and "Copy this now — it is not shown again."

4. Copy the token into your password manager.

## Connect a client

> [!WARNING]
> An agent token can run every command except the ones [Ownership and security](../apps/kthx/security.md#identities) lists, including the commands that delete Apps and Datastores. No token is read-only. Use a client that asks you to approve each call.

1. Store the token in the `TOKEN` variable.

   ```bash
   read -rs TOKEN
   ```

   Paste the token, then press Enter. The shell does not show the token.

2. If the client is Claude Code, add the server.

   ```bash
   claude mcp add --transport http kthx https://mcp.kthx.dev/mcp --header "Authorization: Bearer $TOKEN"
   ```

   Result: The command prints `Added HTTP MCP server kthx with URL: https://mcp.kthx.dev/mcp to local config`.

3. If the client reads a JSON file, add the server to it.

   ```json
   {
     "mcpServers": {
       "kthx": {
         "type": "http",
         "url": "https://mcp.kthx.dev/mcp",
         "headers": { "Authorization": "Bearer <token>" }
       }
     }
   }
   ```

4. Make sure the endpoint lists its tools.

   ```bash
   curl -s https://mcp.kthx.dev/mcp \
     -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq '.result.tools | length'
   ```

   Result: A number larger than zero.

5. Ask the client to call `getDeveloperSurfaces`. The tool is read-only.

   Result: The endpoint's private and public URLs, and the site origin and zone.

## Connect from Windows over stdio

The public endpoint requires TLS 1.3. If a Windows client supports standard input and output (stdio) but fails during the HTTPS handshake, use PowerShell 7.4 or later for the connection.

1. From the repository root, run:

   ```powershell
   pwsh -NoProfile -File scripts/kthx-mcp.ps1 -Setup
   ```

2. Paste the token without `Bearer`. The script checks `tools/list` before saving the token with Windows Data Protection (DPAPI) in `%LOCALAPPDATA%\kthx-mcp.dpapi`. Processes under your Windows account can decrypt it.
3. Copy the printed TOML entry into your client's configuration. Keep the script at that path. Restart the client and check that `kthx_external` lists tools.

Run setup again to replace the token. To disconnect, remove the entry and the DPAPI file and [revoke the token](#revoke-a-token).

## Give Crew a token

[Crew](../apps/mate.md) runs every command without approval, so the warning above applies in full. Crew reaches the engine through `agentgateway` on Old School. `mate` presents a projected ServiceAccount token (`audience: agentgateway`), and `agentgateway` checks `jwt.sub == "system:serviceaccount:mate:mate"` before forwarding to `kthx-engine` with its own projected token (`audience: kthx-engine`, admitted by `KTHX_ENGINE_AGENT_SUBJECTS=system:serviceaccount:agentgateway:agentgateway`).

1. Make sure `agentgateway` is ready on Old School.

   ```bash
   kubectl --context offsite -n agentgateway get deploy agentgateway
   ```

   Result: `READY` shows `1/1`.

2. Make sure Crew lists the gateway tools at startup.

   ```bash
   kubectl --context offsite -n mate logs deploy/mate | grep 'gateway MCP listed' | tail -n 1
   ```

   Result: the log prints `gateway MCP listed` with a positive `tools` count.

3. In a Crew thread, ask which `kthx` tools the agent has.

   Result: Crew names tools whose names start with `kthx_`.

If `kthx_*` tools are missing, check `clusters/offsite/agentgateway/configmap.yaml`, `clusters/offsite/agentgateway/network-policy.yaml`, and `KTHX_ENGINE_AGENT_SUBJECTS` in `clusters/offsite/apps/kthx-engine/helm-release.yaml`.

## Give the workstation a token

The `mate` pi package connects pi on the owner's workstation to the engine. `pi/mate/extensions/mcp.ts` in the dotfiles repository reads the token with `op read` when pi starts, so the token never enters pi's environment. pi names the tools `mcp__kthx__*`.

> [!WARNING]
> pi asks for no approval before each call, so the warning in [Connect a client](#connect-a-client) applies in full. The owner accepts this for the workstation token.

1. Mint an agent token as above. Do not use Crew's token.
2. In the `homelab` vault in 1Password, create an API Credential item titled `workstation kthx agent token`.
3. Put the token in the item's `credential` field.
4. Put the date 90 days after the mint in the item's `expires` field.
5. Make sure that the item resolves. The command does not print the token.

   ```bash
   op read 'op://homelab/workstation kthx agent token/credential' >/dev/null && echo resolves
   ```

   Result: The command prints `resolves`.

6. Start pi from a shell where `op` is signed in.
7. Ask pi to call the kthx tool `getDeveloperSurfaces`. The tool is read-only.

   Result: The endpoint's private and public URLs, and the site origin and zone.

The extension sends this `Authorization` header, a command that pi runs in a shell:

```text
!t=$(op read 'op://homelab/workstation kthx agent token/credential') && printf 'Bearer %s' "$t"
```

If `op` fails, pi reports that `kthx` failed and starts without it. pi reads the token once when it starts, so restart pi after you replace the token.

## Revoke a token

1. Go to Settings, then Identity, in the console.
2. In the "Agent tokens" card, find the token by its mint date and last use.
3. Select "Revoke".

   Result: The card does not list the token. Your browser session stays signed in.

## If something goes wrong

| Symptom | Cause | Action |
| --- | --- | --- |
| HTTP 401 with "this surface needs an agent token". | The token is missing, expired, revoked, or a browser cookie. | Mint a new agent token. |
| HTTP 405 with "POST JSON-RPC here". | The request is not a POST. | Use POST. The endpoint does not stream Server-Sent Events (SSE). |
| HTTP 404 on `/mcp`. | The host is not a kthx engine host. | Use `https://mcp.kthx.dev/mcp`. |
| A tool result has `isError` set to `true`. | kthx refused the command. The text has a code, such as `NOT_DEPLOYABLE` or `INVALID_INPUT`, and the sentence the console shows. | Correct the input as the sentence tells you. Call the tool again. |
| A tool result has the code `FORBIDDEN`. | An agent token called `mintAgentToken`. | Mint tokens in the console. |

## Related

- [Built apps](../apps/kthx/built-apps.md)
- [Connect an agent to the wiki](connect-an-agent-to-the-wiki.md)
