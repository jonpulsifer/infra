# syntax=docker/dockerfile:1
FROM cgr.dev/chainguard/node:latest-dev@sha256:0bd913931dd2766fd3768a85fb8dfb1d315fe660789c522a229e5415abaa6c36 AS base
# renovate: datasource=npm depName=bun
ARG BUN_VERSION=1.4.5
ENV BUN_INSTALL=/usr/local \
  TURBO_TELEMETRY_DISABLED=1
USER root
RUN apk add --no-cache bash curl unzip \
  && curl -fsSL https://bun.sh/install | bash -s -- "bun-v${BUN_VERSION}"

FROM base AS pruner
# renovate: datasource=npm depName=turbo
ARG TURBO_VERSION=2.11.14
WORKDIR /app
COPY . .
RUN bun x "turbo@${TURBO_VERSION}" prune kthx --docker

FROM base AS deps
WORKDIR /app
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/bun.lock ./bun.lock
RUN bun install --frozen-lockfile --production

FROM deps AS cli
WORKDIR /app
COPY --from=pruner /app/out/full/apps/kthx ./apps/kthx
COPY --from=pruner /app/out/full/packages/kthx ./packages/kthx
COPY --from=pruner /app/out/full/packages/archive ./packages/archive
RUN cd /app/apps/kthx && bun run pack

FROM cgr.dev/chainguard/node:latest@sha256:a456d3b6566fab350837b6ea487a00261b297da744ea96ccd73ab8d7e0b98ff5 AS runner
ENV NODE_ENV=production \
  PORT=8080
WORKDIR /app
COPY --from=deps --chmod=755 /app ./
COPY --from=pruner --chmod=755 /app/out/full/apps/kthx/server ./apps/kthx/server
COPY --from=pruner --chmod=755 /app/out/full/apps/kthx/cli ./apps/kthx/cli
COPY --from=pruner --chmod=755 /app/out/full/apps/kthx/scripts ./apps/kthx/scripts
COPY --from=pruner --chmod=755 /app/out/full/packages/archive ./packages/archive
COPY --from=pruner --chmod=755 /app/out/full/packages/kthx ./packages/kthx
COPY --from=cli --chmod=755 /app/apps/kthx/dist/kthx.tgz ./apps/kthx/dist/kthx.tgz
COPY --from=cli --chmod=755 /app/apps/kthx/dist/version.json ./apps/kthx/dist/version.json
COPY --from=base /usr/local/bin/bun /usr/local/bin/bun
RUN test -f /app/apps/kthx/server/index.ts \
  && test -f /app/apps/kthx/server/migrations/0001_sites_and_releases.sql \
  && test -f /app/apps/kthx/node_modules/@repo/kthx/landing.html \
  && test -f /app/apps/kthx/node_modules/@repo/kthx/og.png \
  && test -f /app/apps/kthx/node_modules/@repo/kthx/skill.md \
  && test -f /app/apps/kthx/node_modules/@repo/archive/archive-format.ts \
  && test -s /app/apps/kthx/dist/kthx.tgz \
  && test -s /app/apps/kthx/dist/version.json
WORKDIR /app/apps/kthx
USER 65532:65532
EXPOSE 8080
ENTRYPOINT []
CMD ["/usr/local/bin/bun", "run", "server/index.ts"]
