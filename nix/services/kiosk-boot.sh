#!/usr/bin/env bash
set -euo pipefail

profile=/nix/var/nix/profiles/system
booted=$(readlink -e /run/booted-system)
[[ $(readlink "$profile") =~ system-([0-9]+)-link$ ]] || exit 1
generation=${BASH_REMATCH[1]}

unchanged() {
  [[ $(readlink "$profile") == "system-$generation-link"
    && $(readlink -e "$profile") == "$booted"
    && $(readlink -e /run/current-system) == "$booted" ]]
}
unchanged || exit 0

record() {
  printf '%s\n' "$2" >"$1.tmp"
  mv -f "$1.tmp" "$1"
}

check_devices() {
  missing=()
  [[ -d /sys/class/net/wlan0 ]] || missing+=(wifi)
  grep -qx raspberrypi-ts /sys/class/input/input*/name 2>/dev/null || missing+=(touch)
  [[ -d /sys/bus/platform/drivers/vc4-drm/gpu ]] || missing+=(display)
  pid=$(systemctl show -p MainPID --value cage-tty1.service) || pid=0
  [[ $pid =~ ^[1-9][0-9]*$ ]] || missing+=(cage)
  ((${#missing[@]} == 0))
}

if [[ -f pending ]]; then
  read -r previous _ <pending
  echo "<4>Generation $previous did not complete its kiosk boot checks."
fi
record pending "$generation $booted"
sync -f .
stable=0
last_pid=0
for _ in {1..36}; do
  sleep 5
  unchanged || exit 0
  if check_devices; then
    if [[ $pid != "$last_pid" ]]; then stable=0; fi
    last_pid=$pid
    stable=$((stable + 1))
    if ((stable < 7)); then continue; fi
    rm -f notice
    if [[ -f rollback ]]; then
      read -r failed target reason <rollback
      if [[ $target == "$generation" ]]; then
        record notice "Recovered on generation $generation after generation $failed failed (missing $reason)."
        echo "<4>$(cat notice)"
      elif ((generation > failed)); then
        rm -f rollback
      fi
    fi
    record healthy "$generation $booted"
    rm -f pending
    exit 0
  else
    stable=0
  fi
done
if ((stable > 0)); then
  missing=(stable-startup)
fi

record notice "Generation $generation failed (missing ${missing[*]})."
echo "<3>$(cat notice)"
[[ -f healthy ]] || exit 1
read -r target known <healthy
[[ $target =~ ^[0-9]+$ && $target -lt $generation && $known != "$booted" ]] || exit 1
[[ $(readlink -e "$profile-$target-link") == "$known" ]] || exit 1
unchanged || exit 1
if [[ -f rollback ]]; then
  read -r failed _ <rollback
  [[ $failed != "$generation" ]] || exit 1
fi
record rollback "$generation $target ${missing[*]}"
sync -f .
nix-env --profile "$profile" --switch-generation "$target"
if ! "$known/bin/switch-to-configuration" boot; then
  record notice "Failed to install generation $target for recovery from $generation. Check the boot menu."
  echo "<3>$(cat notice)"
  if [[ $(readlink -e "$profile") == "$known" ]]; then
    nix-env --profile "$profile" --switch-generation "$generation"
  fi
  exit 1
fi
[[ $(readlink -e "$profile") == "$known" ]] || exit 1
systemctl reboot
