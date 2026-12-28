#!/usr/bin/env bash
set +x
umask 077
set -euo pipefail

if [[ -n ${MATE_HANDS_SOCKET:-} ]]; then
  case ${1:-help} in
    help | -h | --help)
      echo 'Folly: set OP_UNIFI_ITEM to the Agent Sandbox login item ID. Commands: summary, devices, health, wlans, sysinfo.'
      exit 0
      ;;
    summary | devices | health | wlans | sysinfo) ;;
    *)
      echo 'Only the Folly Wi-Fi report is available here.' >&2; exit 1
      ;;
  esac
  if [[ $# != 1 || -n ${UNIFI_HOST:-}${UNIFI_SSH_HOST:-} || ${UNIFI_SITE:-default} != default ]]; then
    echo 'The Wi-Fi report supports only the default Folly site.' >&2
    exit 1
  fi
  if [[ ! ${OP_UNIFI_ITEM:-} =~ ^[a-z2-7]{26}$ ]]; then
    echo 'Set OP_UNIFI_ITEM to the Agent Sandbox login item ID.' >&2
    exit 1
  fi
  mate-hands cred unifi | jq -e --arg view "$1" 'if $view == "summary" then . elif $view == "sysinfo" then .controller else .[$view] end'
  exit 0
fi

HOST="${UNIFI_HOST:-https://unifi.fml.pulsifer.ca}"
OP_VAULT="${OP_VAULT:-ib23znjeikv74p37f6mbfk7uya}"
OP_UNIFI_ITEM="${OP_UNIFI_ITEM:-lb532zq5efzs3y3xlfbdk2kace}"
OP_SSH_ITEM="${OP_SSH_ITEM:-kdtm4q6suztovorkisukvctfme}"
SSH_HOST="${UNIFI_SSH_HOST:-unifi.fml.pulsifer.ca}"
SITE="${UNIFI_SITE:-default}"
JAR="${TMPDIR:-/tmp}/.unifi-cookies-$(id -u)"
CSRF_FILE="${TMPDIR:-/tmp}/.unifi-csrf-$(id -u)"

die() {
  echo "error: $*" >&2; exit 1
}
need() { command -v "$1" >/dev/null 2>&1 || die "missing dependency: $1"; }
need curl
need jq

lookup_failed() {
  if [[ -n "${OP_CONNECT_HOST:-}${OP_CONNECT_TOKEN:-}${OP_SERVICE_ACCOUNT_TOKEN:-}" ]]; then
    OP_VAULT="$OP_VAULT" bash "$(dirname "${BASH_SOURCE[0]}")/check-vault.sh" >&2 || true
  fi
  die "could not read $1 from op (check sign-in, vault scope and item fields)"
}

login() {
  if [[ -f "$JAR" && -f "$CSRF_FILE" ]]; then
    local age
    age=$(($(date +%s) - $(stat -c %Y "$JAR" 2>/dev/null || echo 0)))
    [[ $age -lt 3000 ]] && return 0
  fi
  command -v op >/dev/null 2>&1 || die "op (1Password CLI) not found; needed to fetch UniFi creds"
  local user pass
  user=$(op item get "$OP_UNIFI_ITEM" --vault "$OP_VAULT" --fields username 2>/dev/null) \
    || lookup_failed "UniFi username"
  pass=$(op item get "$OP_UNIFI_ITEM" --vault "$OP_VAULT" --fields password --reveal 2>/dev/null) \
    || lookup_failed "UniFi password"
  local csrf
  csrf=$(printf '%s\0%s' "$user" "$pass" | jq -Rs 'split("\u0000") | {username:.[0],password:.[1]}' | curl -q -sk -c "$JAR" -D - -o /dev/null -X POST "$HOST/api/auth/login" \
    -H 'Content-Type: application/json' \
    -d @- \
    | awk 'tolower($1)=="x-csrf-token:"{print $2}' | tr -d '\r')
  [[ -n "$csrf" ]] || die "login failed (no CSRF token returned) — check host/creds"
  printf '%s' "$csrf" >"$CSRF_FILE"
  chmod 600 "$JAR" "$CSRF_FILE"
}

get() {
  login
  printf 'x-csrf-token: %s\n' "$(cat "$CSRF_FILE")" | curl -q -sk -b "$JAR" -H @- -H 'Accept: application/json' \
    "$HOST/proxy/network/api$1"
}
sget() { get "/s/$SITE$1"; }

udm_ssh() {
  command -v op >/dev/null 2>&1 || die "op not found; needed for SSH password"
  local pass
  pass=$(op item get "$OP_SSH_ITEM" --vault "$OP_VAULT" --fields password --reveal 2>/dev/null) \
    || lookup_failed "UDM SSH password"
  local ssh_cmd="sshpass -e ssh -o PasswordAuthentication=yes -o ChallengeResponseAuthentication=yes \
    -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 root@$SSH_HOST"
  if command -v sshpass >/dev/null 2>&1; then
    SSHPASS="$pass" bash -c "$ssh_cmd \"\$@\"" _ "$@"
  elif command -v nix-shell >/dev/null 2>&1; then
    SSHPASS="$pass" nix-shell -p sshpass --run "$ssh_cmd $(printf '%q ' "$@")" 2>/dev/null
  else
    die "need sshpass (or nix-shell to fetch it) for SSH"
  fi
}
cmd_ssh() { udm_ssh "${@:?usage: ssh <remote command>}"; }
cmd_bgp() { udm_ssh "vtysh -c 'show ip bgp summary'"; }

cmd_raw() { get "${1:?usage: raw <api-path, e.g. /s/default/stat/health>}" | jq .; }
cmd_integ() {
  [[ -n "${UNIFI_API_KEY:-}" ]] || die "UNIFI_API_KEY not set (required for Integration API)"
  printf 'X-API-KEY: %s\n' "$UNIFI_API_KEY" | curl -q -sk -H @- -H 'Accept: application/json' \
    "$HOST/proxy/network/integration/v1${1:-/sites}" | jq .
}

cmd_networks() {
  sget /rest/networkconf | jq -r '
    ["NAME","SUBNET","PURPOSE","VLAN","DHCP","DOMAIN"], (.data[] |
    [.name, (.ip_subnet // "-"), .purpose, (.vlan // "-"|tostring),
     (if .dhcpd_enabled then "on" else "off" end), (.domain_name // "-")]) | @tsv' | column -t -s$'\t'
}
cmd_devices() {
  sget /stat/device | jq -r '
    ["MODEL","NAME","IP","MAC","VERSION","UPTIME_h","CLIENTS"], (.data[] |
    [.model, (.name // "-"), (.ip // "-"), .mac, (.version // "-"),
     ((.uptime // 0)/3600|floor|tostring), ((.num_sta // 0)|tostring)]) | @tsv' | column -t -s$'\t'
}
cmd_clients() {
  {
    printf 'HOSTNAME\tIP\tMAC\tNETWORK\tWIFI/WIRED\tUPTIME_h\n'
    sget /stat/sta | jq -r '.data[] |
      [(.hostname // .name // "-"), (.ip // "-"), .mac, (.network // "-"),
       (if .is_wired then "wired" else (.essid // "wifi") end),
       ((.uptime // 0)/3600|floor|tostring)] | @tsv' | sort -t$'\t' -k4,4 -k2,2V
  } | column -t -s$'\t'
}
cmd_clients_known() {
  sget /rest/user | jq -r '
    ["NAME","MAC","FIXED_IP","NETWORK_ID","NOTE"], (.data[] |
    [(.name // .hostname // "-"), .mac, (.fixed_ip // "-"),
     (.network_id // "-"), (.note // "-")]) | @tsv' | column -t -s$'\t'
}
cmd_wlans() {
  sget /rest/wlanconf | jq -r '
    ["SSID","SECURITY","ENABLED","BANDS","NETWORK_ID"], (.data[] |
    [.name, .security, (.enabled|tostring), ((.wlan_bands // [])|join(",")),
     (.networkconf_id // "-")]) | @tsv' | column -t -s$'\t'
}
cmd_routes() { sget /rest/routing | jq '.data'; }
cmd_firewall() { sget /rest/firewallrule | jq '.data'; }
cmd_portforward() { sget /rest/portforward | jq '.data'; }
cmd_health() {
  sget /stat/health | jq -r '["SUBSYSTEM","STATUS","CLIENTS"], (.data[] |
    [.subsystem, .status, ((.num_user // .num_sta // 0)|tostring)]) | @tsv' | column -t -s$'\t'
}
cmd_sysinfo() {
  sget /stat/sysinfo | jq -r '.data[0] | "Controller : \(.version)\nDevice     : \(.ubnt_device_type // "-")\nHostname   : \(.hostname // "-")\nUptime(h)  : \((.uptime // 0)/3600|floor)"'
}

cmd_find() {
  local q="${1:?usage: find <name|mac|ip substring>}"
  echo "## active clients matching '$q'"
  sget /stat/sta | jq -r --arg q "$q" '.data[] |
    select((.hostname//"")+(.name//"")+(.ip//"")+(.mac//"")+(.essid//"") | ascii_downcase | contains($q|ascii_downcase)) |
    "\(.hostname // .name // "?")\t\(.ip // "-")\t\(.mac)\t\(if .is_wired then "wired" else (.essid // "wifi") end)"' \
    | column -t -s$'\t'
  echo "## known/configured clients matching '$q'"
  sget /rest/user | jq -r --arg q "$q" '.data[] |
    select((.name//"")+(.hostname//"")+(.mac//"")+(.fixed_ip//"")+(.note//"") | ascii_downcase | contains($q|ascii_downcase)) |
    "\(.name // .hostname // "?")\t\(.fixed_ip // "-")\t\(.mac)\t\(.note // "-")"' \
    | column -t -s$'\t'
}

cmd_summary() {
  echo "# UniFi homelab — $HOST (site: $SITE)"
  echo
  echo "## controller"
  cmd_sysinfo
  echo
  echo "## health"
  cmd_health
  echo
  echo "## networks (VLANs)"
  cmd_networks
  echo
  echo "## wlans"
  cmd_wlans
  echo
  echo "## devices"
  cmd_devices
  echo
  echo "## active clients: $(sget /stat/sta | jq '.data|length')"
}

cmd_help() {
  cat <<'EOF'
unifi.sh — read-only UniFi homelab discovery

  summary            one-shot overview: controller, health, networks, wlans, devices
  sysinfo            controller version / device / uptime
  health             per-subsystem status (wan/lan/wlan/www/vpn)
  networks           configured networks / VLANs / subnets / DHCP
  wlans              wireless SSIDs and security
  devices            adopted UniFi devices (APs, switches, gateways)
  clients            currently-connected clients (live association table)
  clients-known      clients configured in the controller (fixed IPs, aliases)
  routes             static routes (rest/routing)
  firewall           firewall rules (rest/firewallrule)
  portforward        port-forward rules (rest/portforward)
  find <term>        search clients (active + known) by name/ip/mac/ssid
  raw <api-path>     GET any legacy path, e.g.  raw /s/default/stat/health
  integ [path]       Integration API GET (needs UNIFI_API_KEY); default /sites
  bgp                FRR/BGP summary over SSH (Cilium k8s peers)
  ssh <cmd>          run a command on the UDM over SSH as root (e.g. mca-dump)
  help               this text

Auth is automatic: creds come from 1Password (op) and a cookie session is cached.
The bgp/ssh commands additionally SSH to the UDM (sshpass via nix-shell if needed).
EOF
}

main() {
  local c="${1:-help}"
  shift || true
  case "$c" in
    summary) cmd_summary "$@" ;;
    sysinfo) cmd_sysinfo "$@" ;;
    health) cmd_health "$@" ;;
    networks) cmd_networks "$@" ;;
    wlans) cmd_wlans "$@" ;;
    devices) cmd_devices "$@" ;;
    clients) cmd_clients "$@" ;;
    clients-known) cmd_clients_known "$@" ;;
    routes) cmd_routes "$@" ;;
    firewall) cmd_firewall "$@" ;;
    portforward) cmd_portforward "$@" ;;
    find) cmd_find "$@" ;;
    raw) cmd_raw "$@" ;;
    integ) cmd_integ "$@" ;;
    bgp) cmd_bgp "$@" ;;
    ssh) cmd_ssh "$@" ;;
    help | -h | --help) cmd_help ;;
    *)
      echo "unknown command: $c" >&2
      cmd_help; exit 1
      ;;
  esac
}
main "$@"
