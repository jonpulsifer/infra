FROM docker.io/library/golang:1.27-alpine AS build
WORKDIR /src/apps/fleetd
COPY packages/pkcs11signer/ /src/packages/pkcs11signer/
COPY apps/fleetd/go.mod apps/fleetd/go.sum ./
RUN go mod download
COPY apps/fleetd/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/fleet-boot ./cmd/fleet-boot

FROM docker.io/library/alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS initramfs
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
