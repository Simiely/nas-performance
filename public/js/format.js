import { THRESHOLDS } from "../shared/contract.mjs";

  /* ------------------------- utils ------------------------- */
  export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  export const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  export function fmtBytes(n) {
    const v0 = num(n);
    if (v0 === null) return "--";
    if (Math.abs(v0) < 1024) return `${Math.round(v0)} B`;
    const units = ["KB", "MB", "GB", "TB", "PB"];
    let v = v0, i = -1;
    do { v /= 1024; i++; } while (Math.abs(v) >= 1024 && i < units.length - 1);
    const digits = Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2;
    return `${v.toFixed(digits)} ${units[i]}`;
  }
  export function fmtRate(n) {
    const v = num(n);
    return v === null ? "--" : `${fmtBytes(v)}/s`;
  }
  export function fmtUptimeParts(sec) {
    const s = num(sec);
    if (s === null) return { days: "--", unit: "", hours: "", minutes: "" };
    const total = Math.max(0, Math.floor(s));
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    return { days: String(days), unit: "天", hours: `${hours}小时`, minutes: `${minutes}分` };
  }
  export function fmtTime(ts) {
    const d = new Date(ts || Date.now());
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  export function level(p) {
    if (p === null) return ["等待", "idle"];
    if (p >= THRESHOLDS.cpu.levelAlert) return ["告警", "bad"];
    if (p >= THRESHOLDS.cpu.levelWarn) return ["偏高", "warn"];
    return ["正常", ""];
  }
  export function thermalLevel(c) {
    if (c === null) return ["不可用", "idle"];
    if (c >= THRESHOLDS.thermal.levelAlert) return ["告警", "bad"];
    if (c >= THRESHOLDS.thermal.levelWarn) return ["偏高", "warn"];
    return ["正常", ""];
  }
