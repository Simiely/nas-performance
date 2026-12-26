# CHANGELOG.md

## v1.0.0 (2026-12-26) · 首个 GitHub 入库版本

### 功能
- **Apple HIG 暗色 Graphite 界面**：系统字体、材质分组卡片、连续圆角、语义状态色、等宽数字；手机优先，390/360/320 与 1440 宽度无溢出、无裁剪、无小于 11px 文本。
- **核心指标置顶**：运行时间、CPU、内存、Docker 健康度四磁贴；Docker 全容器列表（状态/健康、CPU 整机占比、内存占用/上限）经只读 socket proxy 采集，`one-shot=1` + 4 并发 + 快照差值避免默认 stats 双采样超时。
- **WAN 网络采集**：`net-exporter.mjs` 以 host 网络只读 sidecar 读取宿主路由器默认路由接口（如 `eth0`）`/proc/net/dev`，经共享数据卷 Unix socket 提供 WAN 下行/上行实时速率与累计字节；不再将容器网卡误当整机 WAN。
- **温度卡**：读取容器可见 thermal/hwmon 最高温度与传感器分组；不可用时明确占位说明。
- **「值得注意」提醒**：聚合 Docker/Tools Center/WAN/温度/资源阈值等异常与信息；单条可忽略并持久化到 `/app/data/ignored-notices.json`，支持一键「恢复已忽略」。
- **按需采样与能效**：页面未打开/关闭/后台时不请求指标；后端无后台定时采样；前台每 2 秒轮询，500ms 缓存合并并发。
- **Tools Center 集成**：`manifest.json` 声明 `runtime: node`、`entry: server.mjs`、端口 `8100`（登记于 tools-center `docs/ports.md`）；工具列表可点击直达 `/tool/<id>/`。

### 测试与文档
- 新增 `test/api.test.mjs`：验证健康检查、指标字段、WAN socket 采集、提醒忽略/恢复与持久化；`npm run check`、`npm test` 通过。
- 新增 `README.md`、`AGENTS.md`、`CHANGELOG.md`、`package.json`、`.gitignore`；同步更新 `ARCHITECTURE.md`（端口登记、宿主机路径脱敏、Docker 健康口径修正）。