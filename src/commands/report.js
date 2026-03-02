#!/usr/bin/env node
"use strict";

/**
 * report.js
 *
 * Generates a multi-platform per-flow performance report with interactive
 * charts (hover, crosshair, tooltips), screenshot gallery, and platform tabs.
 *
 * Usage:
 *   maestro-perf report \
 *     --reports-dir reports/ \
 *     --baselines-dir baselines/ \
 *     --platforms ios,android \
 *     --min-score 70 \
 *     --output reports/release-report
 */

const fs = require("fs");
const path = require("path");
const { getCSS, esc, scoreColor, deltaBadge } = require("../lib/html-template");
const { getChartScript } = require("../lib/chart-renderer");

// ─── Scoring ────────────────────────────────────────────────────────────────
// Try to import from rn-perf-score (peer dep), fall back to built-in formula
let calculateScore;
try {
  calculateScore = require("rn-perf-score/scoring").calculateScore;
} catch {
  // Fallback: inline scoring formula (matches rn-perf-score exactly)
  calculateScore = null;
}

const UI_WEIGHT = 0.6;
const JS_WEIGHT = 0.4;
const AVG_SEVERITY_WEIGHT = 50;
const WORST_SEVERITY_WEIGHT = 60;
const DROPPED_FRAME_RATIO = 0.9;

function scoreSamples(flowSamples, targetFps) {
  if (flowSamples.length === 0) {
    return {
      score: 0,
      avgJsFps: 0,
      avgUiFps: 0,
      minJsFps: 0,
      minUiFps: 0,
      droppedJs: 0,
      droppedUi: 0,
    };
  }

  // Use rn-perf-score's calculateScore if available
  if (calculateScore) {
    const result = calculateScore(flowSamples, targetFps);
    return {
      score: result.score,
      avgJsFps: result.avgJsFps,
      avgUiFps: result.avgUiFps,
      minJsFps: result.minJsFps,
      minUiFps: result.minUiFps,
      droppedJs: result.droppedFramesJs,
      droppedUi: result.droppedFramesUi,
    };
  }

  // Fallback: inline formula
  let sumJs = 0, sumUi = 0, minJs = Infinity, minUi = Infinity;
  let droppedJs = 0, droppedUi = 0;
  let worstJsSev = 0, worstUiSev = 0, sumJsSev = 0, sumUiSev = 0;

  for (const s of flowSamples) {
    const js = s.jsFps ?? targetFps, ui = s.uiFps ?? targetFps;
    sumJs += js;
    sumUi += ui;
    if (js < minJs) minJs = js;
    if (ui < minUi) minUi = ui;
    if (js < targetFps * DROPPED_FRAME_RATIO) droppedJs++;
    if (ui < targetFps * DROPPED_FRAME_RATIO) droppedUi++;
    const jsSev = Math.max(0, 1 - js / targetFps);
    const uiSev = Math.max(0, 1 - ui / targetFps);
    sumJsSev += jsSev;
    sumUiSev += uiSev;
    if (jsSev > worstJsSev) worstJsSev = jsSev;
    if (uiSev > worstUiSev) worstUiSev = uiSev;
  }

  const n = flowSamples.length;
  const avgJs = sumJs / n, avgUi = sumUi / n;
  const base = (avgJs / targetFps) * 100 * JS_WEIGHT + (avgUi / targetFps) * 100 * UI_WEIGHT;
  const avgSev = (sumJsSev / n) * JS_WEIGHT + (sumUiSev / n) * UI_WEIGHT;
  const worstSev = worstJsSev * JS_WEIGHT + worstUiSev * UI_WEIGHT;
  const penalty = avgSev * AVG_SEVERITY_WEIGHT + worstSev * WORST_SEVERITY_WEIGHT;

  return {
    score: Math.max(0, Math.round(base - penalty)),
    avgJsFps: fmtFps(avgJs),
    avgUiFps: fmtFps(avgUi),
    minJsFps: minJs === Infinity ? 0 : fmtFps(minJs),
    minUiFps: minUi === Infinity ? 0 : fmtFps(minUi),
    droppedJs,
    droppedUi,
  };
}

// ─── CLI arg parsing ────────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--help" || key === "-h") {
      console.log("Usage: maestro-perf report --reports-dir <path> --platforms <ios,android> [options]");
      console.log("  --baselines-dir <path>   Baselines directory for delta comparison");
      console.log("  --min-score <N>          Minimum passing score (default: 70)");
      console.log("  --output <path>          Output base path (default: release-report)");
      console.log("  --override-json <path>   JSON overrides for specific flow scores");
      process.exit(0);
    }
    if (key.startsWith("--") && i + 1 < argv.length) args[key.slice(2)] = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv);
