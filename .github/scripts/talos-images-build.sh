#!/usr/bin/env bash

set -euo pipefail

if [[ $# -ne 4 ]]; then
  echo "usage: $0 <inputs.json> <keys dir> <out dir> <talos.config URL>" >&2
  exit 64
fi
inputs=$1 keys=$2 out=$3 config_url=$4

version=$(jq -r .talos_version "$inputs")
imager="ghcr.io/siderolabs/imager:$version"

digests=$(crane export "ghcr.io/siderolabs/extensions:$version" - | tar -xO image-digests)

common=(--arch amd64)
while IFS= read -r ext; do
  mapfile -t refs < <(grep -E "^ghcr\.io/${ext}:" <<<"$digests" || true)
  if [[ ${#refs[@]} -ne 1 ]]; then
    echo "extension $ext: want one image in ghcr.io/siderolabs/extensions:$version, found ${#refs[@]}" >&2
    exit 1
  fi
  echo "extension: ${refs[0]}"
  common+=(--system-extension-image "${refs[0]}")
done < <(jq -r '.extensions[]' "$inputs")

while IFS= read -r arg; do
  common+=(--extra-kernel-arg "$arg")
done < <(jq -r '.extra_kernel_args[]' "$inputs")

config=(--extra-kernel-arg "talos.config=$config_url")

mkdir -p "$out"
run() {
  docker run --rm --privileged -v /dev:/dev \
    -v "$keys:/secureboot:ro" -v "$out:/out" \
    "$imager" "$@"
}

run secureboot-installer "${common[@]}" "${config[@]}"
run secureboot-iso "${common[@]}"
run secureboot-metal "${common[@]}" "${config[@]}"

for f in installer-amd64-secureboot.tar metal-amd64-secureboot.iso metal-amd64-secureboot.raw.zst; do
  [[ -s "$out/$f" ]] || {
    echo "missing output $out/$f" >&2
    exit 1
  }
done
