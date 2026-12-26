import { $ } from "../dom.js";
import { state, DOCKER_SORTS, DEFAULT_DOCKER_SORT, saveDockerSort } from "../store.js";
import { postJson, DOCKER_HIDE_API, DOCKER_UNHIDE_API } from "../api.js";
import { showAlert } from "../ui.js";
import { renderDocker, syncDockerSort } from "./docker.js";

  export function initDockerActions() {
    syncDockerSort(true);
    $("dockerSort").addEventListener("change", (ev) => {
      const target = ev.target;
      if (!target || target.name !== "dockerSort") return;
      state.dockerSort = DOCKER_SORTS.includes(target.value) ? target.value : DEFAULT_DOCKER_SORT;
      saveDockerSort(state.dockerSort);
      if (state.lastData) {
        renderDocker(state.lastData.docker || {}, state.lastData.hiddenContainers || []);
      }
    });

    $("dockerList").addEventListener("click", async (ev) => {
      const btn = ev.target.closest(".row-hide-btn");
      if (!btn || btn.disabled || !state.lastData) return;
      const name = btn.dataset.hideContainer;
      if (!name) return;
      btn.disabled = true;
      try {
        const r = await postJson(DOCKER_HIDE_API, { name });
        state.revealedDocker = null;
        state.lastData.hiddenContainers = Array.isArray(r.hiddenContainers) ? r.hiddenContainers : [];
        renderDocker(state.lastData.docker || {}, state.lastData.hiddenContainers);
      } catch (err) {
        btn.disabled = false;
        showAlert(`隐藏容器失败：${err && err.message ? err.message : "请求失败"}`, "warn");
      }
    });

    $("hiddenToggle").addEventListener("click", () => {
      const wrap = $("hiddenDockerList");
      const opening = wrap.hidden;
      wrap.hidden = !opening;
      $("hiddenToggle").setAttribute("aria-expanded", opening ? "true" : "false");
    });

    $("hiddenDockerList").addEventListener("click", async (ev) => {
      const btn = ev.target.closest("[data-unhide-all], [data-unhide-container]");
      if (!btn || btn.disabled || !state.lastData) return;
      const all = btn.hasAttribute("data-unhide-all");
      const name = btn.dataset.unhideContainer;
      if (!all && !name) return;
      btn.disabled = true;
      try {
        const r = await postJson(DOCKER_UNHIDE_API, all ? { all: true } : { name });
        state.lastData.hiddenContainers = Array.isArray(r.hiddenContainers) ? r.hiddenContainers : [];
        renderDocker(state.lastData.docker || {}, state.lastData.hiddenContainers);
      } catch (err) {
        btn.disabled = false;
        showAlert(`显示容器失败：${err && err.message ? err.message : "请求失败"}`, "warn");
      }
    });
  }
