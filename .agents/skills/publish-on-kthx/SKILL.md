---
name: publish-on-kthx
requires: [site_create, site_write_files]
description: >-
  Put a directory on the internet as a kthx quick site with the kthx CLI, or
  drive kthx built apps through the kthx MCP tools. Use when asked to publish,
  list, restore or delete a site on kthx.dev, or to build and deploy an app
  through kthx.
metadata:
  wiki: https://docs.kthx.dev/apps/kthx/sites/
---

# Publish on kthx

kthx is the lab's hosting product, `docs/apps/kthx.md`. It has two kinds of
app: a quick site, a directory served at `https://<name>.kthx.dev`
(`docs/apps/kthx/sites.md`), and a built app, a repository built and deployed
to a cluster or a cloud (`docs/apps/kthx/built-apps.md`). `packages/kthx/skill.md`
is the API reference a quick site's own code uses: `window.kthx`, `/api/db`,
`/api/ws`, `/api/files`, `/api/ai` and `/api/mcp`.

## Quick sites

Inside Mate, use the native `site_*` tools to create a site, update its files and set its visibility. The artifact workbench previews the site in its thread.

Use `household` to require a household session, `unlisted` to share the internet URL privately, and `public` to list it in the public directory. Unlisted and public sites both admit anyone with the URL. After `await kthx.ready`, read `kthx.me.person` for the signed-in person. It is null for an anonymous visitor.

A site is the folder `<name>/` in the `bluenose-kthx-sites` bucket, and the CLI
writes it with the caller's Google Application Default Credentials. Their
email owns the site. On the owner's workstation that is
`gcloud auth application-default login`. A Rowbutt sandbox needs an
`external_account` file for the `kthx-deployer` service account in
`GOOGLE_APPLICATION_CREDENTIALS`, and its sites are owned by that account.

```bash
kthx init --name <name> <dir>   # claims the name; writes <dir>/kthx.json
kthx deploy <dir>               # syncs the directory: changed files, HTML last
kthx ls                         # every site of yours; in a site's dir, its owner
printf '%s\n' <name> | kthx rm  # deletes the site and frees the name
```

- A site someone else owns: `kthx deploy` and `kthx rm` ask first, and with no
  terminal they refuse with `NOT_YOURS`. Pass `--force` only when the owner
  asked for the change. Ownership is a courtesy, not a lock.
- `kthx deploy` syncs the entire directory and deletes remote files absent from
  it. To edit an existing site, start from its complete source, including its
  `SKILL.md` if it serves one. Compare the files before deploying; a downloaded
  page alone is not the site's source. If a partial deploy removes a file, use
  `docs/runbooks/restore-a-site.md` to recover its prior object version.
- `RACED` means another deploy rewrote the site while yours ran. Compare its
  current files with your source before deploying again.
- There is no rollback. `docs/runbooks/restore-a-site.md` copies files back
  from the bucket's noncurrent versions, for 30 days.
- A deploy shows within about 10 seconds, and is not atomic. Check the page
  with a bounded request. If the site serves an API, check a known API route
  separately; a page response does not establish that the API works:

  ```bash
  curl -fsS --max-time 10 -o /dev/null -w '%{http_code}\n' https://<name>.kthx.dev/
  curl -fsS --max-time 10 -o /dev/null -w '%{http_code}\n' https://<name>.kthx.dev/<known-api-route>
  ```

  Check the response against each route's expected status, including auth
  responses. Report a redirect, timeout or other unexpected response as
  unverified health; do not infer database health from these checks.
- `kthx rm` asks for the site's name on stdin and deletes nothing without it.
- Run `kthx init` first, or run `kthx deploy` from inside the directory.
  `kthx deploy` on a directory with no `kthx.json` writes one to the current
  directory, not the target.
- Never run `kthx upgrade` in a sandbox. The image bakes the CLI, and upgrade
  installs a second copy the sandbox's `kthx` never runs.
- For a report informed by a private recording, check that the sandbox can
  decode it with `ffprobe` and `ffmpeg` before promising a visual review. A
  Slack attachment's name and thumbnail do not show its motion. Download it
  only with the bot's `files:read` scope, inspect frames locally, and publish
  findings without the recording, frames or private screen content.
- Never commit a site's `kthx.json` or `SKILL.md` into this repository unless
  the site's source lives here.

## Built apps

The kthx MCP server has one tool per console command. Rowbutt gets them as
`kthx_*` tools when mate holds an agent token. pi on the owner's workstation
gets them as `mcp__kthx__*` tools from the `mate` pi package, with the owner's
workstation token and never the bot's; load them with `tool_search`.
`docs/runbooks/connect-an-agent-to-kthx.md` says what a token can and cannot
do, and `docs/apps/kthx/security.md` lists the identities. No kthx tools in
the session means no token, an expired or revoked token, or, for Rowbutt, that
mate has not reached the engine since it started; mate retries every minute.
Say which is likely rather than retry, and do not assume the token is bad.

After a built app change merges, check its deployment with `kthx_listDeploys`
then `kthx_getDeployDetail` for the matching commit. Confirm the target deploy
is `LIVE` before asking the owner to test it. A green repository CI run or an
HTTP 200 from the app does not establish which version the target serves.
