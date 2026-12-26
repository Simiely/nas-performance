import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequestHandler } from "../src/http/handler.mjs";
import { LIMITS } from "../public/shared/contract.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const LIMIT = LIMITS.maxJsonBodyBytes;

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
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error("server did not become healthy");
}

test("static negotiation, HEAD, traversal, request boundaries and generic 500", async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nas-perf-http-"));
  const child = spawn(process.execPath, [path.join(ROOT, "server.mjs"), String(port)], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      HOST_NET_SOCKET: path.join(dataDir, "missing.sock"),
      STORAGE_CACHE_MS: "0",
      DOCKER_PROXY_URL: "off",
      TC_API_URL: "http://127.0.0.1:9/api/tools",
      TC_VERSION_URL: "http://127.0.0.1:9/api/version",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", (d) => process.stderr.write("[child-http] " + d));

  try {
    await waitHealth(base);

    // GET：强 ETag、Last-Modified、no-cache 与 Content-Length
    const r1 = await fetch(`${base}/`);
    assert.equal(r1.status, 200);
    assert.match(r1.headers.get("content-type"), /text\/html/);
    const etag = r1.headers.get("etag");
    assert.match(etag, /^"[A-Za-z0-9_-]{16}"$/);
    assert.equal(r1.headers.get("cache-control"), "no-cache");
    assert.ok(r1.headers.get("last-modified"));
    const html = await r1.text();
    assert.ok(html.includes("NAS 性能监控"));
    assert.equal(Number(r1.headers.get("content-length")), Buffer.byteLength(html));

    // If-None-Match 命中返回 304（含弱 ETag 写法）
    const r304 = await fetch(`${base}/`, { headers: { "if-none-match": `W/${etag}` } });
    assert.equal(r304.status, 304);
    assert.equal(await r304.text(), "");

    // HEAD 返回头、无 body
    const rh = await fetch(`${base}/`, { method: "HEAD" });
    assert.equal(rh.status, 200);
    assert.equal(rh.headers.get("etag"), etag);
    assert.equal(Number(rh.headers.get("content-length")), Buffer.byteLength(html));
    assert.equal(await rh.text(), "");

    // 静态 JS 缓存在 mtime/size 未变时复用同一 ETag
    const js1 = await fetch(`${base}/js/main.js`);
    const js2 = await fetch(`${base}/js/main.js`);
    assert.equal(js1.status, 200);
    assert.equal(js1.headers.get("etag"), js2.headers.get("etag"));
    assert.match(js1.headers.get("content-type"), /javascript/);
    await js1.arrayBuffer();
    await js2.arrayBuffer();

    // 目录穿越与未知路径拒绝
    const trav = await new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/js/..%2f..%2fserver.mjs", method: "GET" }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(trav, 404);
    assert.equal((await fetch(`${base}/api/nope`)).status, 404);
    assert.equal((await fetch(`${base}/not-exist.css`)).status, 404);

    // 方法不允许
    const r405 = await fetch(`${base}/health`, { method: "PATCH" });
    assert.equal(r405.status, 405);
    assert.equal(r405.headers.get("allow"), "GET, HEAD, POST");

    // 非法 JSON：400 而非断连
    const badJson = await fetch(`${base}/api/docker/hide`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad",
    });
    assert.equal(badJson.status, 400);
    const badBody = await badJson.json();
    assert.match(badBody.error, /合法 JSON/);

    // 超大请求体：客户端应收到 400 JSON，连接不得被重置
    const big = JSON.stringify({ name: "x".repeat(LIMIT + 4096) });
    const bigRes = await fetch(`${base}/api/docker/hide`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: big,
    });
    assert.equal(bigRes.status, 400);
    assert.equal((await bigRes.json()).error, "请求体过大");

    // 跨站写入拒绝
    const cross = await fetch(`${base}/api/notices/restore`, {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
      body: "{}",
    });
    assert.equal(cross.status, 403);
    assert.equal((await cross.json()).error, "禁止跨站写入");

    // 正常写入仍可用
    const okPost = await fetch(`${base}/api/notices/restore`, {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: "{}",
    });
    assert.equal(okPost.status, 200);
    assert.equal((await okPost.json()).ok, true);
  } finally {
    child.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  // 未预期异常：统一返回 500 通用文案，不泄露内部错误
  const handler = createRequestHandler();
  const srv = http.createServer((req, res) => {
    req.url = "http://[";
    handler(req, res);
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const origError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(" "));
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/`);
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.error, "服务器内部错误");
    assert.equal(JSON.stringify(body).includes("Invalid URL"), false);
    assert.ok(logged.some((line) => line.includes("unhandled error")));
  } finally {
    console.error = origError;
    await new Promise((resolve) => srv.close(resolve));
  }
});