const reportsDir = args["reports-dir"];
const baselinesDir = args["baselines-dir"] || "";
const platforms = (args["platforms"] || "ios").split(",").map((p) => p.trim());
const minScore = parseInt(args["min-score"] || "70", 10);
const outputBase = args["output"] || "release-report";
const overrideJsonPath = args["override-json"] || "";

if (!reportsDir) {
  console.error(
    "Usage: maestro-perf report --reports-dir <path> --platforms <ios,android> [options]"
  );
  process.exit(1);
}

// --override-json: patch specific flow scores after calculation.
let overrides = {};
if (overrideJsonPath && fs.existsSync(overrideJsonPath)) {
  overrides = JSON.parse(fs.readFileSync(overrideJsonPath, "utf8"));
}

// ─── Shared helpers ─────────────────────────────────────────────────────────
function fmtFps(v) {
  return parseFloat(Number(v).toFixed(1));
}

function flowNameFromPath(filePath) {
  return path.basename(filePath, ".yaml");
}

// ─── Screenshots ────────────────────────────────────────────────────────────
function findScreenshots(dir) {
  const result = {};
  if (!dir || !fs.existsSync(dir)) return result;
  function walk(d, prefix) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(d, e.name), prefix + e.name + "/");
      else if (/\.(png|jpg|jpeg)$/i.test(e.name)) result[prefix + e.name] = path.join(d, e.name);
    }
  }
  walk(dir, "");
  return result;
}

function groupScreenshotsByFlow(screenshots) {
  const byFlow = {};
  for (const rp of Object.keys(screenshots).sort()) {
    const fp = rp.split("/")[0];
    if (!byFlow[fp]) byFlow[fp] = [];
    byFlow[fp].push(rp);
  }
  return byFlow;
}

function findFlowScreenshots(flowName, screenshotsByFlow) {
  for (const key of Object.keys(screenshotsByFlow)) {
    if (flowName.startsWith(key) || key.startsWith(flowName.split("-").slice(0, 2).join("-"))) {
      return screenshotsByFlow[key];
    }
  }
  return [];
}

// ─── Extract steps from commands ────────────────────────────────────────────
function extractStepsFromCommands(allTopLevel, startSeq, endSeq) {
  const steps = [];
  for (const entry of allTopLevel) {
    const seq = entry.metadata.sequenceNumber || 0;
    if (seq <= startSeq || seq >= endSeq) continue;
    const c = entry.command || entry;
    const ts = entry.metadata.timestamp;
    if (c.applyConfigurationCommand || c.defineVariablesCommand) continue;
    if (c.launchAppCommand) {
      steps.push({ ts, label: "launch app" });
    } else if (c.tapOnElement) {
      steps.push({ ts, label: `tap: ${c.tapOnElement.selector?.textRegex || "?"}` });
    } else if (c.inputTextCommand) {
      const text = c.inputTextCommand.text || "";
      steps.push({ ts, label: `input: ${text.length <= 6 ? text : text.slice(0, 3) + "..."}` });
    } else if (c.assertConditionCommand) {
      const t = c.assertConditionCommand.condition?.visible?.textRegex || "";
      if (t) steps.push({ ts, label: `assert: ${t.length <= 30 ? t : t.slice(0, 27) + "..."}` });
    } else if (c.swipeCommand) {
      steps.push({ ts, label: `swipe ${c.swipeCommand.direction || "?"}` });
    } else if (c.openLinkCommand) {
      const link = c.openLinkCommand.link || "";
      steps.push({ ts, label: `deeplink: ${link.includes("://") ? link.split("://")[1] : link}` });
    } else if (c.hideKeyboardCommand) {
      steps.push({ ts, label: "hide keyboard" });
    } else if (c.takeScreenshotCommand) {
      steps.push({ ts, label: `screenshot: ${c.takeScreenshotCommand.path || ""}` });
    } else if (c.waitForAnimationToEndCommand || c.extendedWaitUntilVisible) {
      steps.push({ ts, label: "wait" });
    }
  }
  steps.sort((a, b) => a.ts - b.ts);
  return steps;
}

