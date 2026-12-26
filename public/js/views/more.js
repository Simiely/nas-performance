import { $ } from "../dom.js";
import { state } from "../store.js";
import { esc, num, fmtBytes } from "../format.js";
import { syncSheetBodyLock } from "../dialogs.js";

    // 04 Docker health: 全部 Docker 容器（经只读 socket 代理）
  export function renderToolsCard(tools) {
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
    const toolsSig = JSON.stringify({
      available: toolsAvailable,
      error: tools?.error || "",
      items: items.map((t) => [t.id, t.name || "", t.type || "", t.status || "", t.health || "", !!t.paused, t.port || "", t.url || ""]),
    });
    if (state.toolsSignature !== toolsSig) {
      state.toolsSignature = toolsSig;
      renderTools(tools, items);
    }
    state.toolSummary = toolsAvailable && toolsTotal !== null ? `工具 ${toolsOnline}/${toolsTotal}` : "";
    updateMoreSummary();
  }

  export function updateMoreSummary() {
    const el = $("moreSummary");
    if (!el) return;
    const lines = [state.storageSummary, state.toolSummary].filter(Boolean);
    const flat = lines.length ? lines.join(" · ") : "运行环境 · 工具";
    el.textContent = lines.length ? lines.join("\n") : "运行环境 · 工具";
    el.title = flat;
    const tile = $("moreTile");
    if (tile) tile.setAttribute("aria-label", `更多信息：${flat}，点击查看`);
  }

  export function renderTools(tools, items) {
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

  export function renderMoreInfo({ sys, cpu, mem, smart, cores }) {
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
  }

  export function openMoreSheet() {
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
  export function closeMoreSheet() {
    const sheet = $("moreSheet");
    if (!sheet || sheet.hidden) return;
    sheet.hidden = true;
    $("moreTile").setAttribute("aria-expanded", "false");
    syncSheetBodyLock();
    const prev = state.moreFocus;
    state.moreFocus = null;
    if (prev && typeof prev.focus === "function") prev.focus({ preventScroll: true });
  }
