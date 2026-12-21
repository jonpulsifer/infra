FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS build
# renovate: datasource=github-releases depName=jdx/mise
ARG MISE_VERSION=2026.12.7
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git nix-bin xz-utils unzip \
    && curl -fsSL "https://github.com/jdx/mise/releases/download/v${MISE_VERSION}/mise-v${MISE_VERSION}-linux-x64.tar.gz" -o /tmp/mise.tar.gz \
    && tar -xzf /tmp/mise.tar.gz -C /usr/local/bin --strip-components=2 mise/bin/mise
ENV NIX_CONFIG="experimental-features = nix-command flakes" \
    MISE_TRUSTED_CONFIG_PATHS=/repo/apps/pulsifer.ca
WORKDIR /repo
COPY flake.nix flake.lock ./
COPY apps/pulsifer.ca apps/pulsifer.ca
WORKDIR /repo/apps/pulsifer.ca
# The engine stages a source archive without Git history.
ENV HUGO_ENABLEGITINFO=false
RUN mise install && mise run build \
    && test -s public/index.html && test -s public/cv.pdf && rm -f public/CNAME

FROM scratch
COPY --from=build /repo/apps/pulsifer.ca/public /public
# The lift step calls docker create (not run), which requires a command.
CMD ["/bin/false"]