// ─── Process a single platform ──────────────────────────────────────────────
function processPlatform(platform) {
  const platReports = path.join(reportsDir, platform);
  const platBaselines = baselinesDir ? path.join(baselinesDir, platform) : "";

  // Auto-discover files
  const perfDataPath = path.join(platReports, "perf-data.json");
  const commandsPathFile = path.join(platReports, "onboarding-commands-path.txt");
  const screenshotsDir = path.join(platReports, "screenshots");
  const extraResultsPath = path.join(platReports, "extra-results.json");
  const baselinePath = platBaselines ? path.join(platBaselines, "onboarding.json") : "";

  if (!fs.existsSync(perfDataPath)) {
    console.error(`  Warning: No perf data for ${platform} at ${perfDataPath}`);
    return null;
  }

  let commandsPath = "";
  if (fs.existsSync(commandsPathFile)) {
    commandsPath = fs.readFileSync(commandsPathFile, "utf8").trim();
  }
  if (!commandsPath || !fs.existsSync(commandsPath)) {
    console.error(`  Warning: No commands JSON for ${platform}`);
    return null;
  }

  // Load data
  const perfData = JSON.parse(fs.readFileSync(perfDataPath, "utf8"));
  const commands = JSON.parse(fs.readFileSync(commandsPath, "utf8"));
  const baseline =
    baselinePath && fs.existsSync(baselinePath)
      ? JSON.parse(fs.readFileSync(baselinePath, "utf8"))
      : null;
  const extraResults =
    extraResultsPath && fs.existsSync(extraResultsPath)
      ? JSON.parse(fs.readFileSync(extraResultsPath, "utf8"))
      : [];

  const targetFps = perfData.targetFps || 60;
  const samples = perfData.samples || [];

  // Segment into per-flow windows
  const flowCommands = commands
    .filter(
      (c) =>
        c.command && c.command.runFlowCommand && c.metadata && c.metadata.status === "COMPLETED"
    )
    .sort((a, b) => (a.metadata.sequenceNumber || 0) - (b.metadata.sequenceNumber || 0));

  const allTopLevel = commands
    .filter((c) => c.metadata && c.metadata.status === "COMPLETED" && c.metadata.timestamp)
    .sort((a, b) => (a.metadata.sequenceNumber || 0) - (b.metadata.sequenceNumber || 0));

  const flowWindows = flowCommands.map((fc, idx) => {
    const startSeq = fc.metadata.sequenceNumber;
    const endSeq =
      idx + 1 < flowCommands.length ? flowCommands[idx + 1].metadata.sequenceNumber : Infinity;
    const startTs = fc.metadata.timestamp;
    const endTs =
      idx + 1 < flowCommands.length
        ? flowCommands[idx + 1].metadata.timestamp
        : perfData.endTime || startTs + 120000;
    const name = flowNameFromPath(
      fc.command.runFlowCommand.sourceDescription ||
        fc.command.runFlowCommand.config?.path ||
        `flow-${idx + 1}`
    );

    const steps = extractStepsFromCommands(allTopLevel, startSeq, endSeq);
    return { name, startTs, endTs, steps };
  });

  // Score each flow
  const flowResults = flowWindows.map((fw) => {
    const flowSamples = samples.filter((s) => s.timestamp >= fw.startTs && s.timestamp < fw.endTs);
    const metrics = scoreSamples(flowSamples, targetFps);

    let baselineDelta = null;
    if (baseline && baseline.flows) {
      const bf = baseline.flows.find((b) => b.name === fw.name);
      if (bf) baselineDelta = metrics.score - bf.score;
    }

    const startTs = fw.startTs;
    const chartTimestamps = flowSamples.map((s) => fmtFps((s.timestamp - startTs) / 1000));
    const chartJs = flowSamples.map((s) => s.jsFps ?? targetFps);
    const chartUi = flowSamples.map((s) => s.uiFps ?? targetFps);
    const chartSteps = fw.steps.map((s) => ({
      timestamp: fmtFps((s.ts - startTs) / 1000),
      label: s.label,
    }));

    return {
      name: fw.name,
      ...metrics,
      passed: metrics.score >= minScore,
      baselineDelta,
      chartTimestamps,
      chartJs,
      chartUi,
      chartSteps,
    };
  });

  // Process extra flows
  for (const extra of extraResults) {
    let extraMetrics = {
      score: 0, avgJsFps: 0, avgUiFps: 0, minJsFps: 0, minUiFps: 0, droppedJs: 0, droppedUi: 0,
    };
    let chartTimestamps = [], chartJs = [], chartUi = [], chartSteps = [];

    if (extra.hasPerf && extra.perfDataPath && fs.existsSync(extra.perfDataPath)) {
      try {
        const extraPerf = JSON.parse(fs.readFileSync(extra.perfDataPath, "utf8"));
        const extraSamples = extraPerf.samples || [];
        const extraTarget = extraPerf.targetFps || 60;

        if (extraSamples.length > 0) {
          extraMetrics = scoreSamples(extraSamples, extraTarget);
          const startTs = extraSamples[0].timestamp;
          chartTimestamps = extraSamples.map((s) => fmtFps((s.timestamp - startTs) / 1000));
          chartJs = extraSamples.map((s) => s.jsFps ?? extraTarget);
          chartUi = extraSamples.map((s) => s.uiFps ?? extraTarget);
        }

        if (extra.commandsPath && fs.existsSync(extra.commandsPath)) {
          const extraCmds = JSON.parse(fs.readFileSync(extra.commandsPath, "utf8"));
          const extraTopLevel = extraCmds
            .filter((c) => c.metadata && c.metadata.status === "COMPLETED" && c.metadata.timestamp)
            .sort((a, b) => (a.metadata.sequenceNumber || 0) - (b.metadata.sequenceNumber || 0));

          const perfStartTs = extraSamples.length > 0 ? extraSamples[0].timestamp : 0;

          for (const entry of extraTopLevel) {
            const c = entry.command || entry;
            const tSec = fmtFps((entry.metadata.timestamp - perfStartTs) / 1000);
            if (c.applyConfigurationCommand || c.defineVariablesCommand) continue;
            if (tSec < chartTimestamps[0] - 0.5 || tSec > (chartTimestamps[chartTimestamps.length - 1] || 0) + 0.5) continue;
            let label = null;
            if (c.tapOnElement) label = `tap: ${c.tapOnElement.selector?.textRegex || "?"}`;
            else if (c.inputTextCommand) {
              const text = c.inputTextCommand.text || "";
              label = `input: ${text.length <= 6 ? text : text.slice(0, 3) + "..."}`;
            } else if (c.assertConditionCommand) {
              const t = c.assertConditionCommand.condition?.visible?.textRegex || "";
              if (t) label = `assert: ${t.length <= 30 ? t : t.slice(0, 27) + "..."}`;
            } else if (c.swipeCommand) label = `swipe ${c.swipeCommand.direction || "?"}`;
            else if (c.openLinkCommand) {
              const link = c.openLinkCommand.link || "";
              label = `deeplink: ${link.includes("://") ? link.split("://")[1] : link}`;
            } else if (c.hideKeyboardCommand) label = "hide keyboard";
            else if (c.takeScreenshotCommand) label = `screenshot: ${c.takeScreenshotCommand.path || ""}`;
            else if (c.eraseTextCommand) label = "erase text";
            if (label) chartSteps.push({ timestamp: tSec, label });
          }
        }
      } catch {
        /* perf data parsing failed, treat as no perf */
      }
    }

    const hasPerfData = chartTimestamps.length > 0;
    flowResults.push({
      name: extra.name,
      ...extraMetrics,
      passed: extra.passed && (hasPerfData ? extraMetrics.score >= minScore : extra.passed),
      baselineDelta: null,
      chartTimestamps,
      chartJs,
      chartUi,
      chartSteps,
      isExtraFlow: false,
    });
  }

  // Aggregate
  const scoredFlows = flowResults.filter((f) => f.chartTimestamps.length > 0);
  const overallScore =
    scoredFlows.length > 0
      ? Math.round(scoredFlows.reduce((s, f) => s + f.score, 0) / scoredFlows.length)
      : 0;
  const failedFlows = flowResults.filter((f) => !f.passed);

  // Screenshots
  const screenshots = findScreenshots(screenshotsDir);
  const screenshotsByFlow = groupScreenshotsByFlow(screenshots);

  // Chart data
  const flowChartData = flowResults.map((f) => ({
    timestamps: f.chartTimestamps,
    jsFps: f.chartJs,
    uiFps: f.chartUi,
    steps: f.chartSteps,
    targetFps,
    score: f.score,
  }));

  // Snapshot diff results (auto-discover)
  const snapshotDiffsDir = path.join(platReports, "snapshot-diffs");
  const snapshotResultsPath = path.join(snapshotDiffsDir, "snapshot-results.json");
  let snapshotResults = null;
  if (fs.existsSync(snapshotResultsPath)) {
    snapshotResults = JSON.parse(fs.readFileSync(snapshotResultsPath, "utf8"));
  }

  return {
    platform,
    flows: flowResults,
    overallScore,
    failedFlows,
    screenshots,
    screenshotsByFlow,
    flowChartData,
    targetFps,
    snapshotResults,
  };
}

