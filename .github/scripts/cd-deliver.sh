#!/usr/bin/env bash
set -euo pipefail

cd_digest="$RUNNER_TEMP/cd-digest-update.sh"
cp .github/scripts/cd-digest-update.sh "$cd_digest"

shopt -s nullglob
records=("$RUNNER_TEMP"/cd/*.json)
if [ "${#records[@]}" -eq 0 ]; then
  echo "No build in this run pushed an image, so there is nothing to deliver."
  exit 0
fi

if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
  git fetch --no-tags --unshallow origin main
else
  git fetch --no-tags origin main
fi
main_head=$(git rev-parse FETCH_HEAD)

BRANCH_NAME=cd/update-digests
QUEUED_REF=refs/cd/queued/update-digests

git fetch --no-tags origin "+refs/heads/cd/*:refs/cd/queued/*"
git checkout -B "$BRANCH_NAME" "$main_head"

open_pr() {
  gh pr list --repo "$GITHUB_REPOSITORY" \
    --head "$1" --state open --json number --jq '.[0].number'
}

written=()
written_images=()
failed_images=()

deliver() {
  local IMAGE_NAME="$1" DIGEST="$2" BUILT_COMMIT="$3" MANIFESTS="$4"
  local REGISTRY_REPOSITORY="$REGISTRY_OWNER/$1"
  local -a targets pinned_digests pinned_commits
  local main_pins queued_pins candidates pinned_digest pinned_commit
  local verdict new_fingerprint same target

  mapfile -t targets < <(jq -r --arg img "$IMAGE_NAME" '.deploy[$img][]? // empty' .github/containers.json)
  if [ "${#targets[@]}" -eq 0 ]; then
    if [ "$(jq 'length' <<<"$MANIFESTS")" -gt 0 ]; then
      echo "::notice::$IMAGE_NAME had deploy targets when $BUILT_COMMIT was built and main's .github/containers.json lists none, so this run has nothing to roll."
    else
      echo "$IMAGE_NAME has no deploy targets in .github/containers.json"
    fi
    return 0
  fi

  main_pins="$RUNNER_TEMP/$IMAGE_NAME-main-digests"
  queued_pins="$RUNNER_TEMP/$IMAGE_NAME-queued-digests"
  "$cd_digest" pins "$IMAGE_NAME" "${targets[@]}" >"$main_pins"
  "$cd_digest" queued "$QUEUED_REF" "$IMAGE_NAME" "${targets[@]}" >"$queued_pins"
  "$cd_digest" queued "refs/cd/queued/update-${IMAGE_NAME}-digest" "$IMAGE_NAME" "${targets[@]}" >>"$queued_pins"
  candidates="$RUNNER_TEMP/$IMAGE_NAME-candidate-digests"
  sort -u "$main_pins" "$queued_pins" >"$candidates"
  mapfile -t pinned_digests <"$candidates"

  pinned_commits=()
  for pinned_digest in "${pinned_digests[@]}"; do
    pinned_commit=$("$cd_digest" revision "$REGISTRY_REPOSITORY" "$pinned_digest")
    if [ -n "$pinned_commit" ]; then
      echo "$IMAGE_NAME is pinned or queued at $pinned_digest, built from $pinned_commit"
      pinned_commits+=("$pinned_commit")
    else
      echo "::warning::Cannot tell which commit $IMAGE_NAME@$pinned_digest was built from; this run cannot be checked against it."
    fi
  done

  verdict="write"
  if [ -n "$BUILT_COMMIT" ]; then
    verdict=$("$cd_digest" decide "$BUILT_COMMIT" "${pinned_commits[@]}")
  fi
  if [ "$verdict" = "skip" ]; then
    echo "::notice::$IMAGE_NAME is already pinned or queued at a build that contains $BUILT_COMMIT, so this run leaves every manifest alone."
    return 0
  fi

  new_fingerprint=$("$cd_digest" fingerprint "$REGISTRY_REPOSITORY" "$DIGEST")
  same=false
  if [ -n "$new_fingerprint" ] && [ -s "$candidates" ]; then
    same=true
    while IFS= read -r pinned_digest; do
      [ "$("$cd_digest" fingerprint "$REGISTRY_REPOSITORY" "$pinned_digest")" = "$new_fingerprint" ] || same=false
    done <"$candidates"
  fi
  if [ "$same" = true ]; then
    echo "::notice::$IMAGE_NAME build $BUILT_COMMIT has the same filesystem and config as the pin; no pull request"
    return 0
  fi

  if ! "$cd_digest" rewrite "$IMAGE_NAME" "$DIGEST" "${targets[@]}"; then
    for target in "${targets[@]}"; do
      git checkout -q -- "$target" 2>/dev/null || true
    done
    failed_images+=("$IMAGE_NAME")
    return 0
  fi

  if git diff --quiet -- "${targets[@]}"; then
    echo "$IMAGE_NAME manifests already pin $DIGEST"
    return 0
  fi

  git add -- "${targets[@]}"
  written+=("$IMAGE_NAME@$DIGEST")
  written_images+=("$IMAGE_NAME")
}

for record in "${records[@]}"; do
  deliver "$(jq -r .image "$record")" "$(jq -r .digest "$record")" \
    "$(jq -r .built_commit "$record")" "$(jq -c .manifests "$record")"
done

if [ "${#written[@]}" -eq 0 ]; then
  echo "No image built in this run has a digest to roll, so $BRANCH_NAME is left as it is."
  if [ "${#failed_images[@]}" -gt 0 ]; then
    echo "::error::Not delivered, because main's deploy map or manifests are broken for them: ${failed_images[*]}"
    exit 1
  fi
  exit 0
fi

waiting_pr=$(open_pr "$BRANCH_NAME")
if [ -n "$waiting_pr" ]; then
  mapfile -t deployed < <(jq -r '.deploy | keys[]' .github/containers.json)
  handled=$(printf '%s\n' "${written_images[@]}" "${failed_images[@]}")
  for image in "${deployed[@]}"; do
    ! grep -qxF "$image" <<<"$handled" || continue
    mapfile -t targets < <(jq -r --arg img "$image" '.deploy[$img][]' .github/containers.json)
    queued=$("$cd_digest" queued "$QUEUED_REF" "$image" "${targets[@]}")
    [ -n "$queued" ] || continue
    if [ "$(grep -c . <<<"$queued")" -ne 1 ]; then
      echo "::warning::$BRANCH_NAME pins $image at more than one digest, so none is carried over: $(paste -sd' ' <<<"$queued")"
      continue
    fi
    echo "Carrying $image@$queued over from #$waiting_pr."
    deliver "$image" "$queued" "$("$cd_digest" revision "$REGISTRY_OWNER/$image" "$queued")" "[]"
  done
fi

if [ -n "${CD_ACTOR:-}" ]; then
  git config user.name "${CD_ACTOR}[bot]"
  git config user.email "${CD_ACTOR}[bot]@users.noreply.github.com"
else
  git config user.name "github-actions[bot]"
  git config user.email "github-actions[bot]@users.noreply.github.com"
fi

git remote set-url origin \
  "https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git"
git commit -m "fix(cd): update image digests" -m "$(printf '%s\n' "${written[@]}")"

if ! git push origin "$BRANCH_NAME" --force; then
  echo "Push refused; recreating $BRANCH_NAME so it carries only this commit."
  git push origin --delete "$BRANCH_NAME" || true
  git push origin "$BRANCH_NAME" || {
    echo "::error::Cannot push $BRANCH_NAME even as a fresh ref carrying one manifest-only commit. Delete the remote branch and any open pull request for it, then re-run this job."
    exit 1
  }
fi

names=$(printf '%s, ' "${written_images[@]}")
title="fix(cd): update image digests (${names%, })"
body=$(printf 'Automated image digest update for continuous delivery.\n\n' && printf -- '- %s\n' "${written[@]}")
pr_number=$(open_pr "$BRANCH_NAME")
if [ -z "$pr_number" ]; then
  gh pr create \
    --repo "$GITHUB_REPOSITORY" \
    --title "$title" \
    --body "$body" \
    --head "$BRANCH_NAME" \
    --base main
  pr_number=$(open_pr "$BRANCH_NAME")
else
  gh pr edit "$pr_number" --repo "$GITHUB_REPOSITORY" --title "$title" --body "$body"
fi

merge_body="[skip ci]"
if grep -qxE 'tink-agent-autoid|fleet-boot-alpine' < <(printf '%s\n' "${written_images[@]}"); then
  merge_body="Rebuilds the netboot images that pin the agent digest."
fi
gh pr merge "$BRANCH_NAME" --repo "$GITHUB_REPOSITORY" --auto --squash --body "$merge_body" \
  || gh pr merge "$BRANCH_NAME" --repo "$GITHUB_REPOSITORY" --auto --merge --body "$merge_body"

for image in "${written_images[@]}"; do
  git rev-parse -q --verify "refs/cd/queued/update-${image}-digest" >/dev/null || continue
  superseded=$(open_pr "cd/update-${image}-digest")
  [ -n "$superseded" ] || continue
  gh pr close "$superseded" --repo "$GITHUB_REPOSITORY" --delete-branch \
    --comment "Superseded by #${pr_number}, which carries every image digest." \
    || echo "::warning::Cannot close #$superseded, which $BRANCH_NAME supersedes for $image."
done

if [ "${#failed_images[@]}" -gt 0 ]; then
  echo "::error::Not delivered, because main's deploy map or manifests are broken for them: ${failed_images[*]}"
  exit 1
fi
