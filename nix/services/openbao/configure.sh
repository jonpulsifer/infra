#!/usr/bin/env bash
set -euo pipefail

BAO_TOKEN="$(cat "$CREDENTIALS_DIRECTORY/token")"
export BAO_TOKEN

for _ in $(seq 90); do
  bao status >/dev/null 2>&1 && break
  sleep 2
done
bao status >/dev/null
bao token renew >/dev/null

echo "==> policies"
bao policy write openbao-config "$CONFIG_POLICY"
for f in "$POLICY_DIR"/*.hcl; do
  bao policy write "$(basename "$f" .hcl)" "$f"
done

pem_body() {
  sed -n '/^-----BEGIN CERTIFICATE-----$/,/^-----END CERTIFICATE-----$/p' | tr -d '[:space:]'
}

pki_mount() {
  echo "==> mount $1"
  if bao secrets list -format=json | jq -e --arg m "$1/" 'has($m)' >/dev/null; then
    bao secrets tune -max-lease-ttl="$2" "$1"
  else
    bao secrets enable -path="$1" -max-lease-ttl="$2" pki
  fi
  bao write "$1/config/urls" \
    issuing_certificates="$BAO_ADDR/v1/$1/ca" \
    crl_distribution_points="$BAO_ADDR/v1/$1/crl" >/dev/null
}

pki_mount "$ROOT_MOUNT" "$ROOT_TTL"
echo "==> root CA"
if ! bao read "$ROOT_MOUNT/issuer/default" >/dev/null 2>&1; then
  bao write -format=json "$ROOT_MOUNT/root/generate/internal" \
    common_name="$ROOT_CN" organization="$ORG" key_name=root issuer_name=root \
    key_type=ec key_bits=384 ttl="$ROOT_TTL" max_path_length=2 \
    | jq -r '"    generated, serial " + .data.serial_number'
fi
bao write "$ROOT_MOUNT/issuer/default" usage="read-only,issuing-certificates,crl-signing" >/dev/null
root_cert="$(bao read -field=certificate "$ROOT_MOUNT/cert/ca")"
root_body="$(printf '%s\n' "$root_cert" | pem_body)"

issuing_ca() {
  local issuer_mount="$1" common_name="$2" bits="$3" path_length="$4"
  local key_name="${issuer_mount##*/}" chain cert want imported issuer id

  pki_mount "$issuer_mount" "$ISSUING_TTL"
  echo "==> issuing CA key $key_name"
  if ! bao read "$issuer_mount/key/$key_name" >/dev/null 2>&1; then
    bao write -format=json "$issuer_mount/intermediate/generate/internal" \
      key_name="$key_name" key_type=ec key_bits="$bits" \
      common_name="$common_name" organization="$ORG" >/dev/null
    echo "    generated"
  fi

  echo "==> issuing CA certificate"
  chain="$(bao read -format=json "$issuer_mount/cert/ca_chain" 2>/dev/null | jq -r '.data.ca_chain // .data.certificate // ""' | tr -d '[:space:]' || true)"
  if [[ "$chain" != *"$root_body"* ]]; then
    cert="$(bao write -field=csr "$issuer_mount/intermediate/generate/existing" \
      key_ref="$key_name" common_name="$common_name" organization="$ORG" \
      | bao write -field=certificate "$ROOT_MOUNT/root/sign-intermediate" csr=- \
        common_name="$common_name" organization="$ORG" ttl="$ISSUING_TTL" \
        max_path_length="$path_length" use_csr_values=false)"
    want="$(printf '%s\n' "$cert" | pem_body)"
    imported="$(printf '%s\n%s\n' "$cert" "$root_cert" \
      | bao write -format=json "$issuer_mount/intermediate/set-signed" certificate=- \
      | jq -r '.data.imported_issuers[]?')"
    issuer=""
    for id in $imported $(bao list -format=json "$issuer_mount/issuers" | jq -r '.[]'); do
      if [[ "$(bao read -field=certificate "$issuer_mount/issuer/$id" | pem_body)" == "$want" ]]; then
        issuer="$id"
        break
      fi
    done
    [[ -n "$issuer" ]] || {
      echo "the server did not import the issuing CA certificate" >&2
      exit 1
    }
    bao write "$issuer_mount/config/issuers" default="$issuer" default_follows_latest_issuer=false >/dev/null
    bao write "$issuer_mount/issuer/$issuer" issuer_name="$key_name" >/dev/null
    echo "    signed; $issuer is the default issuer"
  fi
  bao write "$issuer_mount/issuer/default" leaf_not_after_behavior=truncate \
    usage="read-only,issuing-certificates,crl-signing" >/dev/null
}

issuing_ca "$MOUNT" "$ISSUING_CN" 384 1

echo "==> roles"
bao delete "$MOUNT/roles/sa-signer" >/dev/null
bao write "$MOUNT/roles/services" \
  allowed_domains="lolwtf.ca" allow_subdomains=true allow_bare_domains=false allow_glob_domains=false \
  enforce_hostnames=true allow_ip_sans=true allow_any_name=false require_cn=false \
  server_flag=true client_flag=true key_type=any ttl=72h max_ttl=168h organization="$ORG" >/dev/null

echo "==> approles"
if ! bao auth list -format=json | jq -e 'has("approle/")' >/dev/null; then
  bao auth enable approle
fi
for role in $APPROLES; do
  bao write "auth/approle/role/$role" token_policies="$role" \
    token_ttl=1h token_max_ttl=24h secret_id_ttl=0 secret_id_num_uses=0 >/dev/null
  bao write "auth/approle/role/$role/role-id" role_id="$role" >/dev/null
done

echo "==> kubernetes auth"
if ! bao auth list -format=json | jq -e 'has("kubernetes/")' >/dev/null; then
  bao auth enable kubernetes
fi
bao write auth/kubernetes/config kubernetes_host="$K8S_HOST" kubernetes_ca_cert=@"$K8S_CA" >/dev/null
bao write auth/kubernetes/role/cert-manager \
  bound_service_account_names=cert-manager-openbao bound_service_account_namespaces=cert-manager \
  audience="$K8S_AUDIENCE" token_policies=cert-manager token_ttl=1h token_max_ttl=1h >/dev/null

canary_mount="pki/folly-p384-canary"
issuing_ca "$canary_mount" "FML folly P-384 Canary Issuing CA" 384 0
bao write "$canary_mount/roles/canary" \
  allowed_domains="openbao-p384-canary.lolwtf.ca" allow_subdomains=false allow_bare_domains=true allow_glob_domains=false allow_wildcard_certificates=false allow_localhost=false \
  enforce_hostnames=true allow_ip_sans=false allow_any_name=false require_cn=false \
  server_flag=true client_flag=false key_type=ec key_bits=384 ttl=24h max_ttl=24h organization="$ORG" >/dev/null

echo "ok"
