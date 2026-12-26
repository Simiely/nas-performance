import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { PUBLIC_DIR, SHARED_DIR } from "../config.mjs";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
};

// 白名单静态文件的进程内缓存：按 mtime + size 失效，避免每次请求同步读盘。
const staticCache = new Map();

function resolveStatic(pathname) {
  if (pathname === "/" || pathname === "/index.html") return path.join(PUBLIC_DIR, "index.html");
  if (pathname === "/style.css") return path.join(PUBLIC_DIR, "style.css");
  if (pathname.startsWith("/shared/")) {
    const rel = pathname.slice("/shared/".length);
    if (!/^[A-Za-z0-9_./-]+\.mjs$/.test(rel) || rel.includes("..")) return null;
    const full = path.resolve(SHARED_DIR, rel);
    const base = path.resolve(SHARED_DIR) + path.sep;
    return full.startsWith(base) ? full : null;
  }
  if (pathname.startsWith("/js/")) {
    const rel = pathname.slice("/js/".length);
    if (!/^[A-Za-z0-9_./-]+\.js$/.test(rel) || rel.includes("..")) return null;
    const full = path.resolve(PUBLIC_DIR, "js", rel);
    const base = path.resolve(PUBLIC_DIR, "js") + path.sep;
    return full.startsWith(base) ? full : null;
  }
  return null;
}

function loadStatic(fp, stat) {
  const cached = staticCache.get(fp);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached;
  const buf = fs.readFileSync(fp);
  const etag = `"${crypto.createHash("sha256").update(buf).digest("base64url").slice(0, 16)}"`;
  const entry = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    buf,
    etag,
    contentType: MIME[path.extname(fp)] || "application/octet-stream",
    lastModified: new Date(stat.mtimeMs).toUTCString(),
  };
  staticCache.set(fp, entry);
  return entry;
}

function etagMatches(header, etag) {
  if (!header) return false;
  return String(header).split(",").some((raw) => {
    const tag = raw.trim();
    return tag === "*" || tag === etag || tag === `W/${etag}`;
  });
}

export function tryServeStatic(req, res, pathname) {
  const fp = resolveStatic(pathname);
  if (!fp) return false;
  let stat;
  try { stat = fs.statSync(fp); } catch { return false; }
  if (!stat.isFile()) return false;
  let entry;
  try { entry = loadStatic(fp, stat); } catch { return false; }
  const headers = {
    "Content-Type": entry.contentType,
    "Cache-Control": "no-cache",
    "ETag": entry.etag,
    "Last-Modified": entry.lastModified,
    "X-Content-Type-Options": "nosniff",
  };
  if (etagMatches(req.headers["if-none-match"], entry.etag)) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  headers["Content-Length"] = String(entry.buf.length);
  res.writeHead(200, headers);
  if (req.method === "HEAD") res.end();
  else res.end(entry.buf);
  return true;
}
