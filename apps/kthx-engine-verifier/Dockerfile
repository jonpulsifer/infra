# syntax=docker/dockerfile:1
FROM golang:1.27-alpine AS builder
WORKDIR /src
COPY go.mod ./
COPY . .
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -ldflags="-s -w" -o /spindrift-verifier .

FROM scratch
COPY --from=builder /spindrift-verifier /spindrift-verifier
ENTRYPOINT ["/spindrift-verifier"]
