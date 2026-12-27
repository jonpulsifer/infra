#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat >&2 <<'EOF'
usage: cd-digest-update.sh pins <image> <manifest>...
       cd-digest-update.sh pins-at <ref> <image> <manifest>...
       cd-digest-update.sh queued <ref> <image> <manifest>...
       cd-digest-update.sh rewrite <image> <digest> <manifest>...
       cd-digest-update.sh revision <repository> <digest>
       cd-digest-update.sh fingerprint <repository> <digest-or-tag>
       cd-digest-update.sh decide <built-commit> [pinned-commit]...
EOF
  exit 64
}

image_ref() {
  printf '%s' "ghcr\.io/[^[:space:]\"']*/$1(:[^@[:space:]]+)?"
}

pins() {
  local image="$1" ref manifest anchored lines match
  shift
  ref=$(image_ref "$image")

  for manifest in "$@"; do
    [ -f "$manifest" ] || continue

    anchored=$(grep -oE "${ref}@sha256:[0-9a-f]{64}" "$manifest" | grep -oE 'sha256:[0-9a-f]{64}' || true)
    if [ -n "$anchored" ]; then
      printf '%s\n' "$anchored"
      continue
    fi

    lines=$(grep -cE '@sha256:[0-9a-f]{64}' "$manifest" || true)
    if [ "${lines:-0}" -eq 1 ]; then
      match=$(grep -oE '@sha256:[0-9a-f]{64}' "$manifest" | head -n1 || true)
      printf '%s\n' "${match#@}"
    fi
  done | sort -u
}

pins_at() {
  local ref="$1" image="$2" tmp manifest status=0
  shift 2

  [ -n "$ref" ] || return 0
  tmp=$(mktemp -d)
  for manifest in "$@"; do
    mkdir -p "$tmp/$(dirname "$manifest")"
    git show "$ref:$manifest" >"$tmp/$manifest" 2>/dev/null || rm -f "$tmp/$manifest"
  done
  (cd "$tmp" && pins "$image" "$@") || status=$?
  rm -rf "$tmp"
  return "$status"
}

queued() {
  local ref="$1" image="$2" at base
  shift 2

  git rev-parse -q --verify "$ref^{commit}" >/dev/null 2>&1 || return 0
  at=$(pins_at "$ref" "$image" "$@")
  if base=$(git merge-base "$ref" HEAD 2>/dev/null) \
    && [ "$at" = "$(pins_at "$base" "$image" "$@")" ]; then
    return 0
  fi
  [ -z "$at" ] || printf '%s\n' "$at"
}

rewrite() {
  local image="$1" digest="$2" ref manifest pins_count
  shift 2
  ref=$(image_ref "$image")

  for manifest in "$@"; do
    if [ ! -f "$manifest" ]; then
      echo "::error::$manifest is a deploy target for $image but does not exist"
      exit 1
    fi

    if grep -qE "[^[:space:]\"']*/${image}(:[^@[:space:]]+)?@sha256:[0-9a-f]{64}" "$manifest" \
      && ! grep -qE "${ref}@sha256:[0-9a-f]{64}" "$manifest"; then
      echo "::error::$manifest pins $image from a registry this job does not publish to; only ghcr.io digests are valid here"
      exit 1
    fi
    if grep -qE "${ref}@sha256:[0-9a-f]{64}" "$manifest"; then
      echo "Updating digest for $image in $manifest..."
      sed -i -E "s|(${ref})@sha256:[0-9a-f]{64}|\1@${digest}|g" "$manifest"
      continue
    fi

    pins_count=$(grep -cE '@sha256:[0-9a-f]{64}' "$manifest" || true)
    if [ "$pins_count" -eq 0 ]; then
      echo "::error::$manifest pins no image digest, so $image can never roll from it"
      exit 1
    fi
    if [ "$pins_count" -gt 1 ]; then
      echo "::error::$manifest pins $pins_count digests and names $image in none of them, so there is no way to tell which one to roll"
      exit 1
    fi
    echo "Updating digest for $image in $manifest (unanchored)..."
    sed -i -E "s|@sha256:[0-9a-f]{64}|@${digest}|g" "$manifest"
  done
}

