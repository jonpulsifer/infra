# syntax=docker/dockerfile:1
FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS base

FROM base AS postgres
RUN apt-get update && apt-get install -y --no-install-recommends \
      bison bzip2 flex gcc libc6-dev make perl
ADD --checksum=sha256:441dfae4280cae3e0425e5f876f80559fb0731c140f1aae22b3e5a54d0411bfd \
    https://ftp.postgresql.org/pub/source/v18.7/postgresql-18.7.tar.bz2 /tmp/postgres.tar.bz2
WORKDIR /src
RUN tar -xjf /tmp/postgres.tar.bz2 --strip-components=1 \
    && ./configure --prefix=/opt/postgres --without-icu --without-readline --without-zlib \
    && make -s -j4 && make -s install

FROM base AS toolset
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      unzip \
      xz-utils \
    && rm -rf /var/lib/apt/lists/*

# renovate: datasource=github-releases depName=FiloSottile/age
ARG AGE_VERSION=1.4.0
# renovate: datasource=github-releases depName=sharkdp/bat
ARG BAT_VERSION=0.27.0
# renovate: datasource=github-releases depName=cilium/cilium-cli
ARG CILIUM_CLI_VERSION=0.20.3
# renovate: datasource=custom.cnpg-operator depName=cloudnative-pg/cloudnative-pg
ARG CNPG_VERSION=1.30.2
# renovate: datasource=github-releases depName=open-policy-agent/conftest
ARG CONFTEST_VERSION=0.71.1
# renovate: datasource=github-releases depName=terrastruct/d2
ARG D2_VERSION=0.12.0
# renovate: datasource=github-releases depName=dandavison/delta
ARG DELTA_VERSION=0.25.0
# renovate: datasource=github-releases depName=eza-community/eza
ARG EZA_VERSION=0.23.5
# renovate: datasource=github-releases depName=fluxcd/flux2
ARG FLUX_VERSION=2.10.2
# renovate: datasource=github-releases depName=junegunn/fzf
ARG FZF_VERSION=0.76.0
# renovate: datasource=github-releases depName=cli/cli
ARG GH_VERSION=2.108.0
# renovate: datasource=github-releases depName=helm/helm
ARG HELM_VERSION=4.3.3
# renovate: datasource=github-releases depName=cilium/hubble
ARG HUBBLE_VERSION=1.20.6
# renovate: datasource=github-releases depName=jqlang/jq extractVersion=^jq-(?<version>.*)$
ARG JQ_VERSION=1.8.2
# renovate: datasource=github-releases depName=kubernetes/kubernetes
ARG KUBECTL_VERSION=1.38.0
# renovate: datasource=github-releases depName=kubernetes-sigs/kustomize extractVersion=^kustomize/v(?<version>.*)$
ARG KUSTOMIZE_VERSION=5.8.3
# renovate: datasource=github-releases depName=jdx/mise
ARG MISE_VERSION=2026.12.15
ARG OP_VERSION=2.39.0
# renovate: datasource=github-releases depName=tronbyt/pixlet
ARG PIXLET_VERSION=0.56.0
# renovate: datasource=github-releases depName=prometheus/prometheus
ARG PROMETHEUS_VERSION=3.17.0
ARG REX_VERSION=1.0.1
ARG REX_COMMIT=fd6318a2a8b1aeb29f554dc25d55aaaa8febbdb0
ARG REX_SHA256=5edbd023e837b88cc376b547ac0c8408091930ba61cb941e5b429da1e22a19ac
# renovate: datasource=github-releases depName=koalaman/shellcheck
ARG SHELLCHECK_VERSION=0.12.0
# renovate: datasource=github-releases depName=mvdan/sh
ARG SHFMT_VERSION=3.15.0
# renovate: datasource=github-releases depName=getsops/sops
ARG SOPS_VERSION=3.13.3
# renovate: datasource=github-releases depName=siderolabs/talos
ARG TALOSCTL_VERSION=1.14.9
# renovate: datasource=github-releases depName=terraform-docs/terraform-docs
ARG TERRAFORM_DOCS_VERSION=0.25.1
# renovate: datasource=github-releases depName=opentofu/opentofu
ARG TOFU_VERSION=1.13.11
# renovate: datasource=github-releases depName=mikefarah/yq
ARG YQ_VERSION=4.55.1

RUN set -eux; \
    mkdir -p /out/bin /out/libexec; \
    cd "$(mktemp -d)"; \
    raw() { curl -fsSL --retry 3 --retry-all-errors -o "/out/bin/$1" "$2"; }; \
    arc() { curl -fsSL --retry 3 --retry-all-errors -o archive "$1"; }; \
    raw jq      "https://github.com/jqlang/jq/releases/download/jq-${JQ_VERSION}/jq-linux-amd64"; \
    raw kubectl "https://dl.k8s.io/release/v${KUBECTL_VERSION}/bin/linux/amd64/kubectl"; \
    raw shfmt   "https://github.com/mvdan/sh/releases/download/v${SHFMT_VERSION}/shfmt_v${SHFMT_VERSION}_linux_amd64"; \
    raw sops    "https://github.com/getsops/sops/releases/download/v${SOPS_VERSION}/sops-v${SOPS_VERSION}.linux.amd64"; \
    raw talosctl "https://github.com/siderolabs/talos/releases/download/v${TALOSCTL_VERSION}/talosctl-linux-amd64"; \
    raw yq      "https://github.com/mikefarah/yq/releases/download/v${YQ_VERSION}/yq_linux_amd64"; \
    arc "https://github.com/FiloSottile/age/releases/download/v${AGE_VERSION}/age-v${AGE_VERSION}-linux-amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin --strip-components=1 age/age age/age-keygen; \
    arc "https://github.com/sharkdp/bat/releases/download/v${BAT_VERSION}/bat-v${BAT_VERSION}-x86_64-unknown-linux-musl.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin --strip-components=1 "bat-v${BAT_VERSION}-x86_64-unknown-linux-musl/bat"; \
    arc "https://github.com/cilium/cilium-cli/releases/download/v${CILIUM_CLI_VERSION}/cilium-linux-amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin cilium; \
    arc "https://github.com/open-policy-agent/conftest/releases/download/v${CONFTEST_VERSION}/conftest_${CONFTEST_VERSION}_Linux_x86_64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin conftest; \
    arc "https://github.com/terrastruct/d2/releases/download/v${D2_VERSION}/d2-v${D2_VERSION}-linux-amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin --strip-components=2 "d2-v${D2_VERSION}/bin/d2"; \
    arc "https://github.com/dandavison/delta/releases/download/${DELTA_VERSION}/delta-${DELTA_VERSION}-x86_64-unknown-linux-musl.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin --strip-components=1 "delta-${DELTA_VERSION}-x86_64-unknown-linux-musl/delta"; \
    arc "https://github.com/eza-community/eza/releases/download/v${EZA_VERSION}/eza_x86_64-unknown-linux-musl.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin ./eza; \
    arc "https://github.com/fluxcd/flux2/releases/download/v${FLUX_VERSION}/flux_${FLUX_VERSION}_linux_amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin flux; \
    arc "https://github.com/junegunn/fzf/releases/download/v${FZF_VERSION}/fzf-${FZF_VERSION}-linux_amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin fzf; \
    arc "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/libexec --strip-components=2 "gh_${GH_VERSION}_linux_amd64/bin/gh"; \
    arc "https://get.helm.sh/helm-v${HELM_VERSION}-linux-amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin --strip-components=1 linux-amd64/helm; \
    arc "https://github.com/cilium/hubble/releases/download/v${HUBBLE_VERSION}/hubble-linux-amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin hubble; \
    arc "https://github.com/cloudnative-pg/cloudnative-pg/releases/download/v${CNPG_VERSION}/kubectl-cnpg_${CNPG_VERSION}_linux_x86_64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin kubectl-cnpg; \
    arc "https://github.com/kubernetes-sigs/kustomize/releases/download/kustomize%2Fv${KUSTOMIZE_VERSION}/kustomize_v${KUSTOMIZE_VERSION}_linux_amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin kustomize; \
    arc "https://github.com/jdx/mise/releases/download/v${MISE_VERSION}/mise-v${MISE_VERSION}-linux-x64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin --strip-components=2 mise/bin/mise; \
    arc "https://cache.agilebits.com/dist/1P/op2/pkg/v${OP_VERSION}/op_linux_amd64_v${OP_VERSION}.zip"; \
    unzip -q -j archive op -d /out/bin; \
    arc "https://github.com/tronbyt/pixlet/releases/download/v${PIXLET_VERSION}/pixlet_v${PIXLET_VERSION}_linux-amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin pixlet; \
    arc "https://github.com/prometheus/prometheus/releases/download/v${PROMETHEUS_VERSION}/prometheus-${PROMETHEUS_VERSION}.linux-amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin --strip-components=1 "prometheus-${PROMETHEUS_VERSION}.linux-amd64/promtool"; \
    arc "https://blob.superlogical.com/download/rex/stable/${REX_COMMIT}/rex-linux-amd64.tar.gz"; \
    printf '%s  archive\n' "${REX_SHA256}" | sha256sum -c -; \
    tar -xzf archive --no-same-owner -C /out/bin rex; \
    arc "https://github.com/koalaman/shellcheck/releases/download/v${SHELLCHECK_VERSION}/shellcheck-v${SHELLCHECK_VERSION}.linux.x86_64.tar.xz"; \
    tar -xJf archive --no-same-owner -C /out/bin --strip-components=1 "shellcheck-v${SHELLCHECK_VERSION}/shellcheck"; \
    arc "https://github.com/terraform-docs/terraform-docs/releases/download/v${TERRAFORM_DOCS_VERSION}/terraform-docs-v${TERRAFORM_DOCS_VERSION}-linux-amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin terraform-docs; \
    arc "https://github.com/opentofu/opentofu/releases/download/v${TOFU_VERSION}/tofu_${TOFU_VERSION}_linux_amd64.tar.gz"; \
    tar -xzf archive --no-same-owner -C /out/bin tofu; \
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

RUN apt-get update && apt-get install -y --no-install-recommends \
      bind9-dnsutils \
      bsdextrautils \
      ca-certificates \
      chromium \
      curl \
      file \
      ffmpeg \
      fonts-liberation \
      git \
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
    && rm -rf /var/lib/apt/lists/*

COPY --from=postgres /opt/postgres /opt/postgres
ENV PATH="/opt/postgres/bin:${PATH}"

COPY --from=toolset /out/bin/ /usr/local/bin/
COPY --from=toolset /out/libexec/ /usr/local/libexec/

COPY images/mate-sandbox/gh /usr/local/bin/gh

COPY --from=ghcr.io/jonpulsifer/kthx:latest@sha256:585a67cb7feca1927df9c86b1badd8e9dd7a88665378c7605cceacc44ad48ea7 /app/apps/kthx/dist/kthx.tgz /tmp/kthx.tgz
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
    for tool in age age-keygen bat bun conftest d2 delta eza flux fzf gh hubble \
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
