import fs from "node:fs";
import path from "node:path";
import { DATA_PATH, IGNORED_NOTICES_PATH, HIDDEN_CONTAINERS_PATH } from "../config.mjs";
import { sanitizeIgnoredIds, sanitizeHiddenNames } from "../domain/preferences.mjs";

function readArrayFile(file, extract) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return extract(parsed);
  } catch {
    return [];
  }
}

function writeArrayFile(file, key, values) {
  fs.mkdirSync(DATA_PATH, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, [key]: values }, null, 2));
  fs.renameSync(tmp, file);
}

export function readIgnoredNoticeIds() {
  return sanitizeIgnoredIds(readArrayFile(IGNORED_NOTICES_PATH, (p) => (Array.isArray(p) ? p : (p && Array.isArray(p.ids) ? p.ids : []))));
}

export function writeIgnoredNoticeIds(ids) {
  const clean = sanitizeIgnoredIds(ids);
  writeArrayFile(IGNORED_NOTICES_PATH, "ids", clean);
  return clean;
}

export function readHiddenContainerNames() {
  return sanitizeHiddenNames(readArrayFile(HIDDEN_CONTAINERS_PATH, (p) => (Array.isArray(p) ? p : (p && Array.isArray(p.names) ? p.names : []))));
}

export function writeHiddenContainerNames(names) {
  const clean = sanitizeHiddenNames(names);
  writeArrayFile(HIDDEN_CONTAINERS_PATH, "names", clean);
  return clean;
}
