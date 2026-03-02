"use strict";

/**
 * HTML report skeleton — CSS, layout, tab structure.
 */

function getCSS() {
  return `<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0f172a; color: #e2e8f0; padding: 24px; }
  .container { max-width: 1200px; margin: 0 auto; }
  h1 { font-size: 24px; margin-bottom: 8px; color: #f8fafc; }
  .subtitle { color: #94a3b8; font-size: 14px; margin-bottom: 24px; }
  .tab-bar { display: flex; gap: 4px; margin-bottom: 24px; background: #1e293b; border-radius: 10px; padding: 4px; width: fit-content; }
  .tab-btn { background: transparent; border: none; color: #94a3b8; padding: 8px 20px; border-radius: 8px; font-size: 14px; font-weight: 600; cursor: pointer; transition: all .15s; }
  .tab-btn:hover { color: #e2e8f0; }
  .tab-btn.active { background: #334155; color: #f8fafc; }
  .global-score-bar { display: flex; gap: 16px; margin-bottom: 24px; }
  .global-score-card { flex: 1; display: flex; align-items: center; gap: 20px; background: #1e293b; border-radius: 12px; padding: 20px 24px; }
  .global-score-card .plat-name { font-size: 12px; color: #94a3b8; text-transform: uppercase; letter-spacing: 1px; font-weight: 600; }
  .global-score-card .plat-score { font-size: 48px; font-weight: 800; line-height: 1; }
  .global-score-card .plat-status { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 4px; }
  .global-score-card .plat-meta { font-size: 12px; color: #64748b; margin-top: 2px; }
  table { border-collapse: collapse; width: 100%; }
  th { padding: 10px 8px; text-align: center; color: #64748b; font-weight: 500; font-size: 12px; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 2px solid #1e293b; }
  th:first-child { text-align: left; }
  .flow-row:hover { background: #1e293b; }
  canvas { width: 100%; display: block; }
  .tt-time { color: #94a3b8; font-size: 11px; margin-bottom: 4px; }
  .tt-js { color: #3b82f6; }
  .tt-ui { color: #10b981; }
  .tt-event { margin-top: 6px; padding-top: 6px; border-top: 1px solid #334155; }
  .tt-event-item { font-size: 11px; }
  .footer { text-align: center; color: #64748b; font-size: 12px; margin-top: 24px; }
</style>`;
}

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function scoreColor(s, minScore) {
  if (s >= 85) return "#22c55e";
  if (s >= minScore) return "#eab308";
  return "#ef4444";
}

function deltaBadge(d) {
  if (d === null) return '<span style="color:#64748b">--</span>';
  const sign = d >= 0 ? "+" : "";
  const c = d >= 0 ? "#22c55e" : d >= -5 ? "#eab308" : "#ef4444";
  return `<span style="color:${c};font-weight:600">${sign}${d}</span>`;
}

module.exports = { getCSS, esc, scoreColor, deltaBadge };
