# syntax=docker/dockerfile:1
FROM cgr.dev/chainguard/node:latest-dev@sha256:dac7583fb16c685e4ab38946fcf69efbc9f0ff1042c69a661f319a0a502fa631 AS base
# renovate: datasource=npm depName=bun
ARG BUN_VERSION=1.4.3
ENV BUN_INSTALL=/usr/local
USER root
RUN apk add --no-cache bash curl unzip \
  && curl -fsSL https://bun.sh/install | bash -s -- "bun-v${BUN_VERSION}"
WORKDIR /app
COPY src ./src
RUN bun build src/client.ts --target browser --minify --outdir dist
RUN bun src/build-profile.ts

FROM mcr.microsoft.com/dotnet/sdk:10.0@sha256:5545bf4f5f5188257bfb050ddc66001bb2307f92d198d637108ffd9e397ec644 AS tray
WORKDIR /tray
COPY windows ./
COPY --from=base /app/dist/default.json /app/dist/expected.txt ./
RUN dotnet run -c Release --project checks/Checks.csproj \
  && dotnet publish Deckhand.csproj -c Release -r win-x64 --self-contained true -o /out \
  && cd /out && sha256sum Deckhand.exe > Deckhand.exe.sha256

FROM cgr.dev/chainguard/node:latest@sha256:002595199e4edacc1e5d4a8d5cdd926308e54194714b2675bd5ca542de6441fe
WORKDIR /app
ENV PORT=8080
COPY --from=base /usr/local/bin/bun /usr/local/bin/bun
COPY --from=base /app/dist ./dist
COPY --from=tray /out/Deckhand.exe /out/Deckhand.exe.sha256 ./dist/
COPY src/server.ts ./src/server.ts
COPY public ./public
COPY keybow ./keybow
USER 65532:65532
EXPOSE 8080
ENTRYPOINT []
CMD ["/usr/local/bin/bun", "run", "src/server.ts"]
