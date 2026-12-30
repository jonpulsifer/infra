#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
root_rel="${1:-clusters/folly/talos}"
site="$(basename "$(dirname "$root_rel")")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

class_inputs="$repo_root/clusters/$site/fleet/class-inputs.json"
cp_class=$(jq -r '[to_entries[] | select(.value.machine_type == "controlplane") | .key] | first // empty' "$class_inputs")
if [[ -z "$cp_class" ]]; then
  echo "clusters/$site/fleet/class-inputs.json has no control-plane class" >&2
  exit 1
fi

tf="$work/$root_rel"
mkdir -p "$tf" "$work/plugin-cache"
cp "$repo_root/$root_rel"/*.tf "$repo_root/$root_rel/.terraform.lock.hcl" "$tf/"
ln -s "$repo_root/terraform" "$work/terraform"
ln -s "$repo_root/clusters/$site/config" "$work/clusters/$site/config"
ln -s "$repo_root/clusters/$site/inventory" "$work/clusters/$site/inventory"
ln -s "$repo_root/clusters/$site/fleet" "$work/clusters/$site/fleet"
ln -s "$repo_root/clusters/base" "$work/clusters/base"

override="$tf/zz_render_parity_override.tf"
joining() {
  cat >"$override" <<EOF
terraform {
  backend "local" {}
}

locals {
  machines = merge({ for name, m in local.declared : name => merge(m, { status = "active" }) }, {
    joining-cp = { class = "$cp_class", status = "$1", address = "192.0.2.10", disk = "/dev/nvme0n1", tpm = "2.0" }
  })
}
EOF
}
joining planned
export TF_PLUGIN_CACHE_DIR="$work/plugin-cache"
export TF_DATA_DIR="$work/root-data" TF_IN_AUTOMATION=1
tofu -chdir="$tf" init -input=false -lockfile=readonly >/dev/null

console() {
  printf '%s\n' "$1" | tofu -chdir="$tf" console
}

decode() {
  tr -d '"' | base64 -d
}

if [[ $(console 'contains(keys(local.nodes), "joining-cp")') != false ]]; then
  echo "the root applies config to a planned control plane" >&2
  exit 1
fi

console 'base64encode(jsonencode(local.class_inputs))' | decode | jq -S . >"$work/class-inputs.json"
if ! cmp -s "$work/class-inputs.json" "$class_inputs"; then
  echo "STALE clusters/$site/fleet/class-inputs.json: run mise run render-class-inputs and commit" >&2
  diff -u "$class_inputs" "$work/class-inputs.json" | head -n 40 >&2 || true
  exit 1
fi
echo "ok clusters/$site/fleet/class-inputs.json is current"

joining active
if [[ $(console 'local.nodes["joining-cp"].role == "controlplane" && local.machines["joining-cp"].address != module.topology.data.API_SERVER_IP') != true ]]; then
  echo "the root does not take an active joining-cp as a joining control plane" >&2
  exit 1
fi
console 'base64encode(jsonencode(local.class_inputs))' | decode | jq -S . >"$work/class-inputs-joining.json"

inputs="$work/inputs.json"
echo '{}' >"$inputs"
nodes=$(console 'base64encode(jsonencode(keys(module.talos.install_inputs)))' | decode | jq -r '.[]')
for node in $nodes; do
  value=$(console "base64encode(jsonencode(module.talos.install_inputs[\"$node\"]))")
  if [[ "$value" != \"*\" ]]; then
    echo "skip $node: its inputs are unknown without state"
    continue
  fi
  decode <<<"$value" | jq --arg node "$node" --slurpfile all "$inputs" -n '$all[0] + {($node): input}' >"$work/next.json"
  mv "$work/next.json" "$inputs"
done
if [[ $(jq 'length' "$inputs") -eq 0 ]]; then
  echo "no node of $root_rel has known inputs" >&2
  exit 1
fi
if ! jq -e 'has("joining-cp")' "$inputs" >/dev/null; then
  echo "the root has no inputs for joining-cp" >&2
  exit 1
fi

console 'base64encode(jsonencode({ for n, m in local.machines : n => { class = m.class, disk = m.disk, tpm = m.tpm, address = m.address } }))' \
  | decode | jq --slurpfile all "$inputs" 'with_entries(select(.key as $k | $all[0] | has($k)))' >"$work/nodes.json"
if [[ $(jq '[.[] | select(.class == null)] | length' "$work/nodes.json") -ne 0 ]]; then
  echo "a node of $root_rel has no class in clusters/$site/inventory/nodes.yaml" >&2
  exit 1
fi

talosctl gen secrets -o "$work/secrets.yaml" >/dev/null

talos_provider_version=$(awk '/^provider "registry\.opentofu\.org\/siderolabs\/talos"/ { in_block = 1; next } in_block && /^[[:space:]]*version[[:space:]]*=/ { gsub(/"/, "", $3); print $3; exit }' "$repo_root/$root_rel/.terraform.lock.hcl")
if [[ -z "$talos_provider_version" ]]; then
  echo "no locked siderolabs/talos provider version in $root_rel/.terraform.lock.hcl" >&2
  exit 1
fi

render="$work/render"
mkdir -p "$render"
cp "$repo_root/$root_rel/.terraform.lock.hcl" "$render/"
cat >"$render/main.tf" <<EOF
terraform {
  required_providers {
    talos = {
      source  = "siderolabs/talos"
      version = "$talos_provider_version"
    }
  }
}
EOF
cat >>"$render/main.tf" <<'EOF'

variable "inputs_file" {
  type = string
}

variable "secrets_file" {
  type = string
}

locals {
  inputs = jsondecode(file(var.inputs_file))
  bundle = yamldecode(file(var.secrets_file))
}

data "talos_machine_configuration" "node" {
  for_each = local.inputs

  cluster_name       = each.value.cluster_name
  cluster_endpoint   = each.value.cluster_endpoint
  machine_type       = each.value.machine_type
  talos_version      = each.value.talos_contract
  kubernetes_version = each.value.kubernetes_version
  config_patches     = each.value.config_patches
  docs               = false
  examples           = false
  machine_secrets = {
    cluster = {
      id     = local.bundle.cluster.id
      secret = local.bundle.cluster.secret
    }
    secrets = {
      bootstrap_token             = coalesce(each.value.bootstrap_token, local.bundle.secrets.bootstraptoken)
      secretbox_encryption_secret = local.bundle.secrets.secretboxencryptionsecret
    }
    trustdinfo = {
      token = local.bundle.trustdinfo.token
    }
    certs = {
      etcd               = { cert = local.bundle.certs.etcd.crt, key = local.bundle.certs.etcd.key }
      k8s                = { cert = local.bundle.certs.k8s.crt, key = local.bundle.certs.k8s.key }
      k8s_aggregator     = { cert = local.bundle.certs.k8saggregator.crt, key = local.bundle.certs.k8saggregator.key }
      k8s_serviceaccount = { key = local.bundle.certs.k8sserviceaccount.key }
      os                 = { cert = local.bundle.certs.os.crt, key = local.bundle.certs.os.key }
    }
  }
}

output "configs" {
  value     = { for name, c in data.talos_machine_configuration.node : name => c.machine_configuration }
  sensitive = true
}
EOF
export TF_DATA_DIR="$work/render-data"
tofu -chdir="$render" init -input=false >/dev/null
tofu -chdir="$render" apply -input=false -auto-approve \
  -var "inputs_file=$inputs" -var "secrets_file=$work/secrets.yaml" >/dev/null
tofu -chdir="$render" output -json configs >"$work/provider.json"

failed=0
for node in $(jq -r 'keys[]' "$inputs"); do
  jq -j --arg node "$node" '.[$node]' "$work/provider.json" >"$work/$node.provider.yaml"

  type=$(jq -r --arg node "$node" '.[$node].machine_type' "$inputs")
  flag=--config-patch-worker
  [[ "$type" == controlplane ]] && flag=--config-patch-control-plane
  args=()
  count=$(jq --arg node "$node" '.[$node].config_patches | length' "$inputs")
  for ((i = 0; i < count; i++)); do
    jq -j --arg node "$node" --argjson i "$i" '.[$node].config_patches[$i]' "$inputs" >"$work/$node.patch.$i.yaml"
    args+=("$flag" "@$work/$node.patch.$i.yaml")
  done

  token=$(jq -r --arg node "$node" '.[$node].bootstrap_token // empty' "$inputs")
  secrets="$work/secrets.yaml"
  if [[ -n "$token" ]]; then
    secrets="$work/$node.secrets.yaml"
    sed -E "s/^(    bootstraptoken: ).*/\1$token/" "$work/secrets.yaml" >"$secrets"
    grep -q "^    bootstraptoken: $token\$" "$secrets" || {
      echo "$node: the bundle copy does not carry its bootstrap token" >&2
      exit 1
    }
  fi

  jq -r --arg node "$node" '.[$node] | .cluster_name, .cluster_endpoint, .talos_contract, .kubernetes_version' "$inputs" | {
    read -r name
    read -r endpoint
    read -r contract
    read -r kubernetes
    talosctl gen config "$name" "$endpoint" \
      --with-secrets "$secrets" \
      --talos-version "$contract" \
      --kubernetes-version "$kubernetes" \
      --with-docs=false --with-examples=false \
      --output-types "$type" --output - \
      "${args[@]}" >"$work/$node.talosctl.yaml"
  }

  if cmp -s "$work/$node.provider.yaml" "$work/$node.talosctl.yaml"; then
    echo "ok $node: provider and talosctl agree, $(wc -c <"$work/$node.provider.yaml") bytes"
  else
    echo "MISMATCH $node: the provider and talosctl renders differ" >&2
    diff -u "$work/$node.provider.yaml" "$work/$node.talosctl.yaml" | head -n 80 >&2 || true
    failed=1
  fi
done

FLEET_PARITY_INPUTS="$inputs" FLEET_PARITY_NODES="$work/nodes.json" \
  FLEET_CLASS_INPUTS="$work/class-inputs-joining.json" FLEET_PARITY_BUNDLE="$work/secrets.yaml" \
  go test -C "$repo_root/apps/fleetd" -count=1 -run 'TestRenderParity|TestTalosctlRender' -v ./fleet/ || failed=1

exit "$failed"
