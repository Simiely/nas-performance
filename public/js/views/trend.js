import { $ } from "../dom.js";
import { state, MAX_POINTS } from "../store.js";
import { fmtTime, num, clamp } from "../format.js";
import { syncSheetBodyLock } from "../dialogs.js";
import { setupCanvas, drawPoint, drawSeries, AXIS_FONT, CHART_PAD_L, CHART_PAD_R } from "../chart.js";

  export function isTrendOpen() {
    const sheet = $("trendSheet");
    return !!sheet && !sheet.hidden;
  }
  function trendMetricMeta() {
    return state.trendMetric === "mem"
      ? { metric: "mem", title: "内存趋势", color: "#64d2ff", fillTop: "rgba(100,210,255,.18)", fillBottom: "rgba(100,210,255,0)" }
      : { metric: "cpu", title: "CPU 使用率趋势", color: "#5fe0d0", fillTop: "rgba(95,224,208,.18)", fillBottom: "rgba(95,224,208,0)" };
  }
  function currentTrendValue(metric) {
    if (state.history.length) return state.history[state.history.length - 1][metric];
    if (!state.lastData) return null;
    return metric === "cpu" ? num(state.lastData.cpu?.usagePct) : num(state.lastData.memory?.usagePct);
  }
  export function renderTrendSummary() {
    const meta = trendMetricMeta();
    const pts = state.history;
    const vals = pts.map((p) => p[meta.metric]).filter((v) => Number.isFinite(v));
    $("trendSheetTitle").textContent = meta.title;
    $("trendSheetSub").textContent = "最近 2 分钟 · 2 秒/次";
    const cur = currentTrendValue(meta.metric);
    $("trendValue").textContent = cur === null ? "--" : cur.toFixed(1);
    if (vals.length) {
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      $("trendAvg").textContent = `${avg.toFixed(1)}%`;
      $("trendMax").textContent = `${Math.max(...vals).toFixed(1)}%`;
      $("trendMin").textContent = `${Math.min(...vals).toFixed(1)}%`;
    } else {
      $("trendAvg").textContent = "--";
      $("trendMax").textContent = "--";
      $("trendMin").textContent = "--";
    }
    $("trendFoot").textContent = `最近 ${pts.length} / ${MAX_POINTS} 个采样点 · 2 秒/次`;
  }
  export function openTrendSheet(metric) {
    const sheet = $("trendSheet");
    if (!sheet) return;
    const next = metric === "mem" ? "mem" : "cpu";
    state.trendMetric = next;
    state.trendHoverIndex = null;
    $("trendTip").hidden = true;
    $("cpuTile").setAttribute("aria-expanded", next === "cpu" ? "true" : "false");
    $("memTile").setAttribute("aria-expanded", next === "mem" ? "true" : "false");
    renderTrendSummary();
    if (!sheet.hidden) { drawTrendChart(); return; }
    state.trendFocus = document.activeElement;
    sheet.hidden = false;
    syncSheetBodyLock();
    requestAnimationFrame(() => {
      drawTrendChart();
      const btn = $("trendCloseBtn");
      if (btn) btn.focus({ preventScroll: true });
    });
  }
  export function closeTrendSheet() {
    const sheet = $("trendSheet");
    if (!sheet || sheet.hidden) return;
    sheet.hidden = true;
    state.trendHoverIndex = null;
    $("trendTip").hidden = true;
    $("cpuTile").setAttribute("aria-expanded", "false");
    $("memTile").setAttribute("aria-expanded", "false");
    syncSheetBodyLock();
    const prev = state.trendFocus;
    state.trendFocus = null;
    if (prev && typeof prev.focus === "function") prev.focus({ preventScroll: true });
  }

  export function drawTrendChart() {
    if (!isTrendOpen()) return;
    const canvas = $("trendCanvas");
    if (!canvas) return;
    const { ctx, w, h } = setupCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    const pad = { l: CHART_PAD_L, r: CHART_PAD_R, t: 8, b: 22 };
    const cw = Math.max(1, w - pad.l - pad.r);
    const ch = Math.max(1, h - pad.t - pad.b);
    const meta = trendMetricMeta();

    ctx.font = AXIS_FONT;
    ctx.textBaseline = "middle";
    for (const val of [0, 50, 100]) {
      const y = pad.t + ch - (val / 100) * ch;
      ctx.beginPath();
      ctx.strokeStyle = val === 0 ? "rgba(235,235,245,.14)" : "rgba(235,235,245,.08)";
      ctx.lineWidth = 1;
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + cw, y);
      ctx.stroke();
      ctx.fillStyle = "rgba(235,235,245,.42)";
      ctx.textAlign = "right";
      ctx.fillText(`${val}%`, pad.l - 7, y);
    }

    const pts = state.history;
    if (!pts.length) {
      ctx.fillStyle = "rgba(235,235,245,.42)";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = AXIS_FONT;
      ctx.fillText("采集中… 2 秒后出现趋势", pad.l + cw / 2, pad.t + ch / 2);
      return;
    }
    const xAt = (i) => (pts.length === 1 ? pad.l + cw : pad.l + (i / (pts.length - 1)) * cw);
    const yAt = (v) => pad.t + ch - (clamp(v, 0, 100) / 100) * ch;
    const series = pts.map((p, i) => [xAt(i), yAt(p[meta.metric])]);
    drawSeries(ctx, series, meta.color, meta.fillTop, meta.fillBottom, pad.t, ch, true);

    if (state.trendHoverIndex !== null && pts[state.trendHoverIndex]) {
      const p = pts[state.trendHoverIndex];
      const x = xAt(state.trendHoverIndex);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = "rgba(235,235,245,.22)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ch);
      ctx.stroke();
      ctx.restore();
      drawPoint(ctx, x, yAt(p[meta.metric]), meta.color);
    } else {
      const last = pts[pts.length - 1];
      drawPoint(ctx, xAt(pts.length - 1), yAt(last[meta.metric]), meta.color);
    }

    ctx.font = AXIS_FONT;
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "rgba(235,235,245,.4)";
    ctx.textAlign = "left";
    ctx.fillText(fmtTime(pts[0].t), pad.l, h - 4);
    ctx.textAlign = "right";
    ctx.fillText(fmtTime(pts[pts.length - 1].t), pad.l + cw, h - 4);
  }

  function hideTrendTip() {
    const tip = $("trendTip");
    if (!tip) return;
    state.trendHoverIndex = null;
    tip.hidden = true;
    if (isTrendOpen()) drawTrendChart();
  }
  function showTrendTipAt(clientX, clientY) {
    if (!isTrendOpen()) return;
    const canvas = $("trendCanvas");
    const tip = $("trendTip");
    const pts = state.history;
    if (!canvas || !tip || !pts.length) return;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const cw = Math.max(1, rect.width - CHART_PAD_L - CHART_PAD_R);
    const rel = clamp((x - CHART_PAD_L) / cw, 0, 1);
    const idx = clamp(Math.round(rel * (pts.length - 1)), 0, pts.length - 1);
    const meta = trendMetricMeta();
    state.trendHoverIndex = idx;
    drawTrendChart();
    const p = pts[idx];
    tip.innerHTML = `<div class="t-time">${fmtTime(p.t)}</div><div><span class="t-${meta.metric}">${meta.metric === "cpu" ? "CPU" : "内存"}</span> <b>${p[meta.metric].toFixed(1)}%</b></div>`;
    tip.hidden = false;
    const tw = tip.offsetWidth || 96;
    const th = tip.offsetHeight || 52;
    let left = x + 12;
    if (left + tw > rect.width - 4) left = x - tw - 12;
    left = clamp(left, 4, Math.max(4, rect.width - tw - 4));
    const top = clamp(clientY - rect.top - th - 8, 4, Math.max(4, rect.height - th - 4));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }
  export function initTrendHover() {
    const canvas = $("trendCanvas");
    if (!canvas) return;
    canvas.addEventListener("pointermove", (ev) => {
      if (ev.pointerType === "touch") return;
      showTrendTipAt(ev.clientX, ev.clientY);
    });
    canvas.addEventListener("pointerleave", (ev) => {
      if (ev.pointerType === "touch") return;
      hideTrendTip();
    });
    canvas.addEventListener("pointercancel", hideTrendTip);
  }
