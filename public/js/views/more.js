import { $, setAttr, setText } from "../dom.js";
import { state } from "../store.js";
import { esc, num } from "../format.js";
import { syncSheetBodyLock } from "../dialogs.js";
import { classifyTools, groupTools, toolsCountLabel } from "./more-view.js";

    // 04 Docker health: 全部 Docker 容器（经只读 socket 代理）
  export function renderToolsCard(tools) {
    const items = Array.isArray(tools.items) ? tools.items : [];
    const toolsAvailable = tools.available !== false;
    const { staticCount, serviceCount } = classifyTools(tools);
    setText($("moreStaticCount"), staticCount ?? "--");
    setText($("moreServiceCount"), serviceCount ?? "--");
    let toolsOnline = null;
    let toolsTotal = null;
    if (toolsAvailable) {
      toolsTotal = num(tools.total) ?? items.length;
      toolsOnline = num(tools.online) ?? items.filter((t) => (t.status === "running" || t.status === "static") && !t.paused).length;
      $("toolOnline").textContent = String(toolsOnline);
      $("toolTotal").textContent = String(toolsTotal);
      setText($("toolsExpandedSub"), `${toolsOnline} / ${toolsTotal} 在线`);
    } else {
      $("toolOnline").textContent = "--";
      $("toolTotal").textContent = "--";
      setText($("toolsExpandedSub"), "工具列表不可用");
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
    state.toolSummary = toolsCountLabel(staticCount, serviceCount);
    updateMoreSummary();
  }

  export function updateMoreSummary() {
    const text = state.toolSummary || "工具列表不可用";
    const el = $("moreSummary");
    if (el && el.title !== text) el.title = text;
    const tile = $("moreTile");
    if (tile) setAttr(tile, "aria-label", `已部署工具：${text}，点击查看`);
  }

  function toolRowHtml(t) {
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
  }

  export function renderTools(tools, items) {
    const modalEl = $("toolList");
    const expandedEl = $("toolsExpandedList");
    const groups = groupTools(tools);
    if (!tools || !groups) {
      const empty = `<div class="empty">${esc(tools?.error || "无法读取 Tools Center 工具列表")}</div>`;
      if (modalEl) modalEl.innerHTML = empty;
      if (expandedEl) expandedEl.innerHTML = empty;
      return;
    }
    const ordered = [...groups.services, ...groups.statics, ...groups.others];
    if (modalEl) {
      modalEl.innerHTML = ordered.length ? ordered.map((t) => toolRowHtml(t)).join("") : `<div class="empty">暂无工具</div>`;
    }
    if (expandedEl) {
      if (!ordered.length) {
        expandedEl.innerHTML = `<div class="empty">暂无工具</div>`;
      } else {
        const sections = [
          ["services", "服务", groups.services],
          ["statics", "静态", groups.statics],
          ["others", "其他", groups.others],
        ].filter(([, , list]) => list.length);
        expandedEl.innerHTML = sections.map(([key, label, list]) => `
          <section class="tool-group" data-group="${key}" aria-label="${label}">
            <header class="tool-group-head"><span class="tool-group-label">${label}</span><span class="tool-group-count">${list.length}</span></header>
            <div class="tool-group-grid">${list.map((t) => toolRowHtml(t)).join("")}</div>
          </section>`).join("");
      }
    }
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
