import { $ } from "./dom.js";
import { state, MAX_POINTS } from "./store.js";
import { num } from "./format.js";
import { renderNotices } from "./views/notices.js";
import { renderCpu, renderMemory, renderUptime } from "./views/vitals.js";
import { renderToolsCard, renderMoreInfo } from "./views/more.js";
import { renderDocker } from "./views/docker.js";
import { renderNetwork } from "./views/network.js";
import { renderThermal } from "./views/thermal.js";
import { isTrendOpen, renderTrendSummary, drawTrendChart } from "./views/trend.js";

export function render(d) {
  renderNotices(d.notices, d.ignoredNoticeCount);
  const cpu = d.cpu || {};
  const mem = d.memory || {};
  const sys = d.system || {};
  const net = d.network || {};
  const tools = d.tools || {};
  const thermal = d.thermal || {};
  const smart = d.smart || {};

  const { cpuPct, cores } = renderCpu(cpu, sys);
  const { memPct } = renderMemory(mem);
  renderUptime(sys);
  renderToolsCard(tools);
  renderDocker(d.docker || {}, d.hiddenContainers || []);
  renderNetwork(net);
  renderThermal(thermal);
  renderMoreInfo({ sys, cpu, mem, smart, cores });

  // 历史趋势：只保存在内存中，弹层打开时实时绘制
  if (cpuPct !== null && memPct !== null) {
    state.history.push({ t: d.ts || Date.now(), cpu: cpuPct, mem: memPct });
    if (state.history.length > MAX_POINTS) state.history.shift();
  }
  state.trendHoverIndex = null;
  if ($("trendTip")) $("trendTip").hidden = true;
  if (isTrendOpen()) {
    renderTrendSummary();
    drawTrendChart();
  }
}
