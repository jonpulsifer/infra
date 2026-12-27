#!/usr/bin/env bash
set -euo pipefail

modules=()
if (($# > 0)); then
  modules=("$@")
else
  while IFS= read -r mod; do
    modules+=("${mod%/go.mod}")
  done < <(git ls-files '*/go.mod' | sort)
fi

for dir in "${modules[@]}"; do
  echo "==> go check $dir"
  (
    cd "$dir"
    go vet ./...
    go build ./...
    go test -race ./...
  )
done
