import { SEVERITY_ORDER, THRESHOLDS } from "../../public/shared/contract.mjs";

/* ------------------------- Notable notices ------------------------- */
export function formatBytesShort(n) {
  const v0 = Number(n);
  if (!Number.isFinite(v0)) return "--";
  if (Math.abs(v0) < 1024) return `${Math.round(v0)} B`;
  const units = ["KB", "MB", "GB", "TB", "PB"];
  let v = v0, i = -1;
  do { v /= 1024; i++; } while (Math.abs(v) >= 1024 && i < units.length - 1);
  const digits = Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2;
  return `${v.toFixed(digits)} ${units[i]}`;
}

export function buildNotices({ cpu, memory, storage, network, thermal, tools, docker, hiddenContainers = [] }) {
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
    if (Number.isFinite(t) && t >= THRESHOLDS.thermal.warn) {
      const top = (Array.isArray(thermal.sensors) ? thermal.sensors : [])
        .slice()
        .sort((a, b) => Number(b.celsius) - Number(a.celsius))[0];
      add({
        id: "thermal:high", severity: t >= THRESHOLDS.thermal.critical ? "critical" : "warning", category: "temperature",
        title: t >= THRESHOLDS.thermal.critical ? "温度告警" : "温度偏高",
        detail: `最高 ${t.toFixed(1)}°C${top && top.name ? `（${top.name}）` : ""}`,
      });
    }
  }

  const memPct = Number(memory && memory.usagePct);
  if (Number.isFinite(memPct) && memPct >= THRESHOLDS.memory.warn) {
    add({
      id: "memory:high", severity: memPct >= THRESHOLDS.memory.critical ? "critical" : "warning", category: "memory",
      title: memPct >= THRESHOLDS.memory.critical ? "内存即将耗尽" : "内存使用率偏高",
      detail: `当前使用率 ${memPct.toFixed(1)}%`,
    });
  }
  const cpuPct = Number(cpu && cpu.usagePct);
  if (Number.isFinite(cpuPct) && cpuPct >= THRESHOLDS.cpu.warn) {
    add({
      id: "cpu:high", severity: cpuPct >= THRESHOLDS.cpu.critical ? "critical" : "warning", category: "cpu",
      title: cpuPct >= THRESHOLDS.cpu.critical ? "CPU 使用率告警" : "CPU 使用率偏高",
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
    if (!Number.isFinite(pct) || pct < THRESHOLDS.storage.warn) continue;
    add({
      id: `storage:high:${key}`, severity: pct >= THRESHOLDS.storage.critical ? "critical" : "warning", category: "storage",
      title: `存储空间不足：${label}`,
      detail: `使用率 ${pct.toFixed(1)}%，剩余 ${formatBytesShort(st.freeBytes)}`,
    });
  }

  return list.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || a.title.localeCompare(b.title, "zh-CN"));
}
