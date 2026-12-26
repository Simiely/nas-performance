// HTTP 层：显式路由表 + 输入解析/输出编码；业务规则不写在这里。
import { getMetrics } from "../application/metrics-service.mjs";
import { readStorage } from "../adapters/host-sidecar.mjs";
import { ignoreNotice, restoreNotices, hideDocker, unhideDocker } from "../application/preferences-service.mjs";
import { AppError } from "../errors.mjs";
import { sendJson, readJsonBody } from "./http-utils.mjs";
import { tryServeStatic } from "./static.mjs";

const GET_ROUTES = {
  "/health": () => ({ ok: true, ts: Date.now() }),
  "/api/metrics": () => getMetrics(),
  "/api/storage": async () => ({ ok: true, ts: Date.now(), storage: await readStorage() }),
};

const POST_ROUTES = {
  "/api/notices/ignore": async (req) => {
    const body = await readJsonBody(req);
    return ignoreNotice(body && body.id);
  },
  "/api/notices/restore": async (req) => {
    await readJsonBody(req).catch(() => {});
    return restoreNotices();
  },
  "/api/docker/hide": async (req) => {
    const body = await readJsonBody(req);
    return hideDocker(body && body.name);
  },
  "/api/docker/unhide": async (req) => {
    const body = await readJsonBody(req);
    return unhideDocker(body);
  },
};

function isCrossSiteRequest(req) {
  return String(req.headers["sec-fetch-site"] || "").toLowerCase() === "cross-site";
}

export function createRequestHandler() {
  return async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      const p = url.pathname;
      if (req.method === "GET" || req.method === "HEAD") {
        const handler = GET_ROUTES[p];
        if (handler) return sendJson(res, 200, await handler(), req.method);
        if (tryServeStatic(req, res, p)) return;
        return sendJson(res, 404, { ok: false, error: "not found" }, req.method);
      }
      if (req.method === "POST") {
        if (isCrossSiteRequest(req)) return sendJson(res, 403, { ok: false, error: "禁止跨站写入" }, req.method);
        const handler = POST_ROUTES[p];
        if (!handler) return sendJson(res, 404, { ok: false, error: "not found" }, req.method);
        return sendJson(res, 200, await handler(req), req.method);
      }
      res.writeHead(405, { "Content-Type": "application/json; charset=utf-8", Allow: "GET, HEAD, POST" });
      res.end(JSON.stringify({ ok: false, error: "method not allowed" }));
    } catch (e) {
      const known = e instanceof AppError;
      if (!known) console.error("[nas-performance] unhandled error:", e);
      if (!res.headersSent) sendJson(res, known ? e.status : 500, { ok: false, error: known ? e.message : "服务器内部错误" }, req.method);
      else res.end();
    }
  };
}
