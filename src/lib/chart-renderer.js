"use strict";

/**
 * Inline JavaScript for the interactive canvas FPS charts in the HTML report.
 * Rendered as a <script> block inside the report HTML.
 */

function getChartScript(flowsByPlatform) {
  return `
<script>
var FLOWS_BY_PLATFORM = ${JSON.stringify(flowsByPlatform)};
var CHART_H = 400;
var padding = { top: 20, right: 20, bottom: 140, left: 50 };
var rendered = {};

function getEventColor(type) {
  var colors = { step: '#c4b5fd', navigation: '#3b82f6', custom: '#8b5cf6' };
  return colors[type] || '#6b7280';
}

// Tab switching
document.querySelectorAll('.tab-btn').forEach(function(btn) {
  btn.addEventListener('click', function() {
    var plat = btn.dataset.platform;
    document.querySelectorAll('.tab-btn').forEach(function(b) { b.classList.remove('active'); });
    btn.classList.add('active');
    document.querySelectorAll('.platform-tab').forEach(function(tab) {
      tab.style.display = tab.dataset.platform === plat ? '' : 'none';
    });
  });
});

// Toggle rows
document.querySelectorAll('.flow-row:not(.no-expand)').forEach(function(row) {
  row.addEventListener('click', function() {
    var plat = row.dataset.platform;
    var idx = parseInt(row.dataset.idx);
    var detail = document.querySelector('.detail-row[data-platform="' + plat + '"][data-idx="' + idx + '"]');
    var arrow = row.querySelector('.arrow');
    if (!detail) return;
    var key = plat + '-' + idx;
    if (detail.style.display === 'none') {
      detail.style.display = 'table-row';
      if (arrow) arrow.style.transform = 'rotate(90deg)';
      if (!rendered[key]) { drawFlowChart(plat, idx); rendered[key] = true; }
    } else {
      detail.style.display = 'none';
      if (arrow) arrow.style.transform = 'rotate(0deg)';
    }
  });
});

function drawFlowChart(platform, idx) {
  var data = FLOWS_BY_PLATFORM[platform][idx];
  if (!data || data.timestamps.length === 0) return;

  var canvas = document.getElementById('chart-' + platform + '-' + idx);
  var ctx = canvas.getContext('2d');
  var dpr = window.devicePixelRatio || 1;

  var rect = canvas.parentElement.getBoundingClientRect();
  var canvasW = rect.width;
  canvas.width = canvasW * dpr;
  canvas.height = CHART_H * dpr;
  canvas.style.height = CHART_H + 'px';
  ctx.scale(dpr, dpr);

  var chartW = canvasW - padding.left - padding.right;
  var chartH = CHART_H - padding.top - padding.bottom;
  var minTime = data.timestamps[0] || 0;
  var maxTime = Math.max.apply(null, data.timestamps.concat([1]));
  var timeSpan = maxTime - minTime || 1;
  var maxFps = data.targetFps + 5;

  function xPos(t) { return padding.left + ((t - minTime) / timeSpan) * chartW; }
  function yPos(fps) { return padding.top + chartH - (fps / maxFps) * chartH; }

  // Background
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, canvasW, CHART_H);

  // Grid
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 0.5;
  for (var fps = 0; fps <= maxFps; fps += 15) {
    ctx.beginPath(); ctx.moveTo(padding.left, yPos(fps)); ctx.lineTo(canvasW - padding.right, yPos(fps)); ctx.stroke();
    ctx.fillStyle = '#64748b'; ctx.font = '11px sans-serif'; ctx.textAlign = 'right';
    ctx.fillText(fps + ' fps', padding.left - 8, yPos(fps) + 4);
  }

  // Time labels
  var timeStep = Math.max(1, Math.ceil(timeSpan / 10));
  for (var t = Math.ceil(minTime); t <= maxTime; t += timeStep) {
    ctx.fillStyle = '#64748b'; ctx.font = '11px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(t.toFixed(0) + 's', xPos(t), CHART_H - padding.bottom + 18);
  }

  // Step markers
  var labelSlots = [];
  var allMarkers = data.steps
    .filter(function(s) { return s.timestamp >= minTime - 0.5 && s.timestamp <= maxTime + 0.5; })
    .map(function(s) { return { t: s.timestamp, type: 'step', label: s.label }; });
  allMarkers.forEach(function(m) {
    var x = xPos(m.t);
    var color = getEventColor(m.type);
    ctx.strokeStyle = color + '50'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(x, padding.top); ctx.lineTo(x, CHART_H - padding.bottom); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.moveTo(x, padding.top - 2); ctx.lineTo(x + 4, padding.top + 3); ctx.lineTo(x, padding.top + 8); ctx.lineTo(x - 4, padding.top + 3); ctx.closePath(); ctx.fill();
    var tooClose = labelSlots.some(function(lx) { return Math.abs(lx - x) < 40; });
    if (!tooClose) {
      labelSlots.push(x);
      ctx.save(); ctx.translate(x, CHART_H - padding.bottom + 28); ctx.rotate(-Math.PI / 4);
      ctx.fillStyle = color + 'cc'; ctx.font = '10px sans-serif'; ctx.textAlign = 'right';
      ctx.fillText(m.label, 0, 0); ctx.restore();
    }
  });

  // Area fills
  function drawArea(ts, ys, color) {
    if (ts.length === 0) return;
    ctx.fillStyle = color + '12';
    ctx.beginPath(); ctx.moveTo(xPos(ts[0]), yPos(0));
    for (var i = 0; i < ts.length; i++) ctx.lineTo(xPos(ts[i]), yPos(ys[i]));
    ctx.lineTo(xPos(ts[ts.length - 1]), yPos(0)); ctx.closePath(); ctx.fill();
  }
  drawArea(data.timestamps, data.jsFps, '#3b82f6');
  drawArea(data.timestamps, data.uiFps, '#10b981');

  // Lines
  function drawLine(ts, ys, color) {
    if (ts.length === 0) return;
    ctx.strokeStyle = color; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(xPos(ts[0]), yPos(ys[0]));
    for (var i = 1; i < ts.length; i++) ctx.lineTo(xPos(ts[i]), yPos(ys[i]));
    ctx.stroke();
  }
  drawLine(data.timestamps, data.jsFps, '#3b82f6');
  drawLine(data.timestamps, data.uiFps, '#10b981');

  // Setup hover
  setupFlowHover(platform, idx, data, canvasW, chartW, chartH, minTime, maxTime, maxFps);
}

function setupFlowHover(platform, idx, data, canvasW, chartW, chartH, minTime, maxTime, maxFps) {
  var canvas = document.getElementById('chart-' + platform + '-' + idx);
  var tooltip = document.getElementById('tooltip-' + platform + '-' + idx);
  var crosshair = document.getElementById('crosshair-' + platform + '-' + idx);
  var timeSpan = maxTime - minTime || 1;

  function xPos(t) { return padding.left + ((t - minTime) / timeSpan) * chartW; }
  function tFromX(x) { return minTime + ((x - padding.left) / chartW) * timeSpan; }

  function nearestSample(t) {
    var best = 0, bestDist = Infinity;
    for (var i = 0; i < data.timestamps.length; i++) {
      var d = Math.abs(data.timestamps[i] - t);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    return best;
  }

  var allMarkers = data.steps.map(function(s) { return { t: s.timestamp, type: 'step', label: s.label }; });

  canvas.addEventListener('mousemove', function(e) {
    var rect = canvas.getBoundingClientRect();
    var mx = e.clientX - rect.left;
    var my = e.clientY - rect.top;

    if (mx < padding.left || mx > canvasW - padding.right || my < padding.top || my > CHART_H - padding.bottom) {
      tooltip.style.display = 'none'; crosshair.style.display = 'none'; return;
    }

    var t = tFromX(mx);
    var i = nearestSample(t);

    crosshair.style.display = 'block';
    crosshair.style.left = xPos(data.timestamps[i]) + 'px';
    crosshair.style.top = padding.top + 'px';
    crosshair.style.height = chartH + 'px';

    var html = '<div class="tt-time">' + data.timestamps[i].toFixed(2) + 's</div>';
    html += '<div class="tt-js">JS: <b>' + data.jsFps[i].toFixed(1) + '</b> fps</div>';
    html += '<div class="tt-ui">UI: <b>' + data.uiFps[i].toFixed(1) + '</b> fps</div>';

    var nearby = allMarkers.filter(function(m) { return Math.abs(m.t - data.timestamps[i]) < 0.15; });
    if (nearby.length > 0) {
      html += '<div class="tt-event">';
      nearby.forEach(function(m) { html += '<div class="tt-event-item" style="color:' + getEventColor(m.type) + '">' + m.label + '</div>'; });
      html += '</div>';
    }

    tooltip.innerHTML = html;
    tooltip.style.display = 'block';

    var tx = xPos(data.timestamps[i]) + 16;
    var tw = tooltip.offsetWidth;
    if (tx + tw > canvasW - 10) tx = xPos(data.timestamps[i]) - tw - 16;
    var ty = my - 20;
    if (ty < 0) ty = 0;
    if (ty + tooltip.offsetHeight > CHART_H) ty = CHART_H - tooltip.offsetHeight;
    tooltip.style.left = tx + 'px';
    tooltip.style.top = ty + 'px';
  });

  canvas.addEventListener('mouseleave', function() {
    tooltip.style.display = 'none'; crosshair.style.display = 'none';
  });
}

// Resize handler
window.addEventListener('resize', function() {
  Object.keys(rendered).forEach(function(key) {
    var parts = key.split('-');
    var platform = parts[0];
    var idx = parseInt(parts[1]);
    rendered[key] = false;
    drawFlowChart(platform, idx);
    rendered[key] = true;
  });
});
</script>`;
}

module.exports = { getChartScript };
