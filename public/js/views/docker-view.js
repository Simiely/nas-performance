// Docker 视图纯函数：只做状态归类、排序、摘要与行文案计算，不触碰 DOM，可在 Node 单测。
import { num, fmtBytes } from "../format.js";

export function normalizeHiddenNames(rawHidden) {
  return Array.from(new Set((Array.isArray(rawHidden) ? rawHidden : []).filter((x) => typeof x === "string" && x.length > 0)));
}

export function dockerStateMeta(c) {
  if (c.state === "running") {
    if (c.health === "unhealthy") return { dot: "bad", label: "异常", cls: "bad" };
    if (c.health === "starting") return { dot: "warn", label: "检测中", cls: "warn" };
    if (c.health === "healthy") return { dot: "", label: "健康", cls: "" };
    return { dot: "", label: "运行中", cls: "" };
  }
  if (c.state === "restarting") return { dot: "warn", label: "重启中", cls: "warn" };
  if (c.state === "paused") return { dot: "warn", label: "已暂停", cls: "warn" };
  if (c.state === "exited" || c.state === "dead") return { dot: "off", label: "已停止", cls: "off" };
  if (c.state === "created") return { dot: "off", label: "已创建", cls: "off" };
  return { dot: "off", label: c.state || "未知", cls: "off" };
}

export function dockerMetricsHtml(c) {
  if (c.state !== "running") return `<span class="docker-metrics muted">未运行，不采样</span>`;
  if (!c.statsAvailable) return `<span class="docker-metrics muted">性能采样中</span>`;
  const cpu = num(c.cpuPct);
  const mem = num(c.memBytes);
  const limit = num(c.memLimitBytes);
  const parts = [
    `<span>CPU <b>${cpu === null ? "--" : `${cpu.toFixed(1)}%`}</b></span>`,
    `<span>内存 <b>${mem === null ? "--" : fmtBytes(mem)}</b></span>`,
  ];
  if (limit !== null) {
    const memPct = num(c.memPct);
    parts.push(`<span class="docker-limit">上限 ${fmtBytes(limit)}${memPct === null ? "" : ` · ${memPct.toFixed(0)}%`}</span>`);
  }
  return `<span class="docker-metrics">${parts.join("")}</span>`;
}

export function dockerSortItems(items, sort) {
  const list = items.slice();
  const byName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""), "zh-CN");
  if (sort === "name") return list.sort(byName);
  if (sort === "cpu") {
    return list.sort((a, b) => ((num(b.cpuPct) ?? -1) - (num(a.cpuPct) ?? -1)) || byName(a, b));
  }
  if (sort === "mem") {
    return list.sort((a, b) => ((num(b.memBytes) ?? -1) - (num(a.memBytes) ?? -1)) || byName(a, b));
  }
  return list;
}

export function dockerRowTitle(c) {
  return [
    `${c.name}${c.image ? ` · ${c.image}` : ""}`,
    c.status || c.state,
    c.state === "running" && c.statsAvailable
      ? `CPU ${num(c.cpuPct) === null ? "--" : `${c.cpuPct.toFixed(1)}%`} · 内存 ${num(c.memBytes) === null ? "--" : fmtBytes(c.memBytes)}`
      : "",
    num(c.netRxBytes) !== null && num(c.netTxBytes) !== null
      ? `网络累计 ↓ ${fmtBytes(c.netRxBytes)} ↑ ${fmtBytes(c.netTxBytes)}`
      : "",
  ].filter(Boolean).join(" · ");
}

export function buildDockerView(docker, rawHidden, sort) {
  const hiddenNames = normalizeHiddenNames(rawHidden);
  const hiddenSet = new Set(hiddenNames);
  const available = !!(docker && docker.available !== false);
  const items = available && Array.isArray(docker.items) ? docker.items : [];
  const total = available ? (num(docker.total) ?? items.length) : null;
  const running = available ? (num(docker.running) ?? items.filter((c) => c.state === "running").length) : null;
  const base = { available, hiddenNames, hiddenSet, items, total, running, visibleItems: [] };

  if (!available) {
    return {
      ...base,
      emptyKind: "unavailable",
      stateText: "不可用", stateCls: "idle",
      subText: "Docker 只读代理未连接",
      sheetSubText: "只读代理未连接",
      tileAria: "Docker 健康：只读代理未连接，点击查看详情",
      noteText: "经 docker-socket-proxy 只读读取全部容器；当前代理不可用",
      missingStats: 0,
    };
  }
  if (!items.length) {
    return {
      ...base,
      emptyKind: "none",
      stateText: "无容器", stateCls: "idle",
      subText: "暂无 Docker 容器",
      sheetSubText: "0 / 0 运行中 · 暂无容器",
      tileAria: "Docker 健康：暂无 Docker 容器，点击查看详情",
      noteText: "经只读 Docker 代理读取全部容器状态与 CPU / 内存占用",
      missingStats: 0,
    };
  }

  const visibleItems = dockerSortItems(items.filter((c) => !hiddenSet.has(c.name)), sort);
  const unhealthy = visibleItems.filter((c) => c.state === "running" && c.health === "unhealthy").length;
  const pending = visibleItems.filter((c) => c.state === "running" && c.health === "starting").length;
  const stopped = visibleItems.filter((c) => c.state !== "running").length;
  const rawPending = num(docker.pending) ?? items.filter((c) => c.state === "running" && c.health === "starting").length;
  const rawStopped = num(docker.stopped) ?? Math.max(0, (total ?? items.length) - (running ?? 0));

  let stateText = "健康";
  let stateCls = "";
  if (unhealthy > 0) { stateText = `${unhealthy} 异常`; stateCls = "bad"; }
  else if (pending > 0) { stateText = `${pending} 检测中`; stateCls = "warn"; }
  else if (stopped > 0) { stateText = `${stopped} 未运行`; stateCls = "warn"; }

  const subParts = [];
  if (rawStopped > 0) subParts.push(`${rawStopped} 未运行`);
  if (rawPending > 0) subParts.push(`${rawPending} 检测中`);
  if (!subParts.length) subParts.push(unhealthy > 0 ? "其余运行中" : "全部正常");
  const subText = subParts.join(" · ");

  const missingStats = visibleItems.filter((c) => c.state === "running" && !c.statsAvailable).length;
  const hiddenSuffix = hiddenNames.length ? ` · 已隐藏 ${hiddenNames.length} 个` : "";
  const noteText = (missingStats > 0
    ? `经只读代理读取；${missingStats} 个运行中容器性能暂不可用`
    : "经只读代理读取全部容器；CPU 为整机占比，内存为已用减去缓存") + hiddenSuffix;

  return {
    ...base,
    visibleItems,
    emptyKind: visibleItems.length ? "list" : "all-hidden",
    stateText, stateCls,
    subText,
    sheetSubText: `${running ?? 0} / ${total ?? 0} 运行中 · ${subText}`,
    tileAria: `Docker 健康：${stateText}，${running ?? 0} / ${total ?? 0} 运行中，${subText}，点击查看容器列表`,
    noteText,
    missingStats,
    hiddenSuffix,
    unhealthy, pending, stopped, rawPending, rawStopped,
  };
}
