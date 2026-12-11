#!/bin/bash
# Void Server - Update Script
#
# A thin wrapper around the safe updater (scripts/update.js), which the in-app Update button uses too.
#   Git checkout: preflight (clean tree, branch, remote, no major or breaking release), fast-forward
#   only, install when package files changed, migrations, client build, PM2 restart, health check.
#   Local changes are never stashed: the update refuses a dirty working tree.
#   Release archive (no .git): downloads the latest release, runs the same version checks on it,
#   copies it over (keeping data/ and .env), then runs the install/migrate/build/restart/health steps.
# Docker containers are no longer taken down: they are only updated (docker compose up -d) when
# docker-compose.yml changed, and the output says so.
#
# Options are passed to scripts/update.js; run ./update.sh --help to list them.
# Exit codes: 0 updated or up to date, 1 failed, 2 bad arguments, 3 refused (nothing changed).

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

REPO_URL="https://github.com/ClawedCode/void-server"

print_header() {
  echo ""
  echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
  echo -e "${BLUE}  $1${NC}"
  echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
  echo ""
}

print_step() {
  echo -e "${GREEN}▶${NC} $1"
}

print_success() {
  echo -e "${GREEN}✔${NC} $1"
}

print_warning() {
  echo -e "${YELLOW}⚠${NC} $1"
}

print_error() {
  echo -e "${RED}✖${NC} $1"
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if ! command -v node >/dev/null 2>&1; then
  print_error "Node.js is required (https://nodejs.org/)"
  exit 1
fi

report() {
  local code=$1
  case $code in
    0) print_header "Update Complete" ;;
    3) print_warning "Update refused; nothing was changed. See the message above." ;;
    2) ;;
    *) print_error "Update failed. See the message above and data/update/update.log." ;;
  esac
  exit "$code"
}

print_header "Void Server Update"

if [ -d ".git" ]; then
  set +e
  node scripts/update.js "$@"
  report $?
fi

# Release archive install (no .git): fetch the latest release, check it, copy it in.
print_step "Detected archive installation (no .git directory)"
print_step "Looking up the latest release..."

LATEST_TAG=$(curl -fsSL "https://api.github.com/repos/ClawedCode/void-server/releases/latest" | grep '"tag_name"' | sed -E 's/.*"([^"]+)".*/\1/')
if [ -z "$LATEST_TAG" ]; then
  print_error "Could not fetch the latest release version"
  exit 1
fi
print_success "Latest version: $LATEST_TAG"

TEMP_DIR=$(mktemp -d)
trap 'rm -rf "$TEMP_DIR"' EXIT
ZIP_URL="${REPO_URL}/archive/refs/tags/${LATEST_TAG}.zip"

print_step "Downloading ${ZIP_URL}..."
curl -fL -o "${TEMP_DIR}/release.zip" "$ZIP_URL"
unzip -q "${TEMP_DIR}/release.zip" -d "${TEMP_DIR}"

EXTRACTED_DIR=$(find "${TEMP_DIR}" -maxdepth 1 -type d -name "void-server-*" | head -1)
if [ -z "$EXTRACTED_DIR" ]; then
  print_error "Could not find the extracted release directory"
  exit 1
fi

# Same version checks as a git update: majors and breaking releases need a manual update.
set +e
node scripts/update.js --check-archive "$EXTRACTED_DIR"
CHECK=$?
set -e
if [ "$CHECK" -ne 0 ]; then
  report "$CHECK"
fi

FROM_VERSION=$(node -p "require('./package.json').version")
COMPOSE_FLAG=""
if ! cmp -s docker-compose.yml "${EXTRACTED_DIR}/docker-compose.yml"; then
  COMPOSE_FLAG="--compose-changed"
fi

print_step "Copying the release over this install (data/ and .env are kept)..."
rsync -a --exclude='data' --exclude='.env' "${EXTRACTED_DIR}/" ./
print_success "Files updated to $LATEST_TAG"

set +e
node scripts/update.js --from-archive --from-version "$FROM_VERSION" $COMPOSE_FLAG "$@"
report $?
