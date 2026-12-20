#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: kube-login.sh <folly|oldschool|offsite> [--provider google|tailscale]" >&2
  exit 2
}

site=${1:-}
case "$site" in
  oldschool)
    site=offsite
    shift
    ;;
  folly | offsite) shift ;;
  *) usage ;;
esac
provider=google
while [ $# -gt 0 ]; do
  case "$1" in
    --provider)
      provider=${2:-}
      shift 2 || usage
      ;;
    --provider=*)
      provider=${1#--provider=}
      shift
      ;;
    *) usage ;;
  esac
done
case "$provider" in
  google | tailscale) ;;
  *) usage ;;
esac

repo=$(cd "$(dirname "$0")/.." && pwd)
topology=$repo/clusters/$site/config/cluster-topology.json
ca=$repo/clusters/$site/config/kubernetes-ca.crt
login=$repo/clusters/base/config/kube-login.json
for tool in jq kubectl op; do
  command -v "$tool" >/dev/null || {
    echo "$tool is not installed; run mise install" >&2
    exit 1
  }
done
kubectl oidc-login --version >/dev/null 2>&1 || {
  echo "kubelogin (kubectl oidc-login) is not installed; run mise install" >&2
  exit 1
}

host=$(jq -er .data.API_SERVER_HOSTNAME "$topology")
port=$(jq -er .data.API_SERVER_PORT "$topology")
client_id=$(jq -er ".providers.$provider.client_id" "$login")
if [ -z "$client_id" ]; then
  echo "clusters/base/config/kube-login.json names no $provider client_id yet" >&2
  exit 1
fi
secret=$(op read "$(jq -er ".providers.$provider.secret" "$login")")

case "$provider" in
  google)
    other=tailscale
    issuer=$(jq -er .providers.google.issuer "$login")
    extra=(--exec-arg=--oidc-auth-request-extra-params=prompt=consent)
    ;;
  tailscale)
    other=google
    tailnet=$(jq -er .locals.fleet.tailnet "$repo/terraform/network/tailscale/fleet.tf.json")
    issuer=https://$(jq -er .providers.tailscale.hostname "$login").$tailnet
    extra=()
    ;;
esac

out=${KUBECONFIG:-$HOME/.kube/config}
case "$out" in *:*)
  echo "KUBECONFIG names more than one file; set it to the one to write" >&2
  exit 1
  ;;
esac
user=$provider@$site
umask 077
mkdir -p "$(dirname "$out")"
cfg() { KUBECONFIG=$out kubectl config "$@" >/dev/null; }
cfg set-cluster "$site" --server="https://$host:$port" --certificate-authority="$ca" --embed-certs=true
cfg set-credentials "$user" \
  --exec-api-version=client.authentication.k8s.io/v1 \
  --exec-interactive-mode=Never \
  --exec-command=kubectl \
  --exec-arg=oidc-login \
  --exec-arg=get-token \
  --exec-arg="--oidc-issuer-url=$issuer" \
  --exec-arg="--oidc-client-id=$client_id" \
  --exec-arg="--oidc-client-secret=$secret" \
  --exec-arg=--oidc-extra-scope=email \
  --exec-arg=--oidc-extra-scope=profile \
  ${extra[@]+"${extra[@]}"}
cfg set-context "$site" --cluster="$site" --user="$user"
cfg use-context "$site"
cfg delete-user "$other@$site" 2>/dev/null || true
chmod 600 "$out"

echo "context $site is current in $out, as the user $user"
