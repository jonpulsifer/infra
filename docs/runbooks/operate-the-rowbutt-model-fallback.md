---
title: Operate the Crew model fallback
description: Check which model answers Crew, pause ChatGPT from the web app or switch to the fallback in git, and drill the fallback.
---

[Crew](../apps/mate.md) sends each model request to ChatGPT first, and to `MATE_FALLBACK_MODEL` when ChatGPT cannot answer. [Model routing](../apps/mate/how-it-works.md#model-routing) says when. Use this runbook when `MateModelPrimaryFailing` fires, to keep turns off ChatGPT, or to show that the fallback can continue a thread.

## Before you start

- Have admin access in `clusters/offsite/apps/mate/people.sops.yaml` ([Add a person to Crew](add-a-person-to-mate.md)) and reach `https://kthx.<tailnet>.ts.net/mate` on the tailnet.
- For the log check, get `kubectl` access to Old School ([Get cluster admin access](get-cluster-admin-access.md)).

## Check the route

1. Open `https://kthx.<tailnet>.ts.net/mate`, open **Settings**, and choose **Connections**.

   Result: the **Model routing** card shows **Primary** or **Fallback**, with the reason, next retry time, and request counts since boot.

2. Read the failures of the Crew log.

   ```bash
   kubectl --context offsite -n mate logs deploy/mate | grep 'ChatGPT failed' | tail -5
   ```

   Result: each line names the `reason` and the HTTP `status`.

## Pause and resume

A pause sends every turn to the fallback without a deploy. Crew persists the pause deadline in `mate_settings` in `mate-db`, so it survives pod restarts until the deadline passes or you resume.

1. In **Settings → Connections & channels**, click **Pause 15m**, **Pause 1h**, **Pause 4h**, or **Pause 24h** on the **Model routing** card.
2. To end the pause early, click **Resume ChatGPT**.

On Discord or Slack, `chatgpt pause [minutes]` and `chatgpt resume` adjust the same persisted pause state.

## Switch to the fallback in git

To turn off ChatGPT sign-in management completely until reverted:

1. In `clusters/offsite/apps/mate/deployment.yaml`, set `MATE_MODEL` to the value of `MATE_FALLBACK_MODEL`.
2. Set `MATE_FALLBACK_MODEL` to `none`.
3. Merge the change in a pull request.

   Result: after Flux rolls Crew, its `mate starting` log line shows `"chatgpt":false`. Crew stops refreshing the ChatGPT token and shows Codex as **Disabled** in **Settings → Connections & channels**.

4. To switch back, revert the change in a pull request.

   Result: Codex returns in **Settings → Connections & channels**. If it shows **Not connected**, do [Sign Crew in to ChatGPT](sign-rowbutt-in-to-chatgpt.md).

## Drill the fallback

A drill shows that the fallback model can continue a thread that ChatGPT started.

1. In **Settings → Connections & channels**, click **Pause 15m**.
2. In a thread that ChatGPT answered, ask Crew for a task that runs a command.

   Result: the topbar shows **ChatGPT fallback active**, and the fallback model finishes the turn.

3. Return to **Settings → Connections & channels** and click **Resume ChatGPT**.

## If something goes wrong

| Symptom | Cause | Action |
| --- | --- | --- |
| `MateModelPrimaryFailing` fires. | `chatgpt.com` is out of reach or fails, or refuses the request, such as for a model the plan lacks. | Do [Check the route](#check-the-route). Make sure that `chatgpt.com` is in `clusters/offsite/apps/mate/network-policy.yaml` on port 443. Check the plan. |
| A turn ends with `↪️ ChatGPT's usage limit is reached`. | The plan's usage limit is spent. | Wait for the reset, or pause ChatGPT in **Settings → Connections & channels**. |
| A turn ends with `🔑`. | Crew holds no working ChatGPT sign-in. | Do [Sign Crew in to ChatGPT](sign-rowbutt-in-to-chatgpt.md). |

## Related

- [Crew](../apps/mate.md)
- [How Crew works](../apps/mate/how-it-works.md#model-routing)
- [Sign Crew in to ChatGPT](sign-rowbutt-in-to-chatgpt.md)
