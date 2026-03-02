#!/usr/bin/env node
"use strict";

/**
 * Extract step markers from Maestro commands JSON.
 *
 * Usage: maestro-perf extract-steps <commands-json> <output-file>
 *
 * Reads a Maestro commands-*.json file and produces a timestamped
 * step-markers file for perf report overlays.
 */

const fs = require("fs");

const commandsFile = process.argv[2];
const outputFile = process.argv[3];

if (!commandsFile || !outputFile) {
  console.error("Usage: maestro-perf extract-steps <commands-json> <output-file>");
  process.exit(1);
}

const commands = JSON.parse(fs.readFileSync(commandsFile, "utf8"));

// Sort by sequence number for chronological order
commands.sort(
  (a, b) => (a.metadata?.sequenceNumber || 0) - (b.metadata?.sequenceNumber || 0)
);

const lines = [];

for (const cmd of commands) {
  const meta = cmd.metadata || {};
  if (meta.status !== "COMPLETED") continue;

  const ts = meta.timestamp;
  const c = cmd.command || {};

  // Skip internal/noise commands
  if (c.applyConfigurationCommand || c.defineVariablesCommand) continue;

  // runFlow — subflow boundaries are implicit from their contents
  if (c.runFlowCommand) continue;

  // Launch app
  if (c.launchAppCommand) {
    lines.push(`${ts} launch app`);
    continue;
  }

  // Tap
  if (c.tapOnElement) {
    const target = c.tapOnElement.selector?.textRegex || "?";
    lines.push(`${ts} tap: ${target}`);
    continue;
  }

  // Input text
  if (c.inputTextCommand) {
    const text = c.inputTextCommand.text || "";
    // Mask sensitive-looking values
    const display = text.length <= 6 ? text : text.slice(0, 3) + "...";
    lines.push(`${ts} input: ${display}`);
    continue;
  }

  // Assert visible
  if (c.assertConditionCommand) {
    const visible = c.assertConditionCommand.condition?.visible || {};
    const text = visible.textRegex || "";
    if (text) {
      // Truncate long regex patterns
      const display = text.length <= 40 ? text : text.slice(0, 37) + "...";
      lines.push(`${ts} assert: ${display}`);
    }
    continue;
  }

  // Swipe
  if (c.swipeCommand) {
    const direction = c.swipeCommand.direction || "?";
    lines.push(`${ts} swipe ${direction}`);
    continue;
  }

  // Open link / deep link
  if (c.openLinkCommand) {
    const link = c.openLinkCommand.link || "";
    // Show just the path part for readability
    const pathPart = link.includes("://") ? link.split("://")[1] : link;
    lines.push(`${ts} deeplink: ${pathPart}`);
    continue;
  }

  // Hide keyboard
  if (c.hideKeyboardCommand) {
    lines.push(`${ts} hide keyboard`);
    continue;
  }

  // Erase text
  if (c.eraseTextCommand) {
    lines.push(`${ts} erase text`);
    continue;
  }

  // Screenshot
  if (c.takeScreenshotCommand) {
    const name = c.takeScreenshotCommand.path || "screenshot";
    lines.push(`${ts} screenshot: ${name}`);
    continue;
  }

  // Wait / extendedWaitUntil
  if (c.waitForAnimationToEndCommand || c.waitUntilVisibleCommand) {
    lines.push(`${ts} wait`);
    continue;
  }
}

fs.writeFileSync(outputFile, lines.join("\n") + "\n");
console.log(`  Extracted ${lines.length} step markers`);
