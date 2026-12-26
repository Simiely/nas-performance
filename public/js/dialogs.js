import { $ } from "./dom.js";

  export function sheetFocusables(sheet) {
    if (!sheet) return [];
    return Array.from(sheet.querySelectorAll('button:not([disabled]):not([hidden]), a[href], select:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      .filter((el) => el.getClientRects().length > 0);
  }
  export function syncSheetBodyLock() {
    const anyOpen = ["noticeSheet", "trendSheet", "dockerSheet", "moreSheet"].some((id) => {
      const el = $(id);
      return el && !el.hidden;
    });
    document.body.classList.toggle("sheet-open", anyOpen);
    // 弹层打开时把背景设为 inert，避免键盘/读屏落到遮罩后的内容。
    for (const el of [document.querySelector(".topbar"), document.querySelector(".shell")]) {
      if (!el) continue;
      if ("inert" in el) el.inert = anyOpen;
      if (anyOpen) el.setAttribute("aria-hidden", "true");
      else el.removeAttribute("aria-hidden");
    }
  }
  export function trapSheetTab(sheet, ev, closeFn) {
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
