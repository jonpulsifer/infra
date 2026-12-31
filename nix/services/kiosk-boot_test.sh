#!/usr/bin/env bash
set -euo pipefail

sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
sed -e "s|/nix/var/nix/profiles/system|$sandbox/system|g" \
  -e "s|/run/booted-system|$sandbox/booted|g" -e "s|/run/current-system|$sandbox/current|g" \
  -e "s|/sys/|$sandbox/sys/|g" "$1" >"$sandbox/guard"
cd "$sandbox"
mkdir -p sys/class/net/wlan0 sys/class/input/input0 sys/bus/platform/drivers/vc4-drm/gpu
echo raspberrypi-ts >sys/class/input/input0/name
for gen in 72 73 74; do
  mkdir -p "$gen/bin"
  printf '#!%s\necho "activate %s" >> actions\ntest ! -e broken\n' "$BASH" "\$1" >"$gen/bin/switch-to-configuration"
  chmod +x "$gen/bin/switch-to-configuration"
  ln -s "$gen" "system-$gen-link"
done
boot() {
  ln -sfn "system-$1-link" system
  ln -sfn "$1" booted
  ln -sfn "$1" current
}
sleep() {
  if [[ -f switch ]]; then ln -sfn 74 current; fi
}
sync() { :; }
systemctl() {
  case $1 in
    reboot) echo reboot >>actions ;;
    show) if [[ -f crash ]]; then echo "$BASHPID"; else echo 42; fi ;;
  esac
}
nix-env() {
  echo "select $4" >>actions
  ln -sfn "system-$4-link" system
}
export -f sleep sync systemctl nix-env

boot 72
touch crash
if bash guard; then exit 1; fi
[[ ! -f healthy && ! -f actions ]]
rm crash
bash guard
grep -q '^72 ' healthy
[[ ! -e notice && ! -e pending ]]
boot 73
touch switch
bash guard
grep -q '^72 ' healthy
[[ ! -f actions ]]
rm switch
boot 73
rmdir sys/class/net/wlan0
bash guard
diff -u <(printf 'select 72\nactivate boot\nreboot\n') actions
grep -q '^73 72 wifi$' rollback
boot 73
if bash guard; then exit 1; fi
[[ $(wc -l <actions) == 3 ]]
boot 72
if bash guard; then exit 1; fi
[[ $(wc -l <actions) == 3 ]]
mkdir sys/class/net/wlan0
bash guard
grep -q 'Recovered on generation 72 after generation 73 failed (missing wifi)' notice
boot 74
touch broken
rmdir sys/class/net/wlan0
if bash guard; then exit 1; fi
[[ $(readlink system) == system-74-link ]]
grep -q 'Failed to install' notice
rm broken actions
mkdir sys/class/net/wlan0
rm system-72-link
rmdir sys/bus/platform/drivers/vc4-drm/gpu
if bash guard; then exit 1; fi
[[ ! -e actions ]]
mkdir sys/bus/platform/drivers/vc4-drm/gpu
bash guard
grep -q '^74 ' healthy
[[ ! -e notice && ! -e pending ]]
