# syntax=docker/dockerfile:1
FROM docker.io/library/golang:1.27-alpine AS go
WORKDIR /src
COPY go/go.mod go/go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY go/ ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/go-upload .

FROM docker.io/oven/bun:1.5.0-slim AS runner
RUN apt-get update -q \
 && apt-get install -yq --no-install-recommends python3 python3-venv ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY python/requirements.txt /test/python/requirements.txt
RUN python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir -r /test/python/requirements.txt
COPY python/upload.py /test/python/upload.py
WORKDIR /test/bun
COPY bun/package.json bun/bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile --production
COPY bun/upload.ts ./
COPY --from=go /out/go-upload /test/go-upload
WORKDIR /test
