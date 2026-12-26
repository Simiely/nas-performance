import os from "node:os";
import { METRICS_CACHE_MS } from "../config.mjs";
import { sampleCpu, readMemory, readUptimeSec, readCpuModel } from "../adapters/procfs.mjs";
import { readStorage, sampleNetwork } from "../adapters/host-sidecar.mjs";
import { readThermal } from "../adapters/thermal.mjs";
import { collectTools, fetchTcVersion } from "../adapters/tools-center.mjs";
import { getDocker } from "../adapters/docker-proxy.mjs";
import { readIgnoredNoticeIds, readHiddenContainerNames } from "../adapters/preferences-store.mjs";
import { buildNotices } from "../domain/health-policy.mjs";

const metricsCache = { at: 0, data: null, generation: 0, promise: null, promiseGeneration: -1 };
export function invalidateMetricsCache() {
  metricsCache.generation += 1;
  metricsCache.at = 0;
  metricsCache.data = null;
  metricsCache.promise = null;
}
export async function getMetrics() {
  const now = Date.now();
  if (metricsCache.data && now - metricsCache.at < METRICS_CACHE_MS) return metricsCache.data;
  const generation = metricsCache.generation;
  if (metricsCache.promise && metricsCache.promiseGeneration === generation) return metricsCache.promise;
  const promise = (async () => {
    const cpus = os.cpus();
    const cores = cpus.length;
    const load = os.loadavg();
    const cpu = sampleCpu();
    const memory = readMemory();
    const thermal = readThermal();
    const [storage, network, tools, ver, docker] = await Promise.all([readStorage(), sampleNetwork(), collectTools(), fetchTcVersion(), getDocker()]);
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
        cores,
        loadavg: load.map((n) => Math.round(n * 100) / 100),
        uptimeSec: readUptimeSec(),
        tcVersion: ver && ver.version ? ver.version : null,
      },
      cpu: {
        usagePct: cpu.usagePct,
        perCorePct: cpu.perCorePct || [],
        load1: Math.round((load[0] || 0) * 100) / 100,
        load5: Math.round((load[1] || 0) * 100) / 100,
        load15: Math.round((load[2] || 0) * 100) / 100,
        cores,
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
    if (metricsCache.generation === generation) {
      metricsCache.at = Date.now();
      metricsCache.data = data;
    }
    return data;
  })();
  metricsCache.promise = promise;
  metricsCache.promiseGeneration = generation;
  try { return await promise; } finally { if (metricsCache.promise === promise) metricsCache.promise = null; }
}
