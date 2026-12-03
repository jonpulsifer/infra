# syntax=docker/dockerfile:1
#
# mate-voice: the bridge that holds mate's Discord voice connection. One Bun
# process running its source as committed, with no build step. The smoke run
# in the runner proves the DAVE and Opus pieces load where they will run.
FROM cgr.dev/chainguard/node:latest-dev@sha256:35a6eb96f6e34b540d0313255868648910d96a94486841744d01b4397dd92f86 AS base
# renovate: datasource=npm depName=bun
ARG BUN_VERSION=1.4.3
ENV BUN_INSTALL=/usr/local \
  TURBO_TELEMETRY_DISABLED=1
USER root
RUN apk add --no-cache bash curl unzip \
  && curl -fsSL https://bun.sh/install | bash -s -- "bun-v${BUN_VERSION}"

FROM base AS pruner
# renovate: datasource=npm depName=turbo
ARG TURBO_VERSION=2.11.9
WORKDIR /app
COPY . .
RUN bun x "turbo@${TURBO_VERSION}" prune mate-voice --docker

FROM base AS deps
WORKDIR /app
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/bun.lock ./bun.lock
RUN bun install --frozen-lockfile --production

FROM cgr.dev/chainguard/node:latest@sha256:d33f3c8d96a230358551e4fe707ea41aad4869cee6d139315e888daa455cda05 AS runner
ENV NODE_ENV=production \
  MATE_VOICE_PORT=8080
WORKDIR /app
COPY --from=deps --chmod=755 /app ./
COPY --from=pruner --chmod=755 /app/out/full/apps/mate-voice/src ./apps/mate-voice/src
# `deps` has only the workspace manifests and symlinks, so each package's
# source comes from `pruner`.
COPY --from=pruner --chmod=755 /app/out/full/packages/mate-voice-protocol/src ./packages/mate-voice-protocol/src
COPY --from=pruner --chmod=755 /app/out/full/packages/mate-voice-speech/src ./packages/mate-voice-speech/src
COPY --from=base /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app/apps/mate-voice
# The davey binary is native and opusscript is WASM: both must load in this
# image, on this Bun, or the bridge joins a channel it can neither hear nor
# speak in.
RUN test -f src/main.ts \
  && test -d node_modules/@discordjs/voice \
  && test -d node_modules/@snazzah/davey \
  && test -f node_modules/@repo/mate-voice-protocol/src/index.ts \
  && test -f node_modules/@repo/mate-voice-speech/src/index.ts \
  && /usr/local/bin/bun run src/smoke.ts
USER 65532:65532
EXPOSE 8080
ENTRYPOINT []
CMD ["/usr/local/bin/bun", "run", "src/main.ts"]
