#!/usr/bin/env bash
set -euo pipefail

while IFS= read -r -d '' file; do
  [[ -f "$file" ]] || continue
  IFS= read -r first_line <"$file" || continue
  if [[ "$first_line" =~ ^#!(/usr/bin/env\ (ba)?sh|/bin/(ba)?sh)($|[[:space:]]) ]]; then
    printf '%s\n' "$file"
  fi
done < <(git ls-files -z)
