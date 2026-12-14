# syntax=docker/dockerfile:1
FROM cgr.dev/chainguard/node:latest-dev@sha256:97c3a3490ab34d57abaf363f0aaf493b32bab13e297fa8365832075a2e9402f6 AS base
# renovate: datasource=npm depName=bun
ARG BUN_VERSION=1.4.3
ENV BUN_INSTALL=/usr/local \
  TURBO_TELEMETRY_DISABLED=1
USER root
RUN apk add --no-cache bash curl unzip \
  && curl -fsSL https://bun.sh/install | bash -s -- "bun-v${BUN_VERSION}"

FROM base AS pruner
# renovate: datasource=npm depName=turbo
ARG TURBO_VERSION=2.11.13
WORKDIR /app
COPY . .
RUN bun x "turbo@${TURBO_VERSION}" prune kthx-engine --docker

FROM base AS builder
WORKDIR /app
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/bun.lock ./bun.lock
RUN bun install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
RUN bun run build --filter=kthx-engine

FROM base AS deps
WORKDIR /app
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/bun.lock ./bun.lock
RUN bun install --frozen-lockfile --production

FROM ghcr.io/jonpulsifer/kthx-engine-verifier:latest@sha256:92e9b26709baaefa2aa140f3e531bb655a5d27b6ea13f57e2857de236877ca70 AS supply-chain-tools

FROM cgr.dev/chainguard/node:latest@sha256:18a508808df9edb03fa8e0e44bfb3594114d3cef38843ca6763adc36572afd69 AS runner
ENV NODE_ENV=production \
  PORT=3000
WORKDIR /app
COPY --from=deps --chmod=755 /app ./
COPY --from=builder --chmod=755 /app/apps/kthx-engine/src ./apps/kthx-engine/src
COPY --from=builder --chmod=755 /app/apps/kthx-engine/dist ./apps/kthx-engine/dist
COPY --from=pruner --chmod=755 /app/out/full/packages/archive ./packages/archive
COPY --from=base /usr/local/bin/bun /usr/local/bin/bun
COPY --from=supply-chain-tools /spindrift-verifier /usr/local/bin/spindrift-verifier
RUN test -f /app/apps/kthx-engine/src/web/server.ts \
  && test -f /app/apps/kthx-engine/src/reconciler/main.ts \
  && test -f /app/apps/kthx-engine/src/db/migrate.ts \
  && test -f /app/apps/kthx-engine/src/db/wait-for-schema.ts \
  && test -f /app/apps/kthx-engine/src/db/migrations/meta/_journal.json \
  && test -f /app/apps/kthx-engine/node_modules/@repo/archive/archive-format.ts
WORKDIR /app/apps/kthx-engine
USER 65532:65532
EXPOSE 3000
ENTRYPOINT []
CMD ["/usr/local/bin/bun", "run", "src/web/server.ts"]
