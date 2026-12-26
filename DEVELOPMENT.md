# DEVELOPMENT.md · nas-performance

## 项目概览

- 目标读者：维护 NAS 性能监控应用的后继开发者，以及接手排查指标/部署问题的 AI。
- 解决什么问题：在 Tools Center（端口 2626）内提供一个只读、手机优先、Apple HIG 暗色风格的 NAS 运行状态仪表盘，核心展示运行时间、CPU、内存、Docker 健康度，并常驻 WAN 网络、温度、全部 Docker 容器与可忽略的「值得注意」提醒。
- 不做什么：不提供命令执行、文件写入（除提醒忽略状态）、管理密码、Docker socket 或 AI 令牌操作；不把容器网卡流量冒充整机 WAN；不伪造温度/SMART/Docker 数据。

## 架构说明

```text
nas-performance/
├── server.mjs           # HTTP 路由 / 指标采集 / 静态资源分发 / 提醒忽略持久化
├── net-exporter.mjs     # host 网络只读 sidecar：读取默认路由接口 /proc/net/dev，写 Unix socket
├── public/              # 原生 HTML/CSS/JS + Canvas 前端
├── test/api.test.mjs    # node:test 后端接口与持久化测试
├── manifest.json        # Tools Center V2 工具声明（runtime: node，port: 8100）
├── docs/                # 文档导航、使用说明、架构细则、生成索引
├── schema/              # taxonomy / sources / frontmatter schema / kit.lock / agents 模板
├── tools/repo-kit/      # repo-kit 机器层（check_repo.py / generate.py）
└── .github/workflows/   # CI：文档校验 + Node 语法检查 + 单元测试
```

数据流：

1. 浏览器访问 `/tool/nas-performance/`，页面在前台可见时每 2 秒请求 `/api/metrics`，后端 500ms 缓存合并并发请求。
2. `server.mjs` 在收到请求时按需采集 `/proc`、`statfs`、Tools Center 工具状态、只读 Docker 代理 `DOCKER_PROXY_URL` 与 WAN Unix socket `/app/data/host-net.sock`；进程内没有后台定时采样。
3. WAN 数据来自 host 网络命名空间的 `net-exporter.mjs` sidecar：只读 `/proc/net/dev` 与 `/proc/net/route`，按默认路由识别 WAN 口（可用 `WAN_IFACE` 覆盖），经共享数据卷的 Unix socket 响应请求；采集器不可用时显示「WAN 不可用」，不回退容器网卡。
4. Docker 数据经只读 socket proxy（`/containers/*`）获取全部容器，逐一用 `stream=false&one-shot=1` 采样并以 4 并发 + 快照差值计算 CPU 整机占比。
5. 提醒列表由 `server.mjs` 根据指标汇总；`POST /api/notices/ignore` 把忽略 ID 持久化到 `DATA_DIR/ignored-notices.json`，`POST /api/notices/restore` 清空忽略列表。

完整部署 compose、后端路由、返回结构、前端结构与验收细则见 [`docs/architecture.md`](docs/architecture.md)。文档校验与新页流程见 [`docs/usage.md`](docs/usage.md)，导航见 [`docs/index.md`](docs/index.md)。

## 关键问题与方案

### 问题：网络卡显示的是容器网卡流量，不是 NAS 上游 WAN

**TL;DR**：容器在独立网络命名空间，`/proc/net/dev` 只能看到自身网卡；改用 host 网络只读 sidecar 经共享卷 Unix socket 提供默认路由接口流量。

- 问题：Tools Center 托管环境里网络卡速率与宿主机路由器 WAN 吞吐不一致，接口名也像 veth/容器网卡。
- 根因：容器网络命名空间隔离，容器内路由表与网卡列表不代表宿主/路由器 WAN 口。
- 解决：新增 `net-exporter.mjs`，以 `network_mode: host` 的只读 sidecar 运行，读取 `/proc/net/route` 默认路由接口与 `/proc/net/dev` 计数，经 `/app/data/host-net.sock` 暴露；主容器只读该 socket，采集器未连接时明确显示不可用。
- 预防：验收时同时看接口名与宿主机 WAN 实时速率；禁止回退容器网卡或按 `eth*` 随便取第一张网卡。

