# maestro-perf-pipeline

E2E performance pipeline for React Native apps using [Maestro](https://maestro.mobile.dev/) and [rn-perf-score](https://github.com/nickolasBenworworthy/rn-perf-score).

Automates the full release gate: device setup, static checks, native builds, Maestro E2E flows with FPS recording, per-flow performance scoring, visual regression testing, and GitHub release creation — all from a single command.

## Features

- **Per-flow FPS scoring** — segments perf data by Maestro flow windows, scores JS and UI thread separately
- **Interactive HTML reports** — canvas-based FPS charts with hover tooltips, step markers, and screenshot galleries
- **Multi-platform** — runs iOS and Android in sequence, generates a combined report with platform tabs
- **Visual regression** — pixel-level screenshot comparison against baselines using pixelmatch
- **Changelog generation** — parses conventional commits into categorized release notes
- **Release automation** — version bump, GitHub release (draft), PR creation, report upload
- **Baseline tracking** — save and compare against previous performance baselines with delta badges

## Install

```bash
npm install maestro-perf-pipeline
```

### Peer dependencies

- **[rn-perf-score](https://github.com/nickolasBenworworthy/rn-perf-score)** (optional) — used for scoring if available; falls back to a built-in formula
- **[Maestro](https://maestro.mobile.dev/)** — must be installed globally (`curl -Ls https://get.maestro.mobile.dev | bash`)

## Quick start

### 1. Scaffold config into your project

```bash
npx maestro-perf init --dir ./maestro --app-id com.example.myapp
```

This creates:

```
maestro/
  maestro-pipeline.config.js   # Project configuration
  scripts/
    run-e2e.sh                 # Single-platform E2E runner
    release.sh                 # Full release gate pipeline
    prep-release.sh            # Device setup (sourced by release.sh)
  reports/                     # Generated reports (gitignored)
  baselines/                   # Saved performance baselines
```

### 2. Edit the config

Open `maestro/maestro-pipeline.config.js` and set your app ID, flows, build commands, and thresholds.

### 3. Run E2E

```bash
# Quick single-platform run
bash maestro/scripts/run-e2e.sh

# Full release gate (builds, E2E, scoring, report)
bash maestro/scripts/release.sh
```

## CLI commands

All commands are available via `npx maestro-perf <command>`.

### `init`

Scaffold config and shell templates into a project.

```bash
maestro-perf init --dir <path> --app-id <bundle-id>
```

| Flag | Description | Default |
|------|-------------|---------|
| `--dir` | Target directory | `./maestro` |
| `--app-id` | App bundle identifier | `__APP_ID__` |

### `extract-steps`

Extract step markers from a Maestro commands JSON file. Produces a timestamped text file used for chart overlays in the HTML report.

```bash
maestro-perf extract-steps <commands-json> <output-file>
```

Recognized Maestro commands: `launchApp`, `tapOnElement`, `inputText`, `assertCondition`, `swipe`, `openLink`, `hideKeyboard`, `eraseText`, `takeScreenshot`, `waitForAnimation`.

### `compare`

Compare test screenshots against baseline screenshots using pixelmatch. Outputs `snapshot-results.json` and diff PNGs for failures.

```bash
maestro-perf compare \
  --test-dir reports/ios/screenshots \
  --baseline-dir baselines/ios/screenshots \
  --output reports/ios/snapshot-diffs \
  --threshold 0.3
```

| Flag | Description | Default |
|------|-------------|---------|
| `--test-dir` | Directory with current test screenshots | required |
| `--baseline-dir` | Directory with baseline screenshots | required |
| `--output` | Output directory for diff images and results | required |
| `--threshold` | Max allowed diff percentage before failure | `0.3` |

Exit code is `1` if any screenshots exceed the threshold.

### `report`

Generate a multi-platform performance report with interactive charts, screenshot galleries, and platform tabs.

```bash
maestro-perf report \
  --reports-dir reports/ \
  --baselines-dir baselines/ \
  --platforms ios,android \
  --min-score 70 \
  --output reports/release-report
```

| Flag | Description | Default |
|------|-------------|---------|
| `--reports-dir` | Directory containing per-platform report data | required |
| `--baselines-dir` | Baselines directory for delta comparison | none |
| `--platforms` | Comma-separated platform list | `ios` |
| `--min-score` | Minimum passing score | `70` |
| `--output` | Output base path (produces `.json` and `.html`) | `release-report` |
| `--override-json` | JSON file with manual score overrides per flow | none |

Outputs:
- `<output>.json` — machine-readable report with scores, FPS stats, and pass/fail status
- `<output>.html` — self-contained interactive HTML report

### `changelog`

Generate a changelog from conventional commits between two git refs.

```bash
maestro-perf changelog [--from <tag>] [--to HEAD] [--release-notes <path>]
```

| Flag | Description | Default |
|------|-------------|---------|
| `--from` | Starting git ref | latest tag |
| `--to` | Ending git ref | `HEAD` |
| `--release-notes` | Path to hand-written release notes to include | none |

Outputs Markdown to stdout. Commits are bucketed into: Features, Bug Fixes, Refactoring, Maintenance, Other.

## Configuration

`maestro-pipeline.config.js` supports the following options:

```js
module.exports = {
  appId: "com.example.myapp",
  deepLinkScheme: "myapp",

  ios: { device: "iPhone 16 Pro Max" },
  android: { avd: "Pixel_9_Pro" },

  mainFlow: "onboarding/full-onboarding-flow.yaml",
  extraFlows: [],              // Additional Maestro flows to run after the main flow

  minScore: 80,                // Minimum passing performance score (0-100)
  fpsThreshold: 50,            // FPS threshold for rn-perf-score's score command
  snapshotThreshold: 0.3,      // Max diff % for visual regression

  buildCommand: {
    ios: "npx expo run:ios --no-bundler",
    android: "npx expo run:android --no-bundler",
  },
  lintCommand: "bun run check",

  metroStartCommand: "npx expo start --no-dev",
  bundleWarmup: true,          // Pre-fetch JS bundle before E2E

  reviewer: "",                // GitHub reviewer for release PRs
  releaseLabel: "release",     // Label applied to release PRs
  versionFiles: ["package.json", "app.json"],

  reportsDir: "reports",
  baselinesDir: "baselines",
};
```

## Release pipeline (`release.sh`)

The full release gate runs six phases:

| Phase | Description |
|-------|-------------|
| 0 | **Device setup** — boot iOS simulator and Android emulator |
| 1 | **Static checks** — run lint/type-check command |
| 2 | **Native build** — build iOS (required) and Android (optional) |
| 3 | **E2E** — run Maestro flows with FPS recording per platform |
| 4 | **Report** — visual regression comparison + combined HTML/JSON report |
| 5 | **Baseline** — optionally save current results as the new baseline |
| 6 | **Release** — version bump, changelog, git branch, GitHub release + PR |

```bash
bash maestro/scripts/release.sh [options]
```

| Flag | Description |
|------|-------------|
| `--save-baseline` | Save current results as the new baseline |
| `--skip-release` | Run all checks but skip the release step |
| `--min-score N` | Override minimum score |
| `--ios-only` | Skip Android |
| `--android-only` | Skip iOS |
| `--ci` | CI mode (non-interactive) |
| `--bump patch\|minor\|major` | Version bump type (required with `--ci`) |

## Scoring

Performance scores are calculated per flow using weighted JS and UI thread FPS:

- **UI thread weight**: 60%
- **JS thread weight**: 40%
- Penalties are applied for average severity and worst-case severity of frame drops
- A frame is considered "dropped" when FPS falls below 90% of the target

If `rn-perf-score` is installed, its `calculateScore` function is used. Otherwise, the built-in formula produces identical results.

## Project structure

```
bin/
  maestro-perf.js          # CLI entry point
src/
  cli.js                   # Command router
  commands/
    init.js                # Project scaffolding
    extract-steps.js       # Maestro command → step markers
    compare.js             # Screenshot diffing (pixelmatch)
    report.js              # HTML/JSON report generation
    changelog.js           # Conventional commit changelog
  lib/
    html-template.js       # CSS and HTML helpers
    chart-renderer.js      # Canvas chart JavaScript
templates/
  maestro-pipeline.config.js
  gitignore
  scripts/
    run-e2e.sh
    release.sh
    prep-release.sh
```

## Requirements

- Node.js >= 18
- [Maestro](https://maestro.mobile.dev/) installed globally
- Xcode (for iOS simulator)
- Android SDK + emulator (for Android, optional)

## License

MIT
