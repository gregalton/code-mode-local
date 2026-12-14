#!/usr/bin/env bash
# Runs the comparison task once in Claude Code (print mode) for one arm and saves the output.
# Usage: scripts/run-arm.sh <classic|classic-deferred|codemode> <run-number>
# Needs: deno task claude-configs (once), and the claude command logged in. See docs/run-the-comparison.md.
set -euo pipefail

mode="${1:?usage: scripts/run-arm.sh <classic|classic-deferred|codemode> <run-number>}"
run="${2:?usage: scripts/run-arm.sh <classic|classic-deferred|codemode> <run-number>}"
root="$(cd "$(dirname "$0")/.." && pwd)"
cfg="$root/results/claude-configs"
out="$root/results/runs"
[ -f "$cfg/classic.mcp.json" ] || { echo "Run 'deno task claude-configs' first." >&2; exit 1; }

case "$mode" in
  classic)          mcp="$cfg/classic.mcp.json";  allow='mcp__notes-demo__*'; export ENABLE_TOOL_SEARCH=false ;;
  classic-deferred) mcp="$cfg/classic.mcp.json";  allow='mcp__notes-demo__*'; unset ENABLE_TOOL_SEARCH ;;
  codemode)         mcp="$cfg/codemode.mcp.json"; allow='mcp__code-mode__*';   export ENABLE_TOOL_SEARCH=false ;;
  *) echo "mode must be classic, classic-deferred or codemode" >&2; exit 2 ;;
esac

mkdir -p "$out"
scratch="$(mktemp -d)"   # an empty folder, so no project files or CLAUDE.md affect the run
cd "$scratch"
start="$(date +%s)"
claude -p "$(cat "$root/examples/task-prompt.txt")" \
  --strict-mcp-config --mcp-config "$mcp" \
  --max-turns "${MAX_TURNS:-40}" \
  --output-format stream-json --verbose \
  --allowedTools "$allow" > "$out/$mode-$run.jsonl"
echo "$(( $(date +%s) - start ))" > "$out/$mode-$run.seconds"
echo "Saved $out/$mode-$run.jsonl"
