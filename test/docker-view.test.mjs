import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeHiddenNames,
  dockerStateMeta,
  dockerMetricsHtml,
  dockerSortItems,
  dockerRowTitle,
  buildDockerView,
} from "../public/js/views/docker-view.js";

const container = (over = {}) => ({
  id: "id-" + (over.name || "x"),
  name: "web",
  image: "nginx:1.27",
  state: "running",
  status: "Up 2 hours (healthy)",
  health: "healthy",
  statsAvailable: true,
  cpuPct: 12.34,
  memBytes: 100 * 1024 * 1024,
  memLimitBytes: 512 * 1024 * 1024,
  memPct: 19.5,
  netRxBytes: 2048,
  netTxBytes: 4096,
  ...over,
});

test("normalizeHiddenNames deduplicates and drops non-string/empty entries", () => {
  assert.deepEqual(normalizeHiddenNames(["a", "", "a", null, 1, "b"]), ["a", "b"]);
  assert.deepEqual(normalizeHiddenNames(undefined), []);
});

test("dockerStateMeta maps states and health to labels/classes", () => {
  assert.deepEqual(dockerStateMeta(container({ health: "unhealthy" })), { dot: "bad", label: "异常", cls: "bad" });
  assert.deepEqual(dockerStateMeta(container({ health: "starting" })), { dot: "warn", label: "检测中", cls: "warn" });
  assert.deepEqual(dockerStateMeta(container({ health: "healthy" })), { dot: "", label: "健康", cls: "" });
  assert.deepEqual(dockerStateMeta(container({ health: null })), { dot: "", label: "运行中", cls: "" });
  assert.deepEqual(dockerStateMeta(container({ state: "restarting", health: null })), { dot: "warn", label: "重启中", cls: "warn" });
  assert.deepEqual(dockerStateMeta(container({ state: "paused", health: null })), { dot: "warn", label: "已暂停", cls: "warn" });
  assert.deepEqual(dockerStateMeta(container({ state: "exited", health: null })), { dot: "off", label: "已停止", cls: "off" });
  assert.deepEqual(dockerStateMeta(container({ state: "created", health: null })), { dot: "off", label: "已创建", cls: "off" });
  assert.equal(dockerStateMeta(container({ state: "weird", health: null })).label, "weird");
});

test("dockerMetricsHtml covers stopped, pending stats, full metrics and missing fields", () => {
  assert.equal(dockerMetricsHtml(container({ state: "exited", statsAvailable: false })), `<span class="docker-metrics muted">未运行，不采样</span>`);
  assert.equal(dockerMetricsHtml(container({ statsAvailable: false })), `<span class="docker-metrics muted">性能采样中</span>`);
  const html = dockerMetricsHtml(container());
  assert.match(html, /CPU <b>12\.3%<\/b>/);
  assert.match(html, /内存 <b>100 MB<\/b>/);
  assert.match(html, /上限 512 MB · 20%/);
  const partial = dockerMetricsHtml(container({ cpuPct: null, memBytes: null, memLimitBytes: null }));
  assert.match(partial, /CPU <b>--<\/b>/);
  assert.match(partial, /内存 <b>--<\/b>/);
  assert.equal(partial.includes("上限"), false);
});

test("dockerSortItems keeps default order and sorts by name/cpu/mem with name tiebreak", () => {
  const a = container({ name: "b", cpuPct: 5, memBytes: 300 });
  const b = container({ name: "a", cpuPct: 5, memBytes: 100 });
  const c = container({ name: "c", cpuPct: 20, memBytes: 200 });
  const d = container({ name: "d", cpuPct: null, memBytes: null });
  const items = [a, b, c, d];
  assert.deepEqual(dockerSortItems(items, "default").map((x) => x.name), ["b", "a", "c", "d"]);
  assert.deepEqual(dockerSortItems(items, "name").map((x) => x.name), ["a", "b", "c", "d"]);
  assert.deepEqual(dockerSortItems(items, "cpu").map((x) => x.name), ["c", "a", "b", "d"]);
  assert.deepEqual(dockerSortItems(items, "mem").map((x) => x.name), ["b", "c", "a", "d"]);
  // 不改变原数组
  assert.deepEqual(items.map((x) => x.name), ["b", "a", "c", "d"]);
});

test("dockerRowTitle includes name/image, status, running stats and net counters", () => {
  const title = dockerRowTitle(container());
  assert.match(title, /^web · nginx:1\.27 · Up 2 hours \(healthy\) · CPU 12\.3% · 内存 100 MB · 网络累计 ↓ 2\.00 KB ↑ 4\.00 KB$/);
  const stopped = dockerRowTitle(container({ state: "exited", statsAvailable: false, netRxBytes: null, netTxBytes: null }));
  assert.equal(stopped, "web · nginx:1.27 · Up 2 hours (healthy)");
});

