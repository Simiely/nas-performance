// nas-performance/server.mjs - NAS 性能监控 app 后端（零依赖）
// 路由：GET /health | GET /api/metrics | GET /api/storage | GET / | GET /index.html | GET /style.css | GET /app.js | POST /api/notices/* | POST /api/docker/hide|unhide
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = parseInt(process.argv[2] || process.env.PORT || "8140", 10);
const TC_PORT = process.env.TC_PORT || process.env.TOOLS_CENTER_PORT || "8080";
const TC_API_URL = process.env.TC_API_URL || `http://127.0.0.1:${TC_PORT}/api/tools`;
const TC_VERSION_URL = process.env.TC_VERSION_URL || `http://127.0.0.1:${TC_PORT}/api/version`;
const DATA_PATH = process.env.DATA_DIR || "/app/data";
const DOCKER_PROXY_URL = (() => {
  const raw = process.env.DOCKER_PROXY_URL;
  if (raw === "off" || raw === "false" || raw === "0") return "";
  return (raw || "http://docker-proxy:2375").replace(/\/+$/, "");
})();
const DOCKER_CACHE_MS = 3000;
const HOST_NET_SOCKET = process.env.HOST_NET_SOCKET || "/app/data/host-net.sock";
const IGNORED_NOTICES_PATH = path.join(DATA_PATH, "ignored-notices.json");
const HIDDEN_CONTAINERS_PATH = path.join(DATA_PATH, "hidden-containers.json");
const MAX_IGNORED_NOTICES = 200;
const MAX_HIDDEN_CONTAINERS = 200;

function safeRead(p) {
  try { return fs.readFileSync(p, "utf8"); } catch { return null; }
}

/* ------------------------- CPU ------------------------- */
function parseStatLine(line) {
  const p = line.trim().split(/\s+/);
  const n = p.slice(1).map((x) => Number(x) || 0);
  const idle = (n[3] || 0) + (n[4] || 0); // idle + iowait
  const total = (n[0] || 0) + (n[1] || 0) + (n[2] || 0) + (n[3] || 0) + (n[4] || 0) + (n[5] || 0) + (n[6] || 0) + (n[7] || 0);
  return { idle, total };
}
function readProcStat() {
  const text = safeRead("/proc/stat");
  if (!text) return null;
  const lines = text.split("\n");
  const totalLine = lines.find((l) => /^cpu\s/.test(l));
  const cores = lines.filter((l) => /^cpu\d+\s/.test(l)).map(parseStatLine);
  return totalLine ? { total: parseStatLine(totalLine), cores } : null;
}
function usageBetween(prev, cur) {
  if (!prev || !cur) return null;
  const dt = cur.total - prev.total;
  const di = cur.idle - prev.idle;
  if (dt <= 0) return null;
  return Math.max(0, Math.min(100, (1 - di / dt) * 100));
}
let cpuPrev = readProcStat();
let cpuPrevAt = Date.now();
let cpuLast = { usagePct: null, perCorePct: [] };
function sampleCpu() {
  const cur = readProcStat();
  const now = Date.now();
  if (cur && cpuPrev && now - cpuPrevAt >= 250) {
    const usagePct = usageBetween(cpuPrev.total, cur.total);
    if (usagePct !== null) {
      cpuLast = {
        usagePct,
        perCorePct: cur.cores.map((c, i) => usageBetween(cpuPrev.cores[i], c)).map((v) => (v === null ? 0 : Math.round(v * 10) / 10)),
      };
    }
    cpuPrev = cur;
    cpuPrevAt = now;
  } else if (cur && !cpuPrev) {
    cpuPrev = cur;
    cpuPrevAt = now;
  }
  return { usagePct: cpuLast.usagePct, perCorePct: cpuLast.perCorePct };
}
let cpuModelCache = "";
function readCpuModel() {
  if (cpuModelCache) return cpuModelCache;
  const text = safeRead("/proc/cpuinfo") || "";
  const m = text.match(/^model name\s*:\s*(.+)$/m) || text.match(/^Hardware\s*:\s*(.+)$/m);
  cpuModelCache = m ? m[1].trim() : ((os.cpus()[0] && os.cpus()[0].model) || "Unknown CPU");
  return cpuModelCache;
}

