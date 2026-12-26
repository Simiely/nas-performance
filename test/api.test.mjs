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

test("metrics, WAN sidecar, notices ignore/restore and persistence", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nas-perf-data-"));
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
  } finally {
    child.kill();
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});