#!/usr/bin/env bash
set -euo pipefail

release() {
  set -euo pipefail
  mode=$1
  request=$2
  live=/opt/radio-folly
  cache=/var/lib/radio-folly
  marker=/run/radio-folly-standby
  exec 9<"$live"
  flock -n 9
  stage=$(mktemp -d)
  trap 'rm -rf "$stage"' EXIT
  cd "$stage"
  tar -xf -
  python3 -B -m unittest >&2
  mkdir air
  cp studio.html air/index.html
  receiver=(content.py sync_radio.py radio-content.service radio-content.timer)
  player=(programming.py meter.py radio.py air/index.html)
  files=("${receiver[@]}")
  flags=' --receiver'
  if [[ $mode == player ]]; then
    files=("${player[@]}")
    flags=''
  fi
  dest() {
    case $1 in
      *.service | *.timer) echo "/etc/systemd/system/$1" ;;
      *) echo "$live/$1" ;;
    esac
  }
  snapshot() {
    local file path
    for file in "$@"; do
      path=$(dest "$file")
      if [[ -L $path ]]; then
        echo "Unexpected symlink: $file" >&2
        return 1
      elif [[ -f $path ]]; then
        sha256sum "$path" | sed "s|  .*|  $file|" || return 1
      else
        echo "absent  $file"
      fi
    done
  }
  verify_catalogue() {
    systemctl is-active --quiet radio-content.timer || return 1
    systemctl is-enabled --quiet radio-content.timer || return 1
    [[ $(systemctl show radio-content -p Result --value) == success ]] || return 1
    [[ $(systemctl show radio-content -p ConditionResult --value) == yes ]] || return 1
    [[ $(systemctl show radio-content -p ExecMainStartTimestampMonotonic --value) =~ ^[1-9][0-9]*$ ]] || return 1
    (cd "$live" && sudo -n -u radio-content python3 -EsB sync_radio.py --check)
  }
  if ! sudo -n -u radio-content test -r /etc/radio-folly/reader; then
    echo 'Radio reader unavailable. Check owner provisioning.' >&2
    exit 1
  fi
  if [[ -e $marker ]]; then
    echo 'Pending standby marker; inspect the last backup, player and kiosk before recovery.' >&2
    exit 1
  fi
  current=$(snapshot "${files[@]}")
  target=$(sha256sum "${files[@]}")
  metadata() {
    if [[ -f $cache/state.json ]]; then sha256sum "$cache/state.json"; else echo "no cache"; fi
  }
  before=$(metadata)
  catalogue=''
  if [[ $mode == player ]]; then
    if [[ $(snapshot "${receiver[@]}") != "$(sha256sum "${receiver[@]}")" ]]; then
      echo 'Preview the receiver first: mise run radio:deploy -- --receiver' >&2
      exit 1
    fi
    for clip in pip morning afternoon evening rain wind cold; do
      [[ -s $live/air/$clip.mp3 ]] || {
        echo "Missing Pip clip: $clip" >&2; exit 1
      }
    done
    catalogue=$(verify_catalogue)
    echo "Verified V2: $catalogue" >&2
  else
    [[ $(df -Pk /var/lib | awk 'END {print $4}') -ge 1048576 ]] || {
      echo 'Reserve 1 GiB for the catalogue.' >&2; exit 1
    }
    echo 'Receiver only: install units, enable timer, pull and verify the feed. No player restart.' >&2
  fi
  [[ $(metadata) == "$before" ]] || {
    echo 'Cache changed during verification. Preview again.' >&2; exit 1
  }
  key=$(printf '%s\n' "$mode" "$current" "$target" "$catalogue" "$before" | sha256sum | cut -d' ' -f1)
  if [[ $request != preview && $request != "$key" ]]; then
    echo 'Release changed. Preview again.' >&2
    exit 1
  fi
  if [[ $mode == player && $current == "$target" ]]; then
    echo 'Already current; no restart.'
    return
  fi
  if [[ $request == preview ]]; then
    for file in "${files[@]}"; do
      cmp -s "$(dest "$file")" "$file" || echo "Change: $file"
    done
    echo "To install: mise run radio:deploy --$flags --apply $key"
    return
  fi
  [[ ! -e $marker ]]
  backup=$(sudo -n mktemp -d "$live/.rollback.XXXXXXXX")
  echo "Rollback directory: $backup" >&2
  for file in "${files[@]}"; do
    path=$(dest "$file")
    if [[ -e $path ]]; then
      sudo -n cp -p "$path" "$backup/${file##*/}"
    fi
    sudo -n install -m 644 "$file" "$backup/${file##*/}.new"
  done
  if [[ -f $cache/state.json ]]; then sudo -n cp -p "$cache/state.json" "$backup/state.json"; fi
  [[ $(snapshot "${files[@]}") == "$current" && $(metadata) == "$before" ]]
  if pgrep -x aplay >/dev/null; then
    echo 'Speaker became active; no installation.' >&2
    exit 1
  fi
  if [[ -e $cache/lock ]]; then
    exec 8<"$cache/lock"
    flock -n 8 || {
      echo 'Receiver busy; check timer before retry.' >&2
      exit 1
    }
  fi
  [[ $(metadata) == "$before" ]]
  timer_running=false
  if [[ $mode == receiver ]] && systemctl is-active --quiet radio-content.timer; then
    timer_running=true
    sudo -n systemctl stop radio-content.timer
  fi
  activate() {
    for file in "${files[@]}"; do
      sudo -n mv "$backup/${file##*/}.new" "$(dest "$file")" || return 1
    done
    [[ $(snapshot "${files[@]}") == "$target" ]] || return 1
    if [[ $mode == receiver ]]; then
      sudo -n systemctl daemon-reload
    else
      sudo -n touch "$marker" || return 1
      sudo -n systemctl restart radio-folly
    fi
  }
  if ! activate; then
    echo 'Activation failed; restoring files. Inspect services before restarting.' >&2
    if [[ $mode == player ]]; then sudo -n systemctl stop radio-folly; fi
    for file in "${files[@]}"; do
      if grep -Fxq "absent  $file" <<<"$current"; then
        sudo -n rm -f "$(dest "$file")"
      else
        sudo -n cp -p "$backup/${file##*/}" "$(dest "$file")"
      fi
    done
    if [[ $mode == receiver ]]; then
      sudo -n systemctl daemon-reload
      exec 8<&-
      if [[ $timer_running == true ]]; then sudo -n systemctl start radio-content.timer; fi
    fi
    exit 1
  fi
  exec 8<&-
  if [[ $mode == receiver ]]; then
    sudo -n systemctl enable --now radio-content.timer
    sudo -n systemctl start radio-content.service
    verify_catalogue
  else
    sha256sum air/index.html | cut -d' ' -f1
  fi
}

