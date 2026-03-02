#!/usr/bin/env node
"use strict";

/**
 * init.js
 *
 * Scaffold maestro-perf-pipeline config and shell templates into a project.
 *
 * Usage:
 *   maestro-perf init --dir ./maestro --app-id com.example.myapp
 */

const fs = require("fs");
const path = require("path");

// ─── CLI arg parsing ────────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--help" || key === "-h") {
      console.log("Usage: maestro-perf init --dir <path> --app-id <bundle-id>");
      console.log("\nOptions:");
      console.log("  --dir       Target directory for maestro config (default: ./maestro)");
      console.log("  --app-id    Your app's bundle identifier");
      process.exit(0);
    }
    if (key.startsWith("--") && i + 1 < argv.length) args[key.slice(2)] = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv);
const targetDir = path.resolve(args.dir || "./maestro");
const appId = args["app-id"] || "__APP_ID__";

// ─── Find templates directory ───────────────────────────────────────────────
const templatesDir = path.join(__dirname, "../../templates");

if (!fs.existsSync(templatesDir)) {
  console.error("Templates directory not found. Is maestro-perf-pipeline installed correctly?");
  process.exit(1);
}

// ─── Copy helpers ───────────────────────────────────────────────────────────
function copyFile(src, dest, replacements = {}) {
  let content = fs.readFileSync(src, "utf8");
  for (const [placeholder, value] of Object.entries(replacements)) {
    content = content.replace(new RegExp(placeholder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), value);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content);

  // Preserve executable bit for shell scripts
  if (src.endsWith(".sh")) {
    fs.chmodSync(dest, 0o755);
  }
}

// ─── Scaffold ───────────────────────────────────────────────────────────────
console.log(`  Initializing maestro-perf-pipeline in ${targetDir}`);
console.log(`  App ID: ${appId}`);
console.log("");

const replacements = { __APP_ID__: appId };

// Config file
const configDest = path.join(targetDir, "maestro-pipeline.config.js");
if (fs.existsSync(configDest)) {
  console.log(`  SKIP: ${path.relative(process.cwd(), configDest)} (already exists)`);
} else {
  copyFile(
    path.join(templatesDir, "maestro-pipeline.config.js"),
    configDest,
    replacements
  );
  console.log(`  CREATE: ${path.relative(process.cwd(), configDest)}`);
}

// Shell scripts
const scripts = ["run-e2e.sh", "release.sh", "prep-release.sh"];
const scriptsDir = path.join(targetDir, "scripts");

for (const script of scripts) {
  const dest = path.join(scriptsDir, script);
  if (fs.existsSync(dest)) {
    console.log(`  SKIP: ${path.relative(process.cwd(), dest)} (already exists)`);
  } else {
    copyFile(path.join(templatesDir, "scripts", script), dest, replacements);
    console.log(`  CREATE: ${path.relative(process.cwd(), dest)}`);
  }
}

// Create reports and baselines directories
for (const dir of ["reports", "baselines"]) {
  const dirPath = path.join(targetDir, dir);
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
    console.log(`  CREATE: ${path.relative(process.cwd(), dirPath)}/`);
  }
}

// .gitignore for reports
const gitignoreDest = path.join(targetDir, "reports", ".gitignore");
if (!fs.existsSync(gitignoreDest)) {
  fs.writeFileSync(gitignoreDest, "*\n!.gitignore\n");
  console.log(`  CREATE: ${path.relative(process.cwd(), gitignoreDest)}`);
}

console.log("");
console.log("  Done! Next steps:");
console.log(`  1. Edit ${path.relative(process.cwd(), configDest)} with your project settings`);
console.log("  2. Add your Maestro YAML flows");
console.log(`  3. Run: bash ${path.relative(process.cwd(), path.join(scriptsDir, "run-e2e.sh"))}`);
