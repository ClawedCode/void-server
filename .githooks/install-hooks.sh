#!/bin/bash
# Install git hooks for the void-server project

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

echo "Installing git hooks..."

# Check if we're in a git repo (linked worktrees share the main checkout's hooks)
if ! GIT_COMMON_DIR="$(git -C "$PROJECT_ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"; then
  echo -e "${RED}Error: Not a git repository${NC}"
  exit 1
fi
GIT_HOOKS_DIR="$GIT_COMMON_DIR/hooks"

# Create hooks directory if needed
mkdir -p "$GIT_HOOKS_DIR"

# Install hooks
for HOOK in pre-commit commit-msg pre-push; do
  HOOK_SOURCE="$SCRIPT_DIR/$HOOK"
  HOOK_TARGET="$GIT_HOOKS_DIR/$HOOK"

  if [[ -f "$HOOK_SOURCE" ]]; then
    cp "$HOOK_SOURCE" "$HOOK_TARGET"
    chmod +x "$HOOK_TARGET"
    echo -e "${GREEN}Installed: $HOOK${NC}"
  else
    echo -e "${YELLOW}Warning: $HOOK hook source not found${NC}"
  fi
done

# Create patterns file if missing
PATTERNS_FILE="$PROJECT_ROOT/scripts/lib/secret-patterns.txt"
if [[ ! -f "$PATTERNS_FILE" ]]; then
  mkdir -p "$(dirname "$PATTERNS_FILE")"
  cat > "$PATTERNS_FILE" << 'EOF'
# Secret detection patterns - see documentation
# Add patterns here, one per line (regex format)
EOF
  echo -e "${GREEN}Created: scripts/lib/secret-patterns.txt${NC}"
fi

# Create allowlist if missing
ALLOWLIST_FILE="$PROJECT_ROOT/config/secrets-allowlist.json"
if [[ ! -f "$ALLOWLIST_FILE" ]]; then
  mkdir -p "$(dirname "$ALLOWLIST_FILE")"
  cat > "$ALLOWLIST_FILE" << 'EOF'
{
  "description": "Allowlist for secret scanning false positives",
  "version": "1.0.0",
  "patterns": [],
  "files": [],
  "hashes": []
}
EOF
  echo -e "${GREEN}Created: config/secrets-allowlist.json${NC}"
fi

echo ""
echo -e "${GREEN}Git hooks installed successfully!${NC}"
echo ""
echo "The pre-commit hook will:"
echo "  1. Scan for secrets (API keys, passwords, private keys)"
echo "  2. Run the leak check on tracked files and check the git identity"
echo "  3. Run ESLint on staged client files"
echo "The commit-msg hook leak-checks the commit message."
echo "The pre-push hook leak-checks the pushed commits, identity and remote URL,"
echo "and runs e2e tests when pushing a version tag."
echo ""
echo "Configure secrets allowlist: config/secrets-allowlist.json"
echo "Configure private literals, identity and remote: .leakcheck.local (see .leakcheck.local.example)"
