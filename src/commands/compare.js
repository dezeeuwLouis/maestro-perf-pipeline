#!/usr/bin/env node
"use strict";

/**
 * compare.js
 *
 * Compares test screenshots against baselines using pixelmatch.
 * Outputs snapshot-results.json and diff PNGs for failures.
 *
 * Usage:
 *   maestro-perf compare \
 *     --test-dir reports/ios/screenshots \
 *     --baseline-dir baselines/ios/screenshots \
 *     --output reports/ios/snapshot-diffs \
 *     --threshold 0.3
 */

const fs = require("fs");
const path = require("path");
const { PNG } = require("pngjs");
const pixelmatch = require("pixelmatch").default;

// ─── CLI arg parsing ────────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--help" || key === "-h") {
      console.log("Usage: maestro-perf compare --test-dir <path> --baseline-dir <path> --output <path> [--threshold N]");
      process.exit(0);
    }
    if (key.startsWith("--") && i + 1 < argv.length) args[key.slice(2)] = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv);
const testDir = args["test-dir"];
const baselineDir = args["baseline-dir"];
const outputDir = args["output"];
const threshold = parseFloat(args["threshold"] || "0.3");

if (!testDir || !baselineDir || !outputDir) {
  console.error(
    "Usage: maestro-perf compare --test-dir <path> --baseline-dir <path> --output <path> [--threshold N]"
  );
  process.exit(1);
}

// ─── Helpers ────────────────────────────────────────────────────────────────
function walkPngs(dir, prefix = "") {
  const files = [];
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.isDirectory()) files.push(...walkPngs(path.join(dir, entry.name), rel));
    else if (entry.name.endsWith(".png")) files.push(rel);
  }
  return files;
}

function readPng(filePath) {
  const data = fs.readFileSync(filePath);
  return PNG.sync.read(data);
}

function writePng(filePath, png) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const buffer = PNG.sync.write(png);
  fs.writeFileSync(filePath, buffer);
}

// ─── Comparison ─────────────────────────────────────────────────────────────
fs.mkdirSync(outputDir, { recursive: true });

const testFiles = walkPngs(testDir);
const baselineFiles = new Set(walkPngs(baselineDir));

const results = [];
let passed = 0;
let failed = 0;
let newCount = 0;
let missing = 0;

for (const relPath of testFiles) {
  const testPath = path.join(testDir, relPath);
  const baselinePath = path.join(baselineDir, relPath);

  if (!baselineFiles.has(relPath)) {
    results.push({ path: relPath, status: "new" });
    newCount++;
    continue;
  }

  // Remove from set to track missing baselines later
  baselineFiles.delete(relPath);

  const testImg = readPng(testPath);
  const baselineImg = readPng(baselinePath);

  // Size mismatch → automatic fail
  if (testImg.width !== baselineImg.width || testImg.height !== baselineImg.height) {
    results.push({
      path: relPath,
      status: "fail",
      diff: 100,
      error: "size mismatch",
      testSize: `${testImg.width}x${testImg.height}`,
      baselineSize: `${baselineImg.width}x${baselineImg.height}`,
    });
    failed++;
    continue;
  }

  const { width, height } = testImg;
  const diffImg = new PNG({ width, height });

  const numDiffPixels = pixelmatch(testImg.data, baselineImg.data, diffImg.data, width, height, {
    threshold: 0.1,
  });

  const totalPixels = width * height;
  const diffPercent = (numDiffPixels / totalPixels) * 100;
  const diffRounded = parseFloat(diffPercent.toFixed(2));

  if (diffPercent > threshold) {
    const diffImagePath = path.join(outputDir, relPath);
    writePng(diffImagePath, diffImg);
    results.push({ path: relPath, status: "fail", diff: diffRounded, diffImage: relPath });
    failed++;
  } else {
    results.push({ path: relPath, status: "pass", diff: diffRounded });
    passed++;
  }
}

// Check for baselines with no corresponding test image
for (const relPath of baselineFiles) {
  results.push({ path: relPath, status: "missing" });
  missing++;
}

// Sort results by path for consistent output
results.sort((a, b) => a.path.localeCompare(b.path));

const report = {
  threshold,
  total: results.length,
  passed,
  failed,
  new: newCount,
  missing,
  results,
};

const outputPath = path.join(outputDir, "snapshot-results.json");
fs.writeFileSync(outputPath, JSON.stringify(report, null, 2));

// ─── Summary ────────────────────────────────────────────────────────────────
console.log(
  `  Snapshot comparison: ${passed} passed, ${failed} failed, ${newCount} new, ${missing} missing`
);

if (failed > 0) {
  console.log(`  Diff images saved to: ${outputDir}`);
  for (const r of results.filter((r) => r.status === "fail")) {
    const detail = r.error ? ` (${r.error})` : ` (${r.diff}%)`;
    console.log(`    FAIL: ${r.path}${detail}`);
  }
}

// Exit with failure code if any diffs exceed threshold
process.exit(failed > 0 ? 1 : 0);
