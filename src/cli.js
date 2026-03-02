#!/usr/bin/env node
"use strict";

const command = process.argv[2];

const COMMANDS = {
  "extract-steps": "./commands/extract-steps.js",
  compare: "./commands/compare.js",
  report: "./commands/report.js",
  changelog: "./commands/changelog.js",
  init: "./commands/init.js",
};

if (!command || command === "--help" || command === "-h") {
  console.log("Usage: maestro-perf <command> [options]\n");
  console.log("Commands:");
  console.log("  init            Scaffold config + shell templates into a project");
  console.log("  extract-steps   Extract step markers from Maestro commands JSON");
  console.log("  compare         Compare screenshots against baselines");
  console.log("  report          Generate multi-platform release report");
  console.log("  changelog       Generate changelog from conventional commits");
  console.log("\nRun maestro-perf <command> --help for command-specific help.");
  process.exit(0);
}

if (!COMMANDS[command]) {
  console.error(`Unknown command: ${command}`);
  console.error(`Run maestro-perf --help for available commands.`);
  process.exit(1);
}

// Shift argv so the command module sees its own args starting at index 2
process.argv = [process.argv[0], process.argv[1], ...process.argv.slice(3)];
require(COMMANDS[command]);
