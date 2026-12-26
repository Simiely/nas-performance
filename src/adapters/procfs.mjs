import os from "node:os";
import { safeRead } from "./fs-util.mjs";

/* ------------------------- CPU ------------------------- */
/* ------------------------- CPU ------------------------- */
export function parseStatLine(line) {
  const p = line.trim().split(/\s+/);
  const n = p.slice(1).map((x) => Number(x) || 0);
  const idle = (n[3] || 0) + (n[4] || 0); // idle + iowait
  const total = (n[0] || 0) + (n[1] || 0) + (n[2] || 0) + (n[3] || 0) + (n[4] || 0) + (n[5] || 0) + (n[6] || 0) + (n[7] || 0);
  return { idle, total };
}
export function readProcStat() {
  const text = safeRead("/proc/stat");
  if (!text) return null;
  const lines = text.split("\n");
  const totalLine = lines.find((l) => /^cpu\s/.test(l));
  const cores = lines.filter((l) => /^cpu\d+\s/.test(l)).map(parseStatLine);
  return totalLine ? { total: parseStatLine(totalLine), cores } : null;
}
export function usageBetween(prev, cur) {
  if (!prev || !cur) return null;
  const dt = cur.total - prev.total;
  const di = cur.idle - prev.idle;
  if (dt <= 0) return null;
  return Math.max(0, Math.min(100, (1 - di / dt) * 100));
}
let cpuPrev = readProcStat();
let cpuPrevAt = Date.now();
let cpuLast = { usagePct: null, perCorePct: [] };
export function sampleCpu() {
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
export function readCpuModel() {
  if (cpuModelCache) return cpuModelCache;
  const text = safeRead("/proc/cpuinfo") || "";
  const m = text.match(/^model name\s*:\s*(.+)$/m) || text.match(/^Hardware\s*:\s*(.+)$/m);
  cpuModelCache = m ? m[1].trim() : ((os.cpus()[0] && os.cpus()[0].model) || "Unknown CPU");
  return cpuModelCache;
}

/* ------------------------- Memory ------------------------- */
export function parseMeminfo() {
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
export function readNumFile(p) {
  const t = safeRead(p);
  if (t === null) return null;
  const v = t.trim();
  if (!v || v === "max") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
export function readCgroupMemory() {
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
export function readMemory() {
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
export function readUptimeSec() {
  const text = safeRead("/proc/uptime");
  if (text) {
    const n = parseFloat(text.trim().split(/\s+/)[0]);
    if (Number.isFinite(n)) return n;
  }
  return os.uptime();
}
