#!/usr/bin/env bash
set -euo pipefail

# ─── Release Gate Script ─────────────────────────────────────────────────────
# Runs ALL verification before allowing a version bump:
#   Phase 0: Device setup (boot iOS sim + Android emulator)
#   Phase 1: Static checks (tsc + lint + tests)
#   Phase 2: Native build (iOS required, Android optional)
#   Phase 3: Maestro E2E with perf recording + screenshots
#   Phase 4: Per-flow performance scoring + HTML report
#   Phase 5: Baseline save (optional)
#   Phase 6: Release (branch, changelog, GitHub release, PR)
#
# Usage:
#   bash release.sh [--save-baseline] [--skip-release] [--min-score N]
#                   [--ios-only] [--android-only] [--ci --bump patch|minor|major]

# ─── Config ──────────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MAESTRO_DIR="$(dirname "$SCRIPT_DIR")"
PROJECT_DIR="$(dirname "$MAESTRO_DIR")"
REPO_ROOT="${REPO_ROOT:-$(cd "$PROJECT_DIR/../.." 2>/dev/null && pwd || echo "$PROJECT_DIR")}"

# Read project config
CONFIG="$MAESTRO_DIR/maestro-pipeline.config.js"
if [ ! -f "$CONFIG" ]; then
  echo "✗ maestro-pipeline.config.js not found in $MAESTRO_DIR" >&2
  exit 1
fi

APP_ID=$(node -e "process.stdout.write(require('$CONFIG').appId)")
RN_PERF_CLI="${RN_PERF_CLI:-$(cd "$PROJECT_DIR" && node -e "const p=require('path'); process.stdout.write(p.join(p.dirname(require.resolve('rn-perf-score/package.json')), 'cli-dist', 'index.js'))" 2>/dev/null || echo "")}"

MAIN_FLOW_REL=$(node -e "process.stdout.write(require('$CONFIG').mainFlow)")
ONBOARDING_FLOW="$MAESTRO_DIR/$MAIN_FLOW_REL"
EXTRA_FLOWS_JSON=$(node -e "process.stdout.write(JSON.stringify(require('$CONFIG').extraFlows || []))")

REPORTS_DIR="$MAESTRO_DIR/$(node -e "process.stdout.write(require('$CONFIG').reportsDir || 'reports')")"
BASELINES_DIR="$MAESTRO_DIR/$(node -e "process.stdout.write(require('$CONFIG').baselinesDir || 'baselines')")"

MIN_SCORE=$(node -e "process.stdout.write(String(require('$CONFIG').minScore || 70))")
SNAPSHOT_THRESHOLD=$(node -e "process.stdout.write(String(require('$CONFIG').snapshotThreshold || 0.3))")
LINT_COMMAND=$(node -e "process.stdout.write(require('$CONFIG').lintCommand || 'npm run check')")
BUILD_IOS=$(node -e "process.stdout.write(require('$CONFIG').buildCommand?.ios || 'npx expo run:ios --no-bundler')")
BUILD_ANDROID=$(node -e "process.stdout.write(require('$CONFIG').buildCommand?.android || 'npx expo run:android --no-bundler')")
METRO_CMD=$(node -e "process.stdout.write(require('$CONFIG').metroStartCommand || 'npx expo start --no-dev')")
BUNDLE_WARMUP=$(node -e "process.stdout.write(String(require('$CONFIG').bundleWarmup !== false))")
REVIEWER=$(node -e "process.stdout.write(require('$CONFIG').reviewer || '')")
RELEASE_LABEL=$(node -e "process.stdout.write(require('$CONFIG').releaseLabel || 'release')")
VERSION_FILES_JSON=$(node -e "process.stdout.write(JSON.stringify(require('$CONFIG').versionFiles || ['package.json']))")

SAVE_BASELINE=""
SKIP_RELEASE=""
IOS_ONLY=""
ANDROID_ONLY=""
CI_MODE=""
CI_BUMP=""
STARTED_METRO=""

# ─── Parse args ──────────────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
  case "$1" in
    --save-baseline) SAVE_BASELINE=1; shift ;;
    --skip-release) SKIP_RELEASE=1; shift ;;
    --min-score) MIN_SCORE="$2"; shift 2 ;;
    --ios-only) IOS_ONLY=1; shift ;;
    --android-only) ANDROID_ONLY=1; shift ;;
    --ci) CI_MODE=1; shift ;;
    --bump) CI_BUMP="$2"; shift 2 ;;
    *) echo "Unknown arg: $1" >&2; exit 1 ;;
  esac
