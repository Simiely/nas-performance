import { $ } from "../dom.js";
import { state } from "../store.js";
import { esc, num, fmtBytes } from "../format.js";
import { setState } from "../ui.js";
import { ICON_EYE_OFF } from "../icons.js";
import { syncSheetBodyLock } from "../dialogs.js";

  function dockerStateMeta(c) {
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
  function dockerMetricsHtml(c) {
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

  function dockerSortItems(items) {
    const list = items.slice();
    const byName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""), "zh-CN");
    if (state.dockerSort === "name") return list.sort(byName);
    if (state.dockerSort === "cpu") {
      return list.sort((a, b) => ((num(b.cpuPct) ?? -1) - (num(a.cpuPct) ?? -1)) || byName(a, b));
    }
    if (state.dockerSort === "mem") {
      return list.sort((a, b) => ((num(b.memBytes) ?? -1) - (num(a.memBytes) ?? -1)) || byName(a, b));
    }
    return list;
  }

  function renderHiddenDocker(rawHidden) {
    const toggle = $("hiddenToggle");
    const countEl = $("hiddenCount");
    const wrap = $("hiddenDockerList");
    if (!toggle || !countEl || !wrap) return [];
    const names = Array.from(new Set((Array.isArray(rawHidden) ? rawHidden : []).filter((x) => typeof x === "string" && x.length > 0)));
    countEl.textContent = String(names.length);
    toggle.hidden = names.length === 0;
    if (!names.length) {
      wrap.hidden = true;
      wrap.innerHTML = "";
      toggle.setAttribute("aria-expanded", "false");
      return names;
    }
    wrap.innerHTML = `<div class="hidden-list-head">
        <span>已隐藏容器</span>
        <button class="hidden-all-btn" type="button" data-unhide-all="1">全部显示</button>
      </div>
      <div class="hidden-rows">
        ${names.map((name) => `<div class="hidden-row"><span class="hidden-name" title="${esc(name)}">${esc(name)}</span><button class="unhide-btn" type="button" data-unhide-container="${esc(name)}" aria-label="显示容器 ${esc(name)}">显示</button></div>`).join("")}
      </div>
      <p class="hidden-hint">隐藏后不再计入异常高亮与提醒；总数与未运行计数仍按全部容器统计。</p>`;
    return names;
  }

  function setDockerStateAll(text, cls) {
    setState("dockerState", text, cls);
    const modalState = $("dockerModalState");
    if (modalState) setState("dockerModalState", text, cls);
  }

  export function renderDocker(docker, rawHidden) {
    const listEl = $("dockerList");
    const sortEl = $("dockerSort");
    const hiddenNames = renderHiddenDocker(rawHidden);
    const hiddenSet = new Set(hiddenNames);
    if (sortEl) {
      sortEl.value = state.dockerSort;
      sortEl.disabled = !(docker && docker.available !== false);
    }
    const available = docker && docker.available !== false;
    const items = available && Array.isArray(docker.items) ? docker.items : [];
    const total = available ? (num(docker.total) ?? items.length) : null;
    const running = available ? (num(docker.running) ?? items.filter((c) => c.state === "running").length) : null;
    if (!available) {
      state.revealedDocker = null;
      $("dockerRun").textContent = "--";
      $("dockerTotal").textContent = "--";
      $("dockerSheetSub").textContent = "只读代理未连接";
      $("dockerTile").setAttribute("aria-label", "Docker 健康：只读代理未连接，点击查看详情");
      setDockerStateAll("不可用", "idle");
      $("dockerSub").textContent = "Docker 只读代理未连接";
      $("dockerSub").title = docker?.error || "";
      $("dockerNote").textContent = "经 docker-socket-proxy 只读读取全部容器；当前代理不可用";
      listEl.innerHTML = `<div class="empty docker-empty"><b>Docker 只读代理未连接</b><span>${esc(docker?.error || "请在 compose 中添加 docker-socket-proxy 服务")}</span></div>`;
      return;
    }
    $("dockerRun").textContent = String(running ?? 0);
    $("dockerTotal").textContent = String(total ?? 0);
    $("dockerSheetSub").textContent = `${running ?? 0} / ${total ?? 0} 运行中`;
    if (!items.length) {
      setDockerStateAll("无容器", "idle");
      $("dockerSub").textContent = "暂无 Docker 容器";
      $("dockerSub").title = "";
      $("dockerSheetSub").textContent = "0 / 0 运行中 · 暂无容器";
      $("dockerTile").setAttribute("aria-label", "Docker 健康：暂无 Docker 容器，点击查看详情");
      $("dockerNote").textContent = "经只读 Docker 代理读取全部容器状态与 CPU / 内存占用";
      listEl.innerHTML = `<div class="empty">暂无 Docker 容器</div>`;
      return;
    }
    const visibleItems = dockerSortItems(items.filter((c) => !hiddenSet.has(c.name)));
    // 状态胶囊只按未隐藏容器判定；副文案保留全部容器口径，隐藏的未运行容器不再黄字高亮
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
    setDockerStateAll(stateText, stateCls);
    const subParts = [];
    if (rawStopped > 0) subParts.push(`${rawStopped} 未运行`);
    if (rawPending > 0) subParts.push(`${rawPending} 检测中`);
    if (!subParts.length) subParts.push(unhealthy > 0 ? "其余运行中" : "全部正常");
    const subText = subParts.join(" · ");
    $("dockerSub").textContent = subText;
    $("dockerSub").title = `全部 Docker 容器 ${total ?? items.length} 个，运行中 ${running ?? 0} 个`;
    $("dockerSheetSub").textContent = `${running ?? 0} / ${total ?? 0} 运行中 · ${subText}`;
    $("dockerTile").setAttribute("aria-label", `Docker 健康：${stateText}，${running ?? 0} / ${total ?? 0} 运行中，${subText}，点击查看容器列表`);
    const missingStats = visibleItems.filter((c) => c.state === "running" && !c.statsAvailable).length;
    const hiddenSuffix = hiddenNames.length ? ` · 已隐藏 ${hiddenNames.length} 个` : "";
    $("dockerNote").textContent = (missingStats > 0
      ? `经只读代理读取；${missingStats} 个运行中容器性能暂不可用`
      : "经只读代理读取全部容器；CPU 为整机占比，内存为已用减去缓存") + hiddenSuffix;

    if (state.revealedDocker && (hiddenSet.has(state.revealedDocker) || !items.some((c) => c.name === state.revealedDocker))) {
      state.revealedDocker = null;
    }
    const activeEl = document.activeElement;
    const activeHide = activeEl && activeEl.classList && activeEl.classList.contains("row-hide-btn")
      ? activeEl.dataset.hideContainer || ""
      : "";
    if (!visibleItems.length) {
      listEl.innerHTML = `<div class="empty docker-empty"><b>全部容器已隐藏</b><span>点击上方「已隐藏 ${hiddenNames.length}」可重新显示</span></div>`;
      return;
    }
    listEl.innerHTML = visibleItems.map((c) => {
      const meta = dockerStateMeta(c);
      const isTc = c.name === "tools-center";
      const title = [
        `${c.name}${c.image ? ` · ${c.image}` : ""}`,
        c.status || c.state,
        c.state === "running" && c.statsAvailable
          ? `CPU ${num(c.cpuPct) === null ? "--" : `${c.cpuPct.toFixed(1)}%`} · 内存 ${num(c.memBytes) === null ? "--" : fmtBytes(c.memBytes)}`
          : "",
        num(c.netRxBytes) !== null && num(c.netTxBytes) !== null
          ? `网络累计 ↓ ${fmtBytes(c.netRxBytes)} ↑ ${fmtBytes(c.netTxBytes)}`
          : "",
      ].filter(Boolean).join(" · ");
      const main = `<span class="tool-main"><i class="tool-dot ${esc(meta.dot)}"></i><span class="tool-text"><span class="tool-name">${esc(c.name)}</span>${dockerMetricsHtml(c)}</span></span>`;
      const actions = `<span class="docker-actions"><span class="tool-trail"><span class="tool-status ${esc(meta.cls)}">${esc(meta.label)}</span>${isTc ? '<i class="chevron" aria-hidden="true"></i>' : ""}</span><button class="row-hide-btn" type="button" data-hide-container="${esc(c.name)}" aria-label="隐藏容器 ${esc(c.name)}" title="长按容器行后点击隐藏">${ICON_EYE_OFF}</button></span>`;
      const rowCls = `tool-row docker-row${state.revealedDocker === c.name ? " actions-open" : ""}`;
      return isTc
        ? `<div class="${rowCls}" data-container="${esc(c.name)}"><a class="docker-link" href="/" title="${esc(title)}">${main}</a>${actions}</div>`
        : `<div class="${rowCls}" data-container="${esc(c.name)}" title="${esc(title)}">${main}${actions}</div>`;
    }).join("");
    if (activeHide) {
      const again = Array.from(listEl.querySelectorAll(".row-hide-btn")).find((b) => b.dataset.hideContainer === activeHide);
      if (again) again.focus({ preventScroll: true });
    }
  }

  /* ------------------------- docker sheet ------------------------- */
  export function openDockerSheet() {
    const sheet = $("dockerSheet");
    if (!sheet || !sheet.hidden) return;
    state.dockerFocus = document.activeElement;
    sheet.hidden = false;
    syncSheetBodyLock();
    requestAnimationFrame(() => {
      const btn = $("dockerCloseBtn");
      if (btn) btn.focus({ preventScroll: true });
    });
  }
  export function closeDockerSheet() {
    const sheet = $("dockerSheet");
    if (!sheet || sheet.hidden) return;
    sheet.hidden = true;
    setRevealedDocker(null);
    syncSheetBodyLock();
    const prev = state.dockerFocus;
    state.dockerFocus = null;
    if (prev && typeof prev.focus === "function") prev.focus({ preventScroll: true });
  }

  export function setRevealedDocker(name) {
    state.revealedDocker = name || null;
    const listEl = $("dockerList");
    if (!listEl) return;
    for (const row of listEl.querySelectorAll(".docker-row")) {
      row.classList.toggle("actions-open", !!name && row.dataset.container === name);
    }
  }
