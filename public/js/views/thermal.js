import { $ } from "../dom.js";
import { state } from "../store.js";
import { esc, num, thermalLevel } from "../format.js";
import { setState } from "../ui.js";

  export function renderThermal(thermal) {
    const tmax = thermal.available ? num(thermal.maxCelsius) : null;
    const [heatLbl, heatCls] = thermalLevel(tmax);
    setState("thermalState", heatLbl, heatCls);
    $("thermalState").title = tmax === null ? (thermal.reason || "") : "";
    $("thermal").textContent = tmax === null ? "--" : tmax.toFixed(1);
    $("thermalUnit").style.display = tmax === null ? "none" : "";
    const sensorsAll = tmax !== null && Array.isArray(thermal.sensors)
      ? thermal.sensors
        .filter((s) => num(s.celsius) !== null)
        .slice()
        .sort((a, b) => b.celsius - a.celsius)
      : [];
    const sensors = [];
    const seenSensors = new Set();
    for (const s of sensorsAll) {
      const full = String(s.name || "传感器");
      const chip = full.split(" / ")[0].trim() || full;
      const key = chip.toLowerCase();
      if (seenSensors.has(key)) continue;
      seenSensors.add(key);
      sensors.push({ ...s, chip, full });
      if (sensors.length >= 4) break;
    }
    $("thermalSub").textContent = tmax === null
      ? (thermal.available ? "暂无读数" : "需宿主权限")
      : `最高 · ${sensorsAll.length} 个传感器`;
    $("thermalSub").title = tmax === null
      ? (thermal.reason || "")
      : sensors.map((s) => `${s.full} ${Number(s.celsius).toFixed(1)}°C`).join(" · ");
    const sensorsHtml = sensors.length
      ? sensors.map((s) => `<span class="sensor" title="${esc(s.full)}">${esc(s.chip)}<b>${Number(s.celsius).toFixed(1)}°</b></span>`).join("")
      : `<span class="sensor">无传感器数据</span>`;
    if (state.thermalSensorsSignature !== sensorsHtml) {
      state.thermalSensorsSignature = sensorsHtml;
      $("thermalSensors").innerHTML = sensorsHtml;
    }
    const sensorsTitle = sensorsAll.map((s) => `${s.name} ${Number(s.celsius).toFixed(1)}°C`).join(" · ");
    if ($("thermalSensors").title !== sensorsTitle) $("thermalSensors").title = sensorsTitle;
  }
