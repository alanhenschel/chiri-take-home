#!/usr/bin/env bash
# Copy the raw Claude Code session files (main + subagent transcripts) for this
# project into ai-sessions/, masking OpenRouter keys and, optionally, extra
# literal strings such as personal email addresses. Masking is the ONLY change
# applied to the files. Fails if anything that looks like a key survives.
#
# Usage: scripts/export-sessions.sh [output-dir]   (default: <repo>/ai-sessions)
#   MASK_STRINGS  optional newline-separated literals to replace with ***MASKED***,
#                 e.g. MASK_STRINGS="$(git config user.email)" scripts/export-sessions.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
OUT_DIR="${1:-$REPO_ROOT/ai-sessions}"

# Claude Code names the project dir after the absolute path, '/' -> '-'.
PROJECT_DIR_NAME="${REPO_ROOT//\//-}"
SRC_DIR="${CLAUDE_PROJECTS_DIR:-$HOME/.claude/projects}/$PROJECT_DIR_NAME"

if [[ ! -d "$SRC_DIR" ]]; then
  echo "error: no Claude Code sessions found at $SRC_DIR" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
count=0
while IFS= read -r -d '' file; do
  rel="${file#"$SRC_DIR"/}"
  mkdir -p "$OUT_DIR/$(dirname "$rel")"
  MASK_STRINGS="${MASK_STRINGS:-}" perl -pe '
    BEGIN { @extra = grep { length } split /\n/, $ENV{MASK_STRINGS} }
    s/sk-or-v1-[A-Za-z0-9]+/sk-or-v1-***MASKED***/g;
    for my $x (@extra) { s/\Q$x\E/***MASKED***/g }
  ' "$file" > "$OUT_DIR/$rel"
  count=$((count + 1))
done < <(find "$SRC_DIR" -type f -name '*.jsonl' -print0)

echo "Exported $count session file(s) from $SRC_DIR to $OUT_DIR"

if grep -rEq "sk-or-v1-[0-9a-f]{20,}" "$OUT_DIR"; then
  echo "error: an unmasked OpenRouter key is still present in $OUT_DIR" >&2
  exit 1
fi
while IFS= read -r x; do
  [[ -z "$x" ]] && continue
  if grep -rqF -- "$x" "$OUT_DIR"; then
    echo "error: a MASK_STRINGS value is still present in $OUT_DIR" >&2
    exit 1
  fi
done <<< "${MASK_STRINGS:-}"
echo "Secret check passed: no unmasked OpenRouter keys found."
