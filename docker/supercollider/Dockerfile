# SuperCollider (GPL-3.0) for void-server's audio renderer: built on the owner's machine from
# Settings › AI › Software, never published or bundled with void-server. Each render runs one throwaway
# container with no network, a read-only root, no capabilities and capped memory, CPU and processes; see
# docs/SECURITY.md (SuperCollider renderer) and docs/MEDIA.md (SuperCollider).
# Build by hand: docker build --pull -t void-supercollider:local docker/supercollider
FROM debian:trixie-slim

# Headless: sclang links Qt, which needs a platform plugin even without a display
ENV QT_QPA_PLATFORM=offscreen \
    HOME=/tmp \
    LANG=C.UTF-8

RUN apt-get update \
 && apt-get install -y --no-install-recommends supercollider-language supercollider-server \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc /usr/share/man /usr/share/SuperCollider/HelpSource /usr/share/SuperCollider/examples

COPY build-score.scd render.sh /opt/void/

# The server adds an org.void-server.supercollider.contract label (a hash of this directory) when it builds
# the image, and asks for a rebuild once these files change. version: the series Debian trixie ships.
LABEL org.opencontainers.image.title="void-server SuperCollider renderer" \
      org.opencontainers.image.version="3.13" \
      org.opencontainers.image.licenses="GPL-3.0-or-later"

USER 65534:65534
WORKDIR /tmp
ENTRYPOINT ["/opt/void/render.sh"]
