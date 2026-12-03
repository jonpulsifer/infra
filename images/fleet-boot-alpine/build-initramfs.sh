#!/bin/sh

set -eu

if [ $# -ne 2 ]; then
  echo "usage: $0 <tree> <out dir>" >&2
  exit 64
fi
tree=$1 out=$2

kver=$(ls "$tree/lib/modules")
case "$kver" in
  '' | *' '*)
    echo "$tree/lib/modules must hold one kernel, holds: '$kver'" >&2
    exit 1
    ;;
esac

modules='e1000e igb igc r8169 tg3 r8152 ax88179_178a cdc_ether
  nvme ahci sd_mod usb_storage uas xhci_pci
  vfat nls_cp437 nls_iso8859_1 ext4
  tpm_tis tpm_crb efivarfs af_packet'

keep=$(mktemp)
depends=$(mktemp)
trap 'rm -f "$keep" "$depends"' EXIT
for m in $modules; do
  if ! modprobe -d "$tree" -S "$kver" --show-depends "$m" >"$depends" 2>&1; then
    echo "$m: $(cat "$depends")" >&2
    exit 1
  fi
  sed -n 's/^insmod \([^ ]*\).*$/\1/p' "$depends" >>"$keep"
done
sort -u "$keep" -o "$keep"
while read -r file; do
  [ -f "$file" ] || {
    echo "modprobe named $file, which the tree lacks" >&2
    exit 1
  }
done <"$keep"

for c in wipefs sgdisk blkid blkdiscard blockdev efibootmgr nvme xz zstd; do
  [ -n "$(find "$tree/bin" "$tree/sbin" "$tree/usr/bin" "$tree/usr/sbin" -maxdepth 1 -name "$c" -type f 2>/dev/null)" ] || {
    echo "the tree has no $c binary but busybox's, which fleet-boot cannot run" >&2
    exit 1
  }
done

find "$tree/lib/modules/$kver" -type f -name '*.ko*' | grep -vxF -f "$keep" | xargs -r rm -f
rm -f "$tree/lib/modules/$kver/vmlinuz"
depmod -b "$tree" "$kver"

mkdir -p "$out"
mv "$tree/boot/vmlinuz-lts" "$out/vmlinuz"
printf '%s\n' "$kver" >"$out/uname"
rm -rf "${tree:?}/boot" "$tree/var/cache/apk" "$tree/etc/apk/cache"
mkdir -p "$tree/proc" "$tree/sys" "$tree/dev" "$tree/run" "$tree/tmp"

(cd "$tree" && find . -print0 | cpio --null --quiet -o -H newc --reproducible | zstd -19 -T0 -q -o "$out/initramfs.zst")
echo "kernel $kver: $(stat -c %s "$out/vmlinuz") bytes; initramfs: $(stat -c %s "$out/initramfs.zst") bytes, $(wc -l <"$keep") modules"
