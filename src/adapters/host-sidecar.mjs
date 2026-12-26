import http from "node:http";
import { HOST_NET_SOCKET, STORAGE_CACHE_MS } from "../config.mjs";
import { normalizeHostDisk } from "../domain/storage.mjs";

/* ------------------------- Host sidecar (/net, /disks) ------------------------- */
export function fetchHostSocket(reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: HOST_NET_SOCKET,
      path: reqPath,
      method: "GET",
      headers: { accept: "application/json" },
      timeout: 1500,
    }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        raw += chunk;
        if (raw.length > 65536) req.destroy(new Error("采集器响应过大"));
      });
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch {}
        if (res.statusCode !== 200 || !parsed || parsed.ok === false || parsed.available === false) {
          const err = new Error((parsed && parsed.error) || "采集器返回异常");
          err.statusCode = res.statusCode;
          return reject(err);
        }
        resolve(parsed);
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}
export function fetchHostNet() {
  return fetchHostSocket("/net");
}
export function hostNetErrorMessage(err) {
  const code = err && err.code;
  const msg = String(err && err.message ? err.message : "");
  if (msg === "timeout") return "WAN 采集器响应超时";
  if (code === "ENOENT" || code === "ECONNREFUSED") return "WAN 采集器未连接（请确认 nas-net-collector 已启动）";
  if (msg === "采集器返回异常" || msg === "采集器响应过大") return msg;
  if (/WAN|接口|采集器/.test(msg)) return msg;
  return "无法读取 WAN 流量";
}
export function hostDisksErrorMessage(err) {
  const code = err && err.code;
  const msg = String(err && err.message ? err.message : "");
  if (msg === "timeout") return "外挂硬盘采集器响应超时";
  if (code === "ENOENT" || code === "ECONNREFUSED") return "外挂硬盘采集器未连接（请确认 nas-net-collector 已启动）";
  if (msg === "采集器响应过大") return "外挂硬盘采集器响应过大";
  if (/外挂硬盘|宿主机|采集器/.test(msg)) return msg;
  return "无法读取外挂硬盘信息";
}
let netPrev = null;
export async function sampleNetwork() {
  let data = null;
  try {
    data = await fetchHostNet();
  } catch (err) {
    const error = hostNetErrorMessage(err);
    return {
      scope: "wan", available: false, interface: "",
      rxBytesPerSec: null, txBytesPerSec: null, rxTotalBytes: 0, txTotalBytes: 0, interfaces: [],
      error,
      note: error,
    };
  }
  const iface = String(data.interface || "").trim();
  const rx = Number(data.rxTotalBytes);
  const tx = Number(data.txTotalBytes);
  if (!iface || !Number.isFinite(rx) || !Number.isFinite(tx)) {
    const error = "WAN 采集器返回数据不完整";
    return {
      scope: "wan", available: false, interface: "",
      rxBytesPerSec: null, txBytesPerSec: null, rxTotalBytes: 0, txTotalBytes: 0, interfaces: [],
      error,
      note: error,
    };
  }
  const now = Date.now();
  let rxRate = null, txRate = null;
  if (netPrev && netPrev.iface === iface && now > netPrev.ts) {
    const dt = (now - netPrev.ts) / 1000;
    if (dt >= 0.2) {
      rxRate = Math.max(0, (rx - netPrev.rx) / dt);
      txRate = Math.max(0, (tx - netPrev.tx) / dt);
    }
  }
  netPrev = { ts: now, iface, rx, tx };
  return {
    scope: "wan", available: true,
    interface: iface,
    rxBytesPerSec: rxRate, txBytesPerSec: txRate,
    rxTotalBytes: rx, txTotalBytes: tx,
    interfaces: Array.isArray(data.interfaces) ? data.interfaces : [iface],
    note: `路由器 WAN 口（${iface}）实时出入流量，由宿主机网络命名空间只读采集`,
  };
}


let storageCache = { at: 0, data: null, promise: null };
async function fetchStorageFresh() {
  try {
    const data = await fetchHostSocket("/disks");
    const disks = Array.isArray(data.disks) ? data.disks : [];
    return disks.map(normalizeHostDisk);
  } catch (err) {
    return [{
      key: "host", label: "外挂硬盘", path: "/mnt", ok: false,
      error: hostDisksErrorMessage(err), totalBytes: 0, usedBytes: 0, freeBytes: 0, usagePct: 0,
    }];
  }
}
export function readStorage() {
  const now = Date.now();
  if (STORAGE_CACHE_MS > 0 && storageCache.data && now - storageCache.at < STORAGE_CACHE_MS) return Promise.resolve(storageCache.data);
  if (storageCache.promise) return storageCache.promise;
  const promise = fetchStorageFresh().then((data) => {
    // 采集器完全不可用时不缓存，恢复后下一次轮询立即可见；部分磁盘失败仍缓存短 TTL。
    const sidecarDown = data.length === 1 && data[0].key === "host" && data[0].ok === false;
    if (!sidecarDown) {
      storageCache.at = Date.now();
      storageCache.data = data;
    }
    return data;
  }).finally(() => {
    if (storageCache.promise === promise) storageCache.promise = null;
  });
  storageCache.promise = promise;
  return promise;
}
