#!/usr/bin/env bash

set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "usage: $0 <signing-cert.pem> <installer.tar> <talos.config URL>" >&2
  exit 64
fi
cert=$1 installer=$2 url=$3
here=$(cd "$(dirname "$0")" && pwd)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
uki=usr/install/amd64/vmlinuz.efi
crane export - - <"$installer" | tar -xf - -C "$tmp" "$uki"
chmod 0600 "$tmp/$uki"

bash "$here/talos-uki-config-verify.sh" "$cert" "$tmp/$uki" "$url" "$installer"
