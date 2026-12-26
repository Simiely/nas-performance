/* nas-performance/public/app.js - Apple HIG dark 版：运行时间 / CPU / 内存 / Docker 健康优先 */
(() => {
  "use strict";

  const BASE = String(window.__BASE__ || "").replace(/\/+$/, "");
  const API = `${BASE}/api/metrics`;
  const STORAGE_API = `${BASE}/api/storage`;
  const NOTICE_IGNORE_API = `${BASE}/api/notices/ignore`;
  const NOTICE_RESTORE_API = `${BASE}/api/notices/restore`;
  const DOCKER_HIDE_API = `${BASE}/api/docker/hide`;
  const DOCKER_UNHIDE_API = `${BASE}/api/docker/unhide`;
  const DOCKER_SORT_KEY = "nas-performance.docker-sort";
  const DOCKER_SORTS = ["default", "cpu", "mem", "name"];
  const DEFAULT_DOCKER_SORT = "default";
  const POLL_MS = 2000;
  const MAX_POINTS = 60;
  const $ = (id) => document.getElementById(id);

  function readDockerSort() {
    try {
      const v = localStorage.getItem(DOCKER_SORT_KEY);
      return DOCKER_SORTS.includes(v) ? v : DEFAULT_DOCKER_SORT;
    } catch { return DEFAULT_DOCKER_SORT; }
  }
  function saveDockerSort(v) {
    try { localStorage.setItem(DOCKER_SORT_KEY, v); } catch {}
  }

  const ICON_PAUSE = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.6"/><rect x="14" y="5" width="4" height="14" rx="1.6"/></svg>`;
  const ICON_PLAY = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8.2 5.3v13.4a1 1 0 0 0 1.53.85l10.4-6.7a1 1 0 0 0 0-1.7L9.73 4.45A1 1 0 0 0 8.2 5.3Z"/></svg>`;
  const ICON_EXPAND = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 4H5a1 1 0 0 0-1 1v3M16 4h3a1 1 0 0 1 1 1v3M8 20H5a1 1 0 0 1-1-1v-3M16 20h3a1 1 0 0 0 1-1v-3"/></svg>`;
  const ICON_COLLAPSE = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h3a2 2 0 0 0 2-2V4M20 9h-3a2 2 0 0 1-2-2V4M4 15h3a2 2 0 0 1 2 2v3M20 15h-3a2 2 0 0 0-2 2v3"/></svg>`;
  const ICON_EYE_OFF = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.2A10.4 10.4 0 0 1 12 5c5 0 8.4 4.2 9.5 6.2.2.4.2.9 0 1.3-.3.5-.9 1.5-1.9 2.6"/><path d="M6.2 6.9C4.3 8.2 3 9.9 2.5 10.8a1.4 1.4 0 0 0 0 1.3C3.6 14.1 7 18 12 18c1.5 0 2.8-.3 4-.8"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>`;

  const state = {
    paused: false,
    suspended: false,
    hiddenAt: 0,
    timer: null,
    inFlight: false,
    lastData: null,
    history: [],
    trendMetric: "cpu",
    trendHoverIndex: null,
    noticeSignature: null,
    dockerSort: readDockerSort(),
    noticeFocus: null,
    trendFocus: null,
    dockerFocus: null,
    moreFocus: null,
    storageSummary: "",
    toolSummary: "",
    revealedDocker: null,
    press: null,
    suppressClickUntil: 0,
  };

  /* ------------------------- utils ------------------------- */
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function fmtBytes(n) {
    const v0 = num(n);
    if (v0 === null) return "--";
    if (Math.abs(v0) < 1024) return `${Math.round(v0)} B`;
    const units = ["KB", "MB", "GB", "TB", "PB"];
    let v = v0, i = -1;
    do { v /= 1024; i++; } while (Math.abs(v) >= 1024 && i < units.length - 1);
    const digits = Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2;
    return `${v.toFixed(digits)} ${units[i]}`;
  }
  function fmtRate(n) {
    const v = num(n);
    return v === null ? "--" : `${fmtBytes(v)}/s`;
  }
  function fmtUptimeParts(sec) {
    const s = num(sec);
    if (s === null) return { days: "--", unit: "", hours: "" };
    const total = Math.max(0, Math.floor(s));
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    return { days: String(days), unit: "天", hours: `${hours}小时` };
  }
  function fmtTime(ts) {
    const d = new Date(ts || Date.now());
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  function level(p) {
    if (p === null) return ["等待", "idle"];
    if (p >= 90) return ["告警", "bad"];
    if (p >= 75) return ["偏高", "warn"];
    return ["正常", ""];
  }
  function thermalLevel(c) {
    if (c === null) return ["不可用", "idle"];
    if (c >= 85) return ["告警", "bad"];
    if (c >= 70) return ["偏高", "warn"];
    return ["正常", ""];
  }

  /* ------------------------- connection / clock ------------------------- */
  function showAlert(text, kind) {
    const bar = $("alertBar");
    if (!bar) return;
    bar.textContent = text;
    bar.className = `alert-bar ${kind || ""}`.trim();
    bar.hidden = false;
  }
  function clearAlert() {
    const bar = $("alertBar");
    if (!bar || bar.hidden) return;
    bar.hidden = true;
    bar.textContent = "";
  }
  function setConn(kind, text) {
    const pill = $("connPill");
    pill.classList.remove("ok", "err", "paused");
    if (kind) pill.classList.add(kind);
    $("connText").textContent = text;
  }
  function setState(id, text, cls) {
    const el = $(id);
    el.textContent = text;
    el.className = `state ${cls || ""}`.trim();
  }
  function tickClock() {
    $("clock").textContent = fmtTime(Date.now());
  }
  function startTimer() {
    stopTimer();
    if (state.paused || state.suspended) return;
    state.timer = setInterval(poll, POLL_MS);
  }
  function stopTimer() {
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
  }
  function setPaused(paused) {
    state.paused = paused;
    const btn = $("toggleBtn");
    btn.innerHTML = paused ? ICON_PLAY : ICON_PAUSE;
    btn.title = paused ? "继续自动刷新" : "暂停自动刷新";
    btn.setAttribute("aria-label", paused ? "继续自动刷新" : "暂停自动刷新");
    btn.classList.toggle("on", paused);
    if (paused) {
      stopTimer();
      setConn("paused", "已暂停");
      $("updatedText").textContent = "已暂停自动刷新";
    } else if (state.suspended) {
      setConn("paused", "后台暂停");
      $("updatedText").textContent = "页面未在前台 · 暂停采样";
    } else {
      startTimer();
      setConn("ok", "实时连接");
      $("updatedText").textContent = "正在恢复刷新…";
      poll();
    }
  }
  function setSuspended(suspended) {
    if (state.suspended === suspended) return;
    state.suspended = suspended;
    if (suspended) {
      stopTimer();
      state.hiddenAt = Date.now();
    }
    if (state.paused) return;
    if (suspended) {
      setConn("paused", "后台暂停");
      $("updatedText").textContent = "页面未在前台 · 暂停采样";
    } else {
      if (state.hiddenAt && Date.now() - state.hiddenAt > 8000) {
        state.history = [];
        state.trendHoverIndex = null;
        if ($("trendTip")) $("trendTip").hidden = true;
        if (isTrendOpen()) drawTrendChart();
      }
      state.hiddenAt = 0;
      setConn("ok", "实时连接");
      $("updatedText").textContent = "正在恢复刷新…";
      startTimer();
      poll();
    }
  }

  /* ------------------------- polling ------------------------- */
  async function poll() {
    if (state.inFlight || state.paused || state.suspended) return;
    state.inFlight = true;
    try {
      const res = await fetch(API, { cache: "no-store", headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || data.ok !== true) throw new Error("返回数据格式异常");
      state.lastData = data;
      clearAlert();
      if (!state.paused && !state.suspended) {
        setConn("ok", "实时连接");
        $("updatedText").textContent = `更新于 ${fmtTime(data.ts)}`;
      }
      render(data);
    } catch (err) {
      if (!state.paused && !state.suspended) {
        const raw = err && err.message ? err.message : "网络错误";
        const msg = /failed to fetch|networkerror|load failed/i.test(raw) ? "无法连接采集接口" : raw;
        setConn("err", state.lastData ? "连接中断" : "连接失败");
        $("updatedText").textContent = `采集失败：${msg} · 自动重试中`;
        showAlert(`采集失败：${msg} · 正在自动重试${state.lastData ? "，当前显示上次数据" : "，尚未取得数据"}`, "warn");
      }
    } finally {
      state.inFlight = false;
    }
  }

  /* ------------------------- notices ------------------------- */
  async function postJson(url, body) {
    const res = await fetch(url, {
      method: "POST",
      cache: "no-store",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok || !data || data.ok !== true) {
      throw new Error((data && data.error) || `HTTP ${res.status}`);
    }
    return data;
  }

  function renderNotices(rawNotices, rawIgnoredCount) {
    const listEl = $("noticeList");
    const badge = $("noticeBadge");
    const restoreBtn = $("noticeRestoreBtn");
    const launchBtn = $("noticeBtn");
    const mobileBtn = $("noticeBtnMobile");
    const mobileBadge = $("noticeBadgeMobile");
    if (!listEl || !badge || !restoreBtn || !launchBtn) return;
    const items = Array.isArray(rawNotices) ? rawNotices : [];
    const ignored = Math.max(0, num(rawIgnoredCount) ?? 0);
    const sig = JSON.stringify({
      ignored,
      items: items.map((n) => ({ id: n.id, severity: n.severity, title: n.title, detail: n.detail })),
    });
    if (state.noticeSignature === sig) return;
    state.noticeSignature = sig;

    const rank = { critical: 0, warning: 1, info: 2 };
    const sorted = items.slice().sort((a, b) => (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9));
    const topSeverity = sorted.length ? (sorted[0].severity || "info") : "";

    const noticeLabel = sorted.length
      ? `值得注意：${sorted.length} 条提醒，查看详情`
      : "值得注意：当前全部正常，查看详情";
    for (const btn of [launchBtn, mobileBtn].filter(Boolean)) {
      btn.classList.toggle("is-clear", sorted.length === 0);
      btn.classList.toggle("is-info", topSeverity === "info");
      btn.classList.toggle("is-warning", topSeverity === "warning");
      btn.classList.toggle("is-critical", topSeverity === "critical");
      btn.setAttribute("aria-label", noticeLabel);
    }
    $("noticeBtnSub").textContent = sorted.length ? `${sorted.length} 条提醒 · 点击查看详情` : "当前全部正常";
    $("noticeSheetSub").textContent = sorted.length ? `${sorted.length} 条待查看` : "当前全部正常";
    $("noticeIgnoredNote").textContent = ignored > 0 ? `已忽略 ${ignored} 条` : "暂无忽略记录";

    restoreBtn.hidden = ignored <= 0;
    restoreBtn.disabled = false;
    restoreBtn.textContent = ignored > 0 ? `恢复已忽略 ${ignored}` : "恢复已忽略";
    const badgeClass = "notice-badge" + (topSeverity === "critical" ? " critical" : topSeverity === "warning" ? " warning" : "");
    badge.hidden = sorted.length === 0;
    badge.textContent = String(sorted.length);
    badge.className = badgeClass;
    if (mobileBadge) {
      mobileBadge.hidden = sorted.length === 0;
      mobileBadge.textContent = String(sorted.length);
      mobileBadge.className = badgeClass + " mobile-badge";
    }

    if (!sorted.length) {
      const empty = document.createElement("div");
      empty.className = "notice-empty";
      empty.textContent = "当前没有值得注意的异常或提醒";
      listEl.replaceChildren(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const n of sorted) {
      const row = document.createElement("article");
      row.className = `notice-item ${n.severity || "info"}`;
      const marker = document.createElement("span");
      marker.className = "notice-marker";
      marker.setAttribute("aria-hidden", "true");
      const body = document.createElement("div");
      body.className = "notice-body";
      const title = document.createElement("b");
      title.className = "notice-title";
      title.textContent = n.title || "提醒";
      const detail = document.createElement("p");
      detail.className = "notice-detail";
      detail.textContent = n.detail || "";
      body.append(title);
      if (detail.textContent) body.append(detail);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "notice-ignore";
      btn.dataset.id = n.id;
      btn.textContent = "忽略";
      btn.setAttribute("aria-label", `忽略：${n.title || n.id}`);
      row.append(marker, body, btn);
      frag.append(row);
    }
    listEl.replaceChildren(frag);
  }

  /* ------------------------- modal sheets ------------------------- */
  function sheetFocusables(sheet) {
    if (!sheet) return [];
    return Array.from(sheet.querySelectorAll('button:not([disabled]):not([hidden]), a[href], select:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      .filter((el) => el.getClientRects().length > 0);
  }
  function syncSheetBodyLock() {
    const anyOpen = ["noticeSheet", "trendSheet", "dockerSheet", "moreSheet"].some((id) => {
      const el = $(id);
      return el && !el.hidden;
    });
    document.body.classList.toggle("sheet-open", anyOpen);
  }
  function trapSheetTab(sheet, ev, closeFn) {
    if (ev.key === "Escape") {
      ev.preventDefault();
      closeFn();
      return;
    }
    if (ev.key !== "Tab") return;
    const list = sheetFocusables(sheet);
    if (!list.length) return;
    const first = list[0];
    const last = list[list.length - 1];
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  }
  function openNoticeSheet() {
    const sheet = $("noticeSheet");
    if (!sheet || !sheet.hidden) return;
    state.noticeFocus = document.activeElement;
    sheet.hidden = false;
    for (const id of ["noticeBtn", "noticeBtnMobile"]) {
      const btn = $(id);
      if (btn) btn.setAttribute("aria-expanded", "true");
    }
    syncSheetBodyLock();
    requestAnimationFrame(() => {
      const closeBtn = $("noticeCloseBtn");
      if (closeBtn) closeBtn.focus({ preventScroll: true });
    });
  }
  function closeNoticeSheet() {
    const sheet = $("noticeSheet");
    if (!sheet || sheet.hidden) return;
    sheet.hidden = true;
    for (const id of ["noticeBtn", "noticeBtnMobile"]) {
      const btn = $(id);
      if (btn) btn.setAttribute("aria-expanded", "false");
    }
    syncSheetBodyLock();
    const prev = state.noticeFocus;
    state.noticeFocus = null;
    if (prev && typeof prev.focus === "function") prev.focus({ preventScroll: true });
  }

  /* ------------------------- render ------------------------- */
  function render(d) {
    renderNotices(d.notices, d.ignoredNoticeCount);
    const cpu = d.cpu || {};
    const mem = d.memory || {};
    const sys = d.system || {};
    const net = d.network || {};
    const tools = d.tools || {};
    const thermal = d.thermal || {};
    const smart = d.smart || {};

    // 01 CPU
    const cpuPct = num(cpu.usagePct);
    $("cpuPct").textContent = cpuPct === null ? "--" : cpuPct.toFixed(1);
    const [cpuLbl, cpuCls] = level(cpuPct);
    setState("cpuState", cpuLbl, cpuCls);
    const cores = num(cpu.cores) ?? num(sys.cores);
    const load1 = num(cpu.load1);
    $("cpuSub").textContent = cpuPct === null
      ? "等待采样"
      : `${cores ?? "--"} 核 · 1m 负载 ${load1 === null ? "--" : load1.toFixed(2)}`;
    $("cpuSub").title = sys.cpuModel || "";
    $("cpuTile").setAttribute("aria-label", `CPU 使用率 ${cpuPct === null ? "等待采样" : `${cpuPct.toFixed(1)}%`}，点击查看趋势`);

    // 02 Memory
    const memPct = num(mem.usagePct);
    $("memPct").textContent = memPct === null ? "--" : memPct.toFixed(1);
    const [memLbl, memCls] = level(memPct);
    setState("memState", memLbl, memCls);
    $("memBar").style.width = `${clamp(memPct ?? 0, 0, 100).toFixed(1)}%`;
    $("memSub").textContent = memPct === null
      ? "等待采样"
      : `已用 ${fmtBytes(mem.usedBytes)} / ${fmtBytes(mem.totalBytes)}`;
    $("memSub").title = memPct === null
      ? ""
      : `可用 ${fmtBytes(mem.availableBytes)}${mem.swapTotalBytes ? ` · Swap ${fmtBytes(mem.swapUsedBytes)} / ${fmtBytes(mem.swapTotalBytes)}` : " · Swap 未启用"}`;
    $("memTile").setAttribute("aria-label", `内存 ${memPct === null ? "等待采样" : `${memPct.toFixed(1)}%`}，点击查看趋势`);

    // 03 Uptime（只显示天 + 小时；天数大号呈现）
    const upSec = num(sys.uptimeSec);
    const up = fmtUptimeParts(upSec);
    $("uptimeMain").textContent = up.days;
    $("uptimeUnit").textContent = up.unit;
    $("uptimeRest").textContent = up.hours;
    $("uptimeSub").textContent = upSec === null ? "等待采样" : "系统已连续运行";
    $("uptimeSub").title = upSec === null ? "" : `${up.days} 天 ${up.hours}（/proc/uptime）`;

    // 04 Docker health: 全部 Docker 容器（经只读 socket 代理）
    const items = Array.isArray(tools.items) ? tools.items : [];
    const toolsAvailable = tools.available !== false;
    let toolsOnline = null;
    let toolsTotal = null;
    if (toolsAvailable) {
      toolsTotal = num(tools.total) ?? items.length;
      toolsOnline = num(tools.online) ?? items.filter((t) => (t.status === "running" || t.status === "static") && !t.paused).length;
      $("toolOnline").textContent = String(toolsOnline);
      $("toolTotal").textContent = String(toolsTotal);
    } else {
      $("toolOnline").textContent = "--";
      $("toolTotal").textContent = "--";
    }
    renderTools(tools, items);
    renderDocker(d.docker || {}, d.hiddenContainers || []);

    if (net.available) {
      $("netRx").textContent = num(net.rxBytesPerSec) === null ? "采样中" : fmtRate(net.rxBytesPerSec);
      $("netTx").textContent = num(net.txBytesPerSec) === null ? "采样中" : fmtRate(net.txBytesPerSec);
      $("rxTotal").textContent = fmtBytes(net.rxTotalBytes);
      $("txTotal").textContent = fmtBytes(net.txTotalBytes);
      const iface = net.interface || "WAN";
      $("netIface").textContent = `${iface} · WAN 口`;
      $("netIface").title = net.note || "路由器 WAN 口实时出入流量";
    } else {
      $("netRx").textContent = "--";
      $("netTx").textContent = "--";
      $("rxTotal").textContent = "--";
      $("txTotal").textContent = "--";
      $("netIface").textContent = "WAN 不可用";
      $("netIface").title = net.error || net.note || "WAN 采集器未连接";
    }

    const tmax = thermal.available ? num(thermal.maxCelsius) : null;
    const [heatLbl, heatCls] = thermalLevel(tmax);
    setState("thermalState", heatLbl, heatCls);
    $("thermalState").title = tmax === null ? (thermal.reason || "") : "";
    $("thermal").textContent = tmax === null ? "--" : tmax.toFixed(1);
    $("thermalUnit").style.display = tmax === null ? "none" : "";
    const sensorsAll = tmax !== null && Array.isArray(thermal.sensors)
      ? thermal.sensors
        .filter((s) => num(s.celsius) !== null)
        .slice()
        .sort((a, b) => b.celsius - a.celsius)
      : [];
    const sensors = [];
    const seenSensors = new Set();
    for (const s of sensorsAll) {
      const full = String(s.name || "传感器");
      const chip = full.split(" / ")[0].trim() || full;
      const key = chip.toLowerCase();
      if (seenSensors.has(key)) continue;
      seenSensors.add(key);
      sensors.push({ ...s, chip, full });
      if (sensors.length >= 4) break;
    }
    $("thermalSub").textContent = tmax === null
      ? (thermal.available ? "暂无读数" : "需宿主权限")
      : `最高 · ${sensorsAll.length} 个传感器`;
    $("thermalSub").title = tmax === null
      ? (thermal.reason || "")
      : sensors.map((s) => `${s.full} ${Number(s.celsius).toFixed(1)}°C`).join(" · ");
    $("thermalSensors").innerHTML = sensors.length
      ? sensors.map((s) => `<span class="sensor" title="${esc(s.full)}">${esc(s.chip)}<b>${Number(s.celsius).toFixed(1)}°</b></span>`).join("")
      : `<span class="sensor">无传感器数据</span>`;
    $("thermalSensors").title = sensorsAll.map((s) => `${s.name} ${Number(s.celsius).toFixed(1)}°C`).join(" · ");
    state.toolSummary = toolsAvailable && toolsTotal !== null ? `工具 ${toolsOnline}/${toolsTotal}` : "";
    updateMoreSummary();

    $("runtime").textContent = `${sys.platform || "--"}/${sys.arch || "--"} Docker`;
    $("sysCpu").textContent = sys.cpuModel || "--";
    $("cores").textContent = String(cores ?? "--");
    $("loadDetail").textContent = `1m ${num(cpu.load1) === null ? "--" : cpu.load1.toFixed(2)} · 5m ${num(cpu.load5) === null ? "--" : cpu.load5.toFixed(2)} · 15m ${num(cpu.load15) === null ? "--" : cpu.load15.toFixed(2)}`;
    $("sysNode").textContent = sys.node || "--";
    $("sysTcVersion").textContent = sys.tcVersion ? `v${sys.tcVersion}` : "--";
    const cg = mem.cgroup;
    $("sysMem").textContent = cg && num(cg.limitBytes) !== null
      ? `cgroup 上限 ${fmtBytes(cg.limitBytes)}`
      : "宿主 /proc/meminfo 视图";
    $("smartReason").textContent = smart.available ? "已接入" : "需宿主权限 · 容器内未接入";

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
  function updateMoreSummary() {
    const el = $("moreSummary");
    if (!el) return;
    const lines = [state.storageSummary, state.toolSummary].filter(Boolean);
    const flat = lines.length ? lines.join(" · ") : "运行环境 · 工具";
    el.textContent = lines.length ? lines.join("\n") : "运行环境 · 工具";
    el.title = flat;
    const tile = $("moreTile");
    if (tile) tile.setAttribute("aria-label", `更多信息：${flat}，点击查看`);
  }

  // 外挂硬盘：每块宿主机外挂盘单独一张卡片，分别显示健康状态与占用容量；只在打开页面时读取一次（/api/storage），不随 2 秒轮询刷新
  function diskCardHtml({ label, path, stateText, stateCls, body }) {
    const pathHtml = path ? `<span class="disk-path">${esc(path)}</span>` : "";
    return `<article class="card panel disk-panel" aria-label="${esc(label)} 状态">
      <header class="panel-head">
        <div class="disk-title"><h2 class="panel-title">${esc(label)}</h2>${pathHtml}</div>
        <span class="state ${esc(stateCls)}">${esc(stateText)}</span>
      </header>
      <div class="disk-body">${body}</div>
    </article>`;
  }
  function renderStorage(rawStorage, errorMessage) {
    const list = Array.isArray(rawStorage) ? rawStorage.filter(Boolean) : [];
    const gridEl = $("tempPanel")?.parentElement;
    const tempEl = $("tempPanel");
    if (!gridEl || !tempEl) return;
    const setCards = (html) => {
      gridEl.querySelectorAll(":scope > .disk-panel").forEach((el) => el.remove());
      tempEl.insertAdjacentHTML("beforebegin", html);
    };
    if (errorMessage) {
      setCards(diskCardHtml({
        label: "外挂硬盘", stateText: "加载失败", stateCls: "bad",
        body: `<div class="disk-err">${esc(errorMessage)}</div>`,
      }));
      state.storageSummary = "硬盘读取失败";
      updateMoreSummary();
      return;
    }
    if (!list.length) {
      setCards(diskCardHtml({
        label: "外挂硬盘", stateText: "未发现", stateCls: "idle",
        body: `<div class="disk-err">未发现外挂硬盘</div>`,
      }));
      state.storageSummary = "未发现硬盘";
      updateMoreSummary();
      return;
    }
    const okList = list.filter((x) => x.ok !== false);
    const failed = list.filter((x) => x.ok === false);
    setCards(list.map((st) => {
      const loaded = st.ok !== false;
      const label = String(st.label || st.key || "外挂硬盘");
      const mountPath = String(st.path || "");
      if (!loaded) {
        return diskCardHtml({
          label, path: mountPath, stateText: "未加载", stateCls: "bad",
          body: `<div class="disk-err" title="${esc(st.error || "")}">${esc(st.error || "挂载点不可读")}</div>`,
        });
      }
      const pct = clamp(num(st.usagePct) ?? 0, 0, 100);
      const pctCls = pct >= 95 ? "bad" : pct >= 90 ? "warn" : "";
      const used = fmtBytes(st.usedBytes);
      const total = fmtBytes(st.totalBytes);
      const free = fmtBytes(st.freeBytes);
      return diskCardHtml({
        label, path: mountPath,
        stateText: pct >= 95 ? "空间不足" : "健康", stateCls: pctCls,
        body: `<div class="disk-value" title="${esc(label)} · 已用 ${esc(used)} / 共 ${esc(total)} · 剩余 ${esc(free)}"><b>${pct.toFixed(1)}</b><small>%</small></div>
          <div class="disk-sub">已用 <b>${esc(used)}</b> / 共 ${esc(total)}</div>
          <div class="disk-meta">剩余 ${esc(free)}</div>
          <div class="bar"><i class="storage ${pctCls}" style="width:${pct.toFixed(1)}%"></i></div>`,
      });
    }).join(""));
    state.storageSummary = failed.length
      ? `硬盘 ${okList.length}/${list.length} 正常`
      : `硬盘 ${okList.length} 块健康`;
    updateMoreSummary();
  }

  async function loadStorage() {
    try {
      const res = await fetch(STORAGE_API, { cache: "no-store", headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || data.ok !== true || !Array.isArray(data.storage)) throw new Error("返回数据格式异常");
      renderStorage(data.storage);
    } catch (err) {
      const raw = err && err.message ? err.message : "网络错误";
      renderStorage([], `硬盘信息读取失败：${raw}`);
    }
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

  function renderDocker(docker, rawHidden) {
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

  function renderTools(tools, items) {
    const el = $("toolList");
    if (!tools || tools.available === false) {
      el.innerHTML = `<div class="empty">${esc(tools?.error || "无法读取 Tools Center 工具列表")}</div>`;
      return;
    }
    if (!items.length) {
      el.innerHTML = `<div class="empty">暂无工具</div>`;
      return;
    }
    el.innerHTML = items.map((t) => {
      const st = t.status || "unknown";
      const isStatic = t.type === "static" || st === "static";
      const isLink = t.type === "link";
      const paused = !!t.paused;
      const health = t.health || "unknown";
      let dot = "", label = "", cls = "";
      if (paused) {
        dot = "warn"; label = "已暂停"; cls = "warn";
      } else if (isLink) {
        dot = "static"; label = "外部链接"; cls = "static";
      } else if (isStatic) {
        dot = health === "ok" ? "static" : "warn";
        label = health === "ok" ? "正常" : "检测中";
        cls = health === "ok" ? "static" : "warn";
      } else if (st === "running") {
        if (health === "ok") { dot = ""; label = "健康"; cls = ""; }
        else if (health === "unknown") { dot = "warn"; label = "检测中"; cls = "warn"; }
        else { dot = "bad"; label = "异常"; cls = "bad"; }
      } else if (st === "stopped") {
        dot = "bad"; label = "已停止"; cls = "bad";
      } else if (st === "error") {
        dot = "bad"; label = "异常"; cls = "bad";
      } else {
        dot = "warn"; label = "检测中"; cls = "warn";
      }
      const rawUrl = typeof t.url === "string" ? t.url : "";
      const isExternal = isLink && /^https?:\/\//i.test(rawUrl);
      // 工具间跳转必须走根路径（如 /tool/trae-credits/），不能拼当前工具的 BASE 前缀
      const href = isExternal ? rawUrl : (rawUrl.startsWith("/") ? rawUrl : `/tool/${encodeURIComponent(t.id)}/`);
      const subtitle = isStatic
        ? `${t.id} · 静态页面`
        : (isLink ? `${t.id} · 外部链接` : `${t.id}${t.port ? ` · :${t.port}` : ""}`);
      return `<a class="tool-row" href="${esc(href)}"${isExternal ? ' target="_blank" rel="noopener"' : ""}>
        <span class="tool-main"><i class="tool-dot ${esc(dot)}"></i><span class="tool-text"><span class="tool-name">${esc(t.name || t.id)}</span><span class="tool-id">${esc(subtitle)}</span></span></span>
        <span class="tool-trail"><span class="tool-status ${esc(cls)}">${esc(label)}</span><i class="chevron" aria-hidden="true"></i></span>
      </a>`;
    }).join("");
  }

  /* ------------------------- trend modal ------------------------- */
  function isTrendOpen() {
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
  function renderTrendSummary() {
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
  function openTrendSheet(metric) {
    const sheet = $("trendSheet");
    if (!sheet) return;
    const next = metric === "mem" ? "mem" : "cpu";
    state.trendMetric = next;
    state.trendHoverIndex = null;
    $("trendTip").hidden = true;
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
  function closeTrendSheet() {
    const sheet = $("trendSheet");
    if (!sheet || sheet.hidden) return;
    sheet.hidden = true;
    state.trendHoverIndex = null;
    $("trendTip").hidden = true;
    syncSheetBodyLock();
    const prev = state.trendFocus;
    state.trendFocus = null;
    if (prev && typeof prev.focus === "function") prev.focus({ preventScroll: true });
  }

  /* ------------------------- docker sheet ------------------------- */
  function openDockerSheet() {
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
  function closeDockerSheet() {
    const sheet = $("dockerSheet");
    if (!sheet || sheet.hidden) return;
    sheet.hidden = true;
    setRevealedDocker(null);
    syncSheetBodyLock();
    const prev = state.dockerFocus;
    state.dockerFocus = null;
    if (prev && typeof prev.focus === "function") prev.focus({ preventScroll: true });
  }

  /* ------------------------- more sheet ------------------------- */
  function openMoreSheet() {
    const sheet = $("moreSheet");
    if (!sheet || !sheet.hidden) return;
    state.moreFocus = document.activeElement;
    sheet.hidden = false;
    $("moreTile").setAttribute("aria-expanded", "true");
    syncSheetBodyLock();
    requestAnimationFrame(() => {
      const btn = $("moreCloseBtn");
      if (btn) btn.focus({ preventScroll: true });
    });
  }
  function closeMoreSheet() {
    const sheet = $("moreSheet");
    if (!sheet || sheet.hidden) return;
    sheet.hidden = true;
    $("moreTile").setAttribute("aria-expanded", "false");
    syncSheetBodyLock();
    const prev = state.moreFocus;
    state.moreFocus = null;
    if (prev && typeof prev.focus === "function") prev.focus({ preventScroll: true });
  }

  /* ------------------------- chart drawing ------------------------- */
  function setupCanvas(canvas) {
    const w = Math.max(1, Math.floor(canvas.clientWidth || canvas.parentElement?.clientWidth || 320));
    const h = Math.max(1, Math.floor(canvas.clientHeight || canvas.parentElement?.clientHeight || 140));
    const dpr = window.devicePixelRatio || 1;
    const bw = Math.floor(w * dpr), bh = Math.floor(h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }
  function drawPoint(ctx, x, y, color) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = "#1c1c1e";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }
  function drawSeries(ctx, points, color, fillTop, fillBottom, padTop, chartH, fill) {
    if (!points.length) return;
    if (fill && fillTop && points.length > 1) {
      const grad = ctx.createLinearGradient(0, padTop, 0, padTop + chartH);
      grad.addColorStop(0, fillTop);
      grad.addColorStop(1, fillBottom);
      ctx.beginPath();
      ctx.moveTo(points[0][0], padTop + chartH);
      for (const [x, y] of points) ctx.lineTo(x, y);
      ctx.lineTo(points[points.length - 1][0], padTop + chartH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }
    ctx.save();
    ctx.beginPath();
    points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();
    if (points.length === 1) drawPoint(ctx, points[0][0], points[0][1], color);
  }

  const AXIS_FONT = '11px -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", sans-serif';
  const CHART_PAD_L = 38;
  const CHART_PAD_R = 6;
  function drawTrendChart() {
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

  /* ------------------------- interactions ------------------------- */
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
  function initTrendHover() {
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

  /* ------------------------- docker row actions long-press ------------------------- */
  function setRevealedDocker(name) {
    state.revealedDocker = name || null;
    const listEl = $("dockerList");
    if (!listEl) return;
    for (const row of listEl.querySelectorAll(".docker-row")) {
      row.classList.toggle("actions-open", !!name && row.dataset.container === name);
    }
  }
  function clearPress() {
    if (state.press) {
      clearTimeout(state.press.timer);
      state.press = null;
    }
  }
  function initDockerLongPress() {
    const listEl = $("dockerList");
    if (!listEl) return;
    const LONG_PRESS_MS = 460;
    const MOVE_LIMIT = 10;

    listEl.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType === "mouse" && ev.button !== 0) return;
      // 已展开的行：允许正常点击眼睛按钮或 tools-center 链接
      if (ev.target.closest(".row-hide-btn")) return;
      const row = ev.target.closest(".docker-row");
      if (!row) return;
      const name = row.dataset.container;
      if (!name || state.revealedDocker === name) return;
      if (state.revealedDocker) setRevealedDocker(null);
      clearPress();
      const press = {
        name, pointerId: ev.pointerId, x: ev.clientX, y: ev.clientY,
        timer: setTimeout(() => {
          if (state.press !== press) return;
          state.press = null;
          state.suppressClickUntil = Date.now() + 600;
          setRevealedDocker(name);
        }, LONG_PRESS_MS),
      };
      state.press = press;
    });
    listEl.addEventListener("pointermove", (ev) => {
      const press = state.press;
      if (!press || ev.pointerId !== press.pointerId) return;
      if (Math.hypot(ev.clientX - press.x, ev.clientY - press.y) > MOVE_LIMIT) clearPress();
    });
    const endPress = (ev) => {
      const press = state.press;
      if (!press) return;
      if (ev && ev.pointerId !== undefined && press.pointerId !== ev.pointerId) return;
      clearPress();
    };
    listEl.addEventListener("pointerup", endPress);
    listEl.addEventListener("pointercancel", endPress);
    listEl.addEventListener("pointerleave", endPress);
    // 触屏长按会触发系统菜单/链接预览，容器行内禁用
    listEl.addEventListener("contextmenu", (ev) => {
      if (ev.target.closest(".docker-row")) ev.preventDefault();
    });
    // 长按已弹出操作时，抬手产生的 click 不触发 tools-center 跳转
    listEl.addEventListener("click", (ev) => {
      if (Date.now() < state.suppressClickUntil) {
        ev.preventDefault();
        ev.stopPropagation();
        state.suppressClickUntil = 0;
      }
    }, true);
    // 点击已展开行之外的任何位置收起操作按钮
    document.addEventListener("pointerdown", (ev) => {
      if (!state.revealedDocker) return;
      if (ev.target.closest(".row-hide-btn")) return;
      const row = ev.target.closest(".docker-row");
      if (row && row.dataset.container === state.revealedDocker) return;
      setRevealedDocker(null);
    }, true);
  }

  function init() {
    document.addEventListener("visibilitychange", () => setSuspended(document.hidden));
    window.addEventListener("pagehide", () => setSuspended(true));
    window.addEventListener("pageshow", () => { if (!document.hidden) setSuspended(false); });
    $("toggleBtn").addEventListener("click", () => setPaused(!state.paused));
    $("fsBtn").addEventListener("click", () => {
      const el = document.documentElement;
      if (!document.fullscreenElement) {
        if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
      } else if (document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    });
    document.addEventListener("fullscreenchange", () => {
      const btn = $("fsBtn");
      const active = !!document.fullscreenElement;
      btn.innerHTML = active ? ICON_COLLAPSE : ICON_EXPAND;
      btn.title = active ? "退出全屏" : "全屏显示";
      btn.setAttribute("aria-label", active ? "退出全屏" : "全屏显示");
      btn.classList.toggle("on", active);
      setTimeout(() => { if (isTrendOpen()) drawTrendChart(); }, 130);
    });
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (isTrendOpen()) drawTrendChart(); }, 100);
    });

    // 值得注意：桌面顶部按钮 / 移动端顶部栏图标 → 同一弹层
    $("noticeBtn").addEventListener("click", openNoticeSheet);
    const noticeBtnMobile = $("noticeBtnMobile");
    if (noticeBtnMobile) noticeBtnMobile.addEventListener("click", openNoticeSheet);
    $("noticeCloseBtn").addEventListener("click", closeNoticeSheet);
    $("noticeSheet").addEventListener("click", (ev) => {
      if (ev.target === ev.currentTarget) closeNoticeSheet();
    });
    $("noticeSheet").addEventListener("keydown", (ev) => trapSheetTab($("noticeSheet"), ev, closeNoticeSheet));

    // CPU / 内存磁贴 → 趋势弹层（点击弹层任意位置或空白区域关闭）
    $("cpuTile").addEventListener("click", () => openTrendSheet("cpu"));
    $("memTile").addEventListener("click", () => openTrendSheet("mem"));
    $("trendSheet").addEventListener("click", closeTrendSheet);
    $("trendSheet").addEventListener("keydown", (ev) => trapSheetTab($("trendSheet"), ev, closeTrendSheet));

    // Docker 健康磁贴 → Docker 容器弹层（内容可交互，仅关闭按钮/遮罩/Esc 关闭）
    $("dockerTile").addEventListener("click", openDockerSheet);
    $("dockerCloseBtn").addEventListener("click", closeDockerSheet);
    $("dockerSheet").addEventListener("click", (ev) => {
      if (ev.target === ev.currentTarget) closeDockerSheet();
    });
    $("dockerSheet").addEventListener("keydown", (ev) => trapSheetTab($("dockerSheet"), ev, closeDockerSheet));

    // 更多信息卡片 → 运行环境与 Tools Center 工具弹窗
    $("moreTile").addEventListener("click", openMoreSheet);
    $("moreCloseBtn").addEventListener("click", closeMoreSheet);
    $("moreSheet").addEventListener("click", (ev) => {
      if (ev.target === ev.currentTarget) closeMoreSheet();
    });
    $("moreSheet").addEventListener("keydown", (ev) => trapSheetTab($("moreSheet"), ev, closeMoreSheet));

    $("dockerSort").value = state.dockerSort;
    $("dockerSort").addEventListener("change", (ev) => {
      state.dockerSort = DOCKER_SORTS.includes(ev.target.value) ? ev.target.value : DEFAULT_DOCKER_SORT;
      saveDockerSort(state.dockerSort);
      if (state.lastData) {
        renderDocker(state.lastData.docker || {}, state.lastData.hiddenContainers || []);
      }
    });

    $("dockerList").addEventListener("click", async (ev) => {
      const btn = ev.target.closest(".row-hide-btn");
      if (!btn || btn.disabled || !state.lastData) return;
      const name = btn.dataset.hideContainer;
      if (!name) return;
      btn.disabled = true;
      try {
        const r = await postJson(DOCKER_HIDE_API, { name });
        state.revealedDocker = null;
        state.lastData.hiddenContainers = Array.isArray(r.hiddenContainers) ? r.hiddenContainers : [];
        renderDocker(state.lastData.docker || {}, state.lastData.hiddenContainers);
      } catch (err) {
        btn.disabled = false;
        showAlert(`隐藏容器失败：${err && err.message ? err.message : "请求失败"}`, "warn");
      }
    });

    $("hiddenToggle").addEventListener("click", () => {
      const wrap = $("hiddenDockerList");
      const opening = wrap.hidden;
      wrap.hidden = !opening;
      $("hiddenToggle").setAttribute("aria-expanded", opening ? "true" : "false");
    });

    $("hiddenDockerList").addEventListener("click", async (ev) => {
      const btn = ev.target.closest("[data-unhide-all], [data-unhide-container]");
      if (!btn || btn.disabled || !state.lastData) return;
      const all = btn.hasAttribute("data-unhide-all");
      const name = btn.dataset.unhideContainer;
      if (!all && !name) return;
      btn.disabled = true;
      try {
        const r = await postJson(DOCKER_UNHIDE_API, all ? { all: true } : { name });
        state.lastData.hiddenContainers = Array.isArray(r.hiddenContainers) ? r.hiddenContainers : [];
        renderDocker(state.lastData.docker || {}, state.lastData.hiddenContainers);
      } catch (err) {
        btn.disabled = false;
        showAlert(`显示容器失败：${err && err.message ? err.message : "请求失败"}`, "warn");
      }
    });

    $("noticeList").addEventListener("click", async (ev) => {
      const btn = ev.target.closest(".notice-ignore");
      if (!btn || btn.disabled) return;
      const id = btn.dataset.id;
      if (!id) return;
      btn.disabled = true;
      btn.textContent = "忽略中";
      try {
        const r = await postJson(NOTICE_IGNORE_API, { id });
        if (state.lastData && Array.isArray(state.lastData.notices)) {
          state.lastData.notices = state.lastData.notices.filter((n) => n && n.id !== id);
          state.lastData.ignoredNoticeCount = num(r.ignoredNoticeCount) ?? ((num(state.lastData.ignoredNoticeCount) ?? 0) + 1);
          state.noticeSignature = null;
          renderNotices(state.lastData.notices, state.lastData.ignoredNoticeCount);
          if (!$("noticeSheet").hidden) {
            const next = $("noticeList").querySelector(".notice-ignore") || $("noticeCloseBtn");
            if (next) next.focus({ preventScroll: true });
          }
        }
        poll();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = "忽略";
        showAlert(`忽略失败：${err && err.message ? err.message : "请求失败"}`, "warn");
      }
    });

    $("noticeRestoreBtn").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      if (btn.disabled) return;
      const old = btn.textContent;
      btn.disabled = true;
      btn.textContent = "恢复中…";
      try {
        await postJson(NOTICE_RESTORE_API, {});
        state.noticeSignature = null;
        if (state.lastData) state.lastData.ignoredNoticeCount = 0;
        await poll();
        state.noticeSignature = null;
        if (!$("noticeSheet").hidden) $("noticeCloseBtn").focus({ preventScroll: true });
      } catch (err) {
        btn.disabled = false;
        btn.textContent = old;
        showAlert(`恢复失败：${err && err.message ? err.message : "请求失败"}`, "warn");
      }
    });

    initDockerLongPress();
    loadStorage();
    initTrendHover();
    tickClock();
    setInterval(tickClock, 1000);
    if (document.hidden) {
      setSuspended(true);
    } else {
      poll();
      startTimer();
    }
  }

  init();
})();