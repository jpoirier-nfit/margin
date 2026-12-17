#!/usr/bin/env bash
# After an edit to a frontend file, typecheck and show the errors to Claude.
set -uo pipefail
file="$(jq -r '.tool_input.file_path // empty')"
case "$file" in *.ts|*.tsx) ;; *) exit 0 ;; esac
cd "$CLAUDE_PROJECT_DIR" || exit 0
if ! out="$(npx tsc --noEmit 2>&1)"; then
  printf 'typecheck failed after editing %s:\n%s\n' "$file" "$(printf '%s' "$out" | head -20)" >&2
  exit 2
fi
