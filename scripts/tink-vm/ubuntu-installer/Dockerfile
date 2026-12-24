FROM docker.io/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache qemu-img sgdisk dosfstools e2fsprogs e2fsprogs-extra efibootmgr util-linux blkid tar
ARG IMAGE_SHA256
COPY ubuntu-cloudimg.img /ubuntu-cloudimg.img
RUN echo "$IMAGE_SHA256  /ubuntu-cloudimg.img" | sha256sum -c -
COPY install-ubuntu /usr/local/bin/install-ubuntu
ENTRYPOINT ["/usr/local/bin/install-ubuntu"]
