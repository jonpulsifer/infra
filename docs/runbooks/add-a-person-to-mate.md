---
title: Add a person to Crew
description: Give someone Crew and kthx access with a WebAuthn passkey invite, their own profile, voice and agent access.
---

This runbook adds a person to [Crew](../apps/mate.md) and the kthx console at `https://crew.kthx.dev`. Access requires both an entry in Crew's people registry (`clusters/offsite/apps/mate/people.sops.yaml`) and a WebAuthn passkey enrolled through an admin-minted invite link in Settings → Account.

## Before you start

- Get the operator key ([Manage SOPS secrets](manage-sops-secrets.md)), and set `SOPS_AGE_KEY_FILE=~/.config/age/keys.txt`.
- Sign in to `https://crew.kthx.dev` as the owner or an admin.
- Choose an active interactive authorization binding with suitable grants.

## Add the registry entry

1. Open a branch and edit the encrypted registry:

   ```bash
   sops clusters/offsite/apps/mate/people.sops.yaml
   ```

2. Add an entry to `people`:

   | Field | Value |
   | --- | --- |
   | `id` | A short lowercase label. It goes into rows, logs and metrics, so it must not be a login. |
   | `name` | The display name that Crew uses for the person. |
   | `logins` | The lowercase email login matched against their passkey invite. |
   | `profile` | An interactive profile. |
   | `voiceId` | An ElevenLabs voice id for their calls, or `null` for Crew's default voice. |
   | `discordId` | Optional. With this ID, the web app also lists Discord threads that the person started. |
   | `admin` | Optional boolean. Grants Crew administration access. Owner and superadmin actions require separate permissions. When no person sets `admin: true`, Crew grants admin access to the person assigned to the legacy privileged ID (`operator`) matching `MATE_ALLOWED_USER_IDS` (or anyone assigned that ID when none match). |

3. Review `git diff clusters/offsite/apps/mate/people.sops.yaml`, confirm all changed values remain encrypted, and merge the PR.

## Mint a passkey invite

1. Open `https://crew.kthx.dev/settings/account`.
2. Under **Household passkeys & invites**, enter the same `personId`, email `login`, `displayName`, and `role`.
3. Select **Create invite link** and share the one-time link directly with the person (valid for 24 hours).
4. Have them open the link on a LAN or tailnet device and create a passkey.

## Check the person

1. Confirm `kubectl --context offsite -n mate rollout status deploy/mate` succeeds after any registry change.
2. Confirm the person can sign in at `https://crew.kthx.dev/mate` with their passkey and sees their name and daily turn limit.

## Related

- [Crew](../apps/mate.md)
- [How Crew works](../apps/mate/how-it-works.md)
- [Manage SOPS secrets](manage-sops-secrets.md)
