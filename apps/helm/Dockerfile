# syntax=docker/dockerfile:1
FROM cgr.dev/chainguard/node:latest-dev@sha256:0bd913931dd2766fd3768a85fb8dfb1d315fe660789c522a229e5415abaa6c36 AS base
# renovate: datasource=npm depName=bun
ARG BUN_VERSION=1.4.5
ENV BUN_INSTALL=/usr/local
USER root
RUN apk add --no-cache bash curl unzip \
  && curl -fsSL https://bun.sh/install | bash -s -- "bun-v${BUN_VERSION}"
WORKDIR /app
COPY src ./src
RUN bun build src/client.ts --target browser --minify --outdir dist
RUN bun src/build-profile.ts

FROM mcr.microsoft.com/dotnet/sdk:10.0@sha256:1c547a334138af68cb39bc40ac7cb312d805818994691ac7bd4548340947a0fa AS tray
WORKDIR /tray
COPY windows ./
COPY --from=base /app/dist/default.json /app/dist/expected.txt ./
RUN dotnet run -c Release --project checks/Checks.csproj \
  && dotnet publish Deckhand.csproj -c Release -r win-x64 --self-contained true -o /out \
  && cd /out && sha256sum Deckhand.exe > Deckhand.exe.sha256

FROM cgr.dev/chainguard/node:latest@sha256:a456d3b6566fab350837b6ea487a00261b297da744ea96ccd73ab8d7e0b98ff5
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