// ─── Process all platforms ──────────────────────────────────────────────────
const platformData = {};
for (const plat of platforms) {
  const result = processPlatform(plat);
  if (result) platformData[plat] = result;
}

const activePlatforms = Object.keys(platformData);
if (activePlatforms.length === 0) {
  console.error("No valid platform data found. Check --reports-dir and --platforms.");
  process.exit(1);
}

// Apply overrides to specific flows
for (const [key, patch] of Object.entries(overrides)) {
  const [plat, flowName] = key.split("/");
  if (!platformData[plat]) continue;
  const flow = platformData[plat].flows.find((f) => f.name === flowName);
  if (!flow) continue;
  Object.assign(flow, patch);
  if (patch.score !== undefined) flow.passed = patch.score >= minScore;
  const scoredFlows = platformData[plat].flows.filter((f) => f.chartTimestamps.length > 0);
  platformData[plat].overallScore =
    scoredFlows.length > 0
      ? Math.round(scoredFlows.reduce((s, f) => s + f.score, 0) / scoredFlows.length)
      : 0;
  platformData[plat].failedFlows = platformData[plat].flows.filter((f) => !f.passed);
}

const globalPerfPassed = activePlatforms.every((p) => platformData[p].failedFlows.length === 0);
const globalSnapshotPassed = activePlatforms.every(
  (p) => !platformData[p].snapshotResults || platformData[p].snapshotResults.failed === 0
);
const globalAllPassed = globalPerfPassed && globalSnapshotPassed;
const allFailedFlows = activePlatforms.flatMap((p) =>
  platformData[p].failedFlows.map((f) => `${p}/${f.name}`)
);

