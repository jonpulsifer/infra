---
title: Quick sites
description: A kthx quick site is a directory served at https://<name>.kthx.dev from a bucket, with its own database, websocket, visitor ID, file store, model endpoint and MCP server.
status: live
---

A quick site is a directory that [kthx](../kthx.md) serves at `https://<name>.kthx.dev`, from the folder `<name>/` in the `bluenose-kthx-sites` bucket. The owner and agents deploy sites with the `kthx` command.

## Use it

Deploy with the `kthx` API using a short-lived broker token (`MATE_HANDS_SOCKET`) or scoped site token (`KTHX_TOKEN` against `KTHX_API_URL`), or with Application Default Credentials that write the bucket:

```bash
bun add -g https://kthx.dev/cli/kthx.tgz
gcloud auth application-default login
kthx init my-site     # claims a random name; --name <name> picks one
kthx deploy my-site   # syncs the directory to the site's folder
```

`kthx init` claims the name with a marker, `<name>/.kthx`, and creates an initial `admin` grant in `site_grants` for the creator. When deploying over the API (`/api/cli/sites*`), `apps/kthx/server/grants.ts` enforces at least `editor` access for deploys and `admin` access for deletes, grants, and site token management. In legacy bucket mode, deploying over someone else's site asks first, and with no terminal needs `--force`. `kthx rm` frees the name.

A site's marker carries its creator, and `site_grants` stores `viewer`, `editor`, and `admin` roles per `(site, subject)`, where a subject is a person login or a Crew agent principal (`<agent>-agent@kthx.dev` or `automation-<slug>-agent@kthx.dev`). An operator or site admin manages grants and scoped `kthx_st_*` site tokens in the Console quick-sites panel (`apps/kthx-engine/src/web/views/sites/site.tsx`) or Crew's `site_grant_*` tools, and moves a site without redeploying via `site_set_owner`. `site_list` with scope `all` shows every site alongside its owner and caller access. Global admin bypass does not apply to callers carrying `x-kthx-principal-kind: agent`.

Choose visibility in the Crew workbench:

| Visibility | Who can browse |
| --- | --- |
| Private | The signed-in site owner and platform admins in `KTHX_ADMIN_LOGINS`. Site grants control management and source files, not browser access. |
| Internal (`household` in the API) | Anyone who signs in through a [kthx console](../kthx.md#use-it) on the tailnet or the LAN. |
| Unlisted | Anyone on the internet with the URL. |
| Public | Anyone on the internet. The directory lists the site. |

For Internal and Private, copy the console link or visit the site directly and choose a console. The console signs you in and returns you to the site on its own origin. The link contains no credentials. A private site that Crew creates for a person names that person as owner. A platform admin can open an agent’s private site without taking ownership.

The SDK at `/api/sdk.js` wraps these paths as `window.kthx`, and `https://kthx.dev/skill.md` has every quota.

| Path | What it is |
| --- | --- |
| `/api/db` | JSON documents with compare-and-swap |
| `/api/ws` | Websocket subscriptions and rooms |
| `/api/me` | A signed visitor ID and, for a household session, the person |
| `/api/files`, `/files/*` | A file store. The visitor who creates a path owns it. |
| `/api/ai` | An OpenAI-compatible model on the lab's key |
| `/api/mcp` | The site as an MCP server, for its owner |

## Limits

- In legacy direct-bucket mode, anyone who may write the bucket may change any site object; sandbox agents use `KTHX_API_URL` and `MATE_HANDS_SOCKET` so sandboxes do not hold bucket write credentials.
- Each new request checks the current visibility. Changing visibility or transferring a private site invalidates site sign-in cookies and handoff links. Content already on a device and open WebSocket connections are not revoked.
- Handoffs bind to the site marker’s access epoch. A marker without an epoch uses its object generation until the next ordinary write persists the epoch. A visibility change replaces the epoch.
- A deploy is not atomic. HTML goes last, but a visitor can see a mix while it runs.
- There is no rollback. The bucket keeps three noncurrent versions of each object for 30 days: [Restore a site](../../runbooks/restore-a-site.md).
- Anyone on a site's origin can write to its backends, within rate limits.
- A name the engine reserves for a built app reads as taken.

## How it works

Cloudflare sends `*.kthx.dev` through the kthx Apps tunnel to the `kthx-apps` Gateway ([kthx](../kthx.md#how-it-works)). The unprivileged `kthx-proxy --mode=edge` process resolves access from the site marker and reads files from the Google Cloud Storage API (routing Internal and Private sites to the server for session checks and private storage). It forwards the model endpoint, WebSocket rooms and file API to the kthx server.

`kthx deploy` uploads the files whose CRC-32C differs, deletes the rest, and rewrites the marker only if its generation is the one it read, so a racing deploy fails.

Owner calls take a Google ID token whose email the marker names, with an audience in `KTHX_ID_AUDIENCES`, or the tailnet login on [`kthx.<tailnet>`](../../hosts/index.md#reach-a-host).

A site gets its Postgres database and role on `kthx-db` at its first `/api/db` or `/api/ws` call. `KTHX_PG_KEY` derives each password. The server drops a site's database and files when its marker is gone.

## Operate

| Alert | Meaning | Runbook |
| --- | --- | --- |
| `KthxServerDown` | No kthx pod has been available for 10 minutes, longer than a deploy | |
| `KthxDatabaseDown` | `kthx-db` is not reporting. Pages still serve. | [Operate Postgres](../../runbooks/operate-postgres.md) |
| `KthxDatabaseVolumeFilling` | Site databases fill more than 80% of the `kthx-db` claim | [Operate Postgres](../../runbooks/operate-postgres.md) |
| `KthxBackupFailing` | `kthx-db-backup` has not succeeded in 36 hours | [Operate Postgres](../../runbooks/operate-postgres.md) |

A nightly `pg_dumpall` at 04:23 UTC writes to `backups/pg/` in the `bluenose-kthx` bucket, which keeps each dump 30 days. CloudNativePG archives `kthx-db` to offsite's Garage.

This tests production on a throwaway site:

```bash
scripts/kthx-verify.sh
```

`apps/kthx/scripts/move-sites.ts` copies each site's serving release from `releases/` in `bluenose-kthx` into the bucket, and writes only with `--apply`.

## Reference

- Decisions: [Quick sites decisions](sites/decisions.md)
