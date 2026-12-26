/* nas-performance/public/app.js - Apple HIG dark 版：运行时间 / CPU / 内存 / Docker 健康优先 */
(() => {
  "use strict";

  const BASE = String(window.__BASE__ || "").replace(/\/+$/, "");
  const API = `${BASE}/api/metrics`;
  const NOTICE_IGNORE_API = `${BASE}/api/notices/ignore`;
  const NOTICE_RESTORE_API = `${BASE}/api/notices/restore`;
  const POLL_MS = 2000;
  const MAX_POINTS = 60;
  const $ = (id) => document.getElementById(id);

  const ICON_PAUSE = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.6"/><rect x="14" y="5" width="4" height="14" rx="1.6"/></svg>`;
  const ICON_PLAY = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8.2 5.3v13.4a1 1 0 0 0 1.53.85l10.4-6.7a1 1 0 0 0 0-1.7L9.73 4.45A1 1 0 0 0 8.2 5.3Z"/></svg>`;
  const ICON_EXPAND = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 4H5a1 1 0 0 0-1 1v3M16 4h3a1 1 0 0 1 1 1v3M8 20H5a1 1 0 0 1-1-1v-3M16 20h3a1 1 0 0 0 1-1v-3"/></svg>`;
  const ICON_COLLAPSE = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h3a2 2 0 0 0 2-2V4M20 9h-3a2 2 0 0 1-2-2V4M4 15h3a2 2 0 0 1 2 2v3M20 15h-3a2 2 0 0 0-2 2v3"/></svg>`;

  const state = {
    paused: false,
    suspended: false,
    hiddenAt: 0,
    timer: null,
    inFlight: false,
    lastData: null,
    history: [],
    hoverIndex: null,
    noticeSignature: null,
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
    if (s === null) return { main: "--", rest: "" };
    const total = Math.floor(s);
    const d = Math.floor(total / 86400);
    const h = Math.floor((total % 86400) / 3600);
    const m = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (d > 0) return { main: `${d}天 ${h}小时`, rest: `${m}分` };
    if (h > 0) return { main: `${h}小时`, rest: `${m}分` };
    if (m > 0) return { main: `${m}分`, rest: `${secs}秒` };
    return { main: `${secs}秒`, rest: "" };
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
        state.hoverIndex = null;
        $("loadTip").hidden = true;
        drawChart();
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
    if (!listEl || !badge || !restoreBtn) return;
    const items = Array.isArray(rawNotices) ? rawNotices : [];
    const ignored = Math.max(0, num(rawIgnoredCount) ?? 0);
    const sig = JSON.stringify({
      ignored,
      items: items.map((n) => ({ id: n.id, severity: n.severity, title: n.title, detail: n.detail })),
    });
    restoreBtn.hidden = ignored <= 0;
    restoreBtn.disabled = false;
    restoreBtn.textContent = ignored > 0 ? `恢复已忽略 ${ignored}` : "恢复已忽略";
    if (state.noticeSignature === sig) return;
    state.noticeSignature = sig;

    const rank = { critical: 0, warning: 1, info: 2 };
    const sorted = items.slice().sort((a, b) => (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9));
    if (!sorted.length) {
      badge.hidden = true;
      badge.className = "notice-badge";
      badge.textContent = "0";
      const empty = document.createElement("div");
      empty.className = "notice-empty";
      empty.textContent = "当前没有值得注意的异常或提醒";
      listEl.replaceChildren(empty);
      return;
    }

    badge.hidden = false;
    badge.textContent = String(sorted.length);
    const topSeverity = sorted[0].severity || "info";
    badge.className = "notice-badge" + (topSeverity === "critical" ? " critical" : topSeverity === "warning" ? " warning" : "");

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

    // 03 Uptime
    const upSec = num(sys.uptimeSec);
    const up = fmtUptimeParts(upSec);
    $("uptimeMain").textContent = up.main;
    $("uptimeRest").textContent = up.rest;
    $("uptimeSub").textContent = upSec === null ? "等待采样" : "系统已连续运行";
    $("uptimeSub").title = upSec === null ? "" : `共 ${Math.floor(upSec)} 秒（/proc/uptime）`;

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
    renderDocker(d.docker || {});

    // ---------- 次要指标（默认折叠） ----------
    const storageList = Array.isArray(d.storage) ? d.storage : [];
    const st = storageList.find((x) => x && x.key === "tools") || storageList[0];
    let diskSummary = "";
    if (st && st.ok !== false) {
      const diskPct = clamp(num(st.usagePct) ?? 0, 0, 100);
      $("diskUsed").textContent = fmtBytes(st.usedBytes);
      $("diskTotal").textContent = `共 ${fmtBytes(st.totalBytes)}`;
      $("diskPct").textContent = `${diskPct.toFixed(1)}%`;
      $("storageBar").style.width = `${diskPct.toFixed(1)}%`;
      $("diskFree").textContent = fmtBytes(st.freeBytes);
      diskSummary = `存储 ${diskPct.toFixed(1)}%`;
    } else {
      $("diskUsed").textContent = "N/A";
      $("diskTotal").textContent = "读取失败";
      $("diskPct").textContent = "--";
      $("storageBar").style.width = "0%";
      $("diskFree").textContent = "不可用";
    }

    if (net.available) {
      $("netRx").textContent = num(net.rxBytesPerSec) === null ? "采样中" : fmtRate(net.rxBytesPerSec);
      $("netTx").textContent = num(net.txBytesPerSec) === null ? "采样中" : fmtRate(net.txBytesPerSec);
      $("rxTotal").textContent = fmtBytes(net.rxTotalBytes);
      $("txTotal").textContent = fmtBytes(net.txTotalBytes);
      const iface = net.interface || "WAN";
      $("netIface").textContent = `${iface} · WAN 口`;
      $("netIface").title = net.note || "路由器 WAN 口实时出入流量";
      $("noteNetwork").textContent = `网络统计路由器 WAN 口（${iface}）实时出入流量，由宿主机网络命名空间只读采集。`;
    } else {
      $("netRx").textContent = "--";
      $("netTx").textContent = "--";
      $("rxTotal").textContent = "--";
      $("txTotal").textContent = "--";
      $("netIface").textContent = "WAN 不可用";
      $("netIface").title = net.error || net.note || "WAN 采集器未连接";
      $("noteNetwork").textContent = net.error || "WAN 流量采集器未连接，请确认 nas-net-collector 已启动。";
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
    const toolSummary = toolsAvailable && toolsTotal !== null ? `工具 ${toolsOnline}/${toolsTotal}` : "";
    $("moreSummary").textContent = [diskSummary, toolSummary].filter(Boolean).join(" · ") || "存储 · 运行环境 · 工具";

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
    $("noteSmart").textContent = smart.available ? "可用" : "不可用";

    // 历史趋势
    if (cpuPct !== null && memPct !== null) {
      state.history.push({ t: d.ts || Date.now(), cpu: cpuPct, mem: memPct });
      if (state.history.length > MAX_POINTS) state.history.shift();
    }
    $("loadSub").textContent = `最近 ${state.history.length} / ${MAX_POINTS} 个采样点 · 2 秒/次`;
    state.hoverIndex = null;
    $("loadTip").hidden = true;
    drawChart();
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
  function renderDocker(docker) {
    const listEl = $("dockerList");
    const available = docker && docker.available !== false;
    const items = available && Array.isArray(docker.items) ? docker.items : [];
    const total = available ? (num(docker.total) ?? items.length) : null;
    const running = available ? (num(docker.running) ?? items.filter((c) => c.state === "running").length) : null;
    if (!available) {
      $("dockerRun").textContent = "--";
      $("dockerTotal").textContent = "--";
      $("dockerRunHeader").textContent = "--";
      $("dockerTotalHeader").textContent = "--";
      setState("dockerState", "不可用", "idle");
      $("dockerSub").textContent = "Docker 只读代理未连接";
      $("dockerSub").title = docker?.error || "";
      $("dockerNote").textContent = "经 docker-socket-proxy 只读读取全部容器；当前代理不可用";
      listEl.innerHTML = `<div class="empty docker-empty"><b>Docker 只读代理未连接</b><span>${esc(docker?.error || "请在 compose 中添加 docker-socket-proxy 服务")}</span></div>`;
      return;
    }
    $("dockerRun").textContent = String(running ?? 0);
    $("dockerTotal").textContent = String(total ?? 0);
    $("dockerRunHeader").textContent = String(running ?? 0);
    $("dockerTotalHeader").textContent = String(total ?? 0);
    if (!items.length) {
      setState("dockerState", "无容器", "idle");
      $("dockerSub").textContent = "暂无 Docker 容器";
      $("dockerSub").title = "";
      $("dockerNote").textContent = "经只读 Docker 代理读取全部容器状态与 CPU / 内存占用";
      listEl.innerHTML = `<div class="empty">暂无 Docker 容器</div>`;
      return;
    }
    const unhealthy = num(docker.unhealthy) ?? items.filter((c) => c.state === "running" && c.health === "unhealthy").length;
    const pending = num(docker.pending) ?? items.filter((c) => c.state === "running" && c.health === "starting").length;
    const stopped = num(docker.stopped) ?? Math.max(0, (total ?? items.length) - (running ?? 0));
    if (unhealthy > 0) setState("dockerState", `${unhealthy} 异常`, "bad");
    else if (pending > 0) setState("dockerState", `${pending} 检测中`, "warn");
    else if (stopped > 0) setState("dockerState", `${stopped} 未运行`, "warn");
    else setState("dockerState", "健康", "");
    const subParts = [];
    if (stopped > 0) subParts.push(`${stopped} 未运行`);
    if (pending > 0) subParts.push(`${pending} 检测中`);
    if (!subParts.length) subParts.push(unhealthy > 0 ? "其余运行中" : "全部正常");
    $("dockerSub").textContent = subParts.join(" · ");
    $("dockerSub").title = `全部 Docker 容器 ${total ?? items.length} 个，运行中 ${running ?? 0} 个`;
    const missingStats = items.filter((c) => c.state === "running" && !c.statsAvailable).length;
    $("dockerNote").textContent = missingStats > 0
      ? `经只读代理读取；${missingStats} 个运行中容器性能暂不可用`
      : "经只读代理读取全部容器；CPU 为整机占比，内存为已用减去缓存";
    listEl.innerHTML = items.map((c) => {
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
      const inner = `<span class="tool-main"><i class="tool-dot ${esc(meta.dot)}"></i><span class="tool-text"><span class="tool-name">${esc(c.name)}</span>${dockerMetricsHtml(c)}</span></span>
        <span class="tool-trail"><span class="tool-status ${esc(meta.cls)}">${esc(meta.label)}</span>${isTc ? '<i class="chevron" aria-hidden="true"></i>' : ""}</span>`;
      return isTc
        ? `<a class="tool-row docker-row" href="/" title="${esc(title)}">${inner}</a>`
        : `<div class="tool-row docker-row" title="${esc(title)}">${inner}</div>`;
    }).join("");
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

  /* ------------------------- chart ------------------------- */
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
  function drawSeries(ctx, points, color, fillTop, padTop, chartH, fill) {
    if (!points.length) return;
    if (fill && fillTop && points.length > 1) {
      const grad = ctx.createLinearGradient(0, padTop, 0, padTop + chartH);
      grad.addColorStop(0, fillTop);
      grad.addColorStop(1, "rgba(95,224,208,0)");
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
  const CHART_PAD_L = 30;
  const CHART_PAD_R = 6;
  function drawChart() {
    const canvas = $("loadCanvas");
    if (!canvas) return;
    const { ctx, w, h } = setupCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    const pad = { l: CHART_PAD_L, r: CHART_PAD_R, t: 8, b: 22 };
    const cw = Math.max(1, w - pad.l - pad.r);
    const ch = Math.max(1, h - pad.t - pad.b);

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
      ctx.fillText(`${val}`, pad.l - 7, y);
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

    drawSeries(ctx, pts.map((p, i) => [xAt(i), yAt(p.cpu)]), "#5fe0d0", "rgba(95,224,208,.16)", pad.t, ch, true);
    drawSeries(ctx, pts.map((p, i) => [xAt(i), yAt(p.mem)]), "#64d2ff", null, pad.t, ch, false);

    if (state.hoverIndex !== null && pts[state.hoverIndex]) {
      const p = pts[state.hoverIndex];
      const x = xAt(state.hoverIndex);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = "rgba(235,235,245,.22)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ch);
      ctx.stroke();
      ctx.restore();
      drawPoint(ctx, x, yAt(p.cpu), "#5fe0d0");
      drawPoint(ctx, x, yAt(p.mem), "#64d2ff");
    } else {
      const last = pts[pts.length - 1];
      drawPoint(ctx, xAt(pts.length - 1), yAt(last.cpu), "#5fe0d0");
      drawPoint(ctx, xAt(pts.length - 1), yAt(last.mem), "#64d2ff");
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
  function hideTip() {
    state.hoverIndex = null;
    $("loadTip").hidden = true;
    drawChart();
  }
  function showTipAt(clientX, clientY) {
    const canvas = $("loadCanvas");
    const tip = $("loadTip");
    const pts = state.history;
    if (!pts.length) return;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const padL = CHART_PAD_L;
    const padR = CHART_PAD_R;
    const cw = Math.max(1, rect.width - padL - padR);
    const rel = clamp((x - padL) / cw, 0, 1);
    const idx = clamp(Math.round(rel * (pts.length - 1)), 0, pts.length - 1);
    state.hoverIndex = idx;
    drawChart();
    const p = pts[idx];
    tip.innerHTML = `<div class="t-time">${fmtTime(p.t)}</div><div><span class="t-cpu">CPU</span> <b>${p.cpu.toFixed(1)}%</b></div><div><span class="t-mem">内存</span> <b>${p.mem.toFixed(1)}%</b></div>`;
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
  function initHover() {
    const canvas = $("loadCanvas");
    canvas.addEventListener("pointermove", (ev) => {
      if (ev.pointerType === "touch") return;
      showTipAt(ev.clientX, ev.clientY);
    });
    canvas.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType === "touch") showTipAt(ev.clientX, ev.clientY);
    });
    canvas.addEventListener("pointerleave", (ev) => {
      if (ev.pointerType === "touch") return;
      hideTip();
    });
    canvas.addEventListener("pointercancel", hideTip);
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
      setTimeout(drawChart, 130);
    });
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(drawChart, 100);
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
      } catch (err) {
        btn.disabled = false;
        btn.textContent = old;
        showAlert(`恢复失败：${err && err.message ? err.message : "请求失败"}`, "warn");
      }
    });

    initHover();
    tickClock();
    setInterval(tickClock, 1000);
    drawChart();
    if (document.hidden) {
      setSuspended(true);
    } else {
      poll();
      startTimer();
    }
  }

  init();
})();