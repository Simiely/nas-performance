import fs from "node:fs";
import path from "node:path";
import { PUBLIC_DIR, SHARED_DIR } from "../config.mjs";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
};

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

export function tryServeStatic(req, res, pathname) {
  const fp = resolveStatic(pathname);
  if (!fp) return false;
  let buf;
  try { buf = fs.readFileSync(fp); } catch { return false; }
  res.writeHead(200, {
    "Content-Type": MIME[path.extname(fp)] || "application/octet-stream",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (req.method === "HEAD") res.end();
  else res.end(buf);
  return true;
}
