FROM docker.io/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache sgdisk util-linux efibootmgr docker-cli nvme-cli curl ca-certificates zstd xz tar \
 && for tool in nvme blkdiscard wipefs sgdisk efibootmgr docker sha256sum timeout curl zstd xz tar gzip mount; do command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }; done \
 && tar --version | grep -q 'GNU tar'
