import { LIMITS, NOTICE_ID_RE, CONTAINER_NAME_RE } from "../../public/shared/contract.mjs";

export function isValidNoticeId(id) {
  return typeof id === "string" && NOTICE_ID_RE.test(id);
}

export function isValidContainerName(name) {
  return typeof name === "string" && CONTAINER_NAME_RE.test(name);
}

export function sanitizeIgnoredIds(raw) {
  return Array.from(new Set((Array.isArray(raw) ? raw : []).filter(isValidNoticeId))).slice(0, LIMITS.maxIgnoredNotices);
}

export function sanitizeHiddenNames(raw) {
  return Array.from(new Set((Array.isArray(raw) ? raw : []).filter(isValidContainerName))).slice(0, LIMITS.maxHiddenContainers);
}
