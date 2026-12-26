import { $ } from "../dom.js";
import { state } from "../store.js";
import { esc, num, clamp, fmtBytes } from "../format.js";
import { STORAGE_API } from "../api.js";
import { THRESHOLDS } from "../../shared/contract.mjs";
import { updateMoreSummary } from "./more.js";

  // 外挂硬盘：每块宿主机外挂盘单独一张卡片，分别显示健康状态与占用容量；只在打开页面时读取一次（/api/storage），不随 2 秒轮询刷新
export function diskCardHtml({ label, path, stateText, stateCls, body }) {
    const pathHtml = path ? `<span class="disk-path">${esc(path)}</span>` : "";
    return `<article class="card panel disk-panel" aria-label="${esc(label)} 状态">
      <header class="panel-head">
        <div class="disk-title"><h2 class="panel-title">${esc(label)}</h2>${pathHtml}</div>
        <span class="state ${esc(stateCls)}">${esc(stateText)}</span>
      </header>
      <div class="disk-body">${body}</div>
    </article>`;
  }
export function renderStorage(rawStorage, errorMessage) {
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
      const pctCls = pct >= THRESHOLDS.storage.critical ? "bad" : pct >= THRESHOLDS.storage.warn ? "warn" : "";
      const used = fmtBytes(st.usedBytes);
      const total = fmtBytes(st.totalBytes);
      const free = fmtBytes(st.freeBytes);
      return diskCardHtml({
        label, path: mountPath,
        stateText: pct >= THRESHOLDS.storage.critical ? "空间不足" : "健康", stateCls: pctCls,
        body: `<div class="disk-value" title="${esc(label)} · 已用 ${esc(used)} / 共 ${esc(total)} · 剩余 ${esc(free)}"><b>${pct.toFixed(1)}</b><small>%</small></div>
          <div class="disk-sub"><span class="disk-sub-full">已用 <b>${esc(used)}</b> / 共 ${esc(total)}</span><span class="disk-sub-compact"><b>${esc(used)}</b> / ${esc(total)}</span></div>
          <div class="disk-meta">剩余 ${esc(free)}</div>
          <div class="bar"><i class="storage ${pctCls}" style="width:${pct.toFixed(1)}%"></i></div>`,
      });
    }).join(""));
    state.storageSummary = failed.length
      ? `硬盘 ${okList.length}/${list.length} 正常`
      : `硬盘 ${okList.length} 块健康`;
    updateMoreSummary();
  }

export async function loadStorage() {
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
