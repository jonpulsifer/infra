#!/usr/bin/env bash

set -euo pipefail

usage() {
  echo "usage: $0 {targets|terraform-roots}" >&2
  exit 64
}

terraform_root_for_path() {
  local path="$1" directory
  directory=$(dirname "$path")

  while [[ "$directory" != "." && "$directory" != "/" ]]; do
    if compgen -G "$directory/*.tf" >/dev/null && grep -q 'backend "' "$directory"/*.tf 2>/dev/null; then
      printf 'terraform:%s\n' "$directory"
      return
    fi
    directory=$(dirname "$directory")
  done
}

module_callers() {
  local mod_path="$1" root
  while IFS= read -r root; do
    [[ -n "$root" ]] || continue
    if grep -qE "source[[:space:]]*=[[:space:]]*\"[^\"]*${mod_path#terraform/}" "$root"/*.tf 2>/dev/null; then
      printf 'terraform:%s\n' "$root"
    fi
  done < <(terraform_roots)
}

emit_targets() {
  local path root target caller

  while IFS= read -r path; do
    path=${path%\\}
    [[ -n "$path" ]] || continue
    case "$path" in
      flake.nix | flake.lock | shell.nix | nix/* | apps/ddnsd/* | apps/fleetd/* | clusters/folly/config/cluster-topology.json | clusters/offsite/config/cluster-topology.json | clusters/folly/config/anchor-topology.json | .github/workflows/ci.yml | .github/workflows/nix-build.yml)
        printf 'nix:flake-check\n'
        ;;
      clusters/folly/talos/talos.tf | clusters/folly/talos/netboot.json | clusters/folly/talos/secureboot/* | clusters/folly/fleet/classes.json | clusters/folly/fleet/class-inputs.json | .github/scripts/talos-uki-verify.sh)
        printf 'nix:flake-check\n'
        ;;
      clusters/folly/inventory/nodes.yaml)
        printf 'nix:flake-check\n'
        ;;
    esac

    case "$path" in
      .github/scripts/validation-impact.sh | .github/workflows/ci.yml)
        while IFS= read -r root; do
          printf 'terraform:%s\n' "$root"
        done < <(terraform_roots)
        ;;
      clusters/folly/config/anchor-topology.json)
        printf 'terraform:terraform/network/unifi/offsite\n'
        printf 'terraform:terraform/network/unifi/folly\n'
        printf 'terraform:terraform/netbox/folly\n'
        ;;
      terraform/network/unifi/folly/clients.yaml)
        printf 'terraform:terraform/network/unifi/folly\n'
        ;;
      clusters/folly/inventory/nodes.yaml)
        printf 'terraform:terraform/netbox/folly\n'
        printf 'terraform:terraform/network/unifi/folly\n'
        printf 'terraform:clusters/folly/talos\n'
        ;;
      clusters/folly/fleet/classes.json)
        compgen -G "clusters/folly/talos/*.tf" >/dev/null && printf 'terraform:clusters/folly/talos\n'
        ;;
      clusters/base/config/kube-login.json | terraform/network/tailscale/fleet.tf.json)
        compgen -G "clusters/folly/talos/*.tf" >/dev/null && printf 'terraform:clusters/folly/talos\n'
        compgen -G "clusters/offsite/talos/*.tf" >/dev/null && printf 'terraform:clusters/offsite/talos\n'
        if [[ "$path" == terraform/network/tailscale/fleet.tf.json ]]; then
          printf 'terraform:terraform/network/tailscale\n'
        fi
        ;;
      clusters/*/config/cluster-topology.json)
        root="clusters/$(cut -d/ -f2 <<<"$path")/talos"
        compgen -G "$root/*.tf" >/dev/null && printf 'terraform:%s\n' "$root"
        if [[ "$path" == clusters/folly/* ]] && compgen -G "terraform/netbox/folly/*.tf" >/dev/null; then
          printf 'terraform:terraform/netbox/folly\n'
        fi
        ;;
      terraform/network/tailscale/policy/*)
        printf 'terraform:terraform/network/tailscale\n'
        ;;
      *.tf | *.tf.json | *.tftest.hcl | */.terraform.lock.hcl)
        target=$(terraform_root_for_path "$path" || true)
        if [[ -n "${target:-}" ]]; then
          printf '%s\n' "$target"
        elif [[ "$path" == terraform/modules/* ]]; then
          while IFS= read -r caller; do
            [[ -n "$caller" ]] && printf '%s\n' "$caller"
          done < <(module_callers "$(dirname "$path")")
        fi
        ;;
    esac
  done
}

targets() {
  emit_targets | sort -u
}

terraform_roots() {
  local -a families
  shopt -s nullglob
  families=(terraform clusters/*/bootstrap clusters/*/talos)
  shopt -u nullglob
  grep -rl --include='*.tf' 'backend "' "${families[@]}" | xargs -r -n1 dirname | sort -u
}

case "${1:-}" in
  targets) targets ;;
  terraform-roots) terraform_roots ;;
  *) usage ;;
esac
