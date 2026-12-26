import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 8198;
const BASE = `http://127.0.0.1:${PORT}`;
const SOCK = process.platform === "win32"
  ? `\\\\.\\pipe\\nas-performance-test-${process.pid}`
  : path.join(os.tmpdir(), `nas-performance-test-${process.pid}.sock`);

async function waitHealth(base = BASE) {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${base}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error("server did not become healthy");
}

test("metrics, WAN sidecar, host external disks, notices ignore/restore and hidden containers persistence", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nas-perf-data-"));
  let count = 0;
  let disksMode = "ok";
  const diskUsb2 = {
    key: "usb2", path: "/mnt/usb2", device: "/dev/sda1", fstype: "ext4", ok: true,
    totalBytes: 16_000_000_000_000, usedBytes: 8_000_000_000_000, freeBytes: 8_000_000_000_000, usagePct: 50,
  };
  const diskUsb1 = {
    key: "usb1", path: "/mnt/usb1", device: "/dev/sdb1", fstype: "ext4", ok: true,
    totalBytes: 4_000_000_000_000, usedBytes: 3_000_000_000_000, freeBytes: 1_000_000_000_000, usagePct: 75,
  };
  const mock = http.createServer((req, res) => {
    count++;
    let status = 200;
    let payload;
    if ((req.url || "").startsWith("/disks")) {
      if (disksMode === "error") {
        status = 503;
        payload = { ok: false, available: false, error: "未挂载宿主机 /mnt（测试）" };
      } else {
        const disks = disksMode === "partial"
          ? [{ ...diskUsb2 }, { ...diskUsb1, ok: false, error: "未挂载", totalBytes: 0, usedBytes: 0, freeBytes: 0, usagePct: 0 }]
          : [{ ...diskUsb2 }, { ...diskUsb1 }];
        payload = { ok: true, scope: "host-disks", available: true, disks, ts: Date.now() };
      }
    } else {
      payload = {
        ok: true,
        scope: "wan",
        available: true,
        interface: "eth0",
        rxTotalBytes: 1_000_000 + count * 100_000,
        txTotalBytes: 500_000 + count * 50_000,
        interfaces: ["eth0", "eth1", "br-lan"],
        ts: Date.now(),
      };
    }
    const body = JSON.stringify(payload);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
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
      HOST_NET_SOCKET: SOCK,
      STORAGE_CACHE_MS: "0",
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
    assert.deepEqual(m1.storage.map((s) => s.key), ["usb2", "usb1"]);
    assert.deepEqual(m1.hiddenContainers, []);

    // /api/storage：只返回宿主机外挂硬盘，不再返回容器 /app/tools 与 /app/data 目录
    const st1 = await (await fetch(`${BASE}/api/storage`)).json();
    assert.equal(st1.ok, true);
    assert.deepEqual(st1.storage.map((s) => s.key), ["usb2", "usb1"]);
    assert.deepEqual(st1.storage.map((s) => s.label), ["16T 外挂硬盘", "4T 外挂硬盘"]);
    for (const st of st1.storage) {
      assert.equal(st.ok, true);
      assert.equal(typeof st.label, "string");
      assert.equal(st.label.includes("/"), false);
      assert.equal(st.path, st.key === "usb2" ? "/mnt/usb2" : "/mnt/usb1");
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

    // 外挂盘未挂载时：storage.ok=false 且生成 storage:unavailable 提醒
    disksMode = "partial";
    await new Promise((r) => setTimeout(r, 600));
    const mNoMount = await getMetrics();
    const usb1Storage = mNoMount.storage.find((s) => s.key === "usb1");
    assert.equal(usb1Storage.ok, false);
    assert.equal(usb1Storage.error, "未挂载");
    assert.equal(mNoMount.notices.some((n) => n.id === "storage:unavailable:usb1"), true);
    const stNoMount = await (await fetch(`${BASE}/api/storage`)).json();
    assert.equal(stNoMount.storage.find((s) => s.key === "usb1").ok, false);
    assert.equal(stNoMount.storage.find((s) => s.key === "usb2").ok, true);

    // 采集器不可用时不回退到容器目录，而是返回外挂硬盘读取失败项
    disksMode = "error";
    const stDown = await (await fetch(`${BASE}/api/storage`)).json();
    assert.deepEqual(stDown.storage.map((s) => s.key), ["host"]);
    assert.equal(stDown.storage[0].ok, false);
    assert.match(stDown.storage[0].error, /宿主机 \/mnt/);
  } finally {
    child.kill();
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("hidden containers are excluded from Docker notices while raw Docker counts stay unchanged", async () => {
  const proxy = http.createServer((req, res) => {
    const u = req.url || "";
    let payload;
    if (u.startsWith("/containers/json")) {
      payload = [
        { Id: "111111111111aaaa", Names: ["/app"], Image: "app:latest", State: "running", Status: "Up 2 hours (healthy)" },
        { Id: "222222222222bbbb", Names: ["/stopped-a"], Image: "redis:7", State: "exited", Status: "Exited (0) 2 hours ago" },
        { Id: "333333333333cccc", Names: ["/stopped-b"], Image: "nginx:1.27", State: "exited", Status: "Exited (1) 3 hours ago" },
      ];
    } else if (u.includes("/stats")) {
      payload = {};
    } else {
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    const body = JSON.stringify(payload);
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body);
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const proxyPort = proxy.address().port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nas-perf-hidden-"));
  const port = 8197;
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(ROOT, "server.mjs"), String(port)], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      HOST_NET_SOCKET: path.join(dataDir, "missing-host.sock"),
      STORAGE_CACHE_MS: "0",
      DOCKER_PROXY_URL: `http://127.0.0.1:${proxyPort}`,
      TC_API_URL: "http://127.0.0.1:9/api/tools",
      TC_VERSION_URL: "http://127.0.0.1:9/api/version",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", (d) => process.stderr.write("[child-hidden] " + d));
  const getMetrics = async () => (await fetch(`${base}/api/metrics`)).json();
  const post = async (p, body) => {
    const r = await fetch(base + p, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    return { status: r.status, data: await r.json() };
  };
  try {
    await waitHealth(base);
    const m1 = await getMetrics();
    assert.equal(m1.docker.available, true);
    assert.equal(m1.docker.total, 3);
    assert.equal(m1.docker.running, 1);
    assert.equal(m1.docker.stopped, 2);
    assert.equal(m1.notices.some((n) => n.id === "docker:stopped:stopped-a"), true);
    assert.equal(m1.notices.some((n) => n.id === "docker:stopped:stopped-b"), true);

    assert.equal((await post("/api/docker/hide", { name: "stopped-a" })).status, 200);
    assert.equal((await post("/api/docker/hide", { name: "stopped-b" })).status, 200);
    const m2 = await getMetrics();
    assert.deepEqual(m2.hiddenContainers, ["stopped-a", "stopped-b"]);
    assert.equal(m2.docker.total, 3);
    assert.equal(m2.docker.running, 1);
    assert.equal(m2.docker.stopped, 2);
    assert.equal(m2.notices.some((n) => n.id.startsWith("docker:stopped:")), false);

    assert.equal((await post("/api/docker/unhide", { all: true })).status, 200);
    const m3 = await getMetrics();
    assert.equal(m3.notices.some((n) => n.id === "docker:stopped:stopped-a"), true);
    assert.equal(m3.notices.some((n) => n.id === "docker:stopped:stopped-b"), true);
  } finally {
    child.kill();
    await new Promise((resolve) => proxy.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("host disk collector discovers usb mounts, ignores internal mounts and reports unmounted usb dirs", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nas-perf-disks-"));
  const hostMnt = path.join(root, "host-mnt");
  fs.mkdirSync(path.join(hostMnt, "usb1"), { recursive: true });
  fs.mkdirSync(path.join(hostMnt, "usb2"), { recursive: true });
  fs.mkdirSync(path.join(hostMnt, "usb9"), { recursive: true });
  fs.mkdirSync(path.join(hostMnt, "locadocker"), { recursive: true });
  const mountsFile = path.join(root, "mounts");
  fs.writeFileSync(mountsFile, [
    `/dev/nvme0n1p4 ${hostMnt}/locadocker ext4 ro,relatime 0 0`,
    `/dev/sda1 ${hostMnt}/usb2 ext4 ro,relatime 0 0`,
    `/dev/sdb1 ${hostMnt}/usb1 ext4 ro,relatime 0 0`,
    `tmpfs ${hostMnt} tmpfs ro 0 0`,
  ].join("\n"));
  const prev = {
    HOST_MNT_DIR: process.env.HOST_MNT_DIR,
    HOST_MNT_PREFIX: process.env.HOST_MNT_PREFIX,
    PROC_MOUNTS: process.env.PROC_MOUNTS,
    HOST_DISK_NAME_RE: process.env.HOST_DISK_NAME_RE,
  };
  process.env.HOST_MNT_DIR = hostMnt;
  process.env.HOST_MNT_PREFIX = "/mnt";
  process.env.PROC_MOUNTS = mountsFile;
  delete process.env.HOST_DISK_NAME_RE;
  try {
    const mod = await import(pathToFileURL(path.join(ROOT, "net-exporter.mjs")).href + `?t=${Date.now()}`);
    const parsed = mod.parseMountEntries(fs.readFileSync(mountsFile, "utf8"));
    assert.equal(parsed.length, 4);
    const result = mod.readHostDisks();
    assert.equal(result.ok, true);
    assert.equal(result.available, true);
    assert.deepEqual(result.disks.map((d) => d.key).sort(), ["usb1", "usb2", "usb9"]);
    const byKey = Object.fromEntries(result.disks.map((d) => [d.key, d]));
    assert.equal(byKey.usb1.ok, true);
    assert.equal(byKey.usb1.path, "/mnt/usb1");
    assert.equal(byKey.usb2.ok, true);
    assert.equal(byKey.usb2.path, "/mnt/usb2");
    assert.equal(byKey.usb2.device, "/dev/sda1");
    assert.equal(typeof byKey.usb2.totalBytes, "number");
    assert.equal(byKey.usb9.ok, false);
    assert.equal(byKey.usb9.error, "未挂载");
    assert.equal(byKey.locadocker, undefined);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});