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