// ─── JSON output ────────────────────────────────────────────────────────────
const jsonReport = {
  passed: globalAllPassed,
  platforms: activePlatforms,
  minScore,
  platformData: {},
  failedFlows: allFailedFlows,
  generatedAt: new Date().toISOString(),
};

for (const plat of activePlatforms) {
  const pd = platformData[plat];
  jsonReport.platformData[plat] = {
    overallScore: pd.overallScore,
    flows: pd.flows.map((f) => ({
      name: f.name,
      score: f.score,
      avgJsFps: f.avgJsFps,
      avgUiFps: f.avgUiFps,
      minJsFps: f.minJsFps,
      minUiFps: f.minUiFps,
      passed: f.passed,
      baselineDelta: f.baselineDelta,
    })),
    failedFlows: pd.failedFlows.map((f) => f.name),
    screenshots: Object.keys(pd.screenshots).sort(),
    snapshotResults: pd.snapshotResults
      ? {
          threshold: pd.snapshotResults.threshold,
          passed: pd.snapshotResults.passed,
          failed: pd.snapshotResults.failed,
          new: pd.snapshotResults.new,
          missing: pd.snapshotResults.missing,
        }
      : null,
  };
}

fs.writeFileSync(outputBase + ".json", JSON.stringify(jsonReport, null, 2));
console.log(`  JSON report: ${outputBase}.json`);

// ─── HTML output ────────────────────────────────────────────────────────────
const showTabs = activePlatforms.length > 1;

function embedImage(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return "";
  try {
    const data = fs.readFileSync(filePath);
    const ext = path.extname(filePath).slice(1) || "png";
    return `data:image/${ext};base64,${data.toString("base64")}`;
  } catch {
    return "";
  }
}

