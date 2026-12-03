#!/usr/bin/env bash

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"

cd_digest="${CD_DIGEST_UPDATE:-$here/cd-digest-update.sh}"
detect="${DETECT_CONTAINERS:-$here/detect-containers.sh}"
image_affected="${IMAGE_AFFECTED:-$here/image-affected.sh}"
manifest="${CONTAINERS_MANIFEST:-.github/containers.json}"

queued_prefix="${QUEUED_REF_PREFIX:-refs/cd/queued}"

usage() {
  cat >&2 <<'EOF'
usage: cd-stale-images.sh stale [image]...
       cd-stale-images.sh newest <path>...
       cd-stale-images.sh verdict <pinned-commit> <newest-commit>
EOF
  exit 64
}

newest() {
  if [ "$(git rev-parse --is-shallow-repository 2>/dev/null || echo unknown)" != "false" ]; then
    echo "::warning::This checkout carries no commit history, so nothing can be told about what is stale." >&2
    return 0
  fi
  git log -1 --format=%H -- "$@"
}

verdict() {
  local pinned="$1" newest_commit="$2" commit

  if [ -z "$pinned" ] || [ -z "$newest_commit" ]; then
    echo unknown
    return 0
  fi
  if [ "$(git rev-parse --is-shallow-repository 2>/dev/null || echo unknown)" != "false" ]; then
    echo unknown
    return 0
  fi
  for commit in "$pinned" "$newest_commit"; do
    if ! git cat-file -e "${commit}^{commit}" 2>/dev/null; then
      echo "Cannot compare: $commit is not a commit in this checkout." >&2
      echo unknown
      return 0
    fi
  done
  if [ "$pinned" = "$newest_commit" ]; then
    echo current
    return 0
  fi
  if git merge-base --is-ancestor "$pinned" "$newest_commit"; then
    echo stale
    return 0
  fi
  echo current
}

watch_map=""
watches_for() {
  local image="$1"
  [ -n "$watch_map" ] || watch_map=$("$detect" --watches)
  awk -F'\t' -v img="$image" '$1 == img { print $2 }' <<<"$watch_map"
}

workspace_map=""
workspace_for() {
  local image="$1"
  [ -n "$workspace_map" ] || workspace_map=$("$detect" --workspaces)
  awk -F'\t' -v img="$image" '$1 == img { print $2 }' <<<"$workspace_map"
}

survey() {
  local repository="$1" newest_commit="$2" workspace="$3" digest commit said rc
  shift 3
  while IFS= read -r digest; do
    [ -n "$digest" ] || continue
    commit=$("$cd_digest" revision "$repository" "$digest" || true)
    said=$(verdict "$commit" "$newest_commit")
    if [ "$said" = stale ] && [ -n "$workspace" ]; then
      rc=0
      "$image_affected" "$commit" "$newest_commit" "$workspace" "$@" </dev/null || rc=$?
      [ "$rc" -ne 1 ] || said=current
    fi
    echo "$said"
  done | sort -u
}

same_content() {
  local repository="$1" newest_commit="$2" pins="$3" newest built digest

  newest=$("$cd_digest" fingerprint "$repository" "$newest_commit" || true)
  if [ -z "$newest" ]; then
    built=$("$cd_digest" revision "$repository" latest || true)
    if [ -n "$built" ] && git merge-base --is-ancestor "$newest_commit" "$built" 2>/dev/null; then
      newest=$("$cd_digest" fingerprint "$repository" latest || true)
    fi
  fi
  if [ -z "$newest" ] || [ -z "$pins" ]; then
    return 1
  fi

  while IFS= read -r digest; do
    [ -n "$digest" ] || continue
    [ "$("$cd_digest" fingerprint "$repository" "$digest" || true)" = "$newest" ] || return 1
  done <<<"$pins"
}

stale() {
  local images=("$@") image targets watches workspace newest_commit owner
  local main_pins queued_pins legacy_pins main_said queued_said

  owner="${REGISTRY_OWNER:-${GITHUB_REPOSITORY_OWNER:-}}"
  if [ -z "$owner" ]; then
    echo "::error::REGISTRY_OWNER is unset, so no digest can be read." >&2
    return 1
  fi

  if [ "${#images[@]}" -eq 0 ]; then
    mapfile -t images < <(jq -r '.deploy | keys[]' "$manifest")
  fi

  for image in "${images[@]}"; do
    mapfile -t targets < <(jq -r --arg img "$image" '.deploy[$img][]? // empty' "$manifest")
    if [ "${#targets[@]}" -eq 0 ]; then
      echo "$image has no deploy target, so nothing pins it and nothing can be stale." >&2
      continue
    fi

    mapfile -t watches < <(watches_for "$image")
    if [ "${#watches[@]}" -eq 0 ]; then
      echo "::warning::$image is deployed but no Dockerfile under apps/ or images/ produces it, so its inputs are unknown." >&2
      continue
    fi

    newest_commit=$(newest "${watches[@]}")
    workspace=$(workspace_for "$image")

    main_pins=$("$cd_digest" pins "$image" "${targets[@]}")
    queued_pins=$("$cd_digest" queued "$queued_prefix/update-digests" "$image" "${targets[@]}")
    legacy_pins=$("$cd_digest" queued "$queued_prefix/update-${image}-digest" "$image" "${targets[@]}")
    queued_pins=$(printf '%s\n%s\n' "$queued_pins" "$legacy_pins" | sed '/^$/d' | sort -u)
    if [ -z "$main_pins$queued_pins" ]; then
      echo "::warning::$image is a deploy target but its manifests pin no digest, so it can never roll." >&2
      continue
    fi

    main_said=$(survey "$owner/$image" "$newest_commit" "$workspace" "${watches[@]}" <<<"$main_pins")
    queued_said=$(survey "$owner/$image" "$newest_commit" "$workspace" "${watches[@]}" <<<"$queued_pins")

    if grep -qx current <<<"$queued_said"; then
      echo "$image has a build of the newest commit touching it queued on its delivery branch." >&2
      continue
    fi
    if grep -qx unknown <<<"$queued_said" || grep -qx unknown <<<"$main_said"; then
      echo "::warning::Cannot tell which commit every pinned $image digest was built from, so this leaves it alone rather than rebuild it on a guess." >&2
      continue
    fi
    if grep -qx stale <<<"$main_said"; then
      if same_content "$owner/$image" "$newest_commit" "$(printf '%s\n%s' "$main_pins" "$queued_pins")"; then
        echo "$image is pinned at content identical to the newest build." >&2
        continue
      fi
      echo "$image is pinned behind $newest_commit, the newest commit touching its inputs." >&2
      printf '%s\n' "$image"
      continue
    fi
    echo "$image is pinned at a build current with the newest commit touching it." >&2
  done
}

case "${1:-}" in
  stale)
    shift
    stale "$@"
    ;;
  newest)
    [ "$#" -ge 2 ] || usage
    shift
    newest "$@"
    ;;
  verdict)
    [ "$#" -eq 3 ] || usage
    shift
    verdict "$@"
    ;;
  *) usage ;;
esac
