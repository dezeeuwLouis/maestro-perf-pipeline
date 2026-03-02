#!/usr/bin/env bash
set -euo pipefail

# ─── Config ──────────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MAESTRO_DIR="$(dirname "$SCRIPT_DIR")"
PROJECT_DIR="$(dirname "$MAESTRO_DIR")"

# Read config
APP_ID=$(node -e "process.stdout.write(require('$MAESTRO_DIR/maestro-pipeline.config.js').appId)")
MAIN_FLOW=$(node -e "process.stdout.write(require('$MAESTRO_DIR/maestro-pipeline.config.js').mainFlow)")
MIN_SCORE=$(node -e "process.stdout.write(String(require('$MAESTRO_DIR/maestro-pipeline.config.js').minScore))")
FPS_THRESHOLD=$(node -e "process.stdout.write(String(require('$MAESTRO_DIR/maestro-pipeline.config.js').fpsThreshold || 50))")

FLOW="${1:-$MAESTRO_DIR/$MAIN_FLOW}"
RN_PERF_CLI="${RN_PERF_CLI:-$(cd "$PROJECT_DIR" && node -e "const p=require('path'); process.stdout.write(p.join(p.dirname(require.resolve('rn-perf-score/package.json')), 'cli-dist', 'index.js'))" 2>/dev/null || echo "")}"

REPORTS_DIR="$MAESTRO_DIR/reports"
BASELINES_DIR="$MAESTRO_DIR/baselines"
BASELINE_FILE="$BASELINES_DIR/ios/onboarding.json"

mkdir -p "$REPORTS_DIR" "$BASELINES_DIR"

# ─── Helpers ─────────────────────────────────────────────────────────────────
log() { echo "▸ $*"; }
die() { echo "✗ $*" >&2; exit 1; }

# ─── Pre-checks ─────────────────────────────────────────────────────────────
command -v maestro >/dev/null || die "maestro not found. Install: curl -Ls https://get.maestro.mobile.dev | bash"
command -v xcrun >/dev/null   || die "xcrun not found. Install Xcode."
[ -f "$RN_PERF_CLI" ]        || die "rn-perf-score CLI not found. Set RN_PERF_CLI env var or ensure rn-perf-score is installed."

# ─── Step 1: Ensure Metro is running and capture logs ────────────────────────
METRO_LOG=$(mktemp /tmp/metro-e2e-XXXXX.log)
STARTED_METRO=""

if ! lsof -ti :8081 >/dev/null 2>&1; then
  log "Starting Metro..."
  METRO_CMD=$(node -e "process.stdout.write(require('$MAESTRO_DIR/maestro-pipeline.config.js').metroStartCommand || 'npx expo start --clear')")
  (cd "$PROJECT_DIR" && $METRO_CMD > "$METRO_LOG" 2>&1) &
  STARTED_METRO=$!
  sleep 15
  log "Metro started (PID: $STARTED_METRO)"
else
  log "Metro already running, tailing logs"
  METRO_LOG="/tmp/metro-output.log"
fi

# ─── Step 2: Run Maestro E2E ────────────────────────────────────────────────
log "Running Maestro: $(basename "$FLOW")"
cd "$(dirname "$PROJECT_DIR")"
maestro test "$FLOW" 2>&1 | tee /tmp/maestro-output.log
log "Maestro flow passed"

# Find the latest Maestro test output directory
MAESTRO_OUT=$(ls -dt ~/.maestro/tests/*/ 2>/dev/null | head -1)
[ -n "$MAESTRO_OUT" ] || die "No Maestro output found"

# ─── Step 3: Wait for perf save (triggered by deep link in flow) ──────────
log "Waiting for perf data to flush..."
sleep 3

# ─── Step 4: Extract perf report from Metro logs ────────────────────────────
log "Extracting perf report from Metro logs..."
PERF_JSON="$REPORTS_DIR/perf-data.json"
grep -o '__PERF_REPORT_START__.*__PERF_REPORT_END__' "$METRO_LOG" \
  | tail -1 \
  | sed 's/__PERF_REPORT_START__//' \
  | sed 's/__PERF_REPORT_END__//' \
  > "$PERF_JSON"

[ -s "$PERF_JSON" ] || die "No perf data in Metro logs. Is <PerfMonitor> mounted in root layout?"

# ─── Step 5: Extract step markers from Maestro output ───────────────────────
log "Parsing Maestro commands for step markers..."
COMMANDS_JSON=$(ls "$MAESTRO_OUT"/commands-*.json 2>/dev/null | head -1)
STEPS_FILE="$REPORTS_DIR/steps.txt"

[ -f "$COMMANDS_JSON" ] || die "No Maestro commands JSON found in $MAESTRO_OUT"

npx maestro-perf extract-steps "$COMMANDS_JSON" "$STEPS_FILE"

cat "$STEPS_FILE"

# ─── Step 6: Generate HTML report with merged steps ─────────────────────────
log "Generating HTML report..."
node "$RN_PERF_CLI" report \
  --input "$PERF_JSON" \
  --steps "$STEPS_FILE" \
  --format both \
  --output "$REPORTS_DIR/perf-report"

# ─── Step 7: Score gate ─────────────────────────────────────────────────────
log "Checking performance score (min: $MIN_SCORE, FPS threshold: $FPS_THRESHOLD)..."
node "$RN_PERF_CLI" score --input "$PERF_JSON" --min-score "$MIN_SCORE" --fps-threshold "$FPS_THRESHOLD"

# ─── Step 8: Baseline comparison ────────────────────────────────────────────
if [ -f "$BASELINE_FILE" ]; then
  log "Comparing against baseline (max regression: 10 points)..."
  node "$RN_PERF_CLI" compare --input "$PERF_JSON" --baseline "$BASELINE_FILE" --max-regression 10 || true
else
  log "No baseline found. Saving first baseline..."
  cp "$PERF_JSON" "$BASELINE_FILE"
  log "Baseline saved to $BASELINE_FILE"
fi

# ─── Step 9: Open report ────────────────────────────────────────────────────
open "$REPORTS_DIR/perf-report.html"

# ─── Cleanup ─────────────────────────────────────────────────────────────────
if [ -n "$STARTED_METRO" ]; then
  log "Stopping Metro (PID: $STARTED_METRO)"
  kill "$STARTED_METRO" 2>/dev/null || true
fi

echo ""
echo "═══ All checks passed ═══"
echo "Report: $REPORTS_DIR/perf-report.html"
