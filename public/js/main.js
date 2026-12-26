import { $ } from "./dom.js";
import { state } from "./store.js";
import { ICON_EXPAND, ICON_COLLAPSE } from "./icons.js";
import { trapSheetTab } from "./dialogs.js";
import { poll, setPaused, setSuspended, startTimer } from "./runtime.js";
import { tickClock } from "./ui.js";
import { openNoticeSheet, closeNoticeSheet, initNoticeActions } from "./views/notices.js";
import { openTrendSheet, closeTrendSheet, initTrendHover, drawTrendChart, isTrendOpen } from "./views/trend.js";
import { openDockerSheet, closeDockerSheet } from "./views/docker.js";
import { initDockerActions } from "./views/docker-actions.js";
import { initDockerLongPress } from "./views/docker-gestures.js";
import { openMoreSheet, closeMoreSheet } from "./views/more.js";
import { loadStorage } from "./views/disks.js";

  export function init() {
    document.addEventListener("visibilitychange", () => setSuspended(document.hidden));
    window.addEventListener("pagehide", () => setSuspended(true));
    window.addEventListener("pageshow", () => { if (!document.hidden) setSuspended(false); });
    $("toggleBtn").addEventListener("click", () => setPaused(!state.paused));
    const fsBtn = $("fsBtn");
    if (!document.documentElement.requestFullscreen) fsBtn.hidden = true;
    fsBtn.addEventListener("click", () => {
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
      setTimeout(() => { if (isTrendOpen()) drawTrendChart(); }, 130);
    });
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (isTrendOpen()) drawTrendChart(); }, 100);
    });

    // 值得注意：桌面顶部按钮 / 移动端顶部栏图标 → 同一弹层
    $("noticeBtn").addEventListener("click", openNoticeSheet);
    const noticeBtnMobile = $("noticeBtnMobile");
    if (noticeBtnMobile) noticeBtnMobile.addEventListener("click", openNoticeSheet);
    $("noticeCloseBtn").addEventListener("click", closeNoticeSheet);
    $("noticeSheet").addEventListener("click", (ev) => {
      if (ev.target === ev.currentTarget) closeNoticeSheet();
    });
    $("noticeSheet").addEventListener("keydown", (ev) => trapSheetTab($("noticeSheet"), ev, closeNoticeSheet));

    // CPU / 内存磁贴 → 趋势弹层（点击弹层任意位置或空白区域关闭）
    $("cpuTile").addEventListener("click", () => openTrendSheet("cpu"));
    $("memTile").addEventListener("click", () => openTrendSheet("mem"));
    $("trendSheet").addEventListener("click", closeTrendSheet);
    $("trendSheet").addEventListener("keydown", (ev) => trapSheetTab($("trendSheet"), ev, closeTrendSheet));

    // Docker 健康磁贴 → Docker 容器弹层（内容可交互，仅关闭按钮/遮罩/Esc 关闭）
    $("dockerTile").addEventListener("click", openDockerSheet);
    $("dockerCloseBtn").addEventListener("click", closeDockerSheet);
    $("dockerSheet").addEventListener("click", (ev) => {
      if (ev.target === ev.currentTarget) closeDockerSheet();
    });
    $("dockerSheet").addEventListener("keydown", (ev) => trapSheetTab($("dockerSheet"), ev, closeDockerSheet));

    // 更多信息卡片 → 运行环境与 Tools Center 工具弹窗
    $("moreTile").addEventListener("click", openMoreSheet);
    $("moreCloseBtn").addEventListener("click", closeMoreSheet);
    $("moreSheet").addEventListener("click", (ev) => {
      if (ev.target === ev.currentTarget) closeMoreSheet();
    });
    $("moreSheet").addEventListener("keydown", (ev) => trapSheetTab($("moreSheet"), ev, closeMoreSheet));

    initDockerActions();
    initNoticeActions(poll);

    initDockerLongPress();
    loadStorage();
    initTrendHover();
    tickClock();
    setInterval(tickClock, 1000);
    if (document.hidden) {
      setSuspended(true);
    } else {
      poll();
      startTimer();
    }
  }

init();
