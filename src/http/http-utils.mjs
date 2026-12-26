import { LIMITS } from "../../public/shared/contract.mjs";
import { AppError } from "../errors.mjs";

export function sendJson(res, status, obj, method = "GET") {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  if (method === "HEAD") return res.end();
  res.end(body);
}

export async function readJsonBody(req, maxBytes = LIMITS.maxJsonBodyBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
    };
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve(value);
    };
    const fail = (message) => finish(new AppError(message, 400));
    const onData = (chunk) => {
      if (settled) return;
      size += Buffer.byteLength(chunk);
      if (size > maxBytes) {
        // 不销毁请求流：停止收集后把剩余字节丢弃，让上层能正常返回 400。
        chunks.length = 0;
        fail("请求体过大");
        req.resume();
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      const raw = chunks.join("");
      settled = true;
      cleanup();
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new AppError("请求体不是合法 JSON", 400)); }
    };
    const onError = (err) => finish(err);
    const onAborted = () => fail("请求已中止");
    req.setEncoding("utf8");
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
  });
}