mode=player
if [[ ${1-} == --receiver ]]; then
  mode=receiver
  shift
fi
key=preview
if (($#)); then
  if [[ $# != 2 || $1 != --apply || ! ${2-} =~ ^[a-f0-9]{64}$ ]]; then
    echo 'usage: mise run radio:deploy [-- [--receiver] [--apply PREVIEW_HASH]]' >&2
    exit 2
  fi
  key=$2
fi

git fetch --quiet origin main
ref=$(git rev-parse FETCH_HEAD:apps/radio-folly)
ctl=apps/radio-folly/radioctl
kiosk=rowbutt@homepi4.lolwtf.ca
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=6)
pi=(-J capsule.lolwtf.ca pi@radiopi0.lolwtf.ca)
state=$($ctl state)
if [[ $key != preview ]]; then
  jq -e '.voice == "" and .error == "" and .playing == false and (.album // "") == ""' <<<"$state" >/dev/null
  ssh "${ssh_opts[@]}" "$kiosk" 'systemctl is-active cage-tty1 && sudo -n true'
fi
remote="$(declare -f release); release $mode $key"
# shellcheck disable=SC2029
result=$(git archive "$ref" radio.py programming.py meter.py test_radio.py test_meter.py \
  content.py sync_radio.py test_content.py studio.html test_studio.py radio-content.service radio-content.timer \
  | ssh "${ssh_opts[@]}" "${pi[@]}" "$remote")
if [[ $key == preview || $mode == receiver || $result == 'Already current; no restart.' ]]; then
  echo "$result"
  exit 0
fi
[[ $result =~ ^[a-f0-9]{64}$ ]]
served=$(ssh "${ssh_opts[@]}" "$kiosk" 'curl -fs --max-time 4 --retry 20 --retry-delay 1 --retry-connrefused http://radiopi0.lolwtf.ca:8077/studio' \
  | sha256sum | cut -d' ' -f1)
if [[ $served != "$result" ]]; then
  echo 'Unexpected kiosk page. Check the release before restoring controls.' >&2
  exit 1
fi
$ctl state | jq -e '.catalogue == 2 and (.volumes | sort) == ["mack", "vol2"] and
  .songs > 0 and .error == "" and .playing == false and .album == "" and .voice == ""' >/dev/null
$ctl "station/$(jq -r .station <<<"$state")" >/dev/null
$ctl "vol/$(jq -r .volume <<<"$state")" >/dev/null
ssh "${ssh_opts[@]}" "$kiosk" 'sudo -n systemctl restart cage-tty1 && systemctl is-active cage-tty1'
$ctl state | jq -e --argjson before "$state" '
  def controls: {station, volume, playing};
  if .error == "" and .album == "" and .voice == "" and .catalogue == 2 and controls == ($before | controls)
  then controls else error("Check playback") end'
ssh "${ssh_opts[@]}" "${pi[@]}" 'systemctl is-active radio-folly && sudo -n rm /run/radio-folly-standby'
