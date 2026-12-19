---
title: Quick sites
description: How the owner and agents publish directories at <name>.kthx.dev and control who can browse or change them.
status: live
---

The owner and agents use [kthx](../kthx.md) to publish a directory at `https://<name>.kthx.dev`.

## Use it

The CLI uses `MATE_HANDS_SOCKET` for broker tokens or `KTHX_TOKEN` with `KTHX_API_URL` for site tokens. Direct bucket access uses Application Default Credentials:

```bash
bun add -g https://kthx.dev/cli/kthx.tgz
gcloud auth application-default login
kthx init my-site     # claims a random name; --name <name> picks one
kthx deploy my-site   # syncs the directory to the site's folder
```

`kthx init` claims an unreserved name with the marker `bluenose-kthx-sites/<name>/.kthx`. `kthx rm` removes the marker, frees the name and triggers database and file deletion.

The API checks `site_grants` per login or Crew agent. A `viewer` reads source, an `editor` deploys, and an `admin` manages access and deletion. Use Crew's `site_grant_*` tools or the console. `site_set_owner` transfers ownership without redeploying.

Visibility, not grants, controls browsing:

| Visibility | Who can browse |
| --- | --- |
| Private | The signed-in site owner and admins in `KTHX_ADMIN_LOGINS` |
| Internal (`household` in the API) | Anyone who signs in through a [kthx console](../kthx.md#use-it) |
| Unlisted | Anyone with the URL |
| Public | Anyone. The directory lists the site. |

For private and internal sites, share the credential-free console link or choose a console on arrival.

Load `/api/sdk.js` for `window.kthx`. See `https://kthx.dev/skill.md` for quotas.

| Path | What it provides |
| --- | --- |
| `/api/db` | JSON documents with compare-and-swap |
| `/api/ws` | WebSocket subscriptions and rooms |
| `/api/me` | Signed visitor ID and household identity when signed in |
| `/api/files`, `/files/*` | Visitor-owned files |
| `/api/ai` | OpenAI-compatible chat on the lab's key |
| `/api/mcp` | Site MCP server for editors and admins |

## Limits

- Bucket writers bypass grants. Noninteractive overwrites of another owner's site require `--force`.
- Visibility changes and private transfers invalidate sign-ins and handoffs. Open WebSockets and downloaded files remain accessible.
- Visitors can write within rate limits. `kthx dev` uses live backends.
- Deploys upload HTML last and detect competing marker updates. Visitors can see mixed versions.
- [Restore a site](../../runbooks/restore-a-site.md) recovers files, not databases. There is no rollback.

## How it works

Behind the [kthx Apps tunnel](../kthx.md#how-it-works), `kthx-proxy --mode=edge` checks the marker. For private and internal sites, the server verifies sessions and reads a separate bucket.

Owner requests use Google ID tokens (`KTHX_ID_AUDIENCES`) or tailnet login on [`kthx.<tailnet>`](../../hosts/index.md#reach-a-host).

## Operate

| Alert | Meaning |
| --- | --- |
| `KthxServerDown` | No available kthx pod for 10 minutes |
| `KthxDatabaseDown` | `kthx-db` stops reporting. Static pages still serve. |
| `KthxDatabaseVolumeFilling` | Site databases exceed 80% of the `kthx-db` claim |
| `KthxBackupFailing` | No successful `kthx-db-backup` for 36 hours |

Each site has its own database and role. The 04:23 UTC `pg_dumpall` omits passwords. Keep `KTHX_PG_KEY` to derive them. `gs://bluenose-kthx/backups/pg/` retains dumps for 30 days. [Operate Postgres](../../runbooks/operate-postgres.md) covers Garage archives.

## Reference

- Grants: `apps/kthx/server/grants.ts` and `apps/kthx-engine/src/web/views/sites/site.tsx`
- Production test on a throwaway site: `scripts/kthx-verify.sh`
