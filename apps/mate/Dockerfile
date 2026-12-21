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
RUN bun x "turbo@${TURBO_VERSION}" prune mate --docker

FROM base AS deps
WORKDIR /app
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/bun.lock ./bun.lock
RUN bun install --frozen-lockfile --production

FROM cgr.dev/chainguard/node:latest@sha256:cea8f53ea13b69521f845cf988e06b21c7b29ec7873e4d130706b6541c18b094 AS runner
ENV NODE_ENV=production \
  MATE_PORT=8080
WORKDIR /app
COPY --from=deps --chmod=755 /app ./
COPY --from=pruner --chmod=755 /app/out/full/apps/mate/src ./apps/mate/src
COPY --from=pruner --chmod=755 /app/out/full/packages/agent-blocks/src ./packages/agent-blocks/src
COPY --from=pruner --chmod=755 /app/out/full/packages/agent-sprites/src ./packages/agent-sprites/src
COPY --from=pruner --chmod=755 /app/out/full/packages/mate-hands/src ./packages/mate-hands/src
COPY --from=pruner --chmod=755 /app/out/full/packages/mate-voice-protocol/src ./packages/mate-voice-protocol/src
COPY --from=pruner --chmod=755 /app/out/full/packages/mate-voice-speech/src ./packages/mate-voice-speech/src
COPY --from=pruner --chmod=755 /app/out/full/packages/pi-store-postgres/src ./packages/pi-store-postgres/src
COPY --from=pruner --chmod=755 /app/out/full/packages/rex-client/src ./packages/rex-client/src
COPY --from=pruner --chmod=755 /app/apps/mate/profile/persona.md /app/apps/mate/profile/persona.md
COPY --from=pruner --chmod=755 /app/apps/mate/profile/repository-persona.md /app/apps/mate/profile/repository-persona.md
COPY --from=pruner --chmod=755 /app/apps/mate/profile/memory.md /app/apps/mate/profile/memory.md
COPY --from=pruner --chmod=755 /app/apps/mate/profile/skills /app/apps/mate/profile/skills
COPY --from=pruner --chmod=755 /app/AGENTS.md /app/AGENTS.md
COPY --from=pruner --chmod=755 /app/.agents/skills /app/.agents/skills
COPY --from=base /usr/local/bin/bun /usr/local/bin/bun
RUN test -f /app/apps/mate/src/main.ts \
  && test -d /app/apps/mate/node_modules/@discordjs/ws \
  && test -d /app/apps/mate/node_modules/@earendil-works/pi-durable \
  && test -f /app/apps/mate/node_modules/@repo/agent-blocks/src/index.ts \
  && test -f /app/apps/mate/node_modules/@repo/agent-sprites/src/recipe.ts \
  && test -f /app/apps/mate/node_modules/@repo/mate-hands/src/protocol.ts \
  && test -f /app/apps/mate/node_modules/@repo/mate-voice-protocol/src/index.ts \
  && test -f /app/apps/mate/node_modules/@repo/mate-voice-speech/src/index.ts \
  && test -f /app/apps/mate/node_modules/@repo/pi-store-postgres/src/index.ts \
  && test -f /app/AGENTS.md \
  && test -s /app/apps/mate/profile/persona.md \
  && test -s /app/apps/mate/profile/repository-persona.md \
  && test -s /app/apps/mate/profile/memory.md \
  && ls /app/apps/mate/profile/skills/*/SKILL.md >/dev/null \
  && ls /app/.agents/skills/*/SKILL.md >/dev/null
WORKDIR /app/apps/mate
USER 65532:65532
EXPOSE 8080
ENTRYPOINT []
CMD ["/usr/local/bin/bun", "run", "src/main.ts"]
