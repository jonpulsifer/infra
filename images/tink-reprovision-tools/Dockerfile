FROM docker.io/library/alpine:3.25.0@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc
RUN apk add --no-cache sgdisk util-linux efibootmgr docker-cli nvme-cli curl ca-certificates zstd xz tar \
 && for tool in nvme blkdiscard wipefs sgdisk efibootmgr docker sha256sum timeout curl zstd xz tar gzip mount; do command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }; done \
 && tar --version | grep -q 'GNU tar'
