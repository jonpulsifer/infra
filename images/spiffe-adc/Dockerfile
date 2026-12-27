# syntax=docker/dockerfile:1
FROM docker.io/library/golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY . ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/spiffe-adc .

FROM scratch
COPY --from=build /out/spiffe-adc /spiffe-adc
ENTRYPOINT ["/spiffe-adc"]
