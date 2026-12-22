#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C

if [[ ${1:-check} != check ]]; then
  echo 'usage: mate-profile.sh check' >&2
  exit 2
fi

for dir in .agents/skills/*/; do
  name=${dir%/}
  name=${name##*/}
  file=${dir}SKILL.md
  if [[ ! $name =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]] || ! awk -v name="$name" '
    NR == 1 { if ($0 != "---") exit; next }
    /^---$/ { closed = 1; exit }
    /^name: / { valid = ($0 == "name: " name); names++ }
    /^description: [^ ]/ { descriptions++ }
    END { exit !(closed && valid && names == 1 && descriptions == 1) }
  ' "$file"; then
    echo "invalid skill metadata: $file" >&2
    exit 1
  fi
  printf '%s\n' "$name"
done | jq -Rn '{skills: [inputs]}'
