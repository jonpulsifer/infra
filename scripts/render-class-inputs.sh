#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly root
readonly fleet_dir="$root/clusters/folly/fleet"
readonly nodes_file="$root/clusters/folly/inventory/nodes.yaml"

offline=false
if [[ "${1:-}" == "--offline" ]]; then
  offline=true
fi

declared="$(yq -o json '.nodes | keys' "$nodes_file")"
if [[ "$offline" == true ]]; then
  statuses="$(jq -c 'map({key: ., value: "active"}) | from_entries' <<<"$declared")"
else
  # shellcheck source=scripts/lib/netbox.sh
  source "$root/scripts/lib/netbox.sh"
  nb_init
  devices="$(nb_list "dcim/devices/?site=folly&role=kubernetes-node")"
  statuses="$(jq -c 'map({key: .name, value: .status.value}) | from_entries' <<<"$devices")"
  missing="$(jq -rn --argjson s "$statuses" --argjson d "$declared" '$d - ($s | keys) | join(", ")')"
  if [[ -n "$missing" ]]; then
    echo "no NetBox device for $missing in ${nodes_file#"$root"/}; apply terraform/netbox/folly first" >&2
    exit 1
  fi
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
tf="$work/clusters/folly/talos"

mkdir -p "$tf"
cp "$root"/clusters/folly/talos/*.tf "$root/clusters/folly/talos/.terraform.lock.hcl" "$tf/"
ln -s "$root/terraform" "$work/terraform"
ln -s "$root/clusters/folly/config" "$work/clusters/folly/config"
ln -s "$root/clusters/folly/inventory" "$work/clusters/folly/inventory"
ln -s "$root/clusters/folly/fleet" "$work/clusters/folly/fleet"
ln -s "$root/clusters/base" "$work/clusters/base"
cat >"$tf/render_override.tf" <<EOF
terraform {
  backend "local" {}
}

locals {
  machines = { for name, m in local.declared : name => merge(m, {
    status = jsondecode($(jq -R . <<<"$statuses"))[name]
  }) }
}
EOF

tofu -chdir="$tf" init -input=false -no-color >"$work/init.log" 2>&1 || {
  cat "$work/init.log" >&2
  exit 1
}

value="$(echo "base64encode(jsonencode(local.class_inputs))" | tofu -chdir="$tf" console -no-color)"
value="${value#\"}"
value="${value%\"}"
[[ "$value" =~ ^[A-Za-z0-9+/=]+$ ]] || {
  echo "local.class_inputs does not evaluate without state" >&2
  exit 1
}
base64 -d <<<"$value" | jq -S . >"$work/class-inputs.json"

mv "$work/class-inputs.json" "$fleet_dir/class-inputs.json"
printf 'Wrote %s/class-inputs.json for: %s\n' "${fleet_dir#"$root"/}" "$(jq -r 'keys | join(", ")' "$fleet_dir/class-inputs.json")"
