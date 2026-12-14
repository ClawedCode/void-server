#!/bin/sh
# Renders /work/in/piece.scd inside the sandbox container (docs/SECURITY.md, SuperCollider renderer).
# render.sh <durationSec> <sampleRate> <channels> <seed> <timeLimitSec>
# stdout: the audio as raw 32-bit float samples, interleaved, little-endian. stderr: sclang's and scsynth's
# output, with build-score.scd's VOID-EVENT lines. Each step is killed after <timeLimitSec>, so a container
# stops on its own even when the server that started it is gone.
set -eu
exec 3>&1 1>&2
work=/tmp/void
mkdir -p "$work"
timeout -s KILL "$5" sclang /opt/void/build-score.scd /work/in/piece.scd "$work/score.osc" "$1" "$4" "$2" "$3"
test -s "$work/score.osc"
exec timeout -s KILL "$5" scsynth -i 0 -o "$3" -m 65536 -D 0 -R 0 -N "$work/score.osc" _ /dev/fd/3 "$2" raw float
