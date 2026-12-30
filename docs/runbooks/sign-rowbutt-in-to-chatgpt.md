---
title: Sign Crew in to ChatGPT
description: Connect Crew to the owner's ChatGPT Codex subscription from the web app, check the sign-in, and disconnect it.
---

This runbook connects [Crew](../apps/mate.md) to the owner's ChatGPT subscription with OpenAI's device code through Crew's web app (`https://kthx.<tailnet>.ts.net/mate`). Crew keeps the token in the `mate_credentials` table of mate-db, the [session store](../apps/mate/how-it-works.md#session-store). While `MATE_MODEL` is a ChatGPT model, it refreshes a token with fewer than two days left at boot and every six hours. Turns use ChatGPT first, and `MATE_FALLBACK_MODEL` when ChatGPT cannot answer. Use this runbook to connect Codex, when `MateChatGPTSignedOut` or `MateChatGPTTokenNotRefreshing` fires, or to cut Crew off. [Operate the Crew model fallback](operate-the-rowbutt-model-fallback.md) pauses ChatGPT and handles `MateModelPrimaryFailing`.

> [!WARNING]
> This runbook changes live state by hand. It is an exception to the GitOps rule because OpenAI issues the token to Crew, and git cannot hold it. The sandbox is `cluster-admin`, so the agent can read the token in mate-db and use the owner's ChatGPT account. The owner accepts this. The kill switch is [Sign out](#sign-out).

## Before you start

- Have admin access in `clusters/offsite/apps/crew/people.sops.yaml` ([Add a person to Crew](add-a-person-to-mate.md)) and reach `https://kthx.<tailnet>.ts.net/mate` on the tailnet.
- Sign in to your own ChatGPT account in a browser.
- For the log check, get `kubectl` access to Old School ([Get cluster admin access](get-cluster-admin-access.md)).

## Sign in

1. Open `https://kthx.<tailnet>.ts.net/mate`, open **Settings** in the sidebar, and choose **Connections**.
2. Click **Connect Codex** on the **OpenAI Codex (ChatGPT)** card.

   Result: Crew requests a device code from OpenAI and displays the code and sign-in link in the card for 15 minutes.

> [!WARNING]
> The first person to enter the code connects their ChatGPT account to Crew. Do not share the code outside the admin settings screen.

3. Click **Copy code**, then click **Open OpenAI sign-in** while signed in to your own ChatGPT account.
4. Enter the code and approve the sign-in.

   Result: the **OpenAI Codex (ChatGPT)** card updates to **Connected**, shows the token expiry, and displays the latency of one live test request.

5. If the test request fails, find its reason in [If something goes wrong](#if-something-goes-wrong).

As a fallback when the web app is unreachable, mentioning Crew with `chatgpt login` in an allowed Discord channel runs the same device-code flow via a private message.

## Check the sign-in

1. Open **Settings → Models & routing** in Crew's web app.

   Result: the **OpenAI Codex (ChatGPT)** card shows **Connected** with its token expiry, and **Model routing** shows **Primary**. Click **Test connection** to run a live proof request at any time.

2. Read the ChatGPT lines of the Crew log.

   ```bash
   kubectl --context offsite -n mate logs deploy/mate | grep -i chatgpt | tail -5
   ```

   Result: The log shows `the ChatGPT token is refreshed` about every eight days, and no `refused` line.

## Sign out

1. Open **Settings → Models & routing** in Crew's web app, click **Disconnect**, and confirm.

   Result: Crew deletes the token from mate-db and switches turns to the fallback model.

> [!CAUTION]
> Step 2 also signs out every other app and device on the account, and any Crew sign-in made before it.

2. In ChatGPT's security settings, sign out of all sessions.

   Result: OpenAI ends the account's sessions. No test has shown that this also ends an access token Crew already holds, which works for up to 10 days.

## If something goes wrong

> [!CAUTION]
> Do not run a second Crew against mate-db, such as a local run with its `DATABASE_URL`. Two holders of one refresh token can spend it twice, and OpenAI then refuses both.

| Symptom | Cause | Action |
| --- | --- | --- |
| `OpenAI refused to start a device sign-in (HTTP 404)` | Device code sign-in is off for the ChatGPT account. | Turn it on in ChatGPT's security settings. |
| `The sign-in code expired unused.` | Nobody entered the code in 15 minutes. | Click **Connect Codex** again. |
| `mate restarted before the sign-in finished.` | Crew stopped while it waited for the code. | Click **Connect Codex** again. |
| `mate can't reach its memory right now` | mate-db is down. | Do [Operate Postgres](operate-postgres.md). |
| `auth.openai.com could not be reached` or `chatgpt.com could not be reached` | Crew's egress policy or DNS blocks the host. | Make sure that both hosts are in `assistant.networkPolicy.egress` in `clusters/offsite/apps/crew/helm-release.yaml` on port 443. |
| The test request fails with `HTTP 401` or `HTTP 403`. | The plan does not include Codex, or OpenAI refuses the client. | Check the plan in ChatGPT's settings. |
| `MateChatGPTSignedOut` fires, or Connections shows `Refused (refresh)`. | The refresh token is revoked or spent. | Do [Sign in](#sign-in). |
| Connections shows `Refused (chatgpt)`. | chatgpt.com refuses the account or Crew's client, not only the token. | Do [Sign in](#sign-in). If its test request fails with `HTTP 401` or `HTTP 403`, check the plan. |
| `MateChatGPTTokenNotRefreshing` fires. | A day of refreshes, or an hour of rotations since chatgpt.com refused the token, failed on egress, DNS or mate-db. | Read the Crew log. If `MateStoreFailing` fires, do [Operate Postgres](operate-postgres.md). |
| After a restore of mate-db, Connections shows **Not connected**. | The nightly dump leaves out `mate_credentials`. | Do [Sign in](#sign-in). |

## Related

- [Crew](../apps/mate.md)
- [How Crew works](../apps/mate/how-it-works.md)
- [Operate the Crew model fallback](operate-the-rowbutt-model-fallback.md)
- [Operate Postgres](operate-postgres.md)
