---
name: credential-readiness
requires: [bash]
resources: [check.sh]
description: Diagnose missing automation credentials, Connect reachability and target vault scope before a task needs 1Password or SOPS.
---

# Credential readiness

Run `.agents/skills/credential-readiness/check.sh` from the repository root
in the task environment. It checks only the UniFi helper's default vault
(`homelab`) or the task's explicit `OP_VAULT` ID. Never try other vaults.
It needs `op` plus `curl` for Connect or `timeout` for a service account.

- Connect uses `OP_CONNECT_HOST` and `OP_CONNECT_TOKEN`. The probe sends a
  single vault metadata request and discards the body. A transport failure
  differs from authentication rejection (401) or no visible vault (403/404).
- A standalone `OP_SERVICE_ACCOUNT_TOKEN` selects a direct `op vault get`.
  Failure alone does not tell you why. Neither identity substitutes for the other.
- Exit zero confirms metadata only, not item access, write permission or an
  age identity. On failure stop the dependent step. Report only the category
  and ask the owner to check provisioning. Never dump environment variables,
  list items, enable tracing, or borrow a workload token or recovery key.

For new SOPS files public recipients suffice. For edits see `sops-secrets`
and `docs/platform/secrets.md`. Run `bash .agents/skills/credential-readiness/test.sh`
for offline checks.
