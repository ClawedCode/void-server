#!/bin/bash
# Run E2E tests with server-side code coverage.
# Uses port 4450 and a throwaway data dir so the dev server and its data/ are never touched.
# Exits with the E2E suite's status; the coverage report is generated either way.

set -e

COVERAGE_PORT=4450
COVERAGE_DIR="coverage/v8"
HEALTH_TIMEOUT_SECONDS=60
DATA_DIR="$(mktemp -d "${TMPDIR:-/tmp}/void-coverage-XXXXXX")"
SERVER_PID=""

cleanup() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "[COVERAGE] Stopping server (PID: $SERVER_PID)..."
    # SIGINT lets c8 write its coverage data before exiting
    kill -INT "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  SERVER_PID=""
  rm -rf "$DATA_DIR"
}

trap cleanup EXIT

echo "[COVERAGE] Cleaning previous coverage data..."
rm -rf "$COVERAGE_DIR"
mkdir -p "$COVERAGE_DIR"

echo "[COVERAGE] Starting server with c8 on port $COVERAGE_PORT..."
PORT=$COVERAGE_PORT VOID_DATA_DIR="$DATA_DIR" npx c8 --temp-directory="$COVERAGE_DIR" --include="server/**" node server/index.js &
SERVER_PID=$!

echo "[COVERAGE] Waiting for server to start..."
for _ in $(seq 1 "$HEALTH_TIMEOUT_SECONDS"); do
  curl -sf "http://127.0.0.1:$COVERAGE_PORT/health" > /dev/null && break
  kill -0 "$SERVER_PID" 2>/dev/null || break
  sleep 1
done

if ! curl -sf "http://127.0.0.1:$COVERAGE_PORT/health" > /dev/null; then
  echo "[COVERAGE] ERROR: Server did not answer GET /health within ${HEALTH_TIMEOUT_SECONDS}s"
  exit 1
fi

echo "[COVERAGE] Server ready. Running tests..."
test_status=0
TEST_APP_URL="http://127.0.0.1:$COVERAGE_PORT" npm run test:e2e || test_status=$?

echo "[COVERAGE] Tests complete. Stopping server..."
cleanup

echo "[COVERAGE] Generating coverage report..."
npm run test:coverage:report

echo "[COVERAGE] Done! View HTML report at coverage/index.html"
if [ "$test_status" -ne 0 ]; then
  echo "[COVERAGE] E2E tests failed (exit $test_status)"
fi
exit "$test_status"