/* ------------------------- Memory ------------------------- */
function parseMeminfo() {
  const text = safeRead("/proc/meminfo");
  if (!text) return null;
  const map = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^([A-Za-z0-9_()]+):\s+(\d+)\s*kB/);
    if (m) map[m[1]] = Number(m[2]) * 1024;
  }
  const total = map.MemTotal || 0;
  if (!total) return null;
  const available = map.MemAvailable !== undefined
    ? map.MemAvailable
    : Math.max(0, (map.MemFree || 0) + (map.Buffers || 0) + (map.Cached || 0) + (map.SReclaimable || 0));
  const swapTotal = map.SwapTotal || 0;
  const swapFree = map.SwapFree || 0;
  return {
    totalBytes: total,
    usedBytes: Math.max(0, total - available),
    availableBytes: available,
    usagePct: total ? Math.max(0, Math.min(100, ((total - available) / total) * 100)) : 0,
    swapTotalBytes: swapTotal,
    swapUsedBytes: Math.max(0, swapTotal - swapFree),
  };
}
function readNumFile(p) {
  const t = safeRead(p);
  if (t === null) return null;
  const v = t.trim();
  if (!v || v === "max") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function readCgroupMemory() {
  try {
    const limit = readNumFile("/sys/fs/cgroup/memory.max");
    const current = readNumFile("/sys/fs/cgroup/memory.current");
    if ((limit !== null || current !== null) && (limit === null || limit < 1e15)) {
      return {
        limitBytes: limit,
        usageBytes: current,
        usagePct: limit && current !== null ? Math.max(0, Math.min(100, (current / limit) * 100)) : null,
      };
    }
    const l1 = readNumFile("/sys/fs/cgroup/memory/memory.limit_in_bytes");
    const c1 = readNumFile("/sys/fs/cgroup/memory/memory.usage_in_bytes");
    if (l1 !== null && l1 < 1e15) {
      return { limitBytes: l1, usageBytes: c1, usagePct: c1 !== null ? Math.max(0, Math.min(100, (c1 / l1) * 100)) : null };
    }
    return { limitBytes: null, usageBytes: c1 !== null ? c1 : current, usagePct: null };
  } catch { return null; }
}
function readMemory() {
  let m = parseMeminfo();
  if (!m) {
    const total = os.totalmem(), free = os.freemem();
    m = {
      totalBytes: total, usedBytes: Math.max(0, total - free), availableBytes: free,
      usagePct: total ? ((total - free) / total) * 100 : 0,
      swapTotalBytes: 0, swapUsedBytes: 0,
    };
  }
  m.cgroup = readCgroupMemory();
  return m;
}

/* ------------------------- Uptime / System ------------------------- */
function readUptimeSec() {
  const text = safeRead("/proc/uptime");
  if (text) {
    const n = parseFloat(text.trim().split(/\s+/)[0]);
    if (Number.isFinite(n)) return n;
  }
  return os.uptime();
}

/* ------------------------- Storage (host external disks) ------------------------- */
function formatDiskLabel(totalBytes, key) {
  const bytes = Number(totalBytes) || 0;
  if (bytes >= 1e12) return `${Math.round(bytes / 1e12)}T 外挂硬盘`;
  if (bytes >= 1e9) return `${Math.round(bytes / 1e9)}G 外挂硬盘`;
  return key === "host" ? "外挂硬盘" : `${key} 外挂硬盘`;
}
function normalizeHostDisk(disk) {
  const ok = disk && disk.ok !== false;
  const key = String((disk && disk.key) || "disk").replace(/[^A-Za-z0-9_.-]/g, "_") || "disk";
  const totalBytes = Math.max(0, Number(disk && disk.totalBytes) || 0);
  const usedBytes = Math.max(0, Number(disk && disk.usedBytes) || 0);
  const freeBytes = Math.max(0, Number(disk && disk.freeBytes) || 0);
  const rawPct = Number(disk && disk.usagePct);
  const usagePct = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, rawPct)) : 0;
  const out = {
    key,
    label: formatDiskLabel(totalBytes, key),
    path: String((disk && disk.path) || ""),
    ok,
    totalBytes: ok ? totalBytes : 0,
    usedBytes: ok ? usedBytes : 0,
    freeBytes: ok ? freeBytes : 0,
    usagePct: ok ? usagePct : 0,
  };
  if (!ok) out.error = String((disk && disk.error) || "外挂硬盘不可读");
  return out;
}
async function readStorage() {
  try {
    const data = await fetchHostSocket("/disks");
    const disks = Array.isArray(data.disks) ? data.disks : [];
    return disks.map(normalizeHostDisk);
  } catch (err) {
    return [{
      key: "host", label: "外挂硬盘", path: "/mnt", ok: false,
      error: hostDisksErrorMessage(err), totalBytes: 0, usedBytes: 0, freeBytes: 0, usagePct: 0,
    }];
  }
}

