import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ROOT_DIR = ROOT;
export const PUBLIC_DIR = path.join(ROOT, "public");
export const SHARED_DIR = path.join(PUBLIC_DIR, "shared");
export const PORT = parseInt(process.argv[2] || process.env.PORT || "8140", 10);
const TC_PORT = process.env.TC_PORT || process.env.TOOLS_CENTER_PORT || "8080";
export const TC_API_URL = process.env.TC_API_URL || `http://127.0.0.1:${TC_PORT}/api/tools`;
export const TC_VERSION_URL = process.env.TC_VERSION_URL || `http://127.0.0.1:${TC_PORT}/api/version`;
export const DATA_PATH = process.env.DATA_DIR || "/app/data";
export const DOCKER_PROXY_URL = (() => {
  const raw = process.env.DOCKER_PROXY_URL;
  if (raw === "off" || raw === "false" || raw === "0") return "";
  return (raw || "http://docker-proxy:2375").replace(/\/+$/, "");
})();
export const DOCKER_CACHE_MS = 3000;
export const METRICS_CACHE_MS = 500;
const _storageCacheRaw = parseInt(process.env.STORAGE_CACHE_MS ?? "5000", 10);
export const STORAGE_CACHE_MS = Number.isFinite(_storageCacheRaw) ? Math.max(0, _storageCacheRaw) : 5000;
export const HOST_NET_SOCKET = process.env.HOST_NET_SOCKET || "/app/data/host-net.sock";
export const IGNORED_NOTICES_PATH = path.join(DATA_PATH, "ignored-notices.json");
export const HIDDEN_CONTAINERS_PATH = path.join(DATA_PATH, "hidden-containers.json");
