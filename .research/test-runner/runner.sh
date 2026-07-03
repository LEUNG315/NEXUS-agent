#!/usr/bin/env bash
# Nexus Test Runner — supports 5 test layers: A, B, C, D, E
# Usage:
#   ./runner.sh --layer A [--fresh-sessions]
#   ./runner.sh --prompts-file custom.jsonl [--fresh-sessions]
#   ./runner.sh --all-layers [--fresh-sessions]   # runs A through E sequentially
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
NEXUS_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TESTBED="${TESTBED:-/tmp/nexus-testbed}"
PROMPTS_FILE="$SCRIPT_DIR/q1-q10-prompts.jsonl"
NEXUS_BIN="${NEXUS_BIN:-$NEXUS_ROOT/apps/cli/bin/nexus}"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
RESULTS_DIR="$SCRIPT_DIR/results/$TIMESTAMP"
FRESH_SESSIONS=false
RUN_ALL=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --fresh-sessions) FRESH_SESSIONS=true; shift ;;
    --layer)
      case "$2" in
        A|a) PROMPTS_FILE="$SCRIPT_DIR/a-layer.jsonl" ;;
        B|b) PROMPTS_FILE="$SCRIPT_DIR/b-layer.jsonl" ;;
        C|c) PROMPTS_FILE="$SCRIPT_DIR/c-layer.jsonl" ;;
        D|d) PROMPTS_FILE="$SCRIPT_DIR/d-layer.jsonl" ;;
        E|e) PROMPTS_FILE="$SCRIPT_DIR/e-layer.jsonl" ;;
        *) echo "Unknown layer: $2. Use A, B, C, D, or E." && exit 1 ;;
      esac
      shift 2 ;;
    --prompts-file) PROMPTS_FILE="$2"; shift 2 ;;
    --all-layers) RUN_ALL=true; shift ;;
    --help|-h)
      echo "Usage: $0 [--layer A|B|C|D|E] [--prompts-file FILE] [--all-layers] [--fresh-sessions]"
      echo "  --layer X     Run a specific test layer (A-E)"
      echo "  --prompts-file FILE  Use a custom prompts JSONL file"
      echo "  --all-layers  Run all layers A through E sequentially"
      echo "  --fresh-sessions  Start a new session for each question"
      exit 0 ;;
    *) echo "Unknown option: $1" && exit 1 ;;
  esac
done

mkdir -p "$RESULTS_DIR"

# ── Core: run one prompt file ──────────────────────────────

