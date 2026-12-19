---
title: Add a person to Crew
description: Give someone Crew's workspace in the kthx console, with their own profile, voice and daily turns.
---

This runbook adds a person to Crew's people registry, so that they can use the web app and browser calls of [Crew](../apps/mate.md) at `https://kthx.<tailnet>.ts.net/mate`. The kthx console proxy reads the login from its Tailscale Ingress and passes the person's identity to Crew. The registry maps that login to a person, and the person's `profile` is the most that any of their threads can run as.

> [!WARNING]
> The tailnet invite is an exception to the GitOps rule: the Tailscale admin console holds tailnet membership, and git does not. The registry entry changes through a pull request, like any other change.

## Before you start

- Get the operator key ([Manage SOPS secrets](manage-sops-secrets.md)), and set `SOPS_AGE_KEY_FILE=~/.config/age/keys.txt`.
- Get admin access to the tailnet in the Tailscale admin console.
- Choose an active interactive authorization binding with suitable grants. A restricted named agent can supply the binding without becoming the person’s default conversation. The deployment binding (usually `operator`) can grant infrastructure access; assign it only when the person needs those permissions.

## Invite the person to the tailnet

The grant in `terraform/network/tailscale/policy/ingress.tf` lets `autogroup:members` reach `tag:kthx-ingress` on 443, so a member needs no grant of their own.

1. In the Tailscale admin console, open Users, and invite the person.
2. After they sign in, record the login that Users shows for them.

> [!CAUTION]
> The repo and the wiki are public. Do not put the login anywhere but the encrypted registry.

## Add the registry entry

The registry is the key `people.json` of Secret `mate-people`, in `clusters/offsite/apps/mate/people.sops.yaml`. `apps/mate/src/people.ts` validates it when Crew starts.

1. Open a branch, then open the file in your editor.

   ```bash
   sops clusters/offsite/apps/mate/people.sops.yaml
   ```

2. Add an entry to `people`:

   | Field | Value |
   | --- | --- |
   | `id` | A short lowercase label. It goes into rows, logs and metrics, so it must not be a login. |
   | `name` | The display name that Crew uses for the person. |
   | `logins` | The tailnet logins from [Invite the person to the tailnet](#invite-the-person-to-the-tailnet). |
   | `profile` | An interactive profile, from [Before you start](#before-you-start). |
   | `voiceId` | An ElevenLabs voice id for their calls, or `null` for Crew's default voice. |
   | `discordId`, `slackId` | Optional. With one, the web app also lists Discord or Slack threads that the person started. |
   | `admin` | Optional boolean. Grants access to the Connections, Controls, and Channels tabs in Settings and `/api/admin/*`. When no person sets `admin: true`, Crew grants admin access to the person assigned to the legacy privileged ID (`operator`) matching `MATE_ALLOWED_USER_IDS` or `MATE_SLACK_ALLOWED_USER_IDS` (or anyone assigned that ID when none match). |
   | `dailyTurns` | The turns the person may start in a UTC day. |

3. Close the editor. `sops` encrypts the file again.
4. Read the diff.

   ```bash
   git diff clusters/offsite/apps/mate/people.sops.yaml
   ```

   Result: Every changed value is an `ENC[...]` string, and no login shows in plaintext.

5. Open a pull request. After the merge, Flux applies the Secret and Reloader restarts Crew.

## Check the person

1. Wait until Crew restarts.

   ```bash
   kubectl --context offsite -n mate rollout status deploy/mate
   ```

   Result: The command prints `deployment "mate" successfully rolled out`.

2. Ask the person to open `https://kthx.<tailnet>.ts.net/mate` on a device that is signed in to the tailnet.

   Result: The app shows their name and their turns for today.

## If something goes wrong

| Symptom | Cause | Action |
| --- | --- | --- |
| The page says that Crew does not know the login. | The login in `logins` is not the one that Tailscale sends. | Compare the entry with Users in the admin console. Logins are compared in lower case. |
| The page does not load. | The device is not on the tailnet, or it is a tagged device. A tagged device carries no login. | Sign the device in to the tailnet as the person. |
| Crew does not start after the merge, and its log shows a configuration error. | An entry fails validation, for example a repeated id or login, or a profile that is not interactive. | Correct the entry in a new pull request. |

## Related

- [Crew](../apps/mate.md)
- [How Crew works](../apps/mate/how-it-works.md)
- [Manage SOPS secrets](manage-sops-secrets.md)
