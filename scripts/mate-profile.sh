#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C

case ${1:-check} in
  inventory) ;;
  check)
    for test in fleet-reliability/test.sh unifi-network/test-vault.sh switchboard/test.sh; do
      env -i PATH="$PATH" LC_ALL=C MISE_DISABLE_TOOLS="${MISE_DISABLE_TOOLS:-}" \
        bash ".agents/skills/$test" >&2 || {
          echo "failed: $test" >&2
          exit 1
        }
    done
    ;;
  *)
    echo 'usage: mate-profile.sh [check|inventory]' >&2; exit 2
    ;;
esac

for dir in .agents/skills/*/; do
  name=${dir%/}
  name=${name##*/}
  file=${dir}SKILL.md
  if [[ ! $name =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]] || ! awk -v name="$name" '
    NR == 1 { if ($0 != "---") exit; next }
    /^---$/ { closed = 1; exit }
    /^name: / { valid = ($0 == "name: " name); names++ }
    /^description: [^ ]/ { descriptions++ }
    /^requires:/ { requirements++ }
    /^resources:/ { resources++ }
    END { exit !(closed && valid && names == 1 && descriptions == 1 && requirements == 1 && resources == 1) }
  ' "$file"; then
    echo "invalid skill metadata: $file" >&2
    exit 1
  fi
  printf '%s\n' "$name"
done | jq -Rn '{skills: [inputs]}'