/* ------------------------- Host sidecar (/net, /disks) ------------------------- */
function fetchHostSocket(reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: HOST_NET_SOCKET,
      path: reqPath,
      method: "GET",
      headers: { accept: "application/json" },
      timeout: 1500,
    }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        raw += chunk;
        if (raw.length > 65536) req.destroy(new Error("采集器响应过大"));
      });
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch {}
        if (res.statusCode !== 200 || !parsed || parsed.ok === false || parsed.available === false) {
          const err = new Error((parsed && parsed.error) || "采集器返回异常");
          err.statusCode = res.statusCode;
          return reject(err);
        }
        resolve(parsed);
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}
function fetchHostNet() {
  return fetchHostSocket("/net");
}
function hostNetErrorMessage(err) {
  const code = err && err.code;
  const msg = String(err && err.message ? err.message : "");
  if (msg === "timeout") return "WAN 采集器响应超时";
  if (code === "ENOENT" || code === "ECONNREFUSED") return "WAN 采集器未连接（请确认 nas-net-collector 已启动）";
  if (msg === "采集器返回异常" || msg === "采集器响应过大") return msg;
  if (/WAN|接口|采集器/.test(msg)) return msg;
  return "无法读取 WAN 流量";
}
function hostDisksErrorMessage(err) {
  const code = err && err.code;
  const msg = String(err && err.message ? err.message : "");
  if (msg === "timeout") return "外挂硬盘采集器响应超时";
  if (code === "ENOENT" || code === "ECONNREFUSED") return "外挂硬盘采集器未连接（请确认 nas-net-collector 已启动）";
  if (msg === "采集器响应过大") return "外挂硬盘采集器响应过大";
  if (/外挂硬盘|宿主机|采集器/.test(msg)) return msg;
  return "无法读取外挂硬盘信息";
}
let netPrev = null;
async function sampleNetwork() {
  let data = null;
  try {
    data = await fetchHostNet();
  } catch (err) {
    const error = hostNetErrorMessage(err);
    return {
      scope: "wan", available: false, interface: "",
      rxBytesPerSec: null, txBytesPerSec: null, rxTotalBytes: 0, txTotalBytes: 0, interfaces: [],
      error,
      note: error,
    };
  }
  const iface = String(data.interface || "").trim();
  const rx = Number(data.rxTotalBytes);
  const tx = Number(data.txTotalBytes);
  if (!iface || !Number.isFinite(rx) || !Number.isFinite(tx)) {
    const error = "WAN 采集器返回数据不完整";
    return {
      scope: "wan", available: false, interface: "",
      rxBytesPerSec: null, txBytesPerSec: null, rxTotalBytes: 0, txTotalBytes: 0, interfaces: [],
      error,
      note: error,
    };
  }
  const now = Date.now();
  let rxRate = null, txRate = null;
  if (netPrev && netPrev.iface === iface && now > netPrev.ts) {
    const dt = (now - netPrev.ts) / 1000;
    if (dt >= 0.2) {
      rxRate = Math.max(0, (rx - netPrev.rx) / dt);
      txRate = Math.max(0, (tx - netPrev.tx) / dt);
    }
  }
  netPrev = { ts: now, iface, rx, tx };
  return {
    scope: "wan", available: true,
    interface: iface,
    rxBytesPerSec: rxRate, txBytesPerSec: txRate,
    rxTotalBytes: rx, txTotalBytes: tx,
    interfaces: Array.isArray(data.interfaces) ? data.interfaces : [iface],
    note: `路由器 WAN 口（${iface}）实时出入流量，由宿主机网络命名空间只读采集`,
  };
}

/* ------------------------- Thermal ------------------------- */
function readDir(p) { try { return fs.readdirSync(p); } catch { return []; } }
function readThermal() {
  const sensors = [];
  // /sys/class/thermal/thermal_zone*
  for (const z of readDir("/sys/class/thermal")) {
    if (!z.startsWith("thermal_zone")) continue;
    const base = `/sys/class/thermal/${z}`;
    const tempRaw = safeRead(`${base}/temp`);
    if (!tempRaw) continue;
    const c = Number(tempRaw.trim()) / 1000;
    if (!Number.isFinite(c) || c < -40 || c > 200) continue;
    const type = (safeRead(`${base}/type`) || z).trim();
    sensors.push({ name: type, celsius: Math.round(c * 10) / 10, source: "thermal" });
  }
  // /sys/class/hwmon/hwmon*/temp*_input
  for (const h of readDir("/sys/class/hwmon")) {
    if (!h.startsWith("hwmon")) continue;
    const base = `/sys/class/hwmon/${h}`;
    const chip = (safeRead(`${base}/name`) || h).trim();
    for (const f of readDir(base)) {
      if (!/^temp\d+_input$/.test(f)) continue;
      const raw = safeRead(`${base}/${f}`);
      if (!raw) continue;
      const n = Number(raw.trim());
      if (!Number.isFinite(n)) continue;
      const c = n > 200 ? n / 1000 : n;
      if (c < -40 || c > 200) continue;
      const idx = f.replace("_input", "");
      const label = (safeRead(`${base}/${idx}_label`) || idx).trim();
      sensors.push({ name: `${chip} / ${label}`, celsius: Math.round(c * 10) / 10, source: "hwmon" });
    }
  }
  if (sensors.length) return { available: true, sensors: sensors.slice(0, 12), maxCelsius: Math.max(...sensors.map((s) => s.celsius)) };
  return { available: false, reason: "容器内未暴露温度传感器（需挂载宿主机 /sys/class/thermal）", sensors: [] };
}

/* ------------------------- Tools Center ------------------------- */
async function fetchJson(url, timeoutMs = 1600) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}
async function collectTools() {
  const j = await fetchJson(TC_API_URL);
  if (!j || !j.ok || !Array.isArray(j.tools)) {
    return { available: false, total: 0, running: 0, healthy: 0, items: [], error: "无法读取 Tools Center 工具列表" };
  }
  const items = j.tools.map((t) => {
    const status = (t.status && t.status.status) || "unknown";
    const health = (t.status && t.status.health) || "unknown";
    return {
      id: t.id, name: t.name || t.id, desc: t.desc || "", type: t.type || "unknown",
      status, health,
      online: status === "running" || status === "static",
      paused: !!(t.status && t.status.paused),
      port: t.port || null,
      valid: t.valid !== false,
      url: t.type === "link" ? (t.url || "") : `/tool/${encodeURIComponent(t.id)}/`,
    };
  });
  return {
    available: true,
    total: items.length,
    running: items.filter((t) => t.status === "running" && !t.paused).length,
    online: items.filter((t) => t.online && !t.paused).length,
    healthy: items.filter((t) => t.health === "ok").length,
    items,
  };
}

