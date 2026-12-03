---
title: Slingshot decisions
description: The constraints in Slingshot's source that a maintainer would otherwise break, each with the file it governs.
---

These are the constraints behind Slingshot, each with the file it governs.

## Rendering and caching

- The static params for the project page fall back to the default project, because Cache Components fails the build on an empty result. `apps/slingshot/app/[slug]/page.tsx`
- The GCP page awaits request headers first, because Cache Components rejects the random bytes that Firestore queries read before request data. `apps/slingshot/app/[slug]/page.tsx`
- The project list is cached because every page's sidebar reads it, and an uncached read fails prerendering. The actions revalidate the `projects` tag after a create or delete. `apps/slingshot/lib/projects-cache.ts`
- The layout renders the sidebar before the inset area, because the inset offsets itself with `peer-data-*` selectors that match only a preceding sibling. `apps/slingshot/app/layout.tsx`
- Webhook times and the page origin are read after mount, because the server's time zone and origin can differ from the browser's and break hydration. `apps/slingshot/components/webhook-detail.tsx`

## Environment page

- The page lists `NEXT_PUBLIC_*` variables by explicit name, because Next.js inlines only names it can see in the source. Header redaction leaves those values alone because they already ship in the client bundle. `apps/slingshot/app/environment/_components/environment.tsx`

## Server actions

- Each server action is a POST endpoint that anyone can call, so its arguments count as untrusted input. `apps/slingshot/lib/actions.ts`

## Outgoing webhooks

- Every request to a user-supplied URL goes through one sender. It checks each redirect hop against the domain allowlist and against the addresses the hostname resolves to. `apps/slingshot/lib/outgoing-webhook-sender.ts`
- The sender refuses private, loopback, link-local and mapped IPv4 ranges even when the allowlist permits the name. Any value that is not an IP fails closed. `apps/slingshot/lib/outgoing-webhook-sender.ts`
- Sensitive headers are redacted both when an outgoing webhook is stored and when it is sent, so a replay of a captured webhook cannot forward its secrets. `apps/slingshot/lib/outgoing-webhook-sender.ts`
- Outgoing header values are converted to Latin-1, and non-BMP characters and lone surrogates are dropped, because `fetch` throws on a header character above U+00FF. `apps/slingshot/lib/outgoing-webhook-sender.ts`
- Every outgoing domain is allowed outside production. In production the hostname must match `WEBHOOK_ALLOWED_OUTGOING_DOMAINS`. `apps/slingshot/lib/validate-outgoing-domain.ts`

## Storage

- The Firestore store deletes each webhook together with its project, because deleting a document leaves its subcollection behind. `apps/slingshot/lib/project-store-firestore.ts`
- Transactions read before any write. The global totals update is best effort, so a credentials failure never fails the delete. `apps/slingshot/lib/project-store-firestore.ts`
- An etag is a write timestamp that lets a poll skip an unchanged download. It never guards a write. `apps/slingshot/lib/project-store.ts`
