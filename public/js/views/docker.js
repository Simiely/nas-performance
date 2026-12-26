import { $, setText, setAttr } from "../dom.js";
import { state } from "../store.js";
import { esc } from "../format.js";
import { setState } from "../ui.js";
import { ICON_EYE_OFF } from "../icons.js";
import { syncSheetBodyLock } from "../dialogs.js";
import { buildDockerView, dockerStateMeta, dockerMetricsHtml, dockerRowTitle, normalizeHiddenNames } from "./docker-view.js";

function renderHiddenDocker(rawHidden) {
  const toggle = $("hiddenToggle");
  const countEl = $("hiddenCount");
  const wrap = $("hiddenDockerList");
  if (!toggle || !countEl || !wrap) return [];
  const names = normalizeHiddenNames(rawHidden);
  const sig = JSON.stringify(names);
  if (state.hiddenListSignature !== sig) {
    state.hiddenListSignature = sig;
    countEl.textContent = String(names.length);
    toggle.hidden = names.length === 0;
    if (!names.length) {
      wrap.hidden = true;
      wrap.innerHTML = "";
      toggle.setAttribute("aria-expanded", "false");
    } else {
      wrap.innerHTML = `<div class="hidden-list-head">
        <span>已隐藏容器</span>
        <button class="hidden-all-btn" type="button" data-unhide-all="1">全部显示</button>
      </div>
      <div class="hidden-rows">
        ${names.map((name) => `<div class="hidden-row"><span class="hidden-name" title="${esc(name)}">${esc(name)}</span><button class="unhide-btn" type="button" data-unhide-container="${esc(name)}" aria-label="显示容器 ${esc(name)}">显示</button></div>`).join("")}
      </div>
      <p class="hidden-hint">隐藏后不再计入异常高亮与提醒；总数与未运行计数仍按全部容器统计。</p>`;
    }
  }
  return names;
}

function setDockerStateAll(text, cls) {
  setState("dockerState", text, cls);
  const modalState = $("dockerModalState");
  if (modalState) setState("dockerModalState", text, cls);
}

function dockerRowHtml(c) {
  const meta = dockerStateMeta(c);
  const isTc = c.name === "tools-center";
  const title = dockerRowTitle(c);
  const main = `<span class="tool-main"><i class="tool-dot ${esc(meta.dot)}"></i><span class="tool-text"><span class="tool-name">${esc(c.name)}</span>${dockerMetricsHtml(c)}</span></span>`;
  const actions = `<span class="docker-actions"><span class="tool-trail"><span class="tool-status ${esc(meta.cls)}">${esc(meta.label)}</span>${isTc ? '<i class="chevron" aria-hidden="true"></i>' : ""}</span><button class="row-hide-btn" type="button" data-hide-container="${esc(c.name)}" aria-label="隐藏容器 ${esc(c.name)}" title="长按容器行后点击隐藏">${ICON_EYE_OFF}</button></span>`;
  const rowCls = `tool-row docker-row${state.revealedDocker === c.name ? " actions-open" : ""}`;
  return isTc
    ? `<div class="${rowCls}" data-container="${esc(c.name)}"><a class="docker-link" href="/" title="${esc(title)}">${main}</a>${actions}</div>`
    : `<div class="${rowCls}" data-container="${esc(c.name)}" title="${esc(title)}">${main}${actions}</div>`;
}

function patchDockerRows(listEl, visibleItems) {
  const rows = listEl.querySelectorAll(".docker-row");
  if (rows.length !== visibleItems.length) return false;
  for (let i = 0; i < visibleItems.length; i++) {
    const c = visibleItems[i];
    const row = rows[i];
    if (!row || row.dataset.container !== c.name) return false;
    const metricsEl = row.querySelector(".docker-metrics");
    const nextMetrics = dockerMetricsHtml(c);
    if (metricsEl && metricsEl.outerHTML !== nextMetrics) metricsEl.outerHTML = nextMetrics;
    const title = dockerRowTitle(c);
    const titleTarget = row.querySelector(".docker-link") || row;
    if (titleTarget.getAttribute("title") !== title) titleTarget.setAttribute("title", title);
    row.classList.toggle("actions-open", state.revealedDocker === c.name);
  }
  return true;
}