### 问题：多个 Docker 容器时 stats 采集超时

**TL;DR**：默认 `stream=false` 会等两个采样周期；改为 `one-shot=1` + 4 并发 + 本地快照差值，避免多容器并发超时。

- 问题：宿主机容器数量增加后，Docker 列表请求偶发超时或统计缺失。
- 根因：Docker Engine 默认 stats 请求会等待两个采样周期；多容器串行/高并发时请求耗时叠加。
- 解决：对运行中容器请求 `/containers/{id}/stats?stream=false&one-shot=1`，单请求超时 3000ms，4 并发采集，并以 `(cpu_delta / system_delta) * 100` 基于上一次快照差值计算 CPU 占整机比例。
- 预防：Docker 列表缓存 3 秒，单容器统计失败不影响其他容器，并在「值得注意」提醒里区分 `statsUnavailable` 与容器停止。

### 问题：页面关闭或后台时仍在消耗资源

**TL;DR**：前后端都不做后台定时采样；只有页面处于前台可见且收到 `/api/metrics` 请求时才采集。

- 问题：监控页常驻轮询会持续读 `/proc`、访问 Docker socket，页面关闭或切后台后仍消耗 NAS 资源。
- 根因：后端定时器或前端不判断 `document.visibilityState` 的轮询不会随页面生命周期停止。
- 解决：`server.mjs` 不创建后台采样定时器；`public/app.js` 仅在页面可见、未暂停时每 2 秒请求，`visibilitychange` / `pagehide` / `pageshow` 自动暂停/恢复，后台超过 8 秒返回时清空历史趋势点；用户手动暂停也停止轮询。
- 预防：任何新增指标必须走 `/api/metrics` 按需采集路径，不要在模块初始化或 `setInterval` 中主动采集。

### 问题：忽略的提醒在重启后重新出现

**TL;DR**：忽略状态必须持久化到 `DATA_DIR/ignored-notices.json`，提醒 ID 必须稳定；内存状态无法跨重启保留。

- 问题：用户忽略一条提醒（例如长期停止的容器）后，容器重启或服务重启又反复出现。
- 根因：忽略列表仅保存在进程内存，或提醒 ID 包含时间戳/动态文本导致无法稳定匹配。
- 解决：每条提醒使用稳定 ID（如 `docker:stopped:<name>`、`docker:unhealthy:<name>`、`wan:unavailable`）；`/api/notices/ignore` 原子写入 `ignored-notices.json`（最多 200 条，ID 限制 `[A-Za-z0-9_.:-]{1,160}`），`/api/notices/restore` 清空恢复。
- 预防：新增提醒类型时先定义稳定 ID 规则；检测失败类提醒也要有固定 ID，避免每次文案变化生成新条目。

### 问题：部署到 Tools Center 后本地工具入口无法点击跳转

**TL;DR**：工具链接必须使用站点根路径 `/tool/<id>/`，不能用相对当前工具路径的 `../<id>` 或写死域名/端口。

- 问题：接入 Tools Center 后，工具列表某些行点击无响应或跳到错误路径。
- 根因：页面部署在 `/tool/nas-performance/` 子路径下，相对链接会解析为 `/tool/nas-performance/xxx`；写死 `127.0.0.1:2626` 在手机/其他主机上不可达。
- 解决：所有工具入口统一生成为 `/tool/${id}/`，由 Tools Center 反代到目标工具；静态资源与 API 使用相对当前工具基路径的地址。
- 预防：验收时逐个点击工具行并确认 4 项均返回 HTTP 200；不要写死平台主机名、端口或末尾缺少斜杠。