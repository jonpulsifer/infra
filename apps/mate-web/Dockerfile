# syntax=docker/dockerfile:1
#
# mate-web: the household's browser app for mate, a static bundle that nginx
# serves on 8080. The context is the repo root, because turbo prune reads the
# root lockfile. The Ingress sends /api to mate and /talk to mate-voice.
FROM cgr.dev/chainguard/node:latest-dev@sha256:c29ceec5977bc1a11e164ce1799c7295d77055591b136c77ae22eacb840d8825 AS bun
# renovate: datasource=npm depName=bun
ARG BUN_VERSION=1.4.3
ENV BUN_INSTALL=/usr/local \
  TURBO_TELEMETRY_DISABLED=1
USER root
RUN apk add --no-cache bash curl unzip \
  && curl -fsSL https://bun.sh/install | bash -s -- "bun-v${BUN_VERSION}"

FROM bun AS pruner
# renovate: datasource=npm depName=turbo
ARG TURBO_VERSION=2.11.9
WORKDIR /app
COPY . .
RUN bun x "turbo@${TURBO_VERSION}" prune mate-web --docker

FROM bun AS builder
WORKDIR /app
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/bun.lock ./bun.lock
RUN bun install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
RUN bun run --cwd apps/mate-web build \
  && test -f apps/mate-web/dist/index.html \
  && ls apps/mate-web/dist/assets | grep -q '^capture-worklet-'

FROM nginxinc/nginx-unprivileged:1.31.7-alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e AS runner
COPY --chmod=644 apps/mate-web/nginx.conf /etc/nginx/nginx.conf
COPY --from=builder --chmod=755 /app/apps/mate-web/dist /usr/share/nginx/html
RUN nginx -t
USER 101:101
EXPOSE 8080
