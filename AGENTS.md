# AGENTS.md · 项目规则

> 📌 **文档基线**：2026-12-26（v1.0.0）—— Apple HIG 暗色 Graphite + 手机优先 + WAN sidecar + Docker 全容器 +「值得注意」提醒。
> 改代码或文档后，请在同一提交更新对应文档并在 `CHANGELOG.md` 追加版本。

## 技术栈

- Node.js ≥ 18，**纯原生 ESM，零第三方依赖**（只用 `node:*` 标准库与 Web fetch）
- 前端：原生 HTML/CSS/JS + Canvas，无框架、无外部 CDN
- 平台：tools-center（manifest V2，`runtime: node` + `entry: server.mjs` + `port: 8100` + `health: /health`）
- **端口 8100 由 tools-center 统一分配，登记表 `tools-center/docs/ports.md`；改端口 = 改登记表 + 改仓库声明文件与 README/AGENTS，多处同步**

## 关键坑

1. **WAN 不是容器网卡**：Tools Center 容器在独立网络命名空间，`/proc/net/dev` 只能看到容器自己的网卡；WAN 必须由 host 网络 sidecar（`net-exporter.mjs`）经共享卷 Unix socket `/app/data/host-net.sock` 提供。采集器不可用时显示「WAN 不可用」，**不要回退容器网卡**。
2. **Docker stats 用 `one-shot=1` + 并发 + 快照差值**：默认 `stream=false` 会等两个采样周期，多容器并发容易 1800ms 超时；CPU 口径为 `(cpu_delta / system_delta) * 100`（占整机 0–100%，非单核 100%）。
3. **按需采样**：后端不得添加后台定时器；只有 `/api/metrics` 被调用时才读取 `/proc`、statfs、Docker、WAN socket。前端页面不可见/暂停时必须停止轮询。
4. **「值得注意」提醒 ID 必须稳定**（如 `docker:unhealthy:<name>`、`docker:stopped:<name>`、`wan:unavailable`）；忽略列表持久化到 `DATA_DIR/ignored-notices.json`（最多 200 条，只接受 `[A-Za-z0-9_.:-]{1,160}`），不要在内存里做唯一状态。
5. **只读边界**：主容器不挂 docker.sock、不提供命令执行/文件写入；只允许 `/api/notices/ignore|restore` 写数据目录中的忽略列表。
6. **UI 遵循 Apple HIG 高标准**：系统字体与 `tabular-nums`；语义化状态色；正文 ≥11px；按钮/工具行触控目标 ≥44×44px；安全区 `viewport-fit=cover`；`prefers-reduced-motion`；改布局必须复测 320/360/390/1440 无横向溢出与无裁剪。
7. **工具跳转**：工具链接使用根路径 `/tool/<id>/`（相对基路径拼接），不要写死平台域名或端口。

## 约定

- 注释、UI、文档全部中文；模块/变量命名英文。
- 敏感信息（密码、Cookie、AI 令牌、真实内网地址细节）不入库；部署路径文档用 `<占位>`。
- 数据目录（`data/`、`ignored-notices.json`）与日志不入库。
- 改动后必跑：`npm run check`、`npm test`。

## 常用命令

```bash
npm run check     # node --check 全部 JS
npm test          # node:test 后端接口 + 提醒忽略/恢复持久化
node server.mjs 8100
curl http://127.0.0.1:8100/health
```