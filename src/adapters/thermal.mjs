import { safeRead, readDir } from "./fs-util.mjs";

/* ------------------------- Thermal ------------------------- */
export function readThermal() {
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