run_layer() {
  local PROMPTS_FILE="$1"
  local LAYER_NAME="${2:-$(basename "$PROMPTS_FILE" .jsonl)}"

  echo "=============================================="
  echo "  Nexus Test — Layer: $LAYER_NAME"
  echo "  Time: $(date '+%Y-%m-%d %H:%M:%S')"
  echo "  Binary: $NEXUS_BIN"
  echo "  Testbed: $TESTBED"
  echo "  Sessions: $([ "$FRESH_SESSIONS" = true ] && echo 'fresh per Q' || echo 'shared')"
  echo "  Results: $RESULTS_DIR"
  echo "=============================================="

  if [ ! -d "$TESTBED/.git" ]; then
    echo "ERROR: $TESTBED is not a git repo. Clone it first."
    exit 1
  fi

  local total_pass=0 total_fail=0 total_tokens=0 total_cost=0 total_duration=0
  local report_json="[]"

  while IFS= read -r line; do
    local id=$(echo "$line" | jq -r '.id')
    local msg=$(echo "$line" | jq -r '.message')
    local mode=$(echo "$line" | jq -r '.mode // "off"')
    local maxTurns=$(echo "$line" | jq -r '.maxTurns // "5"')

    echo ""
    echo -e "\033[1;36m[${id}]\033[0m ${msg:0:70}..."
    echo "  mode=${mode} maxTurns=${maxTurns}"

    cd "$TESTBED" && git checkout -- . >/dev/null 2>&1 || true

    local output_file="$RESULTS_DIR/${id}.jsonl"
    local start_ms=$(date +%s%3N)

    NEXUS_WORKSPACE="$TESTBED" \
    NEXUS_MODE="$mode" \
    "$NEXUS_BIN" -p "$msg" --output-format stream-json --max-turns "$maxTurns" \
      > "$output_file" 2>"$RESULTS_DIR/${id}.stderr.log" || true

    local end_ms=$(date +%s%3N)
    local elapsed=$(( (end_ms - start_ms) / 1000 ))
    local tokens=0 cost=0

    local done_line=$(grep '"type":"done"' "$output_file" | tail -1 || true)
    local error_lines=$(grep -c '"type":"error"' "$output_file" || true)
    local tool_calls=$(grep -c '"type":"tool-call"' "$output_file" || true)

    if [ -n "$done_line" ]; then
      tokens=$(echo "$done_line" | jq -r '.data.tokens // 0')
      cost=$(echo "$done_line" | jq -r '.data.cost // 0')
      status="PASS"
      total_pass=$((total_pass + 1))
      total_tokens=$((total_tokens + tokens))
      total_cost=$(echo "$total_cost + $cost" | bc 2>/dev/null || echo "$total_cost")
      total_duration=$((total_duration + elapsed))
      echo -e "  \033[0;32mPASS\033[0m | ${tokens}t | \$${cost} | ${elapsed}s | ${tool_calls} tools"
    elif [ "$error_lines" -gt 0 ]; then
      local last_error=$(grep '"type":"error"' "$output_file" | tail -1 | jq -r '.data.error // "unknown"' 2>/dev/null || echo "parse error")
      status="FAIL"
      total_fail=$((total_fail + 1))
      echo -e "  \033[0;31mFAIL\033[0m | ${last_error:0:80}"
    else
      status="NODONE"
      total_fail=$((total_fail + 1))
      echo -e "  \033[1;33mNODONE\033[0m | no done/error event"
    fi

    local entry=$(jq -n \
      --arg id "$id" --arg status "$status" \
      --argjson tokens "${tokens:-0}" --argjson cost "${cost:-0}" \
      --argjson elapsed "$elapsed" --argjson toolCalls "${tool_calls:-0}" \
      --argjson errorLines "${error_lines:-0}" \
      --arg mode "$mode" --arg message "$msg" \
      '{id: $id, status: $status, tokens: $tokens, cost: $cost, elapsedS: $elapsed, toolCalls: $toolCalls, errors: $errorLines, mode: $mode, message: $message}')
    report_json=$(echo "$report_json" | jq ". + [${entry}]")
  done < "$PROMPTS_FILE"

  echo "$report_json" > "$RESULTS_DIR/report.json"

  echo ""
  echo "=============================================="
  echo "  Summary — $LAYER_NAME"
  echo "=============================================="
  echo "$report_json" | jq -r '.[] | "\(.id)  \(.status)  \(.tokens)t  $\(.cost)  \(.elapsedS)s  \(.toolCalls) tools"'
  echo "---"
  echo -e "Pass: \033[0;32m${total_pass}\033[0m  Fail: \033[0;31m${total_fail}\033[0m"
  echo "Tokens: ${total_tokens}  Cost: \$$(printf '%.4f' "$total_cost")  Time: ${total_duration}s"
  echo ""
  echo "Results: $RESULTS_DIR"
  echo ""
}

# ── Dispatch ──────────────────────────────────────────────────

if [ "$RUN_ALL" = true ]; then
  echo "=============================================="
  echo "  Nexus Full Test Suite — All Layers (A→E)"
  echo "  Time: $(date '+%Y-%m-%d %H:%M:%S')"
  echo "=============================================="
  for layer in A B C D E; do
    LAYER_NAME=$(echo "$layer" | tr '[:upper:]' '[:lower:]')
    LAYER_FILE="$SCRIPT_DIR/${LAYER_NAME}-layer.jsonl"
    if [ ! -f "$LAYER_FILE" ]; then
      echo "SKIP layer $layer: $LAYER_FILE not found"
      continue
    fi
    run_layer "$LAYER_FILE" "$layer"
  done
else
  run_layer "$PROMPTS_FILE" "$(basename "$PROMPTS_FILE" .jsonl)"
fi
