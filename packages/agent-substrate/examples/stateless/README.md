# Stateless Actor Example

This directory holds a portable Agent Substrate `ActorTemplate` and an opt-in
`EgressPolicy` for exercising cold start, suspend/resume, and egress enforcement
without site-specific identifiers.

- `template.yaml` runs a digest-pinned HTTP echo binary with golden snapshots
  disabled (`GOLDEN_SNAPSHOT_MODE_DISABLED`).
- `policy.yaml` allows HTTP traffic only to
  `mock-upstream.substrate-canary.svc.cluster.local:80`. Omit creating an
  egress policy to keep an actor in default-deny mode.

Apply these files through `kubectl ate` against a target cluster context using
a scoped ServiceAccount token:

```sh
kubectl ate --context <site> --token-file <token> create atespace stateless-canary
kubectl ate --context <site> --token-file <token> create actor-template -f template.yaml
kubectl ate --context <site> --token-file <token> create actor <actor-name> -a stateless-canary --template stateless-echo
kubectl ate --context <site> --token-file <token> resume actor <actor-name> -a stateless-canary
kubectl ate --context <site> --token-file <token> create egress-policy <actor-name> -a stateless-canary -f policy.yaml
```
