#!/bin/bash
set -euo pipefail

if [[ "${PULL_NUM:-0}" =~ ^-[0-9]+$ ]]; then
  exit 0
fi

cd /home/atlantis/policies
printf '{"user":"%s"}' "${USER_NAME:-}" \
  | conftest test --no-color --no-fail=false --namespace hooks -p only-me.rego -
