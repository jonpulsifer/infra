---
title: NixOS node image decisions
description: The constraints behind the NixOS node image build and its seed fetch, each with the file it governs.
---

These are the constraints behind the NixOS node image, each with the file it governs. Read the file before you change the behavior a bullet describes.

## Image pinning

- fleetd installs only images pinned by URL and digest, so each build pins its image in `classes.json` through a pull request the continuous-delivery App opens and merges. `.github/workflows/node-images.yml`

## Class table precedence

- The `nixos` class must exist in the class table before a build pins its image, and fleetd prefers the class table's pin over the Talos root's tag. `.github/workflows/node-images.yml`

## Seed fetch

- fleetd burns the install code on the first acknowledged seed read, so `fleet-seed` retries only transport failures and a short list of server-side statuses. Any other answer is final. `apps/fleetd/cmd/fleet-seed/main.go`
