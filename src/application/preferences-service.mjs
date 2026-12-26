import { LIMITS } from "../../public/shared/contract.mjs";
import { isValidNoticeId, isValidContainerName } from "../domain/preferences.mjs";
import {
  readIgnoredNoticeIds, writeIgnoredNoticeIds,
  readHiddenContainerNames, writeHiddenContainerNames,
} from "../adapters/preferences-store.mjs";
import { invalidateMetricsCache } from "./metrics-service.mjs";
import { AppError } from "../errors.mjs";

export function ignoreNotice(rawId) {
  const id = String(rawId || "").trim();
  if (!isValidNoticeId(id)) throw new AppError("无效的提醒 ID", 400);
  const ids = readIgnoredNoticeIds();
  if (!ids.includes(id)) {
    if (ids.length >= LIMITS.maxIgnoredNotices) throw new AppError(`忽略列表已满（最多 ${LIMITS.maxIgnoredNotices} 项）`, 400);
    ids.push(id);
    try { writeIgnoredNoticeIds(ids); } catch { throw new AppError("保存忽略设置失败", 500); }
  }
  invalidateMetricsCache();
  return { ok: true, id, ignoredNoticeCount: ids.length };
}

export function restoreNotices() {
  try { writeIgnoredNoticeIds([]); } catch { throw new AppError("恢复忽略设置失败", 500); }
  invalidateMetricsCache();
  return { ok: true, ignoredNoticeCount: 0 };
}

export function hideDocker(rawName) {
  const name = String(rawName || "").trim();
  if (!isValidContainerName(name)) throw new AppError("无效的容器名", 400);
  const names = readHiddenContainerNames();
  if (!names.includes(name)) {
    if (names.length >= LIMITS.maxHiddenContainers) throw new AppError(`隐藏列表已满（最多 ${LIMITS.maxHiddenContainers} 项）`, 400);
    names.push(name);
    try { writeHiddenContainerNames(names); } catch { throw new AppError("保存隐藏设置失败", 500); }
  }
  invalidateMetricsCache();
  return { ok: true, name, hiddenContainers: names, hiddenContainerCount: names.length };
}

export function unhideDocker(body) {
  let names;
  if (body && body.all === true) {
    names = [];
  } else {
    const name = String((body && body.name) || "").trim();
    if (!isValidContainerName(name)) throw new AppError("无效的容器名", 400);
    names = readHiddenContainerNames().filter((x) => x !== name);
  }
  try { writeHiddenContainerNames(names); } catch { throw new AppError("保存隐藏设置失败", 500); }
  invalidateMetricsCache();
  return { ok: true, hiddenContainers: names, hiddenContainerCount: names.length };
}
