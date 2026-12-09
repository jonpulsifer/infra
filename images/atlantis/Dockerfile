FROM ghcr.io/runatlantis/atlantis:v0.50.0@sha256:83570c831dd301871704b02375a20914a2d14cdb3192ea66170877e4aad05832
USER root

# renovate: datasource=github-releases depName=opentofu/opentofu
ARG OPENTOFU_VERSION=1.13.11
RUN apk add --no-cache unzip \
    && curl -fsSL "https://github.com/opentofu/opentofu/releases/download/v${OPENTOFU_VERSION}/tofu_${OPENTOFU_VERSION}_linux_amd64.zip" -o /tmp/tofu.zip \
    && unzip -o /tmp/tofu.zip -d /usr/local/bin/ \
    && rm /tmp/tofu.zip \
    && chmod +x /usr/local/bin/tofu \
    && tofu --version \
    && apk del unzip

RUN echo https://downloads.1password.com/linux/alpinelinux/stable/ >> /etc/apk/repositories && \
    wget https://downloads.1password.com/linux/keys/alpinelinux/support@1password.com-61ddfc31.rsa.pub -P /etc/apk/keys && \
    apk add --no-cache 1password-cli && \
    op --version

USER 100:1000