/* ------------------------- Docker (read-only proxy) ------------------------- */
const round1 = (n) => Math.round(n * 10) / 10;
async function fetchDockerJson(pathname, timeoutMs = 1800) {
  try {
    const r = await fetch(`${DOCKER_PROXY_URL}${pathname}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "application/json" },
    });
    if (!r.ok) {
      const error = r.status === 403
        ? "只读代理拒绝访问（需 CONTAINERS=1 且 POST=0）"
        : `Docker 代理返回 HTTP ${r.status}`;
      return { ok: false, error };
    }
    return { ok: true, data: await r.json() };
  } catch (e) {
    const code = (e && e.cause && e.cause.code) || (e && e.code) || "";
    let error;
    if (e && e.name === "TimeoutError") error = "Docker 代理请求超时";
    else if (code === "ENOTFOUND" || code === "EAI_AGAIN") error = "未找到 docker-proxy 服务（请确认只读代理已添加并与 Tools Center 处于同一 compose 网络）";
    else if (code === "ECONNREFUSED") error = "Docker 只读代理未启动或端口不可达";
    else error = `无法连接 Docker 只读代理${e && e.message ? `：${e.message}` : ""}`;
    return { ok: false, error };
  }
}
function dockerHealthFromStatus(status) {
  const s = String(status || "");
  if (/\(unhealthy\)/i.test(s)) return "unhealthy";
  if (/\(health: starting\)/i.test(s)) return "starting";
  if (/\(healthy\)/i.test(s)) return "healthy";
  return null;
}
function formatDockerImage(image) {
  const s = String(image || "");
  if (s.startsWith("sha256:")) return s.slice(7, 19);
  const at = s.indexOf("@");
  return at > 0 ? s.slice(0, at) : s;
}
function calcContainerCpu(stats, prev) {
  const cur = stats && stats.cpu_stats;
  const curTotal = cur && cur.cpu_usage ? Number(cur.cpu_usage.total_usage) : NaN;
  const curSys = cur ? Number(cur.system_cpu_usage) : NaN;
  let cpuDelta = NaN;
  let sysDelta = NaN;
  // 优先用本服务自己的上一次快照计算（one-shot=1 不等待 Docker 两个周期）
  if (prev && Number.isFinite(prev.cpuTotal) && Number.isFinite(prev.sysCpu)) {
    cpuDelta = curTotal - prev.cpuTotal;
    sysDelta = curSys - prev.sysCpu;
  }
  if (!Number.isFinite(cpuDelta) || !Number.isFinite(sysDelta) || sysDelta <= 0) {
    const pre = stats && stats.precpu_stats;
    const preTotal = pre && pre.cpu_usage ? Number(pre.cpu_usage.total_usage) : NaN;
    const preSys = pre ? Number(pre.system_cpu_usage) : NaN;
    cpuDelta = curTotal - preTotal;
    sysDelta = curSys - preSys;
  }
  if (!Number.isFinite(cpuDelta) || !Number.isFinite(sysDelta) || cpuDelta < 0 || sysDelta <= 0) return null;
  // 与整机 CPU 磁贴同口径：占整机总 CPU 的百分比（0–100），不是单核 100% 口径
  return Math.max(0, Math.min(100, (cpuDelta / sysDelta) * 100));
}
function calcContainerMemory(stats) {
  const m = stats && stats.memory_stats;
  if (!m) return null;
  const usage = Number(m.usage);
  if (!Number.isFinite(usage)) return null;
  const st = m.stats || {};
  const cacheBytes = [st.total_inactive_file, st.inactive_file, st.cache]
    .map(Number)
    .find((v) => Number.isFinite(v)) || 0;
  const used = Math.max(0, usage - cacheBytes);
  const rawLimit = Number(m.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 && rawLimit < 1e15 ? rawLimit : null;
  return { used, limit, pct: limit ? Math.max(0, Math.min(100, (used / limit) * 100)) : null };
}
function calcContainerNetwork(stats) {
  const nets = stats && stats.networks;
  if (!nets || typeof nets !== "object") return { rxBytes: null, txBytes: null };
  let rx = 0, tx = 0, seen = false;
  for (const n of Object.values(nets)) {
    const r = Number(n && n.rx_bytes), t = Number(n && n.tx_bytes);
    if (Number.isFinite(r) || Number.isFinite(t)) seen = true;
    if (Number.isFinite(r)) rx += r;
    if (Number.isFinite(t)) tx += t;
  }
  return seen ? { rxBytes: rx, txBytes: tx } : { rxBytes: null, txBytes: null };
}
function sortDockerItems(items) {
  const rank = (c) => {
    if (c.state === "running") {
      if (c.health === "unhealthy") return 0;
      if (c.health === "starting") return 1;
      return 3;
    }
    if (c.state === "restarting") return 2;
    if (c.state === "paused") return 4;
    if (c.state === "exited" || c.state === "dead") return 5;
    return 6;
  };
  return items.slice().sort((a, b) => (rank(a) - rank(b)) || a.name.localeCompare(b.name));
}
let dockerCache = { at: 0, data: null, promise: null };
const dockerStatsPrev = new Map();
async function mapLimit(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}
async function collectDocker() {
  if (!DOCKER_PROXY_URL) {
    return {
      available: false, source: "docker-socket-proxy",
      error: "未配置 Docker 只读代理（DOCKER_PROXY_URL=off）",
      total: 0, running: 0, healthy: 0, unhealthy: 0, pending: 0, stopped: 0, items: [],
    };
  }
  const list = await fetchDockerJson("/containers/json?all=1", 1800);
  if (!list.ok || !Array.isArray(list.data)) {
    return {
      available: false, source: "docker-socket-proxy",
      error: list.error || "无法读取 Docker 容器列表",
      total: 0, running: 0, healthy: 0, unhealthy: 0, pending: 0, stopped: 0, items: [],
    };
  }
  const now = Date.now();
  const items = list.data.map((c) => {
    const rawName = Array.isArray(c.Names) && c.Names.length ? c.Names[0] : (c.Names || c.Id || "");
    const id = String(c.Id || c.ID || "").slice(0, 12);
    return {
      id,
      name: String(rawName).replace(/^\/+/, "") || id,
      image: formatDockerImage(c.Image || ""),
      state: String(c.State || "unknown").toLowerCase(),
      status: String(c.Status || ""),
      health: dockerHealthFromStatus(c.Status),
      statsAvailable: false,
      cpuPct: null,
      memBytes: null,
      memLimitBytes: null,
      memPct: null,
      netRxBytes: null,
      netTxBytes: null,
      netRxBytesPerSec: null,
      netTxBytesPerSec: null,
    };
  });
  const running = items.filter((c) => c.state === "running");
  await mapLimit(running, 4, async (c) => {
    // one-shot=1：只取一次统计，不等 Docker 默认的两个采样周期（约 1 秒），避免多容器并发超时
    const r = await fetchDockerJson(`/containers/${encodeURIComponent(c.id)}/stats?stream=false&one-shot=1`, 3000);
    if (!r.ok || !r.data) {
      c.statsError = r.error || "性能采样失败";
      return;
    }
    c.statsAvailable = true;
    const prev = dockerStatsPrev.get(c.id);
    const cpu = calcContainerCpu(r.data, prev);
    c.cpuPct = cpu === null ? null : round1(cpu);
    const mem = calcContainerMemory(r.data);
    if (mem) {
      c.memBytes = mem.used;
      c.memLimitBytes = mem.limit;
      c.memPct = mem.pct === null ? null : round1(mem.pct);
    }
    const net = calcContainerNetwork(r.data);
    c.netRxBytes = net.rxBytes;
    c.netTxBytes = net.txBytes;
    if (prev && net.rxBytes !== null && net.txBytes !== null && now > prev.at) {
      const dt = (now - prev.at) / 1000;
      if (dt >= 0.2) {
        c.netRxBytesPerSec = Math.round(Math.max(0, (net.rxBytes - prev.rx) / dt));
        c.netTxBytesPerSec = Math.round(Math.max(0, (net.txBytes - prev.tx) / dt));
      }
    }
    const cpuStats = (r.data && r.data.cpu_stats) || {};
    const curCpuTotal = cpuStats.cpu_usage ? Number(cpuStats.cpu_usage.total_usage) : NaN;
    const curSys = Number(cpuStats.system_cpu_usage);
    dockerStatsPrev.set(c.id, {
      at: now,
      cpuTotal: Number.isFinite(curCpuTotal) ? curCpuTotal : (prev ? prev.cpuTotal : null),
      sysCpu: Number.isFinite(curSys) ? curSys : (prev ? prev.sysCpu : null),
      rx: net.rxBytes !== null ? net.rxBytes : (prev ? prev.rx : null),
      tx: net.txBytes !== null ? net.txBytes : (prev ? prev.tx : null),
    });
  });
  for (const id of dockerStatsPrev.keys()) {
    if (!items.some((c) => c.id === id)) dockerStatsPrev.delete(id);
  }
  const sorted = sortDockerItems(items);
  const unhealthy = sorted.filter((c) => c.state === "running" && c.health === "unhealthy").length;
  const pending = sorted.filter((c) => c.state === "running" && c.health === "starting").length;
  const healthy = sorted.filter((c) => c.state === "running" && c.health !== "unhealthy" && c.health !== "starting").length;
  return {
    available: true, source: "docker-socket-proxy",
    total: sorted.length, running: running.length, healthy, unhealthy, pending,
    stopped: sorted.length - running.length,
    items: sorted,
  };
}
async function getDocker() {
  const now = Date.now();
  if (dockerCache.data && now - dockerCache.at < DOCKER_CACHE_MS) return dockerCache.data;
  if (dockerCache.promise) return dockerCache.promise;
  dockerCache.promise = (async () => {
    try {
      const data = await collectDocker();
      dockerCache = { at: Date.now(), data, promise: null };
      return data;
    } catch (e) {
      const data = {
        available: false, source: "docker-socket-proxy",
        error: e.message || String(e),
        total: 0, running: 0, healthy: 0, unhealthy: 0, pending: 0, stopped: 0, items: [],
      };
      dockerCache = { at: Date.now(), data, promise: null };
      return data;
    }
  })();
  return dockerCache.promise;
}

/* ------------------------- Metrics snapshot ------------------------- */
/* ------------------------- Notable notices ------------------------- */
function formatBytesShort(n) {
  const v0 = Number(n);
  if (!Number.isFinite(v0)) return "--";
  if (Math.abs(v0) < 1024) return `${Math.round(v0)} B`;
  const units = ["KB", "MB", "GB", "TB", "PB"];
  let v = v0, i = -1;
  do { v /= 1024; i++; } while (Math.abs(v) >= 1024 && i < units.length - 1);
  const digits = Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2;
  return `${v.toFixed(digits)} ${units[i]}`;
}
function readIgnoredNoticeIds() {
  try {
    const raw = fs.readFileSync(IGNORED_NOTICES_PATH, "utf8");
    const parsed = JSON.parse(raw);
    const ids = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.ids) ? parsed.ids : []);
    return Array.from(new Set(ids.filter((x) => typeof x === "string" && x.length > 0 && x.length <= 160))).slice(0, MAX_IGNORED_NOTICES);
  } catch {
    return [];
  }
}
function writeIgnoredNoticeIds(ids) {
  fs.mkdirSync(DATA_PATH, { recursive: true });
  const clean = Array.from(new Set(ids.filter((x) => typeof x === "string" && x.length > 0 && x.length <= 160))).slice(0, MAX_IGNORED_NOTICES);
  const tmp = `${IGNORED_NOTICES_PATH}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, ids: clean }, null, 2));
  fs.renameSync(tmp, IGNORED_NOTICES_PATH);
  return clean;
}
function isValidContainerName(name) {
  return typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name);
}
function readHiddenContainerNames() {
  try {
    const raw = fs.readFileSync(HIDDEN_CONTAINERS_PATH, "utf8");
    const parsed = JSON.parse(raw);
    const names = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.names) ? parsed.names : []);
    return Array.from(new Set(names.filter(isValidContainerName))).slice(0, MAX_HIDDEN_CONTAINERS);
  } catch {
    return [];
  }
}
function writeHiddenContainerNames(names) {
  fs.mkdirSync(DATA_PATH, { recursive: true });
  const clean = Array.from(new Set((Array.isArray(names) ? names : []).filter(isValidContainerName))).slice(0, MAX_HIDDEN_CONTAINERS);
  const tmp = `${HIDDEN_CONTAINERS_PATH}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, names: clean }, null, 2));
  fs.renameSync(tmp, HIDDEN_CONTAINERS_PATH);
  return clean;
}
function buildNotices({ cpu, memory, storage, network, thermal, tools, docker, hiddenContainers = [] }) {
  const list = [];
  const hiddenSet = new Set(Array.isArray(hiddenContainers) ? hiddenContainers : []);
  const seen = new Set();
  const add = (notice) => {
    if (!notice || !notice.id || seen.has(notice.id)) return;
    seen.add(notice.id);
    list.push(notice);
  };

  if (docker && docker.available === false) {
    add({
      id: "docker:unavailable", severity: "warning", category: "docker",
      title: "Docker 数据不可用",
      detail: docker.error || "无法读取 Docker 容器列表",
    });
  }
  const containers = Array.isArray(docker && docker.items) ? docker.items : [];
  const statsFailed = [];
  for (const c of containers) {
    const name = String(c.name || c.id || "未知容器");
    if (hiddenSet.has(name)) continue;
    if (c.state === "running") {
      if (c.health === "unhealthy") {
        add({
          id: `docker:unhealthy:${name}`, severity: "critical", category: "docker",
          title: `容器健康异常：${name}`,
          detail: c.status || "健康检查未通过",
        });
      }
      if (c.statsAvailable === false) {
        statsFailed.push({ name, error: c.statsError || "无法读取资源统计" });
      }
    } else if (c.state === "restarting") {
      add({
        id: `docker:restarting:${name}`, severity: "critical", category: "docker",
        title: `容器反复重启：${name}`,
        detail: c.status || "restarting",
      });
    } else if (c.state === "paused") {
      add({
        id: `docker:paused:${name}`, severity: "warning", category: "docker",
        title: `容器已暂停：${name}`,
        detail: c.status || "paused",
      });
    } else if (c.state === "exited" || c.state === "dead") {
      add({
        id: `docker:stopped:${name}`, severity: "info", category: "docker",
        title: `容器已停止：${name}`,
        detail: c.status || c.state,
      });
    }
  }
  if (statsFailed.length) {
    const names = statsFailed.slice(0, 3).map((x) => x.name).join("、");
    const more = statsFailed.length > 3 ? ` 等 ${statsFailed.length} 个` : "";
    add({
      id: "docker:stats", severity: "warning", category: "docker",
      title: "部分容器资源统计失败",
      detail: `${names}${more}：${statsFailed[0].error}`,
    });
  }

  if (tools && tools.available === false) {
    add({
      id: "tools:unavailable", severity: "warning", category: "tools",
      title: "Tools Center 工具状态不可用",
      detail: tools.error || "无法读取工具列表",
    });
  }

  if (network && network.available === false) {
    add({
      id: "wan:unavailable", severity: "warning", category: "network",
      title: "WAN 流量不可用",
      detail: network.error || network.note || "WAN 采集器未连接",
    });
  }

  if (thermal && thermal.available) {
    const t = Number(thermal.maxCelsius);
    if (Number.isFinite(t) && t >= 70) {
      const top = (Array.isArray(thermal.sensors) ? thermal.sensors : [])
        .slice()
        .sort((a, b) => Number(b.celsius) - Number(a.celsius))[0];
      add({
        id: "thermal:high", severity: t >= 85 ? "critical" : "warning", category: "temperature",
        title: t >= 85 ? "温度告警" : "温度偏高",
        detail: `最高 ${t.toFixed(1)}°C${top && top.name ? `（${top.name}）` : ""}`,
      });
    }
  }

  const memPct = Number(memory && memory.usagePct);
  if (Number.isFinite(memPct) && memPct >= 90) {
    add({
      id: "memory:high", severity: memPct >= 95 ? "critical" : "warning", category: "memory",
      title: memPct >= 95 ? "内存即将耗尽" : "内存使用率偏高",
      detail: `当前使用率 ${memPct.toFixed(1)}%`,
    });
  }
  const cpuPct = Number(cpu && cpu.usagePct);
  if (Number.isFinite(cpuPct) && cpuPct >= 90) {
    add({
      id: "cpu:high", severity: cpuPct >= 95 ? "critical" : "warning", category: "cpu",
      title: cpuPct >= 95 ? "CPU 使用率告警" : "CPU 使用率偏高",
      detail: `当前使用率 ${cpuPct.toFixed(1)}%`,
    });
  }
  for (const st of Array.isArray(storage) ? storage : []) {
    if (!st) continue;
    const key = String(st.key || st.label || "storage").replace(/[^A-Za-z0-9_.:-]/g, "_");
    const label = String(st.label || key);
    if (st.ok === false) {
      add({
        id: `storage:unavailable:${key}`, severity: "warning", category: "storage",
        title: `硬盘挂载异常：${label}`,
        detail: st.error || "无法读取挂载点容量",
      });
      continue;
    }
    const pct = Number(st.usagePct);
    if (!Number.isFinite(pct) || pct < 90) continue;
    add({
      id: `storage:high:${key}`, severity: pct >= 95 ? "critical" : "warning", category: "storage",
      title: `存储空间不足：${label}`,
      detail: `使用率 ${pct.toFixed(1)}%，剩余 ${formatBytesShort(st.freeBytes)}`,
    });
  }

  const order = { critical: 0, warning: 1, info: 2 };
  return list.sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9) || a.title.localeCompare(b.title, "zh-CN"));
}
async function readJsonBody(req, maxBytes = 4096) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let size = 0;
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      size += Buffer.byteLength(chunk);
      if (size > maxBytes) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error("请求体不是合法 JSON")); }
    });
    req.on("error", reject);
  });
}

const metricsCache = { at: 0, data: null, promise: null };
async function getMetrics() {
  const now = Date.now();
  if (metricsCache.data && now - metricsCache.at < 500) return metricsCache.data;
  if (metricsCache.promise) return metricsCache.promise;
  metricsCache.promise = (async () => {
    const cpu = sampleCpu();
    const memory = readMemory();
    const thermal = readThermal();
    const [storage, network, tools, ver, docker] = await Promise.all([readStorage(), sampleNetwork(), collectTools(), fetchJson(TC_VERSION_URL), getDocker()]);
    const ignoredIds = readIgnoredNoticeIds();
    const ignoredSet = new Set(ignoredIds);
    const hiddenContainers = readHiddenContainerNames();
    const allNotices = buildNotices({ cpu, memory, storage, network, thermal, tools, docker, hiddenContainers });
    const notices = allNotices.filter((n) => !ignoredSet.has(n.id));
    const data = {
      ok: true,
      ts: Date.now(),
      generatedAt: new Date().toISOString(),
      system: {
        runtime: "Tools Center Docker 容器",
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        cpuModel: readCpuModel(),
        cores: os.cpus().length,
        loadavg: os.loadavg().map((n) => Math.round(n * 100) / 100),
        uptimeSec: readUptimeSec(),
        tcVersion: ver && ver.version ? ver.version : null,
      },
      cpu: {
        usagePct: cpu.usagePct,
        perCorePct: cpu.perCorePct || [],
        load1: Math.round((os.loadavg()[0] || 0) * 100) / 100,
        load5: Math.round((os.loadavg()[1] || 0) * 100) / 100,
        load15: Math.round((os.loadavg()[2] || 0) * 100) / 100,
        cores: os.cpus().length,
      },
      memory,
      storage,
      network,
      thermal,
      smart: {
        available: false,
        reason: "容器内无 smartctl / 磁盘设备访问权限（需宿主机采集）",
        disks: [],
      },
      tools,
      docker,
      notices,
      ignoredNoticeCount: ignoredIds.length,
      hiddenContainers,
      notes: [
        "CPU / 内存来自整机 /proc 视图；Docker 容器数据经只读代理读取，CPU 为整机占比",
        network.available
          ? `网络统计路由器 WAN 口（${network.interface}）实时出入流量，由宿主机网络命名空间只读采集`
          : `WAN 流量暂不可用：${network.error || "采集器未连接"}`,
        "温度取容器可见 thermal / hwmon 最高值；外挂硬盘容量由宿主机只读 sidecar 采集 /mnt/usb* 挂载点，SMART 需宿主机权限",
      ],
    };
    metricsCache.at = Date.now();
    metricsCache.data = data;
    return data;
  })();
  try { return await metricsCache.promise; } finally { metricsCache.promise = null; }
}

/* ------------------------- HTTP ------------------------- */
const FILE_MAP = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "application/javascript; charset=utf-8"],
};
function sendJson(res, status, obj, method = "GET") {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  if (method === "HEAD") return res.end();
  res.end(body);
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://localhost");
    const p = url.pathname;
    if (req.method === "GET" || req.method === "HEAD") {
      if (p === "/health") return sendJson(res, 200, { ok: true, ts: Date.now() }, req.method);
      if (p === "/api/metrics") {
        const data = await getMetrics();
        return sendJson(res, 200, data, req.method);
      }
      if (p === "/api/storage") {
        // 外挂硬盘容量：每次打开页面请求一次，不随 2 秒轮询刷新
        return sendJson(res, 200, { ok: true, ts: Date.now(), storage: await readStorage() }, req.method);
      }
      const file = FILE_MAP[p];
      if (file) {
        const fp = path.join(PUBLIC_DIR, file[0]);
        let buf;
        try { buf = fs.readFileSync(fp); } catch { return sendJson(res, 404, { ok: false, error: "not found" }, req.method); }
        res.writeHead(200, {
          "Content-Type": file[1],
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        if (req.method === "HEAD") return res.end();
        return res.end(buf);
      }
      return sendJson(res, 404, { ok: false, error: "not found" }, req.method);
    }
    if (req.method === "POST") {
      if (p === "/api/notices/ignore") {
        let body;
        try { body = await readJsonBody(req); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message || "请求体解析失败" }, req.method); }
        const id = String((body && body.id) || "").trim();
        if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(id)) {
          return sendJson(res, 400, { ok: false, error: "无效的提醒 ID" }, req.method);
        }
        const ids = readIgnoredNoticeIds();
        if (!ids.includes(id)) {
          if (ids.length >= MAX_IGNORED_NOTICES) {
            return sendJson(res, 400, { ok: false, error: `忽略列表已满（最多 ${MAX_IGNORED_NOTICES} 项）` }, req.method);
          }
          ids.push(id);
          try { writeIgnoredNoticeIds(ids); } catch { return sendJson(res, 500, { ok: false, error: "保存忽略设置失败" }, req.method); }
        }
        metricsCache.at = 0;
        metricsCache.data = null;
        return sendJson(res, 200, { ok: true, id, ignoredNoticeCount: ids.length }, req.method);
      }
      if (p === "/api/notices/restore") {
        await readJsonBody(req).catch(() => {});
        try { writeIgnoredNoticeIds([]); } catch { return sendJson(res, 500, { ok: false, error: "恢复忽略设置失败" }, req.method); }
        metricsCache.at = 0;
        metricsCache.data = null;
        return sendJson(res, 200, { ok: true, ignoredNoticeCount: 0 }, req.method);
      }
      if (p === "/api/docker/hide") {
        let body;
        try { body = await readJsonBody(req); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message || "请求体解析失败" }, req.method); }
        const name = String((body && body.name) || "").trim();
        if (!isValidContainerName(name)) {
          return sendJson(res, 400, { ok: false, error: "无效的容器名" }, req.method);
        }
        const names = readHiddenContainerNames();
        if (!names.includes(name)) {
          if (names.length >= MAX_HIDDEN_CONTAINERS) {
            return sendJson(res, 400, { ok: false, error: `隐藏列表已满（最多 ${MAX_HIDDEN_CONTAINERS} 项）` }, req.method);
          }
          names.push(name);
          try { writeHiddenContainerNames(names); } catch { return sendJson(res, 500, { ok: false, error: "保存隐藏设置失败" }, req.method); }
        }
        metricsCache.at = 0;
        metricsCache.data = null;
        return sendJson(res, 200, { ok: true, name, hiddenContainers: names, hiddenContainerCount: names.length }, req.method);
      }
      if (p === "/api/docker/unhide") {
        let body;
        try { body = await readJsonBody(req); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message || "请求体解析失败" }, req.method); }
        let names;
        if (body && body.all === true) {
          names = [];
        } else {
          const name = String((body && body.name) || "").trim();
          if (!isValidContainerName(name)) {
            return sendJson(res, 400, { ok: false, error: "无效的容器名" }, req.method);
          }
          names = readHiddenContainerNames().filter((x) => x !== name);
        }
        try { writeHiddenContainerNames(names); } catch { return sendJson(res, 500, { ok: false, error: "保存隐藏设置失败" }, req.method); }
        metricsCache.at = 0;
        metricsCache.data = null;
        return sendJson(res, 200, { ok: true, hiddenContainers: names, hiddenContainerCount: names.length }, req.method);
      }
      return sendJson(res, 404, { ok: false, error: "not found" }, req.method);
    }
    res.writeHead(405, { "Content-Type": "application/json; charset=utf-8", Allow: "GET, HEAD, POST" });
    res.end(JSON.stringify({ ok: false, error: "method not allowed" }));
  } catch (e) {
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: e.message || String(e) });
    else res.end();
  }
});
server.listen(PORT, "127.0.0.1", () => console.log(`[nas-performance] listening on http://127.0.0.1:${PORT}`));