function buildFlowRows(plat) {
  const pd = platformData[plat];
  return pd.flows
    .map((f, idx) => {
      const isExtra = f.isExtraFlow;
      const hasChart = f.chartTimestamps.length > 0;
      const shots = findFlowScreenshots(f.name, pd.screenshotsByFlow);
      let gallery = "";
      if (shots.length > 0) {
        gallery = `<div style="margin-top:16px"><div style="font-size:12px;color:#94a3b8;margin-bottom:8px;font-weight:600">Screenshots</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px">${shots
          .map((rp) => {
            let src = "";
            try {
              const d = fs.readFileSync(pd.screenshots[rp]);
              src = `data:image/${path.extname(rp).slice(1)};base64,${d.toString("base64")}`;
            } catch { /* ignore */ }
            const label = path.basename(rp, path.extname(rp));
            return `<div style="text-align:center">${src ? `<img src="${src}" style="height:240px;border-radius:6px;border:1px solid #334155" />` : '<div style="width:120px;height:240px;background:#1e293b;border-radius:6px;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:11px">missing</div>'}<div style="font-size:10px;color:#64748b;margin-top:3px">${esc(label)}</div></div>`;
          })
          .join("")}</div></div>`;
      }

      const na = '<span style="color:#475569">\u2014</span>';
      const expandable = hasChart || shots.length > 0;

      return `
    <tr class="flow-row${expandable ? "" : " no-expand"}" data-platform="${plat}" data-idx="${idx}" style="border-bottom:1px solid #1e293b;${expandable ? "cursor:pointer" : ""}">
      <td style="padding:10px 8px">${expandable ? '<span class="arrow" style="color:#475569;margin-right:6px;font-size:10px;display:inline-block;transition:transform .15s">&#9654;</span>' : '<span style="margin-right:16px"></span>'}${esc(f.name)}${isExtra ? ' <span style="font-size:10px;color:#475569;background:#1e293b;padding:2px 6px;border-radius:4px;margin-left:6px">test</span>' : ""}</td>
      <td style="padding:10px 8px;text-align:center">${isExtra ? na : `<span style="color:${scoreColor(f.score, minScore)};font-weight:700;font-size:1.1em">${f.score}</span>`}</td>
      <td style="padding:10px 8px;text-align:center">${isExtra ? na : f.avgJsFps}</td>
      <td style="padding:10px 8px;text-align:center">${isExtra ? na : f.avgUiFps}</td>
      <td style="padding:10px 8px;text-align:center">${isExtra ? na : f.minJsFps}</td>
      <td style="padding:10px 8px;text-align:center">${isExtra ? na : f.minUiFps}</td>
      <td style="padding:10px 8px;text-align:center">${isExtra ? na : f.droppedJs + f.droppedUi}</td>
      <td style="padding:10px 8px;text-align:center">${isExtra ? na : deltaBadge(f.baselineDelta)}</td>
      <td style="padding:10px 8px;text-align:center">${f.passed ? '<span style="color:#22c55e">PASS</span>' : '<span style="color:#ef4444">FAIL</span>'}</td>
    </tr>
    <tr class="detail-row" data-platform="${plat}" data-idx="${idx}" style="display:none">
      <td colspan="9" style="padding:0">
        <div style="background:#0f172a;padding:16px 12px;border-bottom:2px solid #1e293b">
          ${
            hasChart
              ? `<div class="chart-wrapper" style="position:relative;background:#1e293b;border-radius:12px;padding:16px;margin-bottom:8px">
            <div style="display:flex;justify-content:flex-end;gap:16px;margin-bottom:8px;padding-right:4px">
              <div style="display:flex;align-items:center;gap:6px"><span style="display:inline-block;width:12px;height:3px;background:#3b82f6;border-radius:1px"></span><span style="font-size:11px;color:#94a3b8">JS Thread</span></div>
              <div style="display:flex;align-items:center;gap:6px"><span style="display:inline-block;width:12px;height:3px;background:#10b981;border-radius:1px"></span><span style="font-size:11px;color:#94a3b8">UI Thread</span></div>
            </div>
            <div class="chart-area" style="position:relative">
              <canvas id="chart-${plat}-${idx}"></canvas>
              <div id="crosshair-${plat}-${idx}" style="display:none;position:absolute;top:0;width:1px;background:#475569;pointer-events:none;z-index:5"></div>
              <div id="tooltip-${plat}-${idx}" style="display:none;position:absolute;pointer-events:none;background:#0f172aee;border:1px solid #334155;border-radius:8px;padding:10px 14px;font-size:12px;line-height:1.6;white-space:nowrap;z-index:10;backdrop-filter:blur(4px)"></div>
            </div>
          </div>`
              : ""
          }
          ${gallery}
        </div>
      </td>
    </tr>`;
    })
    .join("\n");
}

