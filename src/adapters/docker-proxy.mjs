import { DOCKER_PROXY_URL, DOCKER_CACHE_MS } from "../config.mjs";

/* ------------------------- Docker (read-only proxy) ------------------------- */
const round1 = (n) => Math.round(n * 10) / 10;
export async function fetchDockerJson(pathname, timeoutMs = 1800) {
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
export function dockerHealthFromStatus(status) {
  const s = String(status || "");
  if (/\(unhealthy\)/i.test(s)) return "unhealthy";
  if (/\(health: starting\)/i.test(s)) return "starting";
  if (/\(healthy\)/i.test(s)) return "healthy";
  return null;
}
export function formatDockerImage(image) {
  const s = String(image || "");
  if (s.startsWith("sha256:")) return s.slice(7, 19);
  const at = s.indexOf("@");
  return at > 0 ? s.slice(0, at) : s;
}
export function calcContainerCpu(stats, prev) {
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
export function calcContainerMemory(stats) {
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
export function calcContainerNetwork(stats) {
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
export function sortDockerItems(items) {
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
export async function mapLimit(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}
export async function collectDocker() {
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
export async function getDocker() {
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

