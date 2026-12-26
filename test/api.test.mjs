import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 8198;
const BASE = `http://127.0.0.1:${PORT}`;
const SOCK = process.platform === "win32"
  ? `\\\\.\\pipe\\nas-performance-test-${process.pid}`
  : path.join(os.tmpdir(), `nas-performance-test-${process.pid}.sock`);

async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error("server did not become healthy");
}

test("metrics, WAN sidecar, notices ignore/restore and hidden containers persistence", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nas-perf-data-"));
  fs.mkdirSync(path.join(dataDir, "tools"), { recursive: true });
  let count = 0;
  const mock = http.createServer((req, res) => {
    count++;
    const body = JSON.stringify({
      ok: true,
      scope: "wan",
      available: true,
      interface: "eth0",
      rxTotalBytes: 1_000_000 + count * 100_000,
      txTotalBytes: 500_000 + count * 50_000,
      interfaces: ["eth0", "eth1", "br-lan"],
      ts: Date.now(),
    });
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body);
  });
  await new Promise((resolve, reject) => {
    mock.once("error", reject);
    mock.listen(SOCK, resolve);
  });

  const child = spawn(process.execPath, [path.join(ROOT, "server.mjs"), String(PORT)], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: dataDir,
      TOOLS_DIR: path.join(dataDir, "tools"),
      HOST_NET_SOCKET: SOCK,
      DOCKER_PROXY_URL: "off",
      TC_API_URL: "http://127.0.0.1:9/api/tools",
      TC_VERSION_URL: "http://127.0.0.1:9/api/version",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", (d) => process.stderr.write("[child] " + d));

  const getMetrics = async () => (await fetch(`${BASE}/api/metrics`)).json();
  const post = async (p, body) => {
    const r = await fetch(BASE + p, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    return { status: r.status, data: await r.json() };
  };

  try {
    await waitHealth();
    const m1 = await getMetrics();
    assert.equal(m1.ok, true);
    assert.equal(typeof m1.system.uptimeSec, "number");
    assert.equal(typeof m1.cpu.usagePct === "number" || m1.cpu.usagePct === null, true);
    assert.equal(typeof m1.memory.totalBytes, "number");
    assert.equal(m1.network.scope, "wan");
    assert.equal(m1.network.available, true);
    assert.equal(m1.network.interface, "eth0");
    assert.ok(m1.network.rxTotalBytes >= 1_100_000);
    assert.ok(Array.isArray(m1.storage) && m1.storage.length > 0);
    assert.equal(m1.storage.every((s) => s.ok === true), true);
    assert.deepEqual(m1.hiddenContainers, []);

    // /api/storage：每个挂载点独立返回名称、路径、健康(ok)与容量占用
    const st1 = await (await fetch(`${BASE}/api/storage`)).json();
    assert.equal(st1.ok, true);
    assert.deepEqual(st1.storage.map((s) => s.key), ["tools", "data"]);
    for (const st of st1.storage) {
      assert.equal(st.ok, true);
      assert.equal(typeof st.label, "string");
      assert.equal(st.label.includes("/"), false);
      assert.equal(st.path, st.key === "tools" ? path.join(dataDir, "tools") : dataDir);
      assert.equal(typeof st.usedBytes, "number");
      assert.equal(typeof st.totalBytes, "number");
      assert.equal(typeof st.freeBytes, "number");
      assert.equal(typeof st.usagePct, "number");
    }

    const bad = await post("/api/notices/ignore", { id: "bad id!" });
    assert.equal(bad.status, 400);

    const target = (m1.notices || []).find((n) => n.id !== "wan:unavailable");
    assert.ok(target, "expected at least one generated notice (e.g. docker:unavailable)");
    const ig = await post("/api/notices/ignore", { id: target.id });
    assert.equal(ig.status, 200);
    assert.equal(ig.data.ok, true);
    assert.equal(ig.data.ignoredNoticeCount, 1);

    await new Promise((r) => setTimeout(r, 600));
    const m2 = await getMetrics();
    assert.equal(m2.notices.some((n) => n.id === target.id), false);
    assert.equal(m2.ignoredNoticeCount, 1);
    const persisted = JSON.parse(fs.readFileSync(path.join(dataDir, "ignored-notices.json"), "utf8"));
    assert.deepEqual(persisted.ids, [target.id]);

    const rs = await post("/api/notices/restore", {});
    assert.equal(rs.status, 200);
    assert.equal(rs.data.ignoredNoticeCount, 0);
    await new Promise((r) => setTimeout(r, 600));
    const m3 = await getMetrics();
    assert.equal(m3.ignoredNoticeCount, 0);
    assert.equal(m3.notices.some((n) => n.id === target.id), true);

    // 隐藏容器：持久化、校验、恢复单个与全部
    const badHide = await post("/api/docker/hide", { name: "../bad" });
    assert.equal(badHide.status, 400);
    const hide1 = await post("/api/docker/hide", { name: "navidrome" });
    assert.equal(hide1.status, 200);
    assert.deepEqual(hide1.data.hiddenContainers, ["navidrome"]);
    assert.equal(hide1.data.hiddenContainerCount, 1);
    const hideDup = await post("/api/docker/hide", { name: "navidrome" });
    assert.equal(hideDup.status, 200);
    assert.deepEqual(hideDup.data.hiddenContainers, ["navidrome"]);
    const hide2 = await post("/api/docker/hide", { name: "redis" });
    assert.equal(hide2.status, 200);
    assert.deepEqual(hide2.data.hiddenContainers, ["navidrome", "redis"]);

    const mHidden = await getMetrics();
    assert.deepEqual(mHidden.hiddenContainers, ["navidrome", "redis"]);
    const hiddenFile = JSON.parse(fs.readFileSync(path.join(dataDir, "hidden-containers.json"), "utf8"));
    assert.deepEqual(hiddenFile.names, ["navidrome", "redis"]);

    const badUnhide = await post("/api/docker/unhide", { name: "" });
    assert.equal(badUnhide.status, 400);
    const unhide1 = await post("/api/docker/unhide", { name: "navidrome" });
    assert.equal(unhide1.status, 200);
    assert.deepEqual(unhide1.data.hiddenContainers, ["redis"]);
    const unhideAll = await post("/api/docker/unhide", { all: true });
    assert.equal(unhideAll.status, 200);
    assert.deepEqual(unhideAll.data.hiddenContainers, []);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, "hidden-containers.json"), "utf8")).names, []);
    const mCleared = await getMetrics();
    assert.deepEqual(mCleared.hiddenContainers, []);

    // 挂载点不可读时：storage.ok=false 且生成 storage:unavailable 提醒
    fs.rmSync(path.join(dataDir, "tools"), { recursive: true, force: true });
    await new Promise((r) => setTimeout(r, 600));
    const mNoMount = await getMetrics();
    const toolsStorage = mNoMount.storage.find((s) => s.key === "tools");
    assert.equal(toolsStorage.ok, false);
    assert.equal(mNoMount.notices.some((n) => n.id === "storage:unavailable:tools"), true);
    const stNoMount = await (await fetch(`${BASE}/api/storage`)).json();
    assert.equal(stNoMount.storage.find((s) => s.key === "tools").ok, false);
    assert.equal(stNoMount.storage.find((s) => s.key === "data").ok, true);
  } finally {
    child.kill();
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});