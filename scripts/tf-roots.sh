#!/usr/bin/env bash
set -euo pipefail

mode="${1:-}"
shift || true

roots() {
  if (($# > 0)); then
    printf '%s\n' "$@"
  else
    bash .github/scripts/validation-impact.sh terraform-roots
  fi
}

case "$mode" in
  init)
    while IFS= read -r dir; do
      [[ -n "$dir" ]] || continue
      echo "==> tofu init -backend=false $dir"
      tofu -chdir="$dir" init -backend=false -input=false
    done < <(roots "$@")
    ;;
  validate)
    while IFS= read -r dir; do
      [[ -n "$dir" ]] || continue
      echo "==> tofu validate $dir"
      tofu -chdir="$dir" validate
    done < <(roots "$@")
    ;;
  check)
    echo "==> tofu fmt -check -recursive"
    tofu fmt -check -recursive
    while IFS= read -r dir; do
      [[ -n "$dir" ]] || continue
      echo "==> tofu init/validate/test $dir"
      tofu -chdir="$dir" init -backend=false -input=false
      tofu -chdir="$dir" validate
      tofu -chdir="$dir" test
    done < <(roots "$@")
    ;;
  docs)
    while IFS= read -r dir; do
      [[ -n "$dir" ]] || continue
      echo "==> $dir"
      terraform-docs markdown table --output-file README.md --output-mode inject "$dir" >/dev/null
    done < <(grep -rl BEGIN_TF_DOCS . --include=README.md | xargs -r -n1 dirname | sort -u)
    ;;
  plan)
    dir="${1:-${TF_DIR:-}}"
    if [[ -z "$dir" ]]; then
      echo "Set TF_DIR or pass a directory, e.g. mise run tf:plan -- terraform/network/unifi/folly" >&2
      exit 1
    fi
    tofu -chdir="$dir" init -input=false
    tofu -chdir="$dir" plan
    ;;
  *)
    echo "usage: $0 {init|validate|check|docs|plan} [dirs...]" >&2
    exit 64
    ;;
esac