test("buildDockerView handles unavailable, empty, list, all-hidden and unhealthy summaries", () => {
  const ctx = { available: true, source: "docker-socket-proxy" };

  const un = buildDockerView({ ...ctx, available: false }, [], "default");
  assert.equal(un.emptyKind, "unavailable");
  assert.equal(un.stateText, "不可用");
  assert.equal(un.subText, "Docker 只读代理未连接");
  assert.equal(un.tileAria.includes("只读代理未连接"), true);

  const none = buildDockerView({ ...ctx, available: true, total: 0, running: 0, items: [] }, [], "default");
  assert.equal(none.emptyKind, "none");
  assert.equal(none.stateText, "无容器");
  assert.equal(none.subText, "暂无 Docker 容器");

  const web = container({ name: "web", health: "unhealthy", cpuPct: 30 });
  const api = container({ name: "api", health: "starting", statsAvailable: false, cpuPct: null, memBytes: null, memLimitBytes: null, memPct: null });
  const old = container({ name: "old", state: "exited", health: null, statsAvailable: false });
  const cached = container({ name: "cached", state: "running", health: null, cpuPct: 5 });
  const docker = {
    ...ctx, available: true, items: [web, api, old, cached],
    total: 4, running: 3, stopped: 1, pending: 1,
  };

  // 隐藏未运行容器：不参与异常/未运行提醒，但原始 running/total 计数不变
  const hiddenStopped = buildDockerView(docker, ["old"], "default");
  assert.deepEqual(hiddenStopped.hiddenNames, ["old"]);
  assert.deepEqual(hiddenStopped.visibleItems.map((x) => x.name), ["web", "api", "cached"]);
  assert.equal(hiddenStopped.emptyKind, "list");
  assert.equal(hiddenStopped.stateText, "1 异常");
  assert.equal(hiddenStopped.stateCls, "bad");
  assert.equal(hiddenStopped.unhealthy, 1);
  assert.equal(hiddenStopped.stopped, 0);
  // 副文案展示原始未运行/检测中数量（卡片底部“3 未运行 · 1 检测中”口径）
  assert.equal(hiddenStopped.subText, "1 未运行 · 1 检测中");
  assert.equal(hiddenStopped.sheetSubText, "3 / 4 运行中 · 1 未运行 · 1 检测中");
  // v1.8.4 起 Docker 弹窗不再展示底部说明文案，视图模型不再产出 noteText / hiddenSuffix
  assert.equal(hiddenStopped.noteText, undefined);
  assert.equal(hiddenStopped.hiddenSuffix, undefined);

  // 按 CPU 排序
  const sorted = buildDockerView(docker, ["old"], "cpu");
  assert.deepEqual(sorted.visibleItems.map((x) => x.name), ["web", "cached", "api"]);
  assert.deepEqual(docker.items.map((x) => x.name), ["web", "api", "old", "cached"], "buildDockerView 不应修改原始 docker.items");

  // 全部隐藏
  const allHidden = buildDockerView(docker, ["web", "api", "old", "cached"], "default");
  assert.equal(allHidden.emptyKind, "all-hidden");
  assert.equal(allHidden.visibleItems.length, 0);
  assert.equal(allHidden.unhealthy, 0);
  assert.equal(allHidden.stateText, "健康");
  assert.equal(allHidden.subText, "1 未运行 · 1 检测中");

  // 检测中与纯未运行态
  const onlyPending = buildDockerView({ ...ctx, available: true, items: [api], total: 1, running: 1, pending: 1, stopped: 0 }, [], "default");
  assert.equal(onlyPending.stateText, "1 检测中");
  assert.equal(onlyPending.stateCls, "warn");
  assert.equal(onlyPending.subText, "1 检测中");

  const onlyStopped = buildDockerView({ ...ctx, available: true, items: [old], total: 1, running: 0, pending: 0, stopped: 1 }, [], "default");
  assert.equal(onlyStopped.stateText, "1 未运行");
  assert.equal(onlyStopped.stateCls, "warn");
  assert.equal(onlyStopped.subText, "1 未运行");

  const allHealthy = buildDockerView({ ...ctx, available: true, items: [cached], total: 1, running: 1, pending: 0, stopped: 0 }, [], "default");
  assert.equal(allHealthy.stateText, "健康");
  assert.equal(allHealthy.subText, "全部正常");
  assert.equal(allHealthy.tileAria.includes("全部正常"), true);
});
