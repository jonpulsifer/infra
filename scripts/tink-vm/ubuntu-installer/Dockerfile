FROM docker.io/library/alpine:3.25.0@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc
RUN apk add --no-cache qemu-img sgdisk dosfstools e2fsprogs e2fsprogs-extra efibootmgr util-linux blkid tar
ARG IMAGE_SHA256
COPY ubuntu-cloudimg.img /ubuntu-cloudimg.img
RUN echo "$IMAGE_SHA256  /ubuntu-cloudimg.img" | sha256sum -c -
COPY install-ubuntu /usr/local/bin/install-ubuntu
ENTRYPOINT ["/usr/local/bin/install-ubuntu"]
