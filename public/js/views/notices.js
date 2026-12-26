import { $ } from "../dom.js";
import { state } from "../store.js";
import { num } from "../format.js";
import { showAlert } from "../ui.js";
import { postJson, NOTICE_IGNORE_API, NOTICE_RESTORE_API } from "../api.js";
import { syncSheetBodyLock } from "../dialogs.js";
import { SEVERITY_ORDER } from "../../shared/contract.mjs";

  export function renderNotices(rawNotices, rawIgnoredCount) {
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

    const rank = SEVERITY_ORDER;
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
  export function openNoticeSheet() {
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
  export function closeNoticeSheet() {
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
  export function initNoticeActions(poll) {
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
  }
