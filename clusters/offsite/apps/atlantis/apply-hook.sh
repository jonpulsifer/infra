#!/bin/bash
set -euo pipefail
cd /home/atlantis/policies
printf '{"user":"%s"}' "${USER_NAME:-}" \
  | conftest test --no-color --no-fail=false --namespace appliers -p appliers.rego -
