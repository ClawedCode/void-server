# SuperCollider (GPL-3.0) for void-server's audio renderer: built on the owner's machine from
# Settings › AI › Software, never published or bundled with void-server. Each render runs one throwaway
# container with no network, a read-only root, no capabilities and capped memory, CPU and processes; see
# docs/SECURITY.md (SuperCollider renderer) and docs/MEDIA.md (SuperCollider).
# Build by hand: the server's buildArgs() in server/lib/audio-render/supercollider/docker.js (it adds the
# contract and version labels the server checks).
#
# The base image is pinned by digest (the multi-arch index of debian:trixie-slim) and the packages by
# version, so a rebuild gives the same programs. When Debian replaces a pinned package version the build
# fails at apt-get: update SUPERCOLLIDER_VERSION (and the digest) here. The server reads the version label
# from this ARG.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0

ARG SUPERCOLLIDER_VERSION=1:3.13.0+repack-3

# Headless: sclang links Qt, which needs a platform plugin even without a display
ENV QT_QPA_PLATFORM=offscreen \
    HOME=/tmp \
    LANG=C.UTF-8

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      "supercollider-language=${SUPERCOLLIDER_VERSION}" \
      "supercollider-server=${SUPERCOLLIDER_VERSION}" \
      "supercollider-common=${SUPERCOLLIDER_VERSION}" \
      "libscsynth1t64=${SUPERCOLLIDER_VERSION}" \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc /usr/share/man /usr/share/SuperCollider/HelpSource /usr/share/SuperCollider/examples

COPY build-score.scd render.sh /opt/void/

LABEL org.opencontainers.image.title="void-server SuperCollider renderer" \
      org.opencontainers.image.licenses="GPL-3.0-or-later"

USER 65534:65534
WORKDIR /tmp
ENTRYPOINT ["/opt/void/render.sh"]
