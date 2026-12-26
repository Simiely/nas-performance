/* ------------------------- Storage (host external disks) ------------------------- */
export function formatDiskLabel(totalBytes, key) {
  const bytes = Number(totalBytes) || 0;
  if (bytes >= 1e12) return `${Math.round(bytes / 1e12)}T 外挂硬盘`;
  if (bytes >= 1e9) return `${Math.round(bytes / 1e9)}G 外挂硬盘`;
  return key === "host" ? "外挂硬盘" : `${key} 外挂硬盘`;
}
export function normalizeHostDisk(disk) {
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
