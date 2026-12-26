import { $ } from "./dom.js";
import { state, POLL_MS } from "./store.js";
import { API } from "./api.js";
import { fmtTime } from "./format.js";
import { showAlert, clearAlert, setConn } from "./ui.js";
import { ICON_PAUSE, ICON_PLAY } from "./icons.js";
import { render } from "./render.js";
import { isTrendOpen, renderTrendSummary, drawTrendChart } from "./views/trend.js";

  function abortInFlight() {
    if (state.abortController) {
      state.abortController.abort();
      state.abortController = null;
    }
  }
  export async function poll() {
    if (state.inFlight || state.paused || state.suspended) return;
    state.inFlight = true;
    const controller = new AbortController();
    state.abortController = controller;
    try {
      const res = await fetch(API, { cache: "no-store", headers: { accept: "application/json" }, signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || data.ok !== true) throw new Error("返回数据格式异常");
      if (state.paused || state.suspended) return;
      state.lastData = data;
      clearAlert();
      if (!state.paused && !state.suspended) {
        setConn("ok", "实时连接");
        $("updatedText").textContent = `更新于 ${fmtTime(data.ts)}`;
      }
      render(data);
    } catch (err) {
      if (err && err.name === "AbortError") return;
      if (!state.paused && !state.suspended) {
        const raw = err && err.message ? err.message : "网络错误";
        const msg = /failed to fetch|networkerror|load failed/i.test(raw) ? "无法连接采集接口" : raw;
        setConn("err", state.lastData ? "连接中断" : "连接失败");
        $("updatedText").textContent = `采集失败：${msg} · 自动重试中`;
        showAlert(`采集失败：${msg} · 正在自动重试${state.lastData ? "，当前显示上次数据" : "，尚未取得数据"}`, "warn");
      }
    } finally {
      if (state.abortController === controller) state.abortController = null;
      state.inFlight = false;
    }
  }
  export function startTimer() {
    stopTimer();
    if (state.paused || state.suspended) return;
    state.timer = setInterval(poll, POLL_MS);
  }
  export function stopTimer() {
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
  }
  export function setPaused(paused) {
    state.paused = paused;
    const btn = $("toggleBtn");
    btn.innerHTML = paused ? ICON_PLAY : ICON_PAUSE;
    btn.title = paused ? "继续自动刷新" : "暂停自动刷新";
    btn.setAttribute("aria-label", paused ? "继续自动刷新" : "暂停自动刷新");
    btn.classList.toggle("on", paused);
    if (paused) {
      abortInFlight();
      stopTimer();
      setConn("paused", "已暂停");
      $("updatedText").textContent = "已暂停自动刷新";
    } else if (state.suspended) {
      setConn("paused", "后台暂停");
      $("updatedText").textContent = "页面未在前台 · 暂停采样";
    } else {
      startTimer();
      setConn("ok", "实时连接");
      $("updatedText").textContent = "正在恢复刷新…";
      poll();
    }
  }
  export function setSuspended(suspended) {
    if (state.suspended === suspended) return;
    state.suspended = suspended;
    if (suspended) {
      abortInFlight();
      stopTimer();
      state.hiddenAt = Date.now();
    }
    if (state.paused) return;
    if (suspended) {
      setConn("paused", "后台暂停");
      $("updatedText").textContent = "页面未在前台 · 暂停采样";
    } else {
      if (state.hiddenAt && Date.now() - state.hiddenAt > 8000) {
        state.history = [];
        state.trendHoverIndex = null;
        if ($("trendTip")) $("trendTip").hidden = true;
        if (isTrendOpen()) drawTrendChart();
      }
      state.hiddenAt = 0;
      setConn("ok", "实时连接");
      $("updatedText").textContent = "正在恢复刷新…";
      startTimer();
      poll();
    }
  }
