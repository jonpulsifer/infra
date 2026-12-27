#!/bin/sh
while :; do
  for dir in /sys/class/net/*; do
    case "$(readlink -f "$dir/device" 2>/dev/null)" in
      */usb*)
        basename "$dir"; exit 0
        ;;
    esac
  done
  echo "sensor: waiting for a USB NIC on $(cat /proc/sys/kernel/hostname)" >&2
  sleep 15
done
