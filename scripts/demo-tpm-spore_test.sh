#!/usr/bin/env bash
set -euo pipefail

sudo() { printf '%s' "$fixture"; }
envv() { echo https://netbox.invalid; }
say() { :; }
curl() {
  [[ $* != *"$fixture"* && $2 == -K ]] || return 1
  grep -Fxq "header = \"Authorization: $expected $fixture\"" "$3" || return 1
  jq -n --argjson class "$choice" '{results:[{status:{value:"active"},custom_fields:{class:$class}}]}'
}

export NODE="test" fixture expected choice
export -f sudo envv curl
pins() {
  sed -n '/^tok=/,/^say /{ /^say /!p; }' "$(dirname "$0")/demo-tpm-spore.sh" | bash -eu -o pipefail
}
fixture=nbt_test.example
expected=Bearer
choice='{"value":"worker","label":"Worker node"}'
pins | jq -e '.class == "worker" and .status == "active"'
fixture=legacy
expected=Token
choice='"worker"'
pins | jq -e '.class == "worker"'