function buildSnapshotSection(plat) {
  const pd = platformData[plat];
  const sr = pd.snapshotResults;
  if (!sr) return "";

  const platReportsDir = path.join(reportsDir, plat);
  const snapshotDiffsDir = path.join(platReportsDir, "snapshot-diffs");
  const screenshotsDirPath = path.join(platReportsDir, "screenshots");
  const baselineScreenshotsDir = baselinesDir ? path.join(baselinesDir, plat, "screenshots") : "";

  const hasFails = sr.failed > 0;
  const statusColor = hasFails ? "#ef4444" : "#22c55e";
  const statusText = hasFails ? "FAIL" : "PASS";

  let html = `
    <div style="margin-top:32px;border-top:2px solid #1e293b;padding-top:24px">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px">
        <h3 style="font-size:16px;color:#f8fafc;margin:0">Visual Regression</h3>
        <span style="color:${statusColor};font-weight:700;font-size:13px">${statusText}</span>
      </div>
      <div style="display:flex;gap:16px;margin-bottom:20px;font-size:13px">
        <span style="color:#22c55e">${sr.passed} passed</span>
        <span style="color:${sr.failed > 0 ? "#ef4444" : "#64748b"}">${sr.failed} failed</span>
        <span style="color:${sr.new > 0 ? "#eab308" : "#64748b"}">${sr.new} new</span>
        ${sr.missing > 0 ? `<span style="color:#f97316">${sr.missing} missing</span>` : ""}
      </div>`;

  const failedResults = sr.results.filter((r) => r.status === "fail");
  if (failedResults.length > 0) {
    html += `<div style="margin-bottom:24px">`;
    for (const r of failedResults) {
      const baselineImgPath = baselineScreenshotsDir ? path.join(baselineScreenshotsDir, r.path) : "";
      const testImgPath = path.join(screenshotsDirPath, r.path);
      const diffImgPath = r.diffImage ? path.join(snapshotDiffsDir, r.diffImage) : "";

      const baselineSrc = embedImage(baselineImgPath);
      const testSrc = embedImage(testImgPath);
      const diffSrc = r.diffImage ? embedImage(diffImgPath) : "";

      const detail = r.error ? esc(r.error) : `${r.diff}% diff`;

      html += `
        <div style="margin-bottom:20px;background:#1e293b;border-radius:10px;padding:16px;border:1px solid #ef444440">
          <div style="font-size:13px;color:#f8fafc;margin-bottom:4px;font-weight:600">${esc(r.path)}</div>
          <div style="font-size:11px;color:#ef4444;margin-bottom:12px">${detail}</div>
          <div style="display:flex;gap:12px;overflow-x:auto">
            <div style="text-align:center;flex-shrink:0">
              <div style="font-size:10px;color:#94a3b8;margin-bottom:4px;font-weight:600">Baseline</div>
              ${baselineSrc ? `<img src="${baselineSrc}" style="height:300px;border-radius:6px;border:1px solid #334155" />` : '<div style="width:140px;height:300px;background:#0f172a;border-radius:6px;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:11px">missing</div>'}
            </div>
            <div style="text-align:center;flex-shrink:0">
              <div style="font-size:10px;color:#94a3b8;margin-bottom:4px;font-weight:600">Diff</div>
              ${diffSrc ? `<img src="${diffSrc}" style="height:300px;border-radius:6px;border:1px solid #ef4444" />` : '<div style="width:140px;height:300px;background:#0f172a;border-radius:6px;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:11px">N/A</div>'}
            </div>
            <div style="text-align:center;flex-shrink:0">
              <div style="font-size:10px;color:#94a3b8;margin-bottom:4px;font-weight:600">Current</div>
              ${testSrc ? `<img src="${testSrc}" style="height:300px;border-radius:6px;border:1px solid #334155" />` : '<div style="width:140px;height:300px;background:#0f172a;border-radius:6px;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:11px">missing</div>'}
            </div>
          </div>
        </div>`;
    }
    html += `</div>`;
  }

  const newResults = sr.results.filter((r) => r.status === "new");
  if (newResults.length > 0) {
    html += `
      <div style="margin-bottom:16px">
        <div style="font-size:13px;color:#eab308;margin-bottom:8px;font-weight:600">New screenshots (no baseline)</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px">`;
    for (const r of newResults) {
      const testImgPath = path.join(screenshotsDirPath, r.path);
      const src = embedImage(testImgPath);
      html += `<div style="text-align:center">${src ? `<img src="${src}" style="height:180px;border-radius:6px;border:1px solid #eab30840" />` : ""}<div style="font-size:10px;color:#64748b;margin-top:3px">${esc(r.path)}</div></div>`;
    }
    html += `</div></div>`;
  }

  html += `</div>`;
  return html;
}

