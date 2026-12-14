#!/bin/sh
# Renders /work/in/piece.scd inside the sandbox container (docs/SECURITY.md, SuperCollider renderer).
# render.sh <durationSec> <sampleRate> <channels> <seed> <timeLimitSec>
# stdout: a 32-character marker, then the audio as raw 32-bit float samples, interleaved, little-endian.
# stderr: sclang's and scsynth's output, build-score.scd's VOID-EVENT lines and VOID-EVENT|audio|<marker>.
# Both steps share one time budget, so a container stops on its own even when its server is gone.
set -eu
deadline=$(( $(date +%s) + $5 ))
# Sets $left to the seconds left in the budget, or ends the render
budget() {
  left=$(( deadline - $(date +%s) ))
  if [ "$left" -le 0 ]; then echo "VOID-EVENT|error|The render ran out of time" >&2; exit 124; fi
}
# The audio pipe moves to descriptor 3; the code never gets it
exec 3>&1 1>&2
work=/tmp/void
mkdir -p "$work"
budget
timeout -s KILL "$left" sclang /opt/void/build-score.scd /work/in/piece.scd "$work/score.osc" "$1" "$4" "$2" "$3" 3>&-
test -s "$work/score.osc"

# Nothing the code started may outlive it: this script is PID 1, so kill -1 reaches every other process.
# Then a fresh random marker opens the audio stream: anything a process wrote to the pipe while the code ran
# (through /proc/1/fd/3) comes before it, and the server refuses the render.
for _ in 1 2 3 4 5; do kill -KILL -1 2>/dev/null || true; done
marker=$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')
echo "VOID-EVENT|audio|$marker"
printf '%s' "$marker" >&3
budget
exec timeout -s KILL "$left" scsynth -i 0 -o "$3" -m 65536 -D 0 -R 0 -N "$work/score.osc" _ /dev/fd/3 "$2" raw float