done

# ─── Helpers ─────────────────────────────────────────────────────────────────
log()  { echo ""; echo "▸ $*"; }
info() { echo "  $*"; }
die()  { echo ""; echo "✗ $*" >&2; exit 1; }

cleanup() {
  if [ -n "$STARTED_METRO" ]; then
    info "Stopping Metro (PID: $STARTED_METRO)"
    kill "$STARTED_METRO" 2>/dev/null || true
  fi
}
trap cleanup EXIT

# ─── Pre-checks ─────────────────────────────────────────────────────────────
command -v maestro >/dev/null || die "maestro not found. Install: curl -Ls https://get.maestro.mobile.dev | bash"
command -v xcrun >/dev/null   || die "xcrun not found. Install Xcode."
[ -f "$RN_PERF_CLI" ]        || die "rn-perf-score CLI not found. Set RN_PERF_CLI env var or ensure rn-perf-score is installed."

echo ""
echo "╔══════════════════════════════════════╗"
echo "║       Release Gate Pipeline          ║"
echo "╚══════════════════════════════════════╝"
echo ""
echo "  Min score:      $MIN_SCORE"
echo "  Save baseline:  ${SAVE_BASELINE:-no}"
echo "  Skip release:   ${SKIP_RELEASE:-no}"
echo "  iOS only:       ${IOS_ONLY:-no}"
echo "  Android only:   ${ANDROID_ONLY:-no}"
echo "  CI mode:        ${CI_MODE:-no}"

# ─── Phase 0: Device setup ─────────────────────────────────────────────────
source "$SCRIPT_DIR/prep-release.sh"

# ─── Phase 1: Static checks ─────────────────────────────────────────────────
log "Phase 1: Static checks"
cd "$REPO_ROOT"
eval "$LINT_COMMAND" || die "Static checks failed. Fix errors before releasing."
info "Static checks passed"

# ─── Phase 2: Native build ──────────────────────────────────────────────────
log "Phase 2: Native build"

cd "$PROJECT_DIR"

# iOS (skip if --android-only)
if [ -z "$ANDROID_ONLY" ]; then
  info "Building iOS..."
  eval "$BUILD_IOS" || die "iOS build failed"
  info "iOS build succeeded"
fi

# Android (optional — HAS_ANDROID set by Phase 0, emulator booted on demand)
if [ -n "$HAS_ANDROID" ]; then
  ensure_android_emulator
  info "Building Android (target: $ANDROID_SERIAL)..."
  ANDROID_SERIAL="$ANDROID_SERIAL" eval "$BUILD_ANDROID" || die "Android build failed"
  info "Android build succeeded"
fi

