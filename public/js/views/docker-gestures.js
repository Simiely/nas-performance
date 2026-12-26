import { $ } from "../dom.js";
import { state } from "../store.js";
import { setRevealedDocker } from "./docker.js";

  function clearPress() {
    if (state.press) {
      clearTimeout(state.press.timer);
      state.press = null;
    }
  }
  export function initDockerLongPress() {
    const listEl = $("dockerList");
    if (!listEl) return;
    const LONG_PRESS_MS = 460;
    const MOVE_LIMIT = 10;

    listEl.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType === "mouse" && ev.button !== 0) return;
      // 已展开的行：允许正常点击眼睛按钮或 tools-center 链接
      if (ev.target.closest(".row-hide-btn")) return;
      const row = ev.target.closest(".docker-row");
      if (!row) return;
      const name = row.dataset.container;
      if (!name || state.revealedDocker === name) return;
      if (state.revealedDocker) setRevealedDocker(null);
      clearPress();
      const press = {
        name, pointerId: ev.pointerId, x: ev.clientX, y: ev.clientY,
        timer: setTimeout(() => {
          if (state.press !== press) return;
          state.press = null;
          state.suppressClickUntil = Date.now() + 600;
          setRevealedDocker(name);
        }, LONG_PRESS_MS),
      };
      state.press = press;
    });
    listEl.addEventListener("pointermove", (ev) => {
      const press = state.press;
      if (!press || ev.pointerId !== press.pointerId) return;
      if (Math.hypot(ev.clientX - press.x, ev.clientY - press.y) > MOVE_LIMIT) clearPress();
    });
    const endPress = (ev) => {
      const press = state.press;
      if (!press) return;
      if (ev && ev.pointerId !== undefined && press.pointerId !== ev.pointerId) return;
      clearPress();
    };
    listEl.addEventListener("pointerup", endPress);
    listEl.addEventListener("pointercancel", endPress);
    listEl.addEventListener("pointerleave", endPress);
    // 触屏长按会触发系统菜单/链接预览，容器行内禁用
    listEl.addEventListener("contextmenu", (ev) => {
      if (ev.target.closest(".docker-row")) ev.preventDefault();
    });
    // 长按已弹出操作时，抬手产生的 click 不触发 tools-center 跳转
    listEl.addEventListener("click", (ev) => {
      if (Date.now() < state.suppressClickUntil) {
        ev.preventDefault();
        ev.stopPropagation();
        state.suppressClickUntil = 0;
      }
    }, true);
    // 点击已展开行之外的任何位置收起操作按钮
    document.addEventListener("pointerdown", (ev) => {
      if (!state.revealedDocker) return;
      if (ev.target.closest(".row-hide-btn")) return;
      const row = ev.target.closest(".docker-row");
      if (row && row.dataset.container === state.revealedDocker) return;
      setRevealedDocker(null);
    }, true);
  }
