---
title: Wiki decisions
description: The constraints behind the wiki renderer's diagrams and assets, each with the file it governs.
---

These are the constraints behind the wiki renderer and its diagrams, each with the file it governs.

## Diagrams

- D2 diagrams switch palette on the OS colour scheme, not the page's theme toggle, so the figure frame follows the OS scheme too. `apps/wiki/assets/style.css`
- The rendered D2 SVGs are committed beside their sources, because the wiki and kthx-engine builds use them and have no `d2`. `mise.toml`

## Assets

- The wiki merges the kthx engine's diagrams directory into its assets. The kthx image build prunes to its own package, so those diagrams live there. `apps/wiki/build.ts`
