import { TC_API_URL, TC_VERSION_URL } from "../config.mjs";

/* ------------------------- Tools Center ------------------------- */
export async function fetchJson(url, timeoutMs = 1600) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}
export async function collectTools() {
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


export function fetchTcVersion() {
  return fetchJson(TC_VERSION_URL);
}
