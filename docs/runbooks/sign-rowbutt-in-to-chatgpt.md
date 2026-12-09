---
title: Sign Rowbutt in to ChatGPT
description: Connect mate to the owner's ChatGPT Codex subscription from the web app, check the sign-in, and disconnect it.
---

This runbook connects [Rowbutt](../apps/mate.md) to the owner's ChatGPT subscription with OpenAI's device code through mate's web app (`https://kthx.<tailnet>.ts.net/mate`). mate, the process behind Rowbutt, keeps the token in the `mate_credentials` table of mate-db, the [session store](../apps/mate/how-it-works.md#session-store). While `MATE_MODEL` is a ChatGPT model, it refreshes a token with fewer than two days left at boot and every six hours. Turns use ChatGPT first, and `MATE_FALLBACK_MODEL` when ChatGPT cannot answer. Use this runbook to connect Codex, when `MateChatGPTSignedOut` or `MateChatGPTTokenNotRefreshing` fires, or to cut mate off. [Operate the Rowbutt model fallback](operate-the-rowbutt-model-fallback.md) pauses ChatGPT and handles `MateModelPrimaryFailing`.

> [!WARNING]
> This runbook changes live state by hand. It is an exception to the GitOps rule because OpenAI issues the token to mate, and git cannot hold it. The sandbox is `cluster-admin`, so the agent can read the token in mate-db and use the owner's ChatGPT account. The owner accepts this. The kill switch is [Sign out](#sign-out).

## Before you start

- Have admin access in `clusters/offsite/apps/mate/people.sops.yaml` ([Add a person to mate](add-a-person-to-mate.md)) and reach `https://kthx.<tailnet>.ts.net/mate` on the tailnet.
- Sign in to your own ChatGPT account in a browser.
- For the log check, get `kubectl` access to offsite ([Get cluster admin access](get-cluster-admin-access.md)).

## Sign in

1. Open `https://kthx.<tailnet>.ts.net/mate`, open **Settings** in the sidebar, and choose **Connections**.
2. Click **Connect Codex** on the **OpenAI Codex (ChatGPT)** card.

   Result: mate requests a device code from OpenAI and displays the code and sign-in link in the card for 15 minutes.

> [!WARNING]
> The first person to enter the code connects their ChatGPT account to mate. Do not share the code outside the admin settings screen.

3. Click **Copy code**, then click **Open OpenAI sign-in** while signed in to your own ChatGPT account.
4. Enter the code and approve the sign-in.

   Result: the **OpenAI Codex (ChatGPT)** card updates to **Connected**, shows the token expiry, and displays the latency of one live test request.

5. If the test request fails, find its reason in [If something goes wrong](#if-something-goes-wrong).

As a fallback when the web app is unreachable, mentioning Rowbutt with `chatgpt login` in an allowed Discord or Slack channel runs the same device-code flow via a private message.

## Check the sign-in

1. Open **Settings → Connections** in mate's web app.

   Result: the **OpenAI Codex (ChatGPT)** card shows **Connected** with its token expiry, and **Model routing** shows **Primary**. Click **Test connection** to run a live proof request at any time.

2. Read the ChatGPT lines of the mate log.

   ```bash
   kubectl --context offsite -n mate logs deploy/mate | grep -i chatgpt | tail -5
   ```

   Result: The log shows `the ChatGPT token is refreshed` about every eight days, and no `refused` line.

## Sign out

1. Open **Settings → Connections** in mate's web app, click **Disconnect**, and confirm.

   Result: mate deletes the token from mate-db and switches turns to the fallback model.

> [!CAUTION]
> Step 2 also signs out every other app and device on the account, and any mate sign-in made before it.

2. In ChatGPT's security settings, sign out of all sessions.

   Result: OpenAI ends the account's sessions. No test has shown that this also ends an access token mate already holds, which works for up to 10 days.

## If something goes wrong

> [!CAUTION]
> Do not run a second mate against mate-db, such as a local run with its `DATABASE_URL`. Two holders of one refresh token can spend it twice, and OpenAI then refuses both.

| Symptom | Cause | Action |
| --- | --- | --- |
| `OpenAI refused to start a device sign-in (HTTP 404)` | Device code sign-in is off for the ChatGPT account. | Turn it on in ChatGPT's security settings. |
| `The sign-in code expired unused.` | Nobody entered the code in 15 minutes. | Click **Connect Codex** again. |
| `mate restarted before the sign-in finished.` | mate stopped while it waited for the code. | Click **Connect Codex** again. |
| `mate can't reach its memory right now` | mate-db is down. | Do [Operate Postgres](operate-postgres.md). |
| `auth.openai.com could not be reached` or `chatgpt.com could not be reached` | mate's egress policy or DNS blocks the host. | Make sure that both hosts are in `clusters/offsite/apps/mate/network-policy.yaml` on port 443. |
| The test request fails with `HTTP 401` or `HTTP 403`. | The plan does not include Codex, or OpenAI refuses the client. | Check the plan in ChatGPT's settings. |
| `MateChatGPTSignedOut` fires, or Connections shows `Refused (refresh)`. | The refresh token is revoked or spent. | Do [Sign in](#sign-in). |
| Connections shows `Refused (chatgpt)`. | chatgpt.com refuses the account or mate's client, not only the token. | Do [Sign in](#sign-in). If its test request fails with `HTTP 401` or `HTTP 403`, check the plan. |
| `MateChatGPTTokenNotRefreshing` fires. | A day of refreshes, or an hour of rotations since chatgpt.com refused the token, failed on egress, DNS or mate-db. | Read the mate log. If `MateStoreFailing` fires, do [Operate Postgres](operate-postgres.md). |
| After a restore of mate-db, Connections shows **Not connected**. | The nightly dump leaves out `mate_credentials`. | Do [Sign in](#sign-in). |

## Related

- [Rowbutt](../apps/mate.md)
- [How Rowbutt works](../apps/mate/how-it-works.md)
- [Operate the Rowbutt model fallback](operate-the-rowbutt-model-fallback.md)
- [Operate Postgres](operate-postgres.md)
