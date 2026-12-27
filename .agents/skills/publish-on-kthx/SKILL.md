---
name: publish-on-kthx
requires: [site_create, site_write_files]
resources: []
description: Publish or update a kthx site without losing files or changing its audience.
---

# Publish a site

- Check the site, ownership and intended audience before writing. `private` requires sign-in, `household` admits LAN or tailnet visitors without sign-in, and anyone with the URL can open `unlisted` or `public` sites. Only `public` appears in the directory.
- Use `site_create` for a new site. For updates, read the current files with `site_read_files` and patch only the intended paths with `site_write_files`. Preserve visibility. If another edit races yours, compare again before writing.
- `deleteMissing` and CLI deploys can remove remote files. Use only with a complete source and explicit approval for removals. Check `docs/apps/kthx/sites.md` and `docs/runbooks/restore-a-site.md` for recovery limits.
- Verify the returned URL and any API separately. For a built app, match the commit and target in `kthx_listDeploys` and `kthx_getDeployDetail` and check for `LIVE`. HTTP success alone cannot identify a release.
