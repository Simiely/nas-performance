import { $ } from "./dom.js";
import { fmtTime } from "./format.js";

  export function showAlert(text, kind) {
    const bar = $("alertBar");
    if (!bar) return;
    bar.textContent = text;
    bar.className = `alert-bar ${kind || ""}`.trim();
    bar.hidden = false;
  }
  export function clearAlert() {
    const bar = $("alertBar");
    if (!bar || bar.hidden) return;
    bar.hidden = true;
    bar.textContent = "";
  }
  export function setConn(kind, text) {
    const pill = $("connPill");
    pill.classList.remove("ok", "err", "paused");
    if (kind) pill.classList.add(kind);
    $("connText").textContent = text;
  }
  export function setState(id, text, cls) {
    const el = $(id);
    el.textContent = text;
    el.className = `state ${cls || ""}`.trim();
  }
  export function tickClock() {
    $("clock").textContent = fmtTime(Date.now());
  }
