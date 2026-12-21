---
title: Place an Agent Substrate actor
description: Deploy a portable stateless actor to Old School or Folly with explicit contexts and site-local tokens.
---

Use this runbook to launch a stateless HTTP actor on either `offsite` (Old School) or `folly` (Folly) without changing the other site.

Each cluster runs an independent Agent Substrate control plane, certificate authority, database, and Garage snapshot bucket. Choose the target context explicitly on every command.

## Before you start

- Install `kubectl-ate` matching the pinned release in `clusters/base/platform/agent-substrate/v1.1.0/`.
- Have kubeconfig access to `offsite` or `folly`.
- Keep the site-neutral template in `packages/agent-substrate/examples/stateless/template.yaml`.
- Do not copy credentials, tokens, or `atespace` state across clusters.

## Place an actor

1. Choose one target context and mint a short-lived operator token.

   ```bash
   SITE=offsite
   umask 077
   kubectl --context "$SITE" create token -n ate-system substrate-operator \
     --audience api.ate-system.svc --duration 15m > /tmp/substrate-operator.jwt
   ```

   Result: `/tmp/substrate-operator.jwt` stores a bearer token scoped to the chosen cluster.

> [!NOTE]
> Never reuse a deleted `atespace` name or actor name. Policy and token caches key by name, so reuse can apply stale state.

2. Create an `atespace` for the workload on the chosen cluster.

   ```bash
   kubectl-ate --context "$SITE" --token-file /tmp/substrate-operator.jwt \
     create atespace stateless-canary
   ```

   Result: `kubectl-ate` prints the new `atespace` name.

3. Create the `ActorTemplate` from `packages/agent-substrate/examples/stateless/template.yaml`.

   ```bash
   kubectl-ate --context "$SITE" --token-file /tmp/substrate-operator.jwt \
     create actor-template -f packages/agent-substrate/examples/stateless/template.yaml
   ```

   Result: `kubectl-ate` prints `stateless-echo` with golden snapshots set to `DISABLED`.

4. Create a new actor with a unique name.

   ```bash
   kubectl-ate --context "$SITE" --token-file /tmp/substrate-operator.jwt \
     create actor echo-1 -a stateless-canary --template stateless-echo
   ```

   Result: `kubectl-ate` prints `echo-1` in `ACTOR_STATE_SUSPENDED` with no egress policy.

5. Resume the actor and make sure it enters `ACTOR_STATE_RUNNING`.

   ```bash
   kubectl-ate --context "$SITE" --token-file /tmp/substrate-operator.jwt \
     resume actor echo-1 -a stateless-canary
   ```

   Result: `kubectl-ate` prints `ACTOR_STATE_RUNNING` with the assigned worker pod on `hotrod` (`offsite`) or `swell` (`folly`).

6. Reach the actor through the cluster router proxy.

   ```bash
   kubectl-ate --context "$SITE" --token-file /tmp/substrate-operator.jwt \
     proxy actor echo-1 18080:80 -a stateless-canary
   ```

   Result: requests to `http://127.0.0.1:18080/` return HTTP 200 from the echo container.

> [!NOTE]
> `ActorTemplate` objects are immutable. To roll a new image or command, create a second template and update a suspended actor with `kubectl-ate update actor --template`.

## Remove the test actor

1. Delete the actor, template, and test `atespace`.

   ```bash
   kubectl-ate --context "$SITE" --token-file /tmp/substrate-operator.jwt \
     delete actor echo-1 -a stateless-canary
   kubectl-ate --context "$SITE" --token-file /tmp/substrate-operator.jwt \
     delete actor-template stateless-echo -a stateless-canary
   kubectl-ate --context "$SITE" --token-file /tmp/substrate-operator.jwt \
     delete atespace stateless-canary
   ```

   Result: the control plane deletes durable snapshots from the local `substrate-snapshots` bucket.

2. Delete the temporary token file.

   ```bash
   rm -f /tmp/substrate-operator.jwt
   ```

   Result: no operator token remains on disk.

## If something goes wrong

| Symptom | Cause | Action |
| --- | --- | --- |
| `Unauthenticated` with `token issuer ... not trusted` | Token came from the other cluster | Mint a new token from the target `--context` |
| `PermissionDenied` on `ate-api-server` | Principal lacks an `AccessPolicy` role | Grant access to the principal in that `atespace` |
| DNS lookup returns `NXDOMAIN` inside the actor | No `EgressPolicy` allows the host | Keep default-deny or apply `packages/agent-substrate/examples/stateless/policy.yaml` |
| Missing kubeconfig context error | Wrong `--context` flag | Check `kubectl config get-contexts`; `kubectl-ate` fails closed with no fallback |

## Related

- [Operate Agent Substrate](operate-agent-substrate.md)
- [Kubernetes](../platform/kubernetes.md)
- [Apply a Kubernetes change](apply-a-kubernetes-change.md)
