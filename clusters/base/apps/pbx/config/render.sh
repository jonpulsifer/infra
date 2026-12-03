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
  envsubst "$vars" <"$template" >"/etc/asterisk/$(basename "$template")"
done

echo "rendered: $(ls /etc/asterisk | tr '\n' ' ')"
echo "substituted:$vars"
