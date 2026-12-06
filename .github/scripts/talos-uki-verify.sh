#!/usr/bin/env bash

set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 <signing-cert.pem> <image.efi>" >&2
  exit 64
fi
cert=$1 uki=$2

openssl x509 -in "$cert" -noout -ext extendedKeyUsage 2>/dev/null | grep 'Code Signing' >/dev/null || {
  echo "$cert: the extended key usage lacks codeSigning, which sbverify needs" >&2
  exit 1
}

signatures=$(sbverify --list "$uki" 2>/dev/null | grep -c '^signature ' || true)
if [[ "$signatures" != 1 ]]; then
  echo "$uki: want one signature, found $signatures" >&2
  exit 1
fi

sbverify --cert "$cert" "$uki" >/dev/null 2>&1 || {
  sbverify --cert "$cert" "$uki" 2>&1 | sed 's/^/  /' >&2 || true
  echo "$uki: the signature does not verify against $cert" >&2
  exit 1
}

echo "$uki: one signature, verified against $(openssl x509 -in "$cert" -noout -subject)"
