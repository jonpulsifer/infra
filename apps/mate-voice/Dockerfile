# syntax=docker/dockerfile:1
FROM cgr.dev/chainguard/node:latest-dev@sha256:dac7583fb16c685e4ab38946fcf69efbc9f0ff1042c69a661f319a0a502fa631 AS base
# renovate: datasource=npm depName=bun
ARG BUN_VERSION=1.4.3
ENV BUN_INSTALL=/usr/local \
  TURBO_TELEMETRY_DISABLED=1
USER root
RUN apk add --no-cache bash curl unzip \
  && curl -fsSL https://bun.sh/install | bash -s -- "bun-v${BUN_VERSION}"

FROM base AS pruner
# renovate: datasource=npm depName=turbo
ARG TURBO_VERSION=2.11.17
WORKDIR /app
COPY . .
RUN bun x "turbo@${TURBO_VERSION}" prune mate-voice --docker

FROM base AS deps
WORKDIR /app
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/bun.lock ./bun.lock
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile --production

FROM cgr.dev/chainguard/node:latest@sha256:002595199e4edacc1e5d4a8d5cdd926308e54194714b2675bd5ca542de6441fe AS runner
ENV NODE_ENV=production \
  MATE_VOICE_PORT=8080
WORKDIR /app
COPY --from=deps --chmod=755 /app ./
COPY --from=pruner --chmod=755 /app/out/full/apps/mate-voice/src ./apps/mate-voice/src
COPY --from=pruner --chmod=755 /app/out/full/packages/mate-voice-protocol/src ./packages/mate-voice-protocol/src
COPY --from=pruner --chmod=755 /app/out/full/packages/mate-voice-speech/src ./packages/mate-voice-speech/src
COPY --from=base /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app/apps/mate-voice
RUN test -f src/main.ts \
  && test -d node_modules/@discordjs/voice \
  && test -d node_modules/@evan/opus \
  && test -d node_modules/@snazzah/davey \
  && test -f node_modules/@repo/mate-voice-protocol/src/index.ts \
  && test -f node_modules/@repo/mate-voice-speech/src/index.ts \
  && /usr/local/bin/bun run src/smoke.ts
USER 65532:65532
EXPOSE 8080
ENTRYPOINT []
CMD ["/usr/local/bin/bun", "run", "src/main.ts"]
