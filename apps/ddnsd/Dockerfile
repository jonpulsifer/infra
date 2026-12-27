# syntax=docker/dockerfile:1
FROM golang:1.27-alpine AS builder

WORKDIR /app
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY *.go ./
RUN go vet ./... && go test ./...
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -o ddnsd .

FROM alpine:latest
COPY --from=builder /app/ddnsd /usr/local/bin/ddnsd
CMD ["/usr/local/bin/ddnsd"]
