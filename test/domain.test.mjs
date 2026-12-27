import test from "node:test";
import assert from "node:assert/strict";
import { THRESHOLDS, LIMITS, SEVERITY_ORDER } from "../public/shared/contract.mjs";
import { isValidNoticeId, isValidContainerName, sanitizeIgnoredIds, sanitizeHiddenNames } from "../src/domain/preferences.mjs";
import { normalizeHostDisk, formatDiskLabel } from "../src/domain/storage.mjs";
import { buildNotices, formatBytesShort } from "../src/domain/health-policy.mjs";
import { level, thermalLevel, fmtUptimeParts, fmtBytes } from "../public/js/format.js";

test("shared contract: 状态阈值与提醒阈值分轨且唯一来源", () => {
  assert.equal(THRESHOLDS.cpu.levelWarn, 75);
  assert.equal(THRESHOLDS.cpu.levelAlert, 90);
  assert.equal(THRESHOLDS.cpu.warn, 90);
  assert.equal(THRESHOLDS.cpu.critical, 95);
  assert.deepEqual(SEVERITY_ORDER, { critical: 0, warning: 1, info: 2 });
  assert.deepEqual(level(null), ["等待", "idle"]);
  assert.deepEqual(level(74), ["正常", ""]);
  assert.deepEqual(level(75), ["偏高", "warn"]);
  assert.deepEqual(level(90), ["告警", "bad"]);
  assert.deepEqual(thermalLevel(70), ["偏高", "warn"]);
  assert.deepEqual(thermalLevel(85), ["告警", "bad"]);
});

test("domain preferences: 校验与去重上限", () => {
  assert.equal(isValidNoticeId("cpu:high"), true);
  assert.equal(isValidNoticeId("../bad"), false);
  assert.equal(isValidContainerName("tools-center"), true);
  assert.equal(isValidContainerName("-bad"), false);
  assert.deepEqual(sanitizeIgnoredIds(["a", "a", "bad id", "b"]), ["a", "b"]);
  assert.deepEqual(sanitizeHiddenNames(["a", "a", "", "b"]), ["a", "b"]);
  const many = Array.from({ length: LIMITS.maxIgnoredNotices + 10 }, (_, i) => `n${i}`);
  assert.equal(sanitizeIgnoredIds(many).length, LIMITS.maxIgnoredNotices);
});

test("domain storage: 容量标签与失败项归一化", () => {
  assert.equal(formatDiskLabel(16e12, "usb2"), "16T 外挂硬盘");
  const ok = normalizeHostDisk({ key: "usb2", totalBytes: 16e12, usedBytes: 8e12, freeBytes: 8e12, usagePct: 50, path: "/mnt/usb2" });
  assert.equal(ok.label, "16T 外挂硬盘");
  assert.equal(ok.ok, true);
  assert.equal(ok.usagePct, 50);
  const bad = normalizeHostDisk({ key: "usb1", ok: false, error: "未挂载" });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "未挂载");
  assert.equal(bad.totalBytes, 0);
});

test("health-policy: 提醒阈值、严重级别排序与隐藏容器过滤", () => {
  const base = {
    cpu: { usagePct: 96 },
    memory: { usagePct: 91 },
    storage: [{ key: "usb2", label: "16T 外挂硬盘", ok: true, usagePct: 96, freeBytes: 1e12 }],
    network: { available: false, error: "WAN 采集器未连接" },
    thermal: { available: true, maxCelsius: 86, sensors: [{ name: "cpu", celsius: 86 }] },
    tools: { available: true },
    docker: { available: true, items: [{ name: "bad", state: "running", health: "unhealthy", status: "unhealthy" }, { name: "hidden", state: "exited", status: "exited" }] },
    hiddenContainers: ["hidden"],
  };
  const list = buildNotices(base);
  const ids = list.map((n) => n.id).sort();
  assert.deepEqual(ids, ["cpu:high", "docker:unhealthy:bad", "memory:high", "storage:high:usb2", "thermal:high", "wan:unavailable"].sort());
  const ranks = list.map((n) => SEVERITY_ORDER[n.severity]);
  assert.deepEqual(ranks, ranks.slice().sort((a, b) => a - b));
  assert.equal(list.find((n) => n.id === "cpu:high").severity, "critical");
  assert.equal(list.find((n) => n.id === "memory:high").severity, "warning");
  assert.equal(list.some((n) => n.id.includes("hidden")), false);
  const below = buildNotices({ ...base, cpu: { usagePct: 89 }, memory: { usagePct: 89 }, storage: [{ key: "usb", ok: true, usagePct: 89, freeBytes: 1 }], thermal: { available: true, maxCelsius: 69, sensors: [] }, network: {}, tools: {}, docker: { available: true, items: [] } });
  assert.deepEqual(below, []);
  assert.equal(formatBytesShort(1024), "1.00 KB");
  assert.equal(fmtBytes(1024), "1.00 KB");
  assert.deepEqual(fmtUptimeParts(90061), { days: "1", unit: "天", hours: "1小时", minutes: "1分" });
  assert.deepEqual(fmtUptimeParts(86399), { days: "0", unit: "天", hours: "23小时", minutes: "59分" });
  assert.deepEqual(fmtUptimeParts(null), { days: "--", unit: "", hours: "", minutes: "" });
});
