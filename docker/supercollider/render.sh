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
# kill only queues the signal, and a process already inside write() finishes that write, so the script
# waits until every other process has exited (a zombie holds no descriptors) before it goes on.
# Sets $alive to the processes other than this script that have not exited. Builtins only, so the check
# starts no process of its own. The state follows the last ") " of /proc/<pid>/stat: the name before it
# is the process's own and may hold anything.
others() {
  alive=
  for p in /proc/[0-9]*; do
    [ "${p#/proc/}" = "$$" ] && continue
    read -r stat 2>/dev/null < "$p/stat" || continue
    state=${stat##*") "}
    [ "${state%% *}" = Z ] || alive="$alive ${p#/proc/}"
  done
}
tries=0
while :; do
  kill -KILL -1 2>/dev/null || true
  others
  [ -z "$alive" ] && break
  tries=$((tries + 1))
  if [ "$tries" -ge 50 ]; then echo "VOID-EVENT|error|A process the code started did not stop, so the render was refused" >&2; exit 1; fi
  sleep 0.1
done
# A fresh random marker opens the audio stream: anything a process wrote to the pipe while the code ran
# (through /proc/1/fd/3) comes before it, and the server refuses the render.
marker=$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')
echo "VOID-EVENT|audio|$marker"
printf '%s' "$marker" >&3
budget
exec timeout -s KILL "$left" scsynth -i 0 -o "$3" -m 65536 -D 0 -R 0 -N "$work/score.osc" _ /dev/fd/3 "$2" raw float
