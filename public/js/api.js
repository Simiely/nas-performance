const BASE = String(window.__BASE__ || "").replace(/\/+$/, "");
export const API = `${BASE}/api/metrics`;
export const STORAGE_API = `${BASE}/api/storage`;
export const NOTICE_IGNORE_API = `${BASE}/api/notices/ignore`;
export const NOTICE_RESTORE_API = `${BASE}/api/notices/restore`;
export const DOCKER_HIDE_API = `${BASE}/api/docker/hide`;
export const DOCKER_UNHIDE_API = `${BASE}/api/docker/unhide`;

export async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    cache: "no-store",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok || !data || data.ok !== true) {
    throw new Error((data && data.error) || `HTTP ${res.status}`);
  }
  return data;
}
