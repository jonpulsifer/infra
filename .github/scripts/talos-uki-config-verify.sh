#!/usr/bin/env bash

set -euo pipefail

if [[ $# -ne 4 ]]; then
  echo "usage: $0 <signing-cert.pem> <uki.efi> <talos.config URL> <name>" >&2
  exit 64
fi
cert=$1 uki=$2 url=$3 name=$4
here=$(cd "$(dirname "$0")" && pwd)
wipe=talos.experimental.wipe=system:EPHEMERAL,STATE

bash "$here/talos-uki-verify.sh" "$cert" "$uki"

mapfile -t sections < <(objdump -h "$uki" | awk '$2 == ".cmdline" { print $3, $6 }')
if [[ ${#sections[@]} -ne 2 ]]; then
  echo "$name: want two .cmdline sections, the default and reset-maintenance profiles, found ${#sections[@]}" >&2
  exit 1
fi
section() {
  local size offset
  read -r size offset <<<"${sections[$1]}"
  dd if="$uki" bs=1 skip=$((16#$offset)) count=$((16#$size)) status=none | tr -d '\0'
}
cmdline=$(section 0)
reset=$(section 1)

configs=$(tr ' ' '\n' <<<"$cmdline" | grep -c '^talos\.config=' || true)
if [[ "$configs" != 1 || " $cmdline " != *" talos.config=$url "* ]]; then
  echo "$name: the command line does not fetch its config from $url alone" >&2
  echo "  $cmdline" >&2
  exit 1
fi
for arg in talos.config.oauth. talos.config.early= talos.config.inline= talos.halt_if_installed=; do
  if [[ " $cmdline " == *" $arg"* ]]; then
    echo "$name: the command line carries $arg" >&2
    exit 1
  fi
done
if [[ "$reset" != "$cmdline $wipe" ]]; then
  echo "$name: the reset-maintenance command line is not the default's plus $wipe" >&2
  echo "  $reset" >&2
  exit 1
fi
echo "$name: command line: $cmdline"
echo "$name: reset-maintenance command line: $reset"
