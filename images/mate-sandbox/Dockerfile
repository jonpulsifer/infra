# syntax=docker/dockerfile:1
FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS base

FROM base AS toolset
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      unzip \
      xz-utils

# renovate: datasource=github-releases depName=jdx/mise
ARG MISE_VERSION=2026.12.20
# renovate: datasource=custom.cnpg-operator depName=cloudnative-pg/cloudnative-pg
ARG CNPG_VERSION=1.31.0
# renovate: datasource=github-releases depName=tronbyt/pixlet
ARG PIXLET_VERSION=0.56.0
ARG OP_VERSION=2.39.0
ARG REX_VERSION=1.0.1
ARG REX_COMMIT=fd6318a2a8b1aeb29f554dc25d55aaaa8febbdb0
ARG REX_SHA256=5edbd023e837b88cc376b547ac0c8408091930ba61cb941e5b429da1e22a19ac

RUN set -eux; \
    mkdir -p /out/bin /out/libexec; \
    cd "$(mktemp -d)"; \
    curl -fsSL --retry 3 --retry-all-errors -o mise.tar.gz \
      "https://github.com/jdx/mise/releases/download/v${MISE_VERSION}/mise-v${MISE_VERSION}-linux-x64.tar.gz"; \
    tar -xzf mise.tar.gz --no-same-owner -C /out/bin --strip-components=2 mise/bin/mise; \
    curl -fsSL --retry 3 --retry-all-errors -o cnpg.tar.gz \
      "https://github.com/cloudnative-pg/cloudnative-pg/releases/download/v${CNPG_VERSION}/kubectl-cnpg_${CNPG_VERSION}_linux_x86_64.tar.gz"; \
    tar -xzf cnpg.tar.gz --no-same-owner -C /out/bin kubectl-cnpg; \
    curl -fsSL --retry 3 --retry-all-errors -o pixlet.tar.gz \
      "https://github.com/tronbyt/pixlet/releases/download/v${PIXLET_VERSION}/pixlet_v${PIXLET_VERSION}_linux-amd64.tar.gz"; \
    tar -xzf pixlet.tar.gz --no-same-owner -C /out/bin pixlet; \
    curl -fsSL --retry 3 --retry-all-errors -o op.zip \
      "https://cache.agilebits.com/dist/1P/op2/pkg/v${OP_VERSION}/op_linux_amd64_v${OP_VERSION}.zip"; \
    unzip -q -j op.zip op -d /out/bin; \
    curl -fsSL --retry 3 --retry-all-errors -o rex.tar.gz \
      "https://blob.superlogical.com/download/rex/stable/${REX_COMMIT}/rex-linux-amd64.tar.gz"; \
    printf '%s  rex.tar.gz\n' "${REX_SHA256}" | sha256sum -c -; \
    tar -xzf rex.tar.gz --no-same-owner -C /out/bin rex; \
    chmod 0755 /out/bin/*

COPY images/mate-sandbox/tools.toml /tmp/tools/mise.toml
RUN --mount=type=cache,target=/opt/mise/downloads \
    set -eux; \
    export MISE_DATA_DIR=/opt/mise MISE_JOBS=8 MISE_YES=1 MISE_PARANOID=0; \
    /out/bin/mise -C /tmp/tools trust -y; \
    /out/bin/mise -C /tmp/tools install; \
    for dir in $(/out/bin/mise -C /tmp/tools bin-paths); do \
      for bin in "$dir"/*; do \
        [ -f "$bin" ] && [ -x "$bin" ] || continue; \
        cp -L "$bin" "/out/bin/$(basename "$bin")"; \
      done; \
    done; \
    mv /out/bin/gh /out/libexec/gh; \
    chmod 0755 /out/bin/* /out/libexec/*

ADD --checksum=sha256:d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2 \
    https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.xz /tmp/node.tar.xz
RUN tar -xJf /tmp/node.tar.xz --strip-components=2 -C /out/bin node-v22.24.0-linux-x64/bin/node

RUN --mount=type=bind,source=package.json,target=/tmp/package.json \
    set -eu; \
    version=$(/out/bin/jq -er '.packageManager | capture("^bun@(?<v>[0-9]+[.][0-9]+[.][0-9]+)$").v' /tmp/package.json); \
    curl -fsSL --retry 3 --retry-all-errors -o /tmp/bun.zip \
      "https://github.com/oven-sh/bun/releases/download/bun-v${version}/bun-linux-x64.zip"; \
    unzip -q -j /tmp/bun.zip bun-linux-x64/bun -d /out/bin; \
    chmod 0755 /out/bin/bun; \
    test "$(/out/bin/bun --version)" = "$version"

FROM toolset AS hands
COPY packages/mate-hands/src /src/mate-hands
RUN /out/bin/bun build --compile --minify \
      --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
      /src/mate-hands/main.ts --outfile /out/mate-hands

FROM base

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
      bind9-dnsutils \
      bsdextrautils \
      ca-certificates \
      chromium \
      curl \
      file \
      ffmpeg \
      fonts-liberation \
      git \
      gnupg \
      iproute2 \
      less \
      lsof \
      make \
      netcat-openbsd \
      openssh-client \
      patch \
      procps \
      psmisc \
      python3 \
      ripgrep \
      rsync \
      tini \
      tree \
      unzip \
      xxd \
      xz-utils \
      zip \
      zstd \
    && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
         | gpg --dearmor -o /usr/share/keyrings/postgresql.gpg \
    && echo "deb [signed-by=/usr/share/keyrings/postgresql.gpg] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
         > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-18

ENV PATH="/usr/lib/postgresql/18/bin:${PATH}"

COPY --from=toolset /out/bin/ /usr/local/bin/
COPY --from=toolset /out/libexec/ /usr/local/libexec/

COPY images/mate-sandbox/gh /usr/local/bin/gh

COPY --from=ghcr.io/jonpulsifer/kthx:latest@sha256:f29349d786ba218db4ab6c7669198301b63e9847d7eeb80cd01d4ea264ad9c6e /app/apps/kthx/dist/kthx.tgz /tmp/kthx.tgz
RUN set -eux; \
    mkdir -m 0755 -p /usr/local/lib/kthx; \
    tar -xzf /tmp/kthx.tgz --no-same-owner -C /usr/local/lib/kthx --strip-components=1 \
      package/kthx.js package/version.json; \
    chmod 0644 /usr/local/lib/kthx/kthx.js /usr/local/lib/kthx/version.json; \
    rm /tmp/kthx.tgz

COPY images/mate-sandbox/kthx /usr/local/bin/kthx
COPY --chmod=0644 images/mate-sandbox/git-http-mirror.ts /usr/local/lib/mate-git-http-mirror.ts

COPY images/mate-sandbox/mise.toml /etc/mise/config.toml

COPY --from=hands --chmod=0755 /out/mate-hands /usr/local/bin/mate-hands

RUN groupadd -g 1337 agent \
    && useradd -m -u 1337 -g agent -s /bin/bash agent

USER 1337:1337
WORKDIR /home/agent

ENV HOME=/home/agent \
    USER=agent \
    XDG_DATA_HOME=/home/agent/.local/share \
    XDG_CONFIG_HOME=/home/agent/.config \
    XDG_CACHE_HOME=/home/agent/.cache \
    XDG_STATE_HOME=/home/agent/.local/state \
    LANG=C.UTF-8 \
    TERM=dumb \
    NO_COLOR=1 \
    KTHX_NO_UPDATE_CHECK=1

RUN --mount=type=bind,source=package.json,target=/home/agent/package.json \
    --mount=type=bind,source=scripts,target=/home/agent/scripts \
    bash scripts/with-test-postgres_test.sh

RUN set -eux; \
    for tool in age age-keygen bat bun conftest d2 delta deno eza flux fzf gh hubble \
                jq kthx mate-hands mise node op promtool python3 shellcheck shfmt \
                sops terraform-docs tofu yq; do \
      "$tool" --version >/dev/null; \
    done; \
    cilium version --client >/dev/null; \
    helm version >/dev/null; \
    kubectl version --client >/dev/null; \
    kubectl cnpg version >/dev/null; \
    kustomize version >/dev/null; \
    pixlet version >/dev/null; \
    rex version >/dev/null; \
    ffmpeg -version >/dev/null; \
    ffprobe -version >/dev/null; \
    talosctl version --client >/dev/null; \
    ssh -V 2>/dev/null

RUN set -eux; \
    d="$(mktemp -d)"; \
    timeout 30s chromium --headless --no-sandbox --disable-dev-shm-usage \
      --user-data-dir="$d/profile" --screenshot="$d/preview.png" \
      'data:text/html,<h1>Preview</h1>'; \
    file -b "$d/preview.png" | grep -q '^PNG image data'; \
    rm -rf "$d"

RUN set -eux; \
    d="$(mktemp -d)"; \
    printf %s 'ghs-a-token' >"$d/token"; \
    token="$(GH_CONFIG_DIR="$d/gh" MATE_GITHUB_TOKEN_FILE="$d/token" \
             gh auth token)"; \
    test "$token" = 'ghs-a-token'; \
    : >"$d/token"; \
    ! GH_CONFIG_DIR="$d/gh" MATE_GITHUB_TOKEN_FILE="$d/token" \
      gh auth token >/dev/null 2>&1; \
    rm -rf "$d"

RUN set -eux; \
    d="$(mktemp -d)"; \
    printf '%s\n' '{"id":1,"method":"hello","params":{}}' \
      | mate-hands --epoch 1 --cwd "$d" --state-dir "$d/state" >"$d/out"; \
    grep -q '"protocol":2' "$d/out"; \
    bun build --no-bundle /usr/local/lib/mate-git-http-mirror.ts >/dev/null; \
    mate-hands --serve --port 19000 --health-port 18080 --cwd "$d" --state-dir "$d/serve-state" & \
    srv=$!; \
    trap 'kill "$srv" 2>/dev/null || true' EXIT; \
    for _ in $(seq 1 30); do \
      curl -sf http://127.0.0.1:18080/healthz >/dev/null && break; \
      sleep 0.1; \
    done; \
    curl -sf http://127.0.0.1:18080/healthz | grep -q '^ok$'; \
    bun -e 'const ws = new WebSocket("ws://127.0.0.1:19000/"); ws.binaryType = "arraybuffer"; const t = setTimeout(() => process.exit(1), 5000); ws.addEventListener("open", () => ws.send("{\"init\":true,\"epoch\":2}\n{\"id\":1,\"method\":\"hello\",\"params\":{}}\n")); ws.addEventListener("message", (e) => { const s = typeof e.data === "string" ? e.data : Buffer.from(e.data).toString("utf8"); if (s.includes("\"protocol\":2")) { clearTimeout(t); ws.close(); process.exit(0); } }); ws.addEventListener("error", () => process.exit(1));' >"$d/serve-out"; \
    kill "$srv"; wait "$srv" 2>/dev/null || true; \
    trap - EXIT; \
    rm -rf "$d"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sleep", "infinity"]