# ─── Phase 3: E2E per platform ──────────────────────────────────────────────
run_e2e_for_platform() {
  local plat="$1"
  local plat_reports="$REPORTS_DIR/$plat"
  local plat_baselines="$BASELINES_DIR/$plat"

  # Target specific device to avoid ambiguity
  local device_flag=""
  if [ "$plat" = "android" ] && [ -n "$ANDROID_SERIAL" ]; then
    device_flag="--device $ANDROID_SERIAL"
  fi

  mkdir -p "$plat_reports" "$plat_baselines"

  log "Phase 3 [$plat]: Maestro E2E with perf recording"

  # Kill existing Metro for clean log capture
  if lsof -ti :8081 >/dev/null 2>&1; then
    info "Killing existing Metro for clean log capture..."
    lsof -ti :8081 | xargs kill -9 2>/dev/null || true
    sleep 2
  fi

  # Start Metro with log capture
  local metro_log="$plat_reports/metro.log"
  info "Starting Metro..."
  cd "$PROJECT_DIR"
  eval "$METRO_CMD" > "$metro_log" 2>&1 &
  STARTED_METRO=$!

  # Wait for Metro to be ready (up to 60s)
  local waited=0
  while ! curl -s http://localhost:8081/status >/dev/null 2>&1; do
    sleep 2
    waited=$((waited + 2))
    if [ "$waited" -ge 60 ]; then
      die "Metro failed to start within 60s"
    fi
  done
  info "Metro responding after ${waited}s (PID: $STARTED_METRO)"

  # Warm up the JS bundle
  if [ "$BUNDLE_WARMUP" = "true" ]; then
    info "Warming up JS bundle..."
    curl -s --max-time 120 -o /dev/null "http://localhost:8081/index.bundle?platform=$plat&dev=true&minify=false" || true
    info "Bundle warm-up complete"
    sleep 2
  fi

  # ── Verify Android device is reachable right before Maestro ──
  if [ "$plat" = "android" ] && [ -n "$ANDROID_SERIAL" ]; then
    if ! adb -s "$ANDROID_SERIAL" shell echo ok >/dev/null 2>&1; then
      info "Android emulator lost — rebooting before E2E..."
      ensure_android_emulator
      device_flag="--device $ANDROID_SERIAL"
      local apk_path="$PROJECT_DIR/android/app/build/outputs/apk/debug/app-debug.apk"
      if [ -f "$apk_path" ]; then
        adb -s "$ANDROID_SERIAL" install -r "$apk_path" || true
      fi
    fi
  fi

  # ── Run main flow (with perf recording) ──
  info "Running Maestro: $(basename "$ONBOARDING_FLOW")"
  cd "$REPO_ROOT"
  maestro test -p "$plat" $device_flag "$ONBOARDING_FLOW" 2>&1 | tee /tmp/maestro-release-output.log
  info "Main flow passed"

  # Find latest Maestro output
  local maestro_out
  maestro_out=$(ls -dt ~/.maestro/tests/*/ 2>/dev/null | head -1)
  [ -n "$maestro_out" ] || die "No Maestro output found"

  # Wait for perf data flush
  sleep 3

  # Extract perf JSON from Metro logs
  info "Extracting perf data..."
  local perf_json="$plat_reports/perf-data.json"
  grep -o '__PERF_REPORT_START__.*__PERF_REPORT_END__' "$metro_log" \
    | tail -1 \
    | sed 's/__PERF_REPORT_START__//' \
    | sed 's/__PERF_REPORT_END__//' \
    > "$perf_json"

  [ -s "$perf_json" ] || die "No perf data in Metro logs. Is <PerfMonitor> mounted?"

  # Extract step markers (save path for Phase 4 report generation)
  local commands_json
  commands_json=$(ls "$maestro_out"/commands-*.json 2>/dev/null | head -1)
  [ -f "$commands_json" ] || die "No Maestro commands JSON found"
  echo "$commands_json" > "$plat_reports/onboarding-commands-path.txt"

  local steps_file="$plat_reports/steps.txt"
  npx maestro-perf extract-steps "$commands_json" "$steps_file"

  # Move screenshots from repo root (Maestro saves to CWD) to reports dir
  local screenshots_dir="$plat_reports/screenshots"
  rm -rf "$screenshots_dir"
  mkdir -p "$screenshots_dir"
  for sdir in "$REPO_ROOT"/[0-9][0-9]-*/; do
    [ -d "$sdir" ] || continue
    mv "$sdir" "$screenshots_dir/" 2>/dev/null || true
  done
  if [ -d "$screenshots_dir" ] && [ "$(ls -A "$screenshots_dir" 2>/dev/null)" ]; then
    info "Moved screenshots to $screenshots_dir"
  else
    info "No screenshots found in repo root"
  fi

  # Generate per-run perf report
  info "Generating per-run perf report..."
  node "$RN_PERF_CLI" report \
    --input "$perf_json" \
    --steps "$steps_file" \
    --format both \
    --output "$plat_reports/perf-report"

  # ── Run extra flows ──
  local extra_results="$plat_reports/extra-results.json"
  echo "[]" > "$extra_results"

  local extra_flow_paths
  extra_flow_paths=$(node -e "
    const flows = $EXTRA_FLOWS_JSON;
    const maestroDir = '$MAESTRO_DIR';
    const path = require('path');
    flows.forEach(f => console.log(path.resolve(maestroDir, f)));
  ")

  while IFS= read -r flow_file; do
    [ -f "$flow_file" ] || continue
    local flow_name
    flow_name=$(basename "$flow_file" .yaml)
    info "Running extra flow: $flow_name"

    local flow_passed="true"
    if maestro test -p "$plat" $device_flag "$flow_file" 2>&1 | tee /tmp/maestro-extra-output.log; then
      info "$flow_name: PASSED"
    else
      info "$flow_name: FAILED"
      flow_passed="false"
    fi

    sleep 2

    # Extract this flow's perf data
    local extra_perf="$plat_reports/$flow_name-perf.json"
    grep -o '__PERF_REPORT_START__.*__PERF_REPORT_END__' "$metro_log" \
      | tail -1 \
      | sed 's/__PERF_REPORT_START__//' \
      | sed 's/__PERF_REPORT_END__//' \
      > "$extra_perf"

    local has_perf="false"
    if [ -s "$extra_perf" ]; then
      has_perf="true"
    fi

    local extra_maestro_out
    extra_maestro_out=$(ls -dt ~/.maestro/tests/*/ 2>/dev/null | head -1)
    local extra_commands=""
    if [ -n "$extra_maestro_out" ]; then
      extra_commands=$(ls "$extra_maestro_out"/commands-*.json 2>/dev/null | head -1)
    fi

    node -e "
      const fs = require('fs');
      const results = JSON.parse(fs.readFileSync('$extra_results', 'utf8'));
      results.push({
        name: '$flow_name',
        passed: $flow_passed,
        hasPerf: $has_perf,
        perfDataPath: '$extra_perf',
        commandsPath: '$extra_commands'
      });
      fs.writeFileSync('$extra_results', JSON.stringify(results, null, 2));
    "

    # Move screenshots from extra flows
    if [ -d "$REPO_ROOT/$flow_name" ]; then
      mv "$REPO_ROOT/$flow_name" "$screenshots_dir/" 2>/dev/null || true
    fi
  done <<< "$extra_flow_paths"

  # Stop Metro before next platform
  if [ -n "$STARTED_METRO" ]; then
    info "Stopping Metro"
    kill "$STARTED_METRO" 2>/dev/null || true
    STARTED_METRO=""
    sleep 2
  fi
}

if [ -z "$ANDROID_ONLY" ]; then
  run_e2e_for_platform "ios"
fi

if [ -n "$HAS_ANDROID" ]; then
  ensure_android_emulator
  local_apk="$PROJECT_DIR/android/app/build/outputs/apk/debug/app-debug.apk"
  if [ -n "$ANDROID_SERIAL" ] && [ -f "$local_apk" ]; then
    info "Ensuring APK is installed on $ANDROID_SERIAL..."
    adb -s "$ANDROID_SERIAL" install -r "$local_apk" 2>/dev/null || true
  fi
  run_e2e_for_platform "android"
fi

# ─── Phase 4: Snapshot comparison + release report ─────────────────────────
log "Phase 4: Snapshot comparison + release report"

PLATFORMS=""
if [ -z "$ANDROID_ONLY" ]; then
  PLATFORMS="ios"
fi
if [ -n "$HAS_ANDROID" ]; then
  if [ -n "$PLATFORMS" ]; then
    PLATFORMS="$PLATFORMS,android"
  else
    PLATFORMS="android"
  fi
fi

# Compare screenshots against baselines (per platform)
SNAPSHOT_FAILED=""
IFS=',' read -ra PLATFORMS_ARRAY <<< "$PLATFORMS"
for plat in "${PLATFORMS_ARRAY[@]}"; do
  local_screenshots="$REPORTS_DIR/$plat/screenshots"
  baseline_screenshots="$BASELINES_DIR/$plat/screenshots"

  if [ -d "$baseline_screenshots" ] && [ "$(ls -A "$baseline_screenshots" 2>/dev/null)" ]; then
    info "Comparing $plat screenshots against baseline..."
    if npx maestro-perf compare \
      --test-dir "$local_screenshots" \
      --baseline-dir "$baseline_screenshots" \
      --output "$REPORTS_DIR/$plat/snapshot-diffs" \
      --threshold "$SNAPSHOT_THRESHOLD"; then
      info "$plat snapshot comparison passed"
    else
      info "$plat snapshot comparison found regressions"
      SNAPSHOT_FAILED=1
    fi
  else
    info "No $plat baseline screenshots — skipping comparison"
  fi
done

REPORT_FAILED=""
npx maestro-perf report \
  --reports-dir "$REPORTS_DIR" \
  --baselines-dir "$BASELINES_DIR" \
  --platforms "$PLATFORMS" \
  --min-score "$MIN_SCORE" \
  --output "$REPORTS_DIR/release-report" \
  || REPORT_FAILED=1

info "Release report generated"

# ─── Phase 5: Save baseline ─────────────────────────────────────────────────
if [ -n "$SAVE_BASELINE" ]; then
  log "Phase 5: Saving baseline"

  for plat in ios android; do
    local_report="$REPORTS_DIR/$plat/perf-data.json"
    local_screenshots="$REPORTS_DIR/$plat/screenshots"
    baseline_dir="$BASELINES_DIR/$plat"

    if [ -f "$local_report" ]; then
      mkdir -p "$baseline_dir/screenshots"
      cp "$REPORTS_DIR/release-report.json" "$baseline_dir/onboarding.json"
      info "Saved perf baseline: $baseline_dir/onboarding.json"

      if [ -d "$local_screenshots" ]; then
        cp -r "$local_screenshots/"* "$baseline_dir/screenshots/" 2>/dev/null || true
        info "Saved screenshot baseline: $baseline_dir/screenshots/"
      fi
    fi
  done
else
  log "Phase 5: Skip baseline save (use --save-baseline to save)"
fi

# ─── Phase 6: Release ────────────────────────────────────────────────────────
if [ -n "$SNAPSHOT_FAILED" ]; then
  log "Phase 6: Skipped (snapshot regressions detected — review diffs before releasing)"
  echo ""
  echo "═══ Release gate FAILED ═══"
  echo "Snapshot diffs: $REPORTS_DIR"
  open "$REPORTS_DIR/release-report.html" 2>/dev/null || true
  exit 1
fi

if [ -n "$REPORT_FAILED" ]; then
  log "Phase 6: Skipped (report has failures — fix issues before releasing)"
  echo ""
  echo "═══ Release gate FAILED ═══"
  echo "Report: $REPORTS_DIR/release-report.html"
  open "$REPORTS_DIR/release-report.html" 2>/dev/null || true
  exit 1
fi

if [ -n "$SKIP_RELEASE" ]; then
  log "Phase 6: Skipped (--skip-release)"
  echo ""
  echo "═══ Release gate passed (no release created) ═══"
  echo "Report: $REPORTS_DIR/release-report.html"
  open "$REPORTS_DIR/release-report.html" 2>/dev/null || true
  exit 0
fi

log "Phase 6: Release"

# Find the primary version file (first in versionFiles array)
PRIMARY_VERSION_FILE=$(node -e "
  const files = $VERSION_FILES_JSON;
  const path = require('path');
  process.stdout.write(path.resolve('$PROJECT_DIR', files[0]));
")

CURRENT_VERSION=$(node -e "console.log(require('$PRIMARY_VERSION_FILE').version)")
info "Current version: $CURRENT_VERSION"

if [ -n "$CI_MODE" ]; then
  # CI mode: use --bump flag
  if [ -z "$CI_BUMP" ]; then
    die "CI mode requires --bump <patch|minor|major>"
  fi
  BUMP_TYPE="$CI_BUMP"
else
  echo ""
  echo "  All checks passed. Ready to release."
  echo ""
  echo "  1) patch  ($(echo "$CURRENT_VERSION" | awk -F. '{print $1"."$2"."$3+1}'))"
  echo "  2) minor  ($(echo "$CURRENT_VERSION" | awk -F. '{print $1"."$2+1".0"}'))"
  echo "  3) major  ($(echo "$CURRENT_VERSION" | awk -F. '{print $1+1".0.0"}'))"
  echo "  4) skip"
  echo ""
  read -rp "  Choose [1-4]: " BUMP_CHOICE

  case "$BUMP_CHOICE" in
    1) BUMP_TYPE="patch" ;;
    2) BUMP_TYPE="minor" ;;
    3) BUMP_TYPE="major" ;;
    4|*)
      info "Skipping release"
      echo ""
      echo "═══ Release gate passed (no release created) ═══"
      echo "Report: $REPORTS_DIR/release-report.html"
      open "$REPORTS_DIR/release-report.html" 2>/dev/null || true
      exit 0
      ;;
  esac
fi

# Calculate new version
IFS='.' read -r V_MAJOR V_MINOR V_PATCH <<< "$CURRENT_VERSION"
case "$BUMP_TYPE" in
  patch) V_PATCH=$((V_PATCH + 1)) ;;
  minor) V_MINOR=$((V_MINOR + 1)); V_PATCH=0 ;;
  major) V_MAJOR=$((V_MAJOR + 1)); V_MINOR=0; V_PATCH=0 ;;
esac
NEW_VERSION="$V_MAJOR.$V_MINOR.$V_PATCH"

info "Bumping: $CURRENT_VERSION → $NEW_VERSION"

# ── Step 1: Create release branch ──
RELEASE_BRANCH="release/v$NEW_VERSION"
info "Creating branch: $RELEASE_BRANCH"
git checkout -b "$RELEASE_BRANCH"

# ── Step 2: Bump version in all version files ──
node -e "
  const fs = require('fs');
  const path = require('path');
  const files = $VERSION_FILES_JSON;
  for (const file of files) {
    const fullPath = path.resolve('$PROJECT_DIR', file);
    if (!fs.existsSync(fullPath)) continue;
    const data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    if (file.includes('app.json') && data.expo) {
      data.expo.version = '$NEW_VERSION';
    } else {
      data.version = '$NEW_VERSION';
    }
    fs.writeFileSync(fullPath, JSON.stringify(data, null, 2) + '\n');
    console.log('  Updated ' + file);
  }
"

# ── Step 3: Generate changelog ──
info "Generating changelog..."
CHANGELOG=$(npx maestro-perf changelog --release-notes "$MAESTRO_DIR/../RELEASE_NOTES.md" || echo "No changelog generated.")
echo ""
echo "$CHANGELOG"
echo ""

# ── Step 4: Commit release ──
node -e "
  const files = $VERSION_FILES_JSON;
  const path = require('path');
  files.forEach(f => console.log(path.resolve('$PROJECT_DIR', f)));
" | while IFS= read -r vf; do
  [ -f "$vf" ] && git add "$vf"
done
git commit -m "chore: release v$NEW_VERSION"
info "Committed release v$NEW_VERSION"

# ── Step 5: Push branch + create draft GitHub release + upload report ──
info "Pushing $RELEASE_BRANCH..."
git push -u origin "$RELEASE_BRANCH"

RELEASE_BODY="$CHANGELOG"
REPORT_HTML="$REPORTS_DIR/release-report.html"

info "Creating draft GitHub release v$NEW_VERSION..."
RELEASE_URL=$(gh release create "v$NEW_VERSION" \
  --target "$RELEASE_BRANCH" \
  --title "v$NEW_VERSION" \
  --notes "$RELEASE_BODY" \
  --draft)
info "Draft release created: $RELEASE_URL"

if [ -f "$REPORT_HTML" ]; then
  info "Uploading E2E report as release asset..."
  gh release upload "v$NEW_VERSION" "$REPORT_HTML" --clobber
  info "Report attached to release"
fi

# ── Step 6: Open PR to main ──
info "Opening PR to main..."
PR_ARGS="--base main --head $RELEASE_BRANCH --title \"release: v$NEW_VERSION\""
PR_ARGS="$PR_ARGS --body \"Version bump to v$NEW_VERSION. Merge to publish the release.

$CHANGELOG\""

if [ -n "$REVIEWER" ]; then
  PR_ARGS="$PR_ARGS --reviewer $REVIEWER"
fi
if [ -n "$RELEASE_LABEL" ]; then
  PR_ARGS="$PR_ARGS --label $RELEASE_LABEL"
fi

PR_URL=$(eval "gh pr create $PR_ARGS")
info "PR created: $PR_URL"

# ─── Summary ─────────────────────────────────────────────────────────────────
echo ""
echo "═══ Release v$NEW_VERSION ready ═══"
echo ""
echo "  Branch:   $RELEASE_BRANCH"
echo "  PR:       $PR_URL"
echo "  Release:  $RELEASE_URL (draft)"
echo "  Report:   $REPORTS_DIR/release-report.html"
echo ""
echo "  Next steps:"
echo "    1. Review the PR and merge to main"
echo "    2. Publish the draft release on GitHub"
echo ""
open "$REPORTS_DIR/release-report.html" 2>/dev/null || true