export function syncDockerSort(available) {
  const group = $("dockerSort");
  if (!group) return;
  for (const input of group.querySelectorAll('input[name="dockerSort"]')) {
    const checked = input.value === state.dockerSort;
    if (input.checked !== checked) input.checked = checked;
    input.disabled = !available;
  }
}

export function renderDocker(docker, rawHidden) {
  const listEl = $("dockerList");
  const view = buildDockerView(docker, rawHidden, state.dockerSort);
  renderHiddenDocker(view.hiddenNames);
  syncDockerSort(view.available);

  if (!view.available) {
    state.revealedDocker = null;
    setText($("dockerRun"), "--");
    setText($("dockerTotal"), "--");
    setText($("dockerSheetSub"), view.sheetSubText);
    setAttr($("dockerTile"), "aria-label", view.tileAria);
    setDockerStateAll(view.stateText, view.stateCls);
    setText($("dockerSub"), view.subText);
    setAttr($("dockerSub"), "title", (docker && docker.error) || "");
    const sig = JSON.stringify({ mode: "unavailable", error: (docker && docker.error) || "" });
    if (state.dockerListSignature !== sig) {
      state.dockerListSignature = sig;
      listEl.innerHTML = `<div class="empty docker-empty"><b>Docker 只读代理未连接</b><span>${esc((docker && docker.error) || "请在 compose 中添加 docker-socket-proxy 服务")}</span></div>`;
    }
    return;
  }

  setText($("dockerRun"), String(view.running ?? 0));
  setText($("dockerTotal"), String(view.total ?? 0));
  setText($("dockerSheetSub"), view.sheetSubText);
  setDockerStateAll(view.stateText, view.stateCls);
  setText($("dockerSub"), view.subText);
  const total = view.total ?? view.items.length;
  const running = view.running ?? 0;
  setAttr($("dockerSub"), "title", `全部 Docker 容器 ${total} 个，运行中 ${running} 个`);
  setAttr($("dockerTile"), "aria-label", view.tileAria);

  if (view.emptyKind === "none") {
    state.revealedDocker = null;
    const sig = JSON.stringify({ mode: "none" });
    if (state.dockerListSignature !== sig) {
      state.dockerListSignature = sig;
      listEl.innerHTML = `<div class="empty">暂无 Docker 容器</div>`;
    }
    return;
  }

  if (state.revealedDocker && (view.hiddenSet.has(state.revealedDocker) || !view.items.some((c) => c.name === state.revealedDocker))) {
    state.revealedDocker = null;
  }
  if (view.emptyKind === "all-hidden") {
    state.revealedDocker = null;
    const sig = JSON.stringify({ mode: "all-hidden" });
    if (state.dockerListSignature !== sig) {
      state.dockerListSignature = sig;
      listEl.innerHTML = `<div class="empty docker-empty"><b>全部容器已隐藏</b><span>点击上方「已隐藏 ${view.hiddenNames.length}」可重新显示</span></div>`;
    }
    return;
  }

  const activeEl = document.activeElement;
  const activeHide = activeEl && activeEl.classList && activeEl.classList.contains("row-hide-btn")
    ? activeEl.dataset.hideContainer || ""
    : "";
  const structureSig = JSON.stringify(view.visibleItems.map((c) => [
    c.name, c.state, c.health, c.image || "", c.statsAvailable ? 1 : 0, c.name === "tools-center" ? 1 : 0,
  ]));
  const sameStructure = state.dockerListSignature === structureSig && listEl.querySelectorAll(".docker-row").length === view.visibleItems.length;
  if (sameStructure) {
    if (patchDockerRows(listEl, view.visibleItems)) return;
  }
  state.dockerListSignature = structureSig;
  listEl.innerHTML = view.visibleItems.map(dockerRowHtml).join("");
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
  setAttr($("dockerTile"), "aria-expanded", "true");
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
  setAttr($("dockerTile"), "aria-expanded", "false");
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
