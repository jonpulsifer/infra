---
title: Wiki
description: This documentation site at docs.kthx.dev, which a Bun renderer builds from docs/ and Cloudflare Pages serves, with a read-only MCP endpoint for agents.
status: live
---

The owner and agents read the homelab wiki at `docs.kthx.dev`. Cloudflare Pages serves the site and its read-only Model Context Protocol (MCP) endpoint. Both are public.

## Use it

| Surface | Address | Who can reach it |
| --- | --- | --- |
| Site | `https://docs.kthx.dev` | Anyone |
| Search | ⌘K or Ctrl+K on any page | Anyone |
| Page graph | `https://docs.kthx.dev/graph/` | Anyone |
| MCP endpoint | `https://docs.kthx.dev/mcp` | Any MCP client, with no sign-in. See [Connect an agent to the wiki](../runbooks/connect-an-agent-to-the-wiki.md). |

To change a page, edit its file in `docs/` and merge a pull request. The [style guide](../reference/style-guide.md) has the rules and page templates. `docs/nav.yaml` sets the order of the pages.

## Limits

- The build fails if a page has no title or description, or is not in `docs/nav.yaml`.
- The build also fails if a page has an H1 in its body, or links to a missing page, anchor or repo path.
- The site has no redirects. A renamed page breaks every link to its old URL.
- A change is live only after it merges to `main`. A pull request builds the site and does not deploy it.

## How it works

`apps/wiki/build.ts` renders the Markdown, search index, page graph and `pages.json` in navigation order. The MCP endpoint in `apps/wiki/functions/mcp.ts` reads that same `pages.json` on each call.

`.github/workflows/ci.yml` checks the docs, runs the renderer tests and builds the site on pull requests. On `main`, `.github/workflows/wiki.yml` deploys `dist/` to the `infra-wiki` Pages project. `terraform/network/cloudflare/wiki.tf` attaches the domain and redirects `wiki.lolwtf.ca` to it.

## Operate

Run `mise run docs:check` before pushing. For diagram changes, [commit the rendered SVGs](../reference/style-guide.md#make-pages-easy-to-read) with their sources. The wiki and kthx image builds consume the SVGs directly.

To add an MCP tool, update `TOOLS` and `call()` in `apps/wiki/functions/mcp.ts` and test it in `apps/wiki/test/mcp.test.ts`.

## Reference

- Source: `apps/wiki/`
- Pages: `docs/`
- Deploy: `.github/workflows/wiki.yml`
- Pages project and DNS record: `terraform/network/cloudflare/wiki.tf`
