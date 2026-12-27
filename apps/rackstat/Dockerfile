# syntax=docker/dockerfile:1
FROM golang:1.27-alpine AS builder

WORKDIR /app
COPY go.mod ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY *.go ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -o rackstat .

FROM scratch
COPY --from=builder /app/rackstat /rackstat
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/rackstat"]
