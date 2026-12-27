# syntax=docker/dockerfile:1
FROM docker.io/library/golang:1.27-alpine AS build
WORKDIR /src/apps/fleetd
COPY packages/pkcs11signer/ /src/packages/pkcs11signer/
COPY apps/fleetd/go.mod apps/fleetd/go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY apps/fleetd/ ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/fleet-boot ./cmd/fleet-boot

FROM docker.io/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS initramfs
RUN apk add --no-cache kmod cpio zstd
RUN apk add --no-cache --no-scripts --initdb --root /initramfs \
      --keys-dir /etc/apk/keys --repositories-file /etc/apk/repositories \
      busybox musl kmod xz zstd ca-certificates-bundle \
      wipefs blkid sgdisk util-linux-misc efibootmgr nvme-cli \
      linux-lts linux-firmware-rtl_nic linux-firmware-tigon \
 && chroot /initramfs /bin/busybox --install -s
COPY --from=build /out/fleet-boot /initramfs/usr/local/bin/fleet-boot
COPY images/fleet-boot-alpine/init /initramfs/init
COPY images/fleet-boot-alpine/build-initramfs.sh /usr/local/bin/build-initramfs
RUN build-initramfs /initramfs /out

FROM scratch
COPY --from=initramfs /out/ /boot/
