# syntax=docker/dockerfile:1
FROM cgr.dev/chainguard/node:latest-dev@sha256:77947233a13e6f52c146ffb1d37fe02823def061ad83eb4ec9131d64e70775a3 AS base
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

FROM cgr.dev/chainguard/node:latest@sha256:cea8f53ea13b69521f845cf988e06b21c7b29ec7873e4d130706b6541c18b094 AS runner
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
