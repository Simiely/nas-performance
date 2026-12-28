import { $ } from "../dom.js";
import { num, clamp, fmtBytes, fmtUptimeParts, level } from "../format.js";
import { setState } from "../ui.js";

  export function renderCpu(cpu, sys) {
    // 01 CPU
    const cpuPct = num(cpu.usagePct);
    $("cpuPct").textContent = cpuPct === null ? "--" : cpuPct.toFixed(1);
    const [cpuLbl, cpuCls] = level(cpuPct);
    setState("cpuState", cpuLbl, cpuCls);
    const cores = num(cpu.cores) ?? num(sys.cores);
    const load1 = num(cpu.load1);
    $("cpuSub").textContent = cpuPct === null
      ? "等待采样"
      : `${cores ?? "--"} 核 · 1m 负载 ${load1 === null ? "--" : load1.toFixed(2)}`;
    $("cpuSub").title = sys.cpuModel || "";
    $("cpuTile").setAttribute("aria-label", `CPU 使用率 ${cpuPct === null ? "等待采样" : `${cpuPct.toFixed(1)}%`}，点击查看趋势`);
    return { cpuPct, cores };
  }

  export function renderMemory(mem) {
    // 02 Memory
    const memPct = num(mem.usagePct);
    $("memPct").textContent = memPct === null ? "--" : memPct.toFixed(1);
    const [memLbl, memCls] = level(memPct);
    setState("memState", memLbl, memCls);
    $("memBar").style.width = `${clamp(memPct ?? 0, 0, 100).toFixed(1)}%`;
    $("memSub").textContent = memPct === null
      ? "等待采样"
      : `已用 ${fmtBytes(mem.usedBytes)} / ${fmtBytes(mem.totalBytes)}`;
    $("memSub").title = memPct === null
      ? ""
      : `可用 ${fmtBytes(mem.availableBytes)}${mem.swapTotalBytes ? ` · Swap ${fmtBytes(mem.swapUsedBytes)} / ${fmtBytes(mem.swapTotalBytes)}` : " · Swap 未启用"}`;
    $("memTile").setAttribute("aria-label", `内存 ${memPct === null ? "等待采样" : `${memPct.toFixed(1)}%`}，点击查看趋势`);
    return { memPct };
  }

  export function renderUptime(sys) {
    // 03 Uptime（天 + 小时 + 分钟；天与小时数字均以大号呈现，分钟为小号辅助；超长天数自动收紧字号避免撑开卡片）
    const upSec = num(sys.uptimeSec);
    const up = fmtUptimeParts(upSec);
    const hoursNum = up.hours.replace("小时", "");
    const daysLen = String(up.days).length;
    const valueClass = $("uptimeRest").parentElement.classList;
    $("uptimeMain").textContent = up.days;
    $("uptimeUnit").textContent = up.unit;
    $("uptimeHours").textContent = upSec === null ? "" : hoursNum;
    $("uptimeHoursUnit").textContent = upSec === null ? "" : "小时";
    $("uptimeRest").textContent = up.minutes;
    valueClass.toggle("is-long", daysLen >= 3);
    valueClass.toggle("is-xl", daysLen >= 4);
    $("uptimeSub").textContent = upSec === null ? "等待采样" : "系统已连续运行";
    $("uptimeSub").title = upSec === null ? "" : `${up.days} 天 ${up.hours}${up.minutes}（/proc/uptime）`;
  }
