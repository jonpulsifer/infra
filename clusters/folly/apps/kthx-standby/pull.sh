#!/usr/bin/env bash
set -euo pipefail
export TZ=America/Halifax
case $(date +%H:%M) in
  06:0?) ;;
  *)
    echo 'Outside the Crew snapshot start window' >&2; exit 1
    ;;
esac

cat >/tmp/mate-gcp.json <<'JSON'
{
  "type": "external_account",
  "audience": "//iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/fml-pool/providers/folly",
  "subject_token_type": "urn:ietf:params:oauth:token-type:jwt",
  "token_url": "https://sts.googleapis.com/v1/token",
  "service_account_impersonation_url": "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/mate-db-pull@homelab-ng.iam.gserviceaccount.com:generateAccessToken",
  "credential_source": {"file": "/var/run/secrets/gcp/gcp-token", "format": {"type": "text"}}
}
JSON

snapshot_date=$(date +%F)
partial=/snapshot/.crew.sql.gz.partial
trap 'rm -f "$partial"' EXIT
rm -f "$partial"
gcloud --quiet auth login --cred-file=/tmp/mate-gcp.json
gcloud --quiet storage cp "gs://homelab-ng-mate/backups/pg/$snapshot_date.sql.gz" "$partial"
gzip -t "$partial"
mv -f "$partial" /snapshot/crew.sql.gz
printf 'Stored Crew snapshot for %s\n' "$snapshot_date"
