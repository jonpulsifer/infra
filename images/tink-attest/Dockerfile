FROM docker.io/library/golang:1.27-alpine AS build
WORKDIR /src/apps/fleetd
COPY packages/pkcs11signer/ /src/packages/pkcs11signer/
COPY apps/fleetd/go.mod apps/fleetd/go.sum ./
RUN go mod download
COPY apps/fleetd/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/tink-attest ./cmd/tink-attest

FROM docker.io/library/alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
RUN apk add --no-cache tpm2-tools tpm2-tss-tcti-device
COPY --from=build /out/tink-attest /usr/local/bin/tink-attest
CMD ["/usr/local/bin/tink-attest"]
