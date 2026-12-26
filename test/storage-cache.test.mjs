import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitHealth(base) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${base}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not become healthy");
}

test("host storage cache: single-flight, short TTL, and no caching when sidecar is down", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nas-perf-storage-"));
  const sock = path.join(dataDir, "host.sock");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let disksCalls = 0;
  let mode = "ok";
  const disk = {
    key: "usb2", path: "/mnt/usb2", device: "/dev/sda1", fstype: "ext4", ok: true,
    totalBytes: 16_000_000_000_000, usedBytes: 8_000_000_000_000, freeBytes: 8_000_000_000_000, usagePct: 50,
  };
  const mock = http.createServer((req, res) => {
    const u = req.url || "";
    let status = 200;
    let payload;
    if (u.startsWith("/disks")) {
      disksCalls++;
      if (mode === "down") {
        status = 503;
        payload = { ok: false, available: false, error: "未挂载宿主机 /mnt（测试模拟）" };
      } else {
        payload = { ok: true, scope: "host-disks", available: true, disks: [disk], ts: Date.now() };
      }
    } else if (u.startsWith("/net")) {
      payload = { ok: true, scope: "wan", available: true, interface: "eth0", rxTotalBytes: 1000, txTotalBytes: 500, interfaces: ["eth0"] };
    } else {
      status = 404;
      payload = { ok: false };
    }
    const body = JSON.stringify(payload);
    // 模拟实际采集器延迟，确保并发请求会落在同一个 in-flight promise 上
    setTimeout(() => {
      if (res.writableEnded) return;
      res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      res.end(body);
    }, u.startsWith("/disks") ? 80 : 5);
  });
  await new Promise((resolve, reject) => {
    mock.once("error", reject);
    mock.listen(sock, resolve);
  });

  const child = spawn(process.execPath, [path.join(ROOT, "server.mjs"), String(port)], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      HOST_NET_SOCKET: sock,
      STORAGE_CACHE_MS: "400",
      DOCKER_PROXY_URL: "off",
      TC_API_URL: "http://127.0.0.1:9/api/tools",
      TC_VERSION_URL: "http://127.0.0.1:9/api/version",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", (d) => process.stderr.write("[child-storage] " + d));

  try {
    await waitHealth(base);

    // 冷启动并发：6 个显式 storage 请求 + 1 个 metrics 请求共享同一个 in-flight 采集
    const results = await Promise.all([
      ...Array.from({ length: 6 }, () => fetch(`${base}/api/storage`).then((r) => r.json())),
      fetch(`${base}/api/metrics`).then((r) => r.json()),
    ]);
    for (const r of results.slice(0, 6)) {
      assert.equal(r.ok, true);
      assert.equal(r.storage[0].key, "usb2");
    }
    assert.equal(results[6].storage[0].key, "usb2");
    assert.equal(disksCalls, 1, "并发请求应只触发一次 /disks 采集");

    // TTL 内再次请求：命中缓存
    const cached = await (await fetch(`${base}/api/storage`)).json();
    assert.equal(cached.storage[0].key, "usb2");
    assert.equal(disksCalls, 1, "TTL 内应复用缓存");

    // TTL 过期后采集器不可用：返回失败且不写入缓存
    await new Promise((r) => setTimeout(r, 520));
    mode = "down";
    const down = await (await fetch(`${base}/api/storage`)).json();
    assert.equal(disksCalls, 2);
    assert.equal(down.storage.length, 1);
    assert.equal(down.storage[0].key, "host");
    assert.equal(down.storage[0].ok, false);
    assert.match(down.storage[0].error, /宿主机 \/mnt/);

    // 采集器恢复后立即生效：失败结果没有被缓存
    mode = "ok";
    const recovered = await (await fetch(`${base}/api/storage`)).json();
    assert.equal(disksCalls, 3);
    assert.equal(recovered.storage[0].key, "usb2");
    assert.equal(recovered.storage[0].ok, true);

    // 成功结果重新进入 TTL 缓存
    const again = await (await fetch(`${base}/api/storage`)).json();
    assert.equal(again.storage[0].key, "usb2");
    assert.equal(disksCalls, 3);
  } finally {
    child.kill();
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
