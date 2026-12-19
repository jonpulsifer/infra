#!/usr/bin/env bash
set -euo pipefail

release() {
  set -euo pipefail
  live=/opt/radio-folly
  exec 9<"$live"
  flock -n 9
  stage=$(mktemp -d)
  trap 'rm -rf "$stage"' EXIT
  cd "$stage"
  tar -xf -
  python3 -B -m unittest >&2
  mkdir air
  files=(content.py sync_radio.py programming.py meter.py radio.py air/index.html)
  snapshot() {
    local file
    cd "$live" || return 1
    for file in "${files[@]}"; do
      if [[ ! -e $file && ($file == content.py || $file == sync_radio.py) ]]; then
        echo "absent  $file"
      else
        sha256sum "$file" || return 1
      fi
    done
  }
  current=$(snapshot)
  python3 -B render_meter.py <"$live/air/index.html" >air/index.html
  target=$(sha256sum "${files[@]}")
  if [[ $current == "$target" ]]; then
    echo 'Already current; no restart.'
    return
  fi
  key=$(printf '%s\n' "$current" "$target" | sha256sum | cut -d' ' -f1)
  if [[ $1 == preview ]]; then
    for file in "${files[@]}"; do
      cmp -s "$live/$file" "$file" || echo "Change: $file"
    done
    echo "To install: mise run radio:deploy -- --apply $key"
    return
  fi
  if [[ $1 != "$key" ]]; then
    echo 'Release changed. Preview again.' >&2
    exit 1
  fi
  backup=$(sudo -n mktemp -d "$live/.rollback.XXXXXXXX")
  echo "Rollback directory: $backup" >&2
  for file in "${files[@]}"; do
    if [[ -e $live/$file ]]; then
      sudo -n cp -p "$live/$file" "$backup/${file##*/}"
    fi
    sudo -n install -m 644 "$file" "$backup/${file##*/}.new"
  done
  [[ $(snapshot) == "$current" ]]
  activate() {
    for file in "${files[@]}"; do
      sudo -n mv "$backup/${file##*/}.new" "$live/$file" || return 1
    done
    (cd "$live" && sha256sum --quiet -c - <<<"$target") || return 1
    sudo -n systemctl restart radio-folly
  }
  if ! activate; then
    echo 'Install failed; restoring previous files.' >&2
    for file in "${files[@]}"; do
      if grep -Fxq "absent  $file" <<<"$current"; then
        sudo -n rm -f "$live/$file"
      else
        sudo -n cp -p "$backup/${file##*/}" "$live/$file"
      fi
    done
    sudo -n systemctl restart radio-folly
    exit 1
  fi
  sha256sum air/index.html | cut -d' ' -f1
}

key=preview
if (($#)); then
  if [[ $# != 2 || $1 != --apply || ! ${2-} =~ ^[a-f0-9]{64}$ ]]; then
    echo 'usage: mise run radio:deploy [-- --apply PREVIEW_HASH]' >&2
    exit 2
  fi
  key=$2
fi

git fetch origin main
ref=$(git rev-parse FETCH_HEAD:apps/radio-folly)
ctl=apps/radio-folly/radioctl
kiosk=rowbutt@homepi4.lolwtf.ca
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=6)
state=$($ctl state)
if [[ $key != preview ]]; then
  jq -e '.voice == "" and .error == "" and (.playing | type == "boolean")' <<<"$state" >/dev/null
  ssh "${ssh_opts[@]}" "$kiosk" 'systemctl is-active cage-tty1 && sudo -n true'
fi
result=$(git archive "$ref" radio.py programming.py meter.py meter.js render_meter.py test_radio.py \
  content.py sync_radio.py test_content.py \
  | ssh "${ssh_opts[@]}" -J capsule.lolwtf.ca pi@radiopi0.lolwtf.ca "$(declare -f release); release $key")
if [[ $key == preview || $result == 'Already current; no restart.' ]]; then
  echo "$result"
  exit 0
fi
[[ $result =~ ^[a-f0-9]{64}$ ]]
served=$(ssh "${ssh_opts[@]}" "$kiosk" 'curl -fs --max-time 4 --retry 20 --retry-delay 1 --retry-connrefused http://radiopi0.lolwtf.ca:8077/studio' \
  | sha256sum | cut -d' ' -f1)
if [[ $served != "$result" ]]; then
  echo 'Unexpected kiosk page. Check the release before restoring playback.' >&2
  exit 1
fi
$ctl "station/$(jq -r .station <<<"$state")" >/dev/null
$ctl "vol/$(jq -r .volume <<<"$state")" >/dev/null
if jq -e .playing <<<"$state" >/dev/null; then
  $ctl start >/dev/null
else
  $ctl stop >/dev/null
fi
ssh "${ssh_opts[@]}" "$kiosk" 'sudo -n systemctl restart cage-tty1 && systemctl is-active cage-tty1'
$ctl state | jq -e --argjson before "$state" '
  def controls: {station, volume, playing};
  if .error == "" and controls == ($before | controls) then controls else error("Check playback") end'
