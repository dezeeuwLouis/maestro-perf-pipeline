#!/usr/bin/env node
"use strict";

/**
 * changelog.js
 *
 * Generate a changelog from conventional commits between two git refs.
 *
 * Usage:
 *   maestro-perf changelog [--from <tag>] [--to HEAD] [--release-notes ./RELEASE_NOTES.md]
 */

const { execSync } = require("child_process");
const fs = require("fs");

// ─── CLI arg parsing ────────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--help" || key === "-h") {
      console.log("Usage: maestro-perf changelog [--from <tag>] [--to HEAD] [--release-notes <path>]");
      process.exit(0);
    }
    if (key.startsWith("--") && i + 1 < argv.length) args[key.slice(2)] = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv);

function git(cmd) {
  return execSync(`git ${cmd}`, { encoding: "utf8" }).trim();
}

let fromRef = args.from || "";
const toRef = args.to || "HEAD";
const releaseNotesPath = args["release-notes"] || "";

// Default from-ref: latest tag
if (!fromRef) {
  try {
    fromRef = git("describe --tags --abbrev=0");
  } catch {
    fromRef = "";
  }
}

// Get commits
let rawCommits;
try {
  const range = fromRef ? `${fromRef}..${toRef}` : toRef;
  rawCommits = git(`log ${range} --pretty=format:"%s|%h"`);
} catch {
  rawCommits = "";
}

if (!rawCommits) {
  console.log("No commits found.");
  process.exit(0);
}

// ─── Parse and bucket commits ───────────────────────────────────────────────
const buckets = {
  feat: { label: "Features", items: [] },
  fix: { label: "Bug Fixes", items: [] },
  refactor: { label: "Refactoring", items: [] },
  chore: { label: "Maintenance", items: [] },
  other: { label: "Other", items: [] },
};

const CONVENTIONAL_RE = /^(feat|fix|refactor|chore|docs|style|test|ci)(?:\(.*?\))?:\s+(.+)$/;

for (const line of rawCommits.split("\n")) {
  if (!line.trim()) continue;
  const sep = line.lastIndexOf("|");
  if (sep === -1) continue;
  const msg = line.slice(0, sep);
  const hash = line.slice(sep + 1);

  const match = msg.match(CONVENTIONAL_RE);
  if (match) {
    const type = match[1];
    const subject = match[2];
    if (type === "feat") {
      buckets.feat.items.push({ subject, hash });
    } else if (type === "fix") {
      buckets.fix.items.push({ subject, hash });
    } else if (type === "refactor") {
      buckets.refactor.items.push({ subject, hash });
    } else {
      // chore, docs, style, test, ci
      buckets.chore.items.push({ subject, hash });
    }
  } else {
    buckets.other.items.push({ subject: msg, hash });
  }
}

// ─── Build summary line ─────────────────────────────────────────────────────
const total = Object.values(buckets).reduce((s, b) => s + b.items.length, 0);

const summaryParts = [];
const { feat, fix, refactor, chore, other } = buckets;
if (feat.items.length > 0) summaryParts.push(`${feat.items.length} new feature${feat.items.length > 1 ? "s" : ""}`);
if (fix.items.length > 0) summaryParts.push(`${fix.items.length} bug fix${fix.items.length > 1 ? "es" : ""}`);
if (refactor.items.length > 0) summaryParts.push(`${refactor.items.length} improvement${refactor.items.length > 1 ? "s" : ""}`);
if (chore.items.length > 0) summaryParts.push(`${chore.items.length} maintenance update${chore.items.length > 1 ? "s" : ""}`);
if (other.items.length > 0) summaryParts.push(`${other.items.length} other change${other.items.length > 1 ? "s" : ""}`);

let summaryLine = "";
for (let i = 0; i < summaryParts.length; i++) {
  if (i === 0) {
    summaryLine = summaryParts[i];
  } else if (i === summaryParts.length - 1) {
    summaryLine += `, and ${summaryParts[i]}`;
  } else {
    summaryLine += `, ${summaryParts[i]}`;
  }
}

const fromLabel = fromRef || "the beginning";

// ─── Output ─────────────────────────────────────────────────────────────────
let output = `## What's new\n\n`;
output += `This release includes **${total} changes** since ${fromLabel}: ${summaryLine}.\n\n`;

// Include hand-written release notes if provided
if (releaseNotesPath && fs.existsSync(releaseNotesPath)) {
  output += fs.readFileSync(releaseNotesPath, "utf8");
  output += "\n";
}

output += "---\n\n";

// Output detailed sections
for (const bucket of [feat, fix, refactor, chore, other]) {
  if (bucket.items.length > 0) {
    output += `### ${bucket.label}\n\n`;
    for (const item of bucket.items) {
      output += `- ${item.subject} (\`${item.hash}\`)\n`;
    }
    output += "\n";
  }
}

process.stdout.write(output);
