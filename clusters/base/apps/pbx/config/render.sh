#!/usr/bin/env bash
set -euo pipefail

vars=""
for name in $(compgen -e); do
  case "$name" in
    PBX_*) vars+=" \${$name}" ;;
  esac
done

shopt -s nullglob
for template in /templates/base/*.conf /templates/site/*.conf; do
  out="/etc/asterisk/$(basename "$template")"
  envsubst "$vars" <"$template" >"$out"
done

rendered=(/etc/asterisk/*)
echo "rendered: ${rendered[*]##*/}"
echo "substituted:$vars"