ghcr_token() {
  local repository="$1" cache_dir cache_file token
  cache_dir="${RUNNER_TEMP:-/tmp}/ghcr-tokens-$$"
  cache_file="$cache_dir/${repository//\//_}"
  if [ -n "${GHCR_TOKEN_CACHE_DIR:-}" ]; then
    cache_dir="$GHCR_TOKEN_CACHE_DIR"
    cache_file="$cache_dir/${repository//\//_}"
  fi
  if [ -s "$cache_file" ]; then
    cat "$cache_file"
    return 0
  fi
  token=$(curl -fsS --retry 3 --retry-connrefused "https://ghcr.io/token?scope=repository:${repository}:pull&service=ghcr.io" | jq -r '.token // empty') || return 0
  [ -n "$token" ] || return 0
  mkdir -p "$cache_dir"
  printf '%s' "$token" >"$cache_file"
  printf '%s' "$token"
}

config_blob() {
  local repository="$1" reference="$2" platform="${3:-}" accept token doc child config

  accept='application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.v2+json'

  token=$(ghcr_token "$repository") || return 0
  [ -n "$token" ] || return 0

  doc=$(curl -fsS --retry 3 --retry-connrefused -H "Authorization: Bearer $token" -H "Accept: $accept" \
    "https://ghcr.io/v2/${repository}/manifests/${reference}") || return 0

  child=$(jq -r --arg p "$platform" '[.manifests[]?
    | select(.platform.os != "unknown" and .platform.architecture != "unknown")
    | select($p == "" or "\(.platform.os)/\(.platform.architecture)" == $p)][0].digest // empty' <<<"$doc") || return 0
  if [ -n "$child" ]; then
    doc=$(curl -fsS --retry 3 --retry-connrefused -H "Authorization: Bearer $token" -H "Accept: $accept" \
      "https://ghcr.io/v2/${repository}/manifests/${child}") || return 0
  fi

  config=$(jq -r '.config.digest // empty' <<<"$doc") || return 0
  [ -n "$config" ] || return 0

  curl -fsSL --retry 3 --retry-connrefused -H "Authorization: Bearer $token" \
    "https://ghcr.io/v2/${repository}/blobs/${config}" || return 0
}

revision() {
  local blob
  blob=$(config_blob "$1" "$2")
  [ -n "$blob" ] || return 0
  jq -r '.config.Labels["org.opencontainers.image.revision"] // empty' <<<"$blob" || return 0
}

fingerprint() {
  local blob content sum
  blob=$(config_blob "$1" "$2" linux/amd64)
  [ -n "$blob" ] || return 0
  content=$(jq -cS 'select((.rootfs.diff_ids | length) > 0) | {d: .rootfs.diff_ids, c: (.config | del(.Labels))}' <<<"$blob") || return 0
  [ -n "$content" ] || return 0
  sum=$(sha256sum <<<"$content") || return 0
  printf '%s\n' "${sum%% *}"
}

decide() {
  local built="$1" pinned shallow
  shift

  shallow=$(git rev-parse --is-shallow-repository 2>/dev/null || echo unknown)

  for pinned in "$@"; do
    [ -n "$pinned" ] || continue
    if [ "$pinned" = "$built" ]; then
      echo "The manifest already pins a build of $built." >&2
      continue
    fi
    if [ "$shallow" != "false" ]; then
      echo "Cannot compare $built with the pinned build's $pinned: this checkout carries no commit history." >&2
      continue
    fi
    if ! git cat-file -e "${built}^{commit}" 2>/dev/null; then
      echo "Cannot compare: $built is not a commit in this checkout." >&2
      continue
    fi
    if ! git cat-file -e "${pinned}^{commit}" 2>/dev/null; then
      echo "Cannot compare: the pinned image was built from $pinned, which is not a commit in this checkout." >&2
      continue
    fi
    if git merge-base --is-ancestor "$built" "$pinned"; then
      echo "The manifest pins a build of $pinned, a descendant of this run's $built." >&2
      echo skip
      return 0
    fi
    echo "This run's $built is not an ancestor of the pinned build's $pinned." >&2
  done

  echo write
}

case "${1:-}" in
  pins)
    [ "$#" -ge 3 ] || usage
    shift
    pins "$@"
    ;;
  pins-at)
    [ "$#" -ge 4 ] || usage
    shift
    pins_at "$@"
    ;;
  queued)
    [ "$#" -ge 4 ] || usage
    shift
    queued "$@"
    ;;
  rewrite)
    [ "$#" -ge 4 ] || usage
    shift
    rewrite "$@"
    ;;
  revision)
    [ "$#" -eq 3 ] || usage
    shift
    revision "$@"
    ;;
  fingerprint)
    [ "$#" -eq 3 ] || usage
    shift
    fingerprint "$@"
    ;;
  decide)
    [ "$#" -ge 2 ] || usage
    shift
    decide "$@"
    ;;
  *) usage ;;
esac