function buildPlatformTab(plat) {
  const pd = platformData[plat];
  const flowRowsHtml = buildFlowRows(plat);
  const snapshotHtml = buildSnapshotSection(plat);

  return `
  <div class="platform-tab" data-platform="${plat}" style="${plat !== activePlatforms[0] ? "display:none" : ""}">
    ${pd.failedFlows.length > 0 ? `<div style="margin-bottom:16px;padding:12px;background:#3b111180;border:1px solid #ef4444;border-radius:8px"><strong style="color:#ef4444">Failed:</strong> ${pd.failedFlows.map((f) => esc(f.name)).join(", ")}</div>` : ""}

    <p style="color:#64748b;font-size:12px;margin-bottom:8px">Click a row to expand performance chart</p>
    <table>
      <thead><tr>
        <th style="text-align:left">Flow</th><th>Score</th><th>Avg JS</th><th>Avg UI</th><th>Min JS</th><th>Min UI</th><th>Dropped</th><th>Delta</th><th>Status</th>
      </tr></thead>
      <tbody>${flowRowsHtml}</tbody>
    </table>
    ${snapshotHtml}
  </div>`;
}

// Build FLOWS_BY_PLATFORM for JS
const flowsByPlatform = {};
for (const plat of activePlatforms) {
  flowsByPlatform[plat] = platformData[plat].flowChartData;
}

const tabBarHtml = showTabs
  ? `<div class="tab-bar">${activePlatforms
      .map(
        (plat, i) =>
          `<button class="tab-btn${i === 0 ? " active" : ""}" data-platform="${plat}">${plat.charAt(0).toUpperCase() + plat.slice(1)}</button>`
      )
      .join("")}</div>`
  : "";

const platformTabsHtml = activePlatforms.map((plat) => buildPlatformTab(plat)).join("\n");

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Release Report</title>
${getCSS()}
</head>
<body>
<div class="container">
  <h1>${globalAllPassed ? '<span style="color:#22c55e">PASS</span>' : '<span style="color:#ef4444">FAIL</span>'} Release Report</h1>
  <p class="subtitle">${activePlatforms.map((p) => esc(p)).join(" + ")} &middot; min score ${minScore} &middot; ${new Date().toLocaleString()}</p>

  <div class="global-score-bar">
    ${activePlatforms
      .map((plat) => {
        const pd = platformData[plat];
        const perfPassed = pd.failedFlows.length === 0;
        const snapshotPassed = !pd.snapshotResults || pd.snapshotResults.failed === 0;
        const platPassed = perfPassed && snapshotPassed;
        const totalFlows = pd.flows.length;
        const passedFlows = pd.flows.filter((f) => f.passed).length;
        const snapshotMeta = pd.snapshotResults
          ? ` \u00b7 ${pd.snapshotResults.failed > 0 ? '<span style="color:#ef4444">' + pd.snapshotResults.failed + ' snapshot regression(s)</span>' : '<span style="color:#22c55e">snapshots OK</span>'}`
          : "";
        return `<div class="global-score-card">
        <div>
          <div class="plat-name">${esc(plat)}</div>
          <div class="plat-score" style="color:${scoreColor(pd.overallScore, minScore)}">${pd.overallScore}</div>
          <div class="plat-status" style="color:${platPassed ? "#22c55e" : "#ef4444"}">${platPassed ? "PASS" : "FAIL"}</div>
        </div>
        <div class="plat-meta">${passedFlows}/${totalFlows} flows passed${snapshotMeta}</div>
      </div>`;
      })
      .join("\n    ")}
  </div>

  ${tabBarHtml}
  ${platformTabsHtml}

  <div class="footer">Generated by maestro-perf-pipeline</div>
</div>

${getChartScript(flowsByPlatform)}
</body>
</html>`;

fs.writeFileSync(outputBase + ".html", html);
console.log(`  HTML report: ${outputBase}.html`);

// ─── Exit code ──────────────────────────────────────────────────────────────
if (!globalAllPassed) {
  const reasons = [];
  if (!globalPerfPassed) {
    reasons.push(`${allFailedFlows.length} flow(s) below minimum score ${minScore}`);
  }
  if (!globalSnapshotPassed) {
    const totalSnapshotFails = activePlatforms.reduce(
      (s, p) => s + (platformData[p].snapshotResults ? platformData[p].snapshotResults.failed : 0),
      0
    );
    reasons.push(`${totalSnapshotFails} visual regression(s)`);
  }
  console.error(`\n  FAIL: ${reasons.join(", ")}`);
  process.exit(1);
}
const totalFlows = activePlatforms.reduce((s, p) => s + platformData[p].flows.length, 0);
console.log(
  `\n  All ${totalFlows} flows passed across ${activePlatforms.length} platform(s) (min: ${minScore})`
);
