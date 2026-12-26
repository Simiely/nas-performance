// nas-performance/net-exporter.mjs
// 由 host 网络命名空间的只读 sidecar 运行，只读取 /proc/net/dev 与 /proc/net/route。
// 通过共享数据卷中的 Unix socket 响应 /net 请求，不监听 TCP 端口。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SOCKET_PATH = process.env.NET_SOCKET || "/app/data/host-net.sock";
const PROC_NET_DEV = process.env.PROC_NET_DEV || "/proc/net/dev";
const PROC_NET_ROUTE = process.env.PROC_NET_ROUTE || "/proc/net/route";
const FORCED_IFACE = (process.env.WAN_IFACE || "").trim();

const NOISE_IFACE = /^(lo|docker\d*|br-[0-9a-f]+|veth.*|virbr.*|zt.*|tunl.*|sit.*|gre.*|gretap.*|erspan.*|ip6.*|dummy.*|teql.*|siit.*)$/i;

function parseNetDev(text) {
  const map = new Map();
  for (const raw of String(text || "").split("\n").slice(2)) {
    const idx = raw.indexOf(":");
    if (idx < 0) continue;
    const name = raw.slice(0, idx).trim();
    if (!name) continue;
    const cols = raw.slice(idx + 1).trim().split(/\s+/);
    const rx = Number(cols[0]);
    const tx = Number(cols[8]);
    if (!Number.isFinite(rx) || !Number.isFinite(tx)) continue;
    map.set(name, { name, rxBytes: rx, txBytes: tx });
  }
  return map;
}

function parseDefaultRouteIfaces(text) {
  const routes = [];
  for (const raw of String(text || "").split("\n").slice(1)) {
    const cols = raw.trim().split(/\s+/);
    if (cols.length < 8) continue;
    const [iface, dest, , flagsHex, , , metricRaw, mask] = cols;
    if (!iface || dest !== "00000000" || mask !== "00000000") continue;
    const flags = parseInt(flagsHex, 16);
    if (!Number.isFinite(flags) || !(flags & 0x1)) continue; // RTF_UP
    const metric = Number(metricRaw);
    routes.push({ iface, metric: Number.isFinite(metric) ? metric : 0 });
  }
  return routes.sort((a, b) => a.metric - b.metric).map((r) => r.iface);
}

function pickWanInterface(devText, routeText) {
  const map = parseNetDev(devText);
  if (FORCED_IFACE && map.has(FORCED_IFACE)) return map.get(FORCED_IFACE);
  for (const iface of parseDefaultRouteIfaces(routeText)) {
    if (map.has(iface)) return map.get(iface);
  }
  if (map.has("eth0")) return map.get("eth0");
  for (const entry of map.values()) {
    if (!NOISE_IFACE.test(entry.name)) return entry;
  }
  return null;
}

function sendJson(res, status, obj, method = "GET") {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  if (method === "HEAD") return res.end();
  res.end(body);
}

export { parseNetDev, parseDefaultRouteIfaces, pickWanInterface };

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const server = http.createServer((req, res) => {
    const method = req.method || "GET";
    try {
      const url = new URL(req.url || "/", "http://localhost");
      if (method !== "GET" && method !== "HEAD") {
        return sendJson(res, 405, { ok: false, error: "method not allowed" }, method);
      }
      if (url.pathname === "/health") {
        return sendJson(res, 200, { ok: true, ts: Date.now() }, method);
      }
      if (url.pathname !== "/net") {
        return sendJson(res, 404, { ok: false, error: "not found" }, method);
      }
      const devText = fs.readFileSync(PROC_NET_DEV, "utf8");
      let routeText = "";
      try { routeText = fs.readFileSync(PROC_NET_ROUTE, "utf8"); } catch {}
      const wan = pickWanInterface(devText, routeText);
      if (!wan) {
        return sendJson(res, 503, { ok: false, available: false, error: "未找到 WAN 默认路由接口" }, method);
      }
      const devMap = parseNetDev(devText);
      return sendJson(res, 200, {
        ok: true,
        scope: "wan",
        available: true,
        interface: wan.name,
        rxTotalBytes: wan.rxBytes,
        txTotalBytes: wan.txBytes,
        interfaces: Array.from(devMap.keys()),
        ts: Date.now(),
      }, method);
    } catch (err) {
      return sendJson(res, 500, { ok: false, available: false, error: String(err && err.message ? err.message : err) }, method);
    }
  });

  fs.mkdirSync(path.dirname(SOCKET_PATH), { recursive: true });
  try { fs.rmSync(SOCKET_PATH, { force: true }); } catch {}
  server.on("error", (err) => {
    console.error("[net-exporter] listen failed:", err && err.message ? err.message : err);
    process.exit(1);
  });
  server.listen(SOCKET_PATH, () => {
    try { fs.chmodSync(SOCKET_PATH, 0o666); } catch {}
    console.log(`[net-exporter] listening on ${SOCKET_PATH}`);
  });

  function shutdown() {
    try { server.close(); } catch {}
    try { fs.rmSync(SOCKET_PATH, { force: true }); } catch {}
    process.exit(0);
  }
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}