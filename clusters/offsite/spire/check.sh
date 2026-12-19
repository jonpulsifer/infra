#!/bin/sh
set -eu

fetch() {
  /opt/spire/bin/spire-agent api fetch x509 -socketPath /run/spire/sockets/agent.sock -timeout 10s
}

if [ "$1" = deny ]; then
  until [ -f /signal/issued ]; do /tools/busybox sleep 2; done
  if result=$(fetch 2>&1); then
    echo 'Unexpected issuance to unregistered container' >&2
    exit 1
  fi
  case "$result" in
    *'code = PermissionDenied desc = no identity issued') echo 'Unregistered container denied' ;;
    *)
      echo 'Missing explicit Workload API denial' >&2; exit 1
      ;;
  esac
  exit 0
fi

# The Job deadline bounds bootstrap and renewal. Never request key output.
until result=$(fetch); do /tools/busybox sleep 5; done
first=''
while :; do
  expiry=$(printf '%s\n' "$result" | /tools/awk '
    /^SPIFFE ID:/ { ids++; id=$3 }
    /^SVID Valid Until:/ { dates++; expiry=$4 "T" $5 }
    END {
      if (ids != 1 || id != "spiffe://oldschool.lolwtf.ca/smoke" || dates != 1 || length(expiry) != 19) exit 1
      print expiry
    }') || {
    echo 'Unexpected identity or validity' >&2; exit 1
  }
  if [ -z "$first" ]; then
    first=$expiry
    echo "Issued spiffe://oldschool.lolwtf.ca/smoke until $first UTC"
    : >/signal/issued
  elif /tools/awk -v expiry="$expiry" -v first="$first" 'BEGIN { exit !(expiry > first) }'; then
    echo "Renewed spiffe://oldschool.lolwtf.ca/smoke until $expiry UTC"
    exit 0
  fi
  /tools/busybox sleep 10
  result=$(fetch)
done
