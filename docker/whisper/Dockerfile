# whisper.cpp (MIT) for void-server's dictation: built on the owner's machine from Settings › AI › Software,
# never published or bundled with void-server. Each transcription runs one throwaway container with no
# network, a read-only root, no capabilities and capped memory, CPU and processes; the recording and the
# model file are its only (read-only) mounts. See docs/SECURITY.md (Dictation) and ADR 0027.
# Build by hand: the server's buildArgs() in server/lib/speech/docker.js (it adds the contract and version
# labels the server checks).
#
# The base image is pinned by digest (the multi-arch index of debian:trixie-slim) and the whisper.cpp
# source by release and SHA-256: the build fails if the archive is not exactly that one. The compiler comes
# from Debian. To move to a new release, change WHISPER_VERSION and WHISPER_SHA256 together; the server
# reads the version label from WHISPER_VERSION.
#
# Running: one transcription is capped at 1536 MB (the small model needs about 1 GB, base and tiny far less);
# the final image is whisper-cli on debian-slim, about 100 MB.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS build

ARG WHISPER_VERSION=1.9.6
ARG WHISPER_SHA256=7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445

RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential cmake curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /src
RUN curl -fsSL -o whisper.tar.gz "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v${WHISPER_VERSION}.tar.gz" \
 && echo "${WHISPER_SHA256}  whisper.tar.gz" | sha256sum -c - \
 && tar -xzf whisper.tar.gz --strip-components=1 \
 && rm whisper.tar.gz

# Static whisper and ggml libraries, no OpenMP (ggml's own threads), only the command-line program. Built for
# this machine's CPU, which is the one that runs it. Two compile jobs at most: the build then needs about
# 1.5 GB of memory in the Docker VM (and about 1 GB of disk for the build stage), and leaves the rest of
# Docker (Neo4j, IPFS) room to run.
RUN cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_OPENMP=OFF \
      -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DWHISPER_SDL2=OFF -DWHISPER_CURL=OFF \
 && cmake --build build --config Release -j 2 --target whisper-cli \
 && install -m 0755 build/bin/whisper-cli /usr/local/bin/whisper-cli

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0

COPY --from=build /usr/local/bin/whisper-cli /usr/local/bin/whisper-cli

LABEL org.opencontainers.image.title="void-server whisper.cpp dictation" \
      org.opencontainers.image.licenses="MIT"

USER 65534:65534
WORKDIR /tmp
ENTRYPOINT ["/usr/local/bin/whisper-cli"]
