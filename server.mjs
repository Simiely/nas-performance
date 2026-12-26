// nas-performance/server.mjs - 组合根：仅装配 HTTP 处理器与监听端口
import http from "node:http";
import { PORT } from "./src/config.mjs";
import { createRequestHandler } from "./src/http/handler.mjs";

const server = http.createServer(createRequestHandler());
server.listen(PORT, "127.0.0.1", () => console.log(`[nas-performance] listening on http://127.0.0.1:${PORT}`));
