# syntax=docker/dockerfile:1
FROM golang:1.27-alpine AS builder

WORKDIR /app
COPY go.mod ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY main.go index.html ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -o netbench .

FROM alpine:latest
RUN apk add --no-cache iperf3
COPY --from=builder /app/netbench /usr/local/bin/netbench
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/netbench"]
