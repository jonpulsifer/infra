FROM quay.io/fedora/fedora:43@sha256:2599a9f8cf9ab948461c9606e1a2e630c159fddcfc8fba92dda6ad9ba1c47dd6
RUN useradd --system --uid 1900 --gid tss --home-dir /var/lib/keylime --shell /sbin/nologin keylime \
  && dnf -y install keylime-verifier keylime-registrar keylime-tenant tpm2-tools python3-psycopg2 \
  && dnf clean all \
  && rm -rf /var/cache/dnf /var/cache/libdnf5
USER keylime
WORKDIR /var/lib/keylime
