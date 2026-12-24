# syntax=docker/dockerfile:1
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

# renovate: datasource=github-releases depName=GoogleCloudPlatform/gcsfuse
ARG GCSFUSE_VERSION=4.1.1
ARG GCSFUSE_SHA256=4dc25fd58edff702b528fd549e5871f396a50e98e4cca195ab8deaf744ce6bd7

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl fuse3 \
    && curl -fsSLo /tmp/gcsfuse.deb "https://github.com/GoogleCloudPlatform/gcsfuse/releases/download/v${GCSFUSE_VERSION}/gcsfuse_${GCSFUSE_VERSION}_amd64.deb" \
    && echo "${GCSFUSE_SHA256}  /tmp/gcsfuse.deb" | sha256sum -c - \
    && apt-get install -y --no-install-recommends /tmp/gcsfuse.deb \
    && rm -rf /tmp/gcsfuse.deb /var/lib/apt/lists/* \
    && gcsfuse --version

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
