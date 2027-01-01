# DEVELOPMENT.md · nas-performance

## 项目概览

- 目标读者：维护 NAS 性能监控应用的后继开发者，以及接手排查指标/部署问题的 AI。
- 解决什么问题：在 Tools Center（端口 2626）内提供一个只读、手机优先、Apple HIG 暗色风格的 NAS 运行状态仪表盘，核心展示运行时间（天/小时/分钟）、CPU、内存、Docker 健康度，并常驻 WAN 网络、温度、宿主机外挂硬盘占用；CPU/内存趋势与可排序/隐藏的全部 Docker 容器通过点击磁贴打开弹层；「值得注意」位于页面顶部按钮，点击弹层查看详情并支持忽略/恢复；Tools Center 已部署的工具收进「已部署工具」单格卡片打开的弹窗（不重复展示硬盘与主机运行环境）；所有弹窗在移动端与桌面端均居中显示。
- 不做什么：不提供命令执行、文件写入（除界面状态：提醒忽略/恢复与容器隐藏/显示的 JSON）、管理密码、Docker socket 或 AI 令牌操作；不把容器网卡流量冒充整机 WAN；不伪造温度/SMART/Docker 数据；外挂硬盘卡只判断挂载点是否加载成功，不宣称物理硬盘健康，也不展示容器 `/app/tools`、`/app/data` 目录。

## 架构说明

```text
nas-performance/
├── Cargo.toml / Cargo.lock      # Rust 包（release 静态 musl 构建，交付 bin/nas-performance）
├── src/
│   ├── main.rs                  # 入口：<port> 启动主服务；net-exporter 子命令启动 host sidecar
│   ├── config.rs                # 环境变量与路径
│   ├── server.rs                # 路由表 / 静态白名单（ETag/304/内存缓存）/ 请求边界
│   ├── http_core.rs / http_client.rs # HTTP 解析与响应、轻量客户端（TCP + Unix socket）
│   ├── app.rs                   # 用例编排：指标 500ms 代际缓存 / 存储 TTL 单飞 / Docker 3s 缓存 / 4 个写接口统一失效
│   ├── notices.rs / preferences.rs / storage.rs # 纯领域：提醒策略 / 偏好校验与原子写 / 硬盘归一化
│   ├── procfs.rs / thermal.rs / host_sidecar.rs / tools_center.rs / docker.rs # 采集与外部 IO
│   ├── exporter.rs              # net-exporter sidecar：WAN /proc/net/dev + 宿主机外挂盘 /mnt/usb*，写 Unix socket
│   └── util.rs                  # JS 数值语义、SHA-256、base64url、时间格式化
├── tests/integration.rs         # 黑盒集成测试（mock sidecar / Tools Center / Docker 只读代理）
├── public/shared/contract.mjs   # 前端共享契约（阈值 / 严重级别 / 校验上限与正则；Rust 侧逐项镜像）
├── public/                      # 原生 HTML/CSS + public/js/ ESM 模块（含纯函数 docker-view.js）
├── scripts/check.mjs            # 前端静态脚本语法检查
├── test/docker-view.test.mjs    # 前端 Docker 视图纯函数与隐藏口径单测
├── test/more-view.test.mjs      # 前端已部署工具分组/摘要纯函数单测
├── manifest.json                # Tools Center V2 工具声明（runtime: rust，entry: bin/nas-performance，port: 8100）
├── docs/                        # 文档导航、使用说明、架构细则、生成索引
├── schema/                      # taxonomy / sources / frontmatter schema / kit.lock / agents 模板
├── tools/repo-kit/              # repo-kit 机器层（check_repo.py / generate.py）
└── .github/workflows/           # CI：文档校验 + cargo test + 前端脚本检查/单测
```

数据流：

1. 浏览器访问 `/tool/nas-performance/`，静态资源走强 ETag/Last-Modified 协商缓存（命中 304，文件内容按 mtime + size 进程内缓存）；页面在前台可见时每 2 秒请求 `/api/metrics`（可中止的 `AbortController` 请求），后端 500ms 缓存合并并发请求并带代际令牌；前端按签名最小更新 DOM（Docker 行仅 patch 指标 HTML，工具与温度按签名守卫），渲染顶部「值得注意」按钮/弹层、可点击核心磁贴、网络使用 / 每块外挂硬盘单卡 / 温度 / 已部署工具单格卡片，点击 CPU/内存/Docker 磁贴打开的弹层，以及点击「已部署工具」卡片打开的 Tools Center 工具弹窗。
2. `src/server.rs` 将请求交给 `src/app.rs` 的 `get_metrics()`，按需调用 `src/procfs.rs`、`src/thermal.rs`、`src/tools_center.rs`、`src/docker.rs` 与 `src/host_sidecar.rs` 采集 `/proc`、Tools Center 工具状态、只读 Docker 代理 `DOCKER_PROXY_URL` 与 host sidecar Unix socket `/app/data/host-net.sock`（`/net`、`/disks`）；进入采集时一次性读取 `/proc/stat` / `/proc/loadavg` / `/proc/cpuinfo` 快照复用；进程内没有后台定时采样。
3. WAN 与外挂硬盘数据来自 host 网络命名空间的 sidecar（`bin/nas-performance net-exporter` 子命令）：WAN 读取 `/proc/net/dev` 与 `/proc/net/route`（默认路由识别，`WAN_IFACE` 可覆盖）；外挂硬盘从只读挂载的 `/host/mnt` 中按 `/proc/self/mounts` 识别 `usb*` 挂载点并 `statfs`；经共享数据卷的 Unix socket 响应请求。`/disks` 读取在 `src/app.rs` 的 `get_storage()` 做短 TTL（`STORAGE_CACHE_MS`，默认 5000ms）单飞缓存，`/api/storage` 与 `/api/metrics` 共享；采集器整体不可用时不缓存，恢复后立即可见。采集器不可用时显示「WAN 不可用」/「外挂硬盘加载失败」，不回退容器网卡或容器目录。
4. Docker 数据经只读 socket proxy（`/containers/*`）获取全部容器，逐一用 `stream=false&one-shot=1` 采样并以 4 并发 + 快照差值计算 CPU 整机占比。
5. 提醒列表由 `src/notices.rs` 的 `build_notices()` 汇总（含 `storage:unavailable:<key>` 挂载加载失败提醒）；`POST /api/notices/ignore` 把忽略 ID 持久化到 `DATA_DIR/ignored-notices.json`，`POST /api/notices/restore` 清空忽略列表。容器隐藏由 `POST /api/docker/hide` / `/api/docker/unhide` 经 `src/app.rs` 的 `hide_docker()` / `unhide_docker()` 校验后持久化到 `DATA_DIR/hidden-containers.json`（原子写，并统一失效指标缓存）：前端过滤列表并用未隐藏容器判定状态胶囊高亮，服务端 `build_notices()` 跳过隐藏容器提醒；`docker.total/running/stopped` 原始计数与卡片副文案「N 未运行」仍按全部容器统计。排序偏好保存在浏览器 `localStorage`（`nas-performance.docker-sort`）。

完整部署 compose、后端路由、返回结构、前端结构与验收细则见 [`docs/architecture.md`](docs/architecture.md)。文档校验与新页流程见 [`docs/usage.md`](docs/usage.md)，导航见 [`docs/index.md`](docs/index.md)。

### 问题：后端运行时依赖 Node，平台全面 Rust 化（v2.0.0）

**TL;DR**：平台自身已迁移为 Rust 单体镜像，工具侧继续携带 Node 运行时既增加镜像体积也与平台技术栈分叉；将 `server.mjs` + `src/**/*.mjs` + `net-exporter.mjs` 整体重写为单个 Rust 静态二进制，契约、缓存单飞、提醒策略与静态协商缓存逐项对拍保留。

- 方案：同一 crate 提供两个入口模式——`bin/nas-performance <port>` 主服务与 `bin/nas-performance net-exporter` host sidecar；仅依赖 `serde_json` 与 `libc`，可交叉编译 `x86_64-unknown-linux-musl` 静态二进制；平台 `manifest.json` 声明 `runtime: rust` / `entry: bin/nas-performance`，sidecar compose entrypoint 指向同一二进制并带 `net-exporter` 参数。
- 兼容：`/api/metrics`、`/api/storage`、写入接口、错误文案、JSON 字段、静态白名单与 ETag/304 行为、`system.node` 字段（固定 `null` 保留兼容）均保持一致；前端 `public/` 未改动。
- 验证：Rust 领域单测覆盖阈值/偏好/硬盘/Docker 计算/导出器解析与挂载发现；黑盒集成测试覆盖完整 API 流程、Docker 隐藏、存储缓存单飞 TTL、静态协商缓存、请求体边界与跨站拒绝；Linux CI 运行含 Unix socket 的全量用例，线上 NAS 以真实 sidecar 与 Docker 代理验收。

## 关键问题与方案

### 问题：单文件膨胀、阈值与缓存失效散落

**TL;DR**：按《The Pragmatic Programmer》的 DRY / 正交 / 契约边界拆成零依赖模块化单体：`server.mjs` 只做组合根，共享契约唯一真源，写接口统一由 preferences-service 失效缓存。

- 问题：`server.mjs` 987 行、`public/app.js` 1367 行混杂路由/采集/策略/渲染；阈值、上限与正则散落在前后端多处，4 个写接口各自清 `metricsCache`，改一处容易漏另一处。
- 根因：缺少稳定的模块边界与单一真源；HTTP、领域策略、IO 适配器耦合在同一文件。
- 解决：新增 `public/shared/contract.mjs`（`THRESHOLDS` 区分状态胶囊 75/90 与提醒 90/95、`SEVERITY_ORDER`、`LIMITS`、校验正则）；后端按 `http → application → domain` 分层，`adapters` 封装所有 IO；`preferences-service` 统一校验、原子写并调用 `invalidateMetricsCache()`；前端拆为原生 ESM 的 `runtime` / `render` / `views/*` 等模块，DOM 与 API 语义不变。
- 预防：新增阈值/上限/校验只改 `public/shared/contract.mjs`；领域模块禁止 IO，新增 IO 只能进 `src/adapters/`；写操作统一走应用服务并在成功后失效缓存；验收对照 320/360/390/768/1024/1440 布局与核心交互脚本。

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
- 解决：`server.mjs` 不创建后台采样定时器；`public/js/runtime.js` 仅在页面可见、未暂停时每 2 秒请求，`visibilitychange` / `pagehide` / `pageshow` 自动暂停/恢复，后台超过 8 秒返回时清空历史趋势点；用户手动暂停也停止轮询。
- 预防：任何新增指标必须走 `/api/metrics` 按需采集路径，不要在模块初始化或 `setInterval` 中主动采集。

### 问题：忽略的提醒在重启后重新出现

**TL;DR**：忽略状态必须持久化到 `DATA_DIR/ignored-notices.json`，提醒 ID 必须稳定；内存状态无法跨重启保留。

- 问题：用户忽略一条提醒（例如长期停止的容器）后，容器重启或服务重启又反复出现。
- 根因：忽略列表仅保存在进程内存，或提醒 ID 包含时间戳/动态文本导致无法稳定匹配。
- 解决：每条提醒使用稳定 ID（如 `docker:stopped:<name>`、`docker:unhealthy:<name>`、`wan:unavailable`）；`/api/notices/ignore` 原子写入 `ignored-notices.json`（最多 200 条，ID 限制 `[A-Za-z0-9_.:-]{1,160}`），`/api/notices/restore` 清空恢复。
- 预防：新增提醒类型时先定义稳定 ID 规则；检测失败类提醒也要有固定 ID，避免每次文案变化生成新条目。挂载读取失败使用 `storage:unavailable:<key>`，不要与容量阈值 `storage:high:<key>` 混用。

### 问题：Docker 容器太多/太吵，需要隐藏与排序；硬盘信息该显示什么

**TL;DR**：容器隐藏是提醒偏好：持久化到 `DATA_DIR/hidden-containers.json`，隐藏后不再触发状态高亮与提醒，但 `docker.total/running/stopped` 等原始计数仍按全部容器统计；排序是纯前端偏好存 `localStorage`；外挂硬盘只展示宿主机 `/mnt/usb*` 挂载点是否加载成功与容量，不伪造 SMART，也不展示容器 `/app/tools`、`/app/data` 目录。

- 问题：全部 Docker 容器常驻时列表过长，重要容器被淹没；容器隐藏若影响健康统计会让总览数字失真；容器内无法读取物理硬盘 SMART，用户只需要知道硬盘挂载有没有正确加载。
- 根因：界面展示偏好与监控口径没有分层；Docker 只读代理可拿到容器状态但拿不到宿主机物理盘设备；`fs.statfsSync` 只能证明挂载点可读及容量。
- 解决：Docker 列表提供「异常优先 / CPU 占用 / 内存占用 / 名称」排序；每行提供 44px 眼睛按钮隐藏容器，`POST /api/docker/hide|unhide` 原子写入 `hidden-containers.json`（名称校验 `[A-Za-z0-9][A-Za-z0-9_.-]{0,127}`，最多 200 个），「已隐藏 N」展开可恢复单个或 `all:true` 全部；隐藏仅过滤列表并让隐藏容器退出状态胶囊高亮与提醒，`docker.total/running/stopped` 原始计数保留。外挂硬盘卡依据 `storage[].ok` 显示「健康/部分异常/加载失败」，失败时生成 `storage:unavailable:<key>`；SMART 保持「需宿主权限」说明。
- 预防：隐藏列表同时承担「不再黄色高亮 + 跳过提醒」的界面静音语义，但不要据此改动 `docker.total/running/stopped` 原始统计；新增 Docker 提醒时必须在 `buildNotices` 统一过滤隐藏容器；新增写接口必须限制 body 校验、原子写与数量上限；不要用 `statfs.ok` 推断物理盘健康。

### 问题：手机首屏顶部空间浪费大；外挂硬盘卡被温度卡隔开

**TL;DR**：移动端把「值得注意」整行卡片收进 44px 顶部栏图标按钮、导航栏压到 44px；外挂硬盘卡纳入 `.status-grid`，移动端顺序改为网络 → 外挂硬盘 → 温度，桌面保持网络与温度并排、硬盘整行在下（该布局已在 v1.5.0 重构为三列单格）。

- 问题：手机上顶部导航栏 + 全宽「值得注意」卡片占据约 123px，首屏内容被推低；外挂硬盘卡位于网络与温度同一行之后，在移动端被温度卡隔开，不满足「网络速度下面就是硬盘健康」。
- 根因：桌面端整行提醒按钮与响应式布局直接沿用到窄屏；网络与温度被包在独立 `.status-grid`，硬盘卡无法插入二者之间。
- 解决：新增移动端专用 `#noticeBtnMobile`（顶部栏铃铛 + 数量徽标，共用 `openNoticeSheet` / `renderNotices`），≤720px 隐藏 `.notice-launcher`、导航栏 44px + 8px 下边距；硬盘卡移入 `.status-grid` 并用 `grid-template-areas` 在桌面排 `"net temp" / "disk disk"`、≤900px 排 `"net" "disk" "temp"`；≤340px 隐藏品牌文字容纳三个图标按钮。
- 预防：新增顶部操作必须同时校验 320/360/390 宽度不溢出与三枚 44pt 按钮；移动端顺序变化要用 Playwright 断言元素 bounding box 顺序，不只看 DOM。

### 问题：隐藏了未运行容器，Docker 健康仍黄色提示「N 未运行」

**TL;DR**：隐藏应同时停止高亮与提醒，但保留非高亮统计口径：前端状态胶囊只按未隐藏容器判定，服务端提醒跳过隐藏容器，运行数/总数与副文案「N 未运行」仍按全部容器统计。

- 问题：用户隐藏了两个已停止容器后，Docker 健康胶囊仍黄色显示「2 未运行」，「值得注意」仍会生成这两条停止提醒；同时用户希望保留卡片下方不凸显的「2 未运行」计数。
- 根因：隐藏列表此前只在渲染列表时过滤，状态胶囊直接使用服务端全量 `docker.unhealthy/pending/stopped`，`buildNotices()` 也直接遍历全部容器。
- 解决：`renderDocker()` 先过滤 `hiddenSet` 得到 `visibleItems`，仅用未隐藏容器计算胶囊异常/检测中/未运行；副文案继续使用服务端原始 `rawStopped/rawPending`。`getMetrics()` 把 `hiddenContainers` 传入 `buildNotices()`，遍历容器时跳过隐藏项；`docker.total/running/stopped` 原始字段保持不变。
- 预防：区分「原始统计口径」与「提醒/高亮口径」；新增 Docker 提醒时必须在 `buildNotices()` 统一过滤隐藏容器；不要把隐藏逻辑散落在各渲染分支。

### 问题：隐藏按钮一直显示太吵；硬盘卡看不到每个挂载点占用了多少；硬盘容量不需要实时刷新

**TL;DR**：Docker 行尾隐藏按钮默认收起（触屏长按容器行 460ms / 桌面悬停 / 键盘聚焦展开）；硬盘卡按挂载点分别展示健康状态与 `已用 / 共` 容量；容量只在页面打开时调用一次 `GET /api/storage`，不进 2 秒轮询。

- 问题：每行常驻眼睛按钮让列表显得杂乱；硬盘卡只显示挂载点总量，看不出各自身份与占用；`statfs` 容量变化很慢，随 2 秒轮询刷新没有意义。
- 根因：界面把低频变化的容量信息与高频实时指标混在同一个 `/api/metrics` 轮询链路里；行内按钮缺少渐进披露。
- 解决：新增 `GET /api/storage`（`storage[].label` 为纯名称，`path` 单独返回），前端 `loadStorage()` 只在初始化调用一次；硬盘卡按挂载点渲染状态点、名称、路径、使用率、`已用 / 共` 与独立容量条，全部正常显示「健康」，失败挂载点标红「未加载」。隐藏按钮默认 `width:0; opacity:0; pointer-events:none`，`initDockerLongPress()` 长按展开并抑制抬手 `click`，重绘按 `state.revealedDocker` 保持展开、恢复按钮焦点。
- 预防：慢变化数据走一次性接口而不是轮询接口；渐进披露控件要处理滚动取消、长按误触点击与 2 秒重绘丢状态；不要用 `title`/悬停作为触屏唯一入口（长按 + 桌面悬停 + 键盘聚焦三路都要可用）。

### 问题：硬盘卡显示成容器目录且容量不对，应展示 16T / 4T 外挂硬盘

**TL;DR**：容器只能看到 `/app/tools` 与 `/app/data`（同一块内部 NVMe 卷的两个挂载点），看不到宿主机外挂盘；改为 host sidecar 只读挂载 `/mnt:/host/mnt:ro`，从挂载表识别 `/mnt/usb*` 外挂盘并按容量生成标签，主容器只消费 socket 结果。

- 问题：NAS 实际外挂硬盘为 `/mnt/usb2`（16T）与 `/mnt/usb1`（4T），但硬盘卡显示「工具目录 `/app/tools`」「数据目录 `/app/data`」且两者容量都是 466 GB 内部 NVMe，不是用户关心的外挂盘。
- 根因：`server.mjs` 直接对容器内目录 `fs.statfsSync()`；容器挂载命名空间看不到宿主机 `/mnt/usb1`、`/mnt/usb2`，且两个目录同属 `/mnt/locadocker` 内部盘。
- 解决：`net-exporter.mjs` 新增 `GET /disks`：读取 `/proc/self/mounts` 中 `/host/mnt` 下匹配 `HOST_DISK_NAME_RE`（默认 `^usb`）的挂载点并 `statfs`，自动忽略 `/mnt/locadocker`；未挂载同名目录返回 `ok:false / 未挂载`。`server.mjs` 的 `readStorage()` 改为异步请求 sidecar，按容量生成 `16T 外挂硬盘` / `4T 外挂硬盘` 标签；采集器不可用返回 `key:"host"` 失败项，不回退容器目录。`nas-net-collector` 需在 compose 增加 `- /mnt:/host/mnt:ro`。
- 预防：容器内目录容量不能代表宿主机物理盘；任何需要宿主机挂载信息的指标都走 sidecar 只读接口；使用 `/proc/self/mounts` 验证真实挂载而不是仅凭目录存在判断；磁盘过滤默认只识别外挂 `usb*`，避免把 `/mnt/locadocker` 内部盘混入。

### 问题：卡片跨两列、主页面被趋势图与 Docker 长列表撑长

**TL;DR**：所有卡片统一单格（状态区桌面三列、更多指标两列），趋势图与 Docker 容器列表从常驻面板改为点击磁贴打开的弹层；趋势弹层点击任意位置关闭，Docker 弹层仅遮罩/关闭按钮/Esc 关闭。

- 问题：桌面端外挂硬盘卡与「更多指标」两个子卡跨两列、占满整行；主页面常驻趋势图与 14 个 Docker 容器列表，页面过长且移动端首屏看不到重点。
- 根因：`.status-grid` 使用 `grid-template-areas` 让硬盘卡 `disk disk` 跨两列，`.more-grid` 给 `.env-card, .tools-card` 设置 `grid-column: 1 / -1`；趋势图与 Docker 列表作为主布局 `.main-grid` 常驻 DOM。
- 解决：`.status-grid` 改为 `repeat(3, minmax(0,1fr))`（≤900px 单列，顺序网络 → 硬盘 → 温度）；`.more-grid` 保持两列但删除 `grid-column: 1 / -1`，移动端单列。移除主页面 `.main-grid`，CPU/内存与 Docker 磁贴改为 `<button>` 打开 `#trendSheet` / `#dockerSheet`；趋势弹层用单指标 Canvas 绘制当前/平均/最高/最低与 60 点曲线，点击 `#trendSheet` 任意位置触发 `closeTrendSheet()`；Docker 弹层保留原列表、排序、已隐藏恢复与长按隐藏，仅遮罩/关闭按钮/Esc 关闭；两者共用 `sheetFocusables` / `trapSheetTab` / `syncSheetBodyLock`。
- 预防：新增卡片必须落在单格网格内，不要用 `grid-column: 1 / -1` 或跨列 `grid-area`；新增详情面板优先按弹层渐进披露，避免主页面常驻长列表；弹层需分别处理「点击内容是否关闭」并回归 `sheet-open`、焦点回退与 2 秒轮询重绘。

### 问题：弹窗从底部升起，更多信息折叠条占满整行

**TL;DR**：所有弹窗统一为居中 dialog（移动端不再贴底）；全宽「更多指标」`<details>` 改为小方形「更多信息」卡片，点击打开居中弹窗展示运行环境与 Tools Center 工具。

- 问题：移动端通知、趋势、Docker 弹层从屏幕底部弹出，视觉不统一；「更多指标」摘要条横跨整行，与单格卡片布局不协调且占纵向空间。
- 根因：移动端媒体查询把 `.sheet-backdrop` 设为 `align-items:flex-end; padding:0` 并给 `.sheet` 顶部圆角贴底；更多指标仍使用 `<details>` 全宽折叠条。
- 解决：删除移动端底部 sheet 覆盖，改为 `.sheet-backdrop { align-items:center; padding:16px }`，`.sheet` / `.docker-sheet` / `.more-sheet` 最大高度 82dvh、统一 22px 圆角，动画改为缩放淡入 `sheet-pop`。主页面用 `.more-row > #moreTile`（`button.tile.tile-action`，`aspect-ratio:1`）替代 `<details id="morePanel">`，保留 `#moreSummary` 两行摘要（`硬盘 N 块健康` / `工具 x/y`）；点击打开 `#moreSheet`，内容沿用 `.more-grid` 两个子卡（桌面两列、≤720px 单列），`.more-sheet-body` 独立滚动；`openMoreSheet()` / `closeMoreSheet()` 管理焦点与 `aria-expanded`，并加入 `syncSheetBodyLock()` 开放弹层列表。
- 预防：新增弹层沿用同一居中 dialog 结构与 `sheetFocusables` / `trapSheetTab` / `syncSheetBodyLock`，不要为移动端单独写贴底 sheet；方形卡片宽度需用 `.more-row .more-tile` 提升优先级覆盖 `button.tile { width:100% }`，并在 320/360/390/1440 回归宽高相等与无溢出。

### 问题：温度卡在移动端仍占整行两个位置

**TL;DR**：移动端 `.status-grid` 改为两列，网络/外挂硬盘占整行，温度卡与「更多信息」方形卡片并排各占一格；温度卡隐藏传感器胶囊，保持与更多信息卡等高的紧凑单格。

- 问题：v1.6.0 后温度面板在手机端仍是整行宽卡（358px），视觉上相当于占了两个磁贴位置，而温度信息本身很少。
- 根因：`≤900px` 时 `.status-grid` 设为单列，温度 `article.panel` 随网格占满整行；更多信息方形卡片在网格外单独一行。
- 解决：把 `.more-row` 移入 `.status-grid`；`≤900px` 时 `.status-grid` 改 `repeat(2, minmax(0,1fr))`，`.net-panel` / `.disk-panel` 设 `grid-column: 1 / -1`，温度与更多信息自动落在第三行两列；`≤720px` 隐藏 `.temp-panel .sensor-list`、温度值 40px、副文案「最高 · N 个传感器」，卡高随行高与更多信息方形卡片对齐；桌面端仍三列状态卡 + 下一行左侧更多信息卡。
- 预防：状态区新增卡片必须检查 320/360/390 是否按设计落在半格，不再用整行面板承载少量信息；移动端隐藏传感器胶囊时保留 `title` 与桌面展示，避免信息完全丢失。

### 问题：状态区卡片大小不一致，两块外挂硬盘挤在一张卡里

**TL;DR**：一块硬盘拆成一张独立卡片；桌面状态区改四列等宽（网络 / 16T / 4T / 温度），移动端硬盘两两并排；温度、硬盘、更多信息统一用 `--status-card-h` 等高。

- 问题：v1.6.1 状态区三列时外挂硬盘卡内叠放两块盘，桌面「更多信息」仍是 168px 小方形，卡片尺寸不一致；移动端外挂硬盘整行而温度/更多信息半格，视觉层级不统一。
- 根因：硬盘卡渲染为单个 `section.disk-panel` 内部 `disk-mounts` 列表，网格只有 3 列；更多信息按钮样式写死 `aspect-ratio:1` 与固定宽高。
- 解决：不在网格中套中间容器（避免 `display: contents` 的无障碍树问题），`renderStorage()` 先移除旧 `.disk-panel` 再在 `#tempPanel` 前插入每块盘独立的 `article.card.panel.disk-panel`（标题 + 状态胶囊 + 大号使用率 + 已用/共 + 容量条）；`.shell`/顶部栏最大宽 1200px，桌面 `.status-grid` 四列等宽，≤900px 两列且只有 `.net-panel` 整行；`#moreTile` 直接作为网格项并与状态卡片同尺寸；统一 `--status-card-h`（158/132/124px）并设 `.status-grid { grid-auto-rows: 1fr }` 让所有行等高，移动端硬盘卡隐藏路径与「剩余」副行。
- 预防：状态区新增/拆分卡片时按卡片数量调整列数，不把多块盘塞进一张卡；所有状态区卡片共用 `--status-card-h`，改布局需回归 320/360/390/768/1024/1440 的同宽同高与无溢出。


### 问题：每 2 秒轮询全量重建 DOM、静态资源每次全量重下、重复读盘与采集

**TL;DR**：按 Pragmatic Programmer 的「消除重复 / 短生命周期边界 / 正交」做第二轮优化：静态资源 ETag 协商缓存 + 进程内缓存；外挂硬盘 `/disks` 短 TTL 单飞；`/api/metrics` 缓存代际令牌与系统快照；前端可中止请求、签名守卫与 Docker 行最小 patch。

- 问题：页面每 2 秒重绘 Docker/工具/温度内部 HTML 会丢失长按/焦点状态；静态文件每次同步读盘且 `no-store` 每次重下；并发 `/api/storage` 与 `/api/metrics` 各触发一次 `/disks`；暂停后返回的在途响应仍会覆盖界面；未知异常可能泄露内部信息或超大请求体直接断连。
- 根因：缺少 HTTP 缓存协商、缺少采集单飞/短 TTL、DOM 更新粒度过粗、请求无取消信号；`readJsonBody` 与错误处理边界不统一。
- 解决：`src/http/static.mjs` 内存缓存（mtime + size 失效）+ SHA-256 强 ETag + `no-cache`/304/HEAD；`http-utils` 分块读体、字节上限 400、超限排空请求流；`handler` 统一 `AppError` 分派与通用 500、跨站写入 403；`metrics-service` 缓存 generation 与单次 `os.cpus()`/`os.loadavg()` 快照；`host-sidecar.readStorage()` 单飞 + 5 秒 TTL（采集器整体故障不缓存）；前端 `AbortController`、签名守卫、Docker 行结构不变时仅替换指标 HTML，并抽离纯函数 `views/docker-view.js`。**结论校准**：Node 单线程下原缓存失效后的同步区段不会插入新 POST，旧 promise 读到旧偏好并非已复现竞态，generation 令牌属于防御性加固。
- 预防：新增慢变化采集必须评估能否单飞/短 TTL；新增轮询渲染按稳定签名或节点 patch，避免整块 innerHTML 重建；新增写接口统一走 `readJsonBody` 与 `AppError`；静态资源保持白名单与防目录穿越；回归 `npm test` 的 HTTP/缓存/视图单测与动态 Playwright 校验。

### 问题：窄桌面四列与 320/768 细节布局瑕疵

**TL;DR**：全面 Playwright 审核后修正 1024 四列过窄、768 Docker 标签截断、更多信息卡摘要留白、320 硬盘副文案截断、390 核心磁贴行高不齐与全屏按钮隐藏样式。

- 问题：1024 四列时「WAN 下行」折行、硬盘路径 `/mnt/...` 与温度第 4 个传感器芯片被裁剪；768 Docker 标签显示为「Docker ...」；更多信息卡摘要被 `margin-top:auto` 推到底部形成大空白；320 硬盘副文案溢出；390 两行核心磁贴高度相差 1.3px；`icon-btn[hidden]` 被作者样式覆盖。
- 根因：四列断点覆盖 1024 窄卡片但没有中间宽度收紧策略；`.tile-label-extra` 只在 ≤720px 隐藏；更多信息卡沿用通用底部对齐；硬盘副文案没有紧凑版本；`.vitals-grid` 未设置等行高；`display:grid` 覆盖原生 `hidden`。
- 解决：新增 961–1120px 媒体查询收紧网络卡内边距与字号、`.net-label{white-space:nowrap}`、隐藏 `.disk-path`、温度只显示前 2 个传感器；状态区两列断点上调至 ≤960px 并在该断点隐藏 `.tile-label-extra`；更多信息摘要 `margin-top:4px`、提示 `margin-top:auto`；硬盘卡输出完整/紧凑两套副文案并在 ≤380px 切换；`.vitals-grid` 设 `grid-auto-rows:1fr` 且 `.vitals-grid .tile{height:100%}`；新增 `.icon-btn[hidden]{display:none}`；同步清理未使用样式 `.thin`/`.tiny-row`/`.tools-count`。
- 预防：新增响应式规则必须在 320/360/390/768/1024/1440 全部复跑溢出/裁剪/行高/触控目标审核；不要只在最大与最小宽度抽检；纯展示文案变更同时检查窄卡片溢出。

### 问题：部署到 Tools Center 后本地工具入口无法点击跳转

**TL;DR**：工具链接必须使用站点根路径 `/tool/<id>/`，不能用相对当前工具路径的 `../<id>` 或写死域名/端口。

- 问题：接入 Tools Center 后，工具列表某些行点击无响应或跳到错误路径。
- 根因：页面部署在 `/tool/nas-performance/` 子路径下，相对链接会解析为 `/tool/nas-performance/xxx`；写死 `127.0.0.1:2626` 在手机/其他主机上不可达。
- 解决：所有工具入口统一生成为 `/tool/${id}/`，由 Tools Center 反代到目标工具；静态资源与 API 使用相对当前工具基路径的地址。
- 预防：验收时逐个点击工具行并确认 4 项均返回 HTTP 200；不要写死平台主机名、端口或末尾缺少斜杠。

### 问题：底部「更多信息」弹窗重复展示硬盘与主机运行环境

**TL;DR**：「更多信息」卡片改名为「已部署工具」并只展示 Tools Center 工具：卡片摘要只保留 `工具 x/y`，弹窗移除运行环境子卡与硬盘摘要，保留单列全宽工具列表。

- 问题：主页面已分别展示外挂硬盘卡、CPU/内存/运行时/负载等指标，但底部「更多信息」卡片仍显示「硬盘 N 块健康」摘要，弹窗内还有「运行环境」子卡（处理器、核心/负载、运行时、内存视图、硬盘 SMART），信息重复且弹窗显得冗杂。
- 根因：`updateMoreSummary()` 同时拼接 `state.storageSummary` 与 `state.toolSummary`；`index.html` 的 `#moreSheet` 固定包含 `.env-card` 与 `.tools-card` 两栏，`render.js` 每轮调用 `renderMoreInfo()` 填充重复指标。
- 解决：卡片与弹窗标题改为「已部署工具」，卡片摘要只显示 `工具 x/y`（工具数据不可用时显示「工具列表不可用」）；`#moreSheet` 删除 `.env-card` 及 `/api/metrics` 重复字段渲染，只保留单张全宽 `.tools-card`，`.more-sheet` 最大宽收紧到 560px；删除 `renderMoreInfo()`、`views/disks.js` 对 `state.storageSummary` / `updateMoreSummary()` 的耦合，以及 `.more-grid` / `.kv` 等未使用样式。
- 预防：同一指标只在主页面出现一次；弹窗只承载该入口独有的信息。新增底部弹窗内容前先确认主页面是否已有同源展示，避免重复拼接摘要与渲染重复字段。


### 问题：已部署工具卡片需要区分静态工具与带服务工具

**TL;DR**：把「已部署工具」单格卡片的摘要改为同一方块内「静态 / 服务」两列大号数字，分别统计 Tools Center `type:static` 与 `type:app` 工具数量；`link` 外部链接不计入，工具列表不可用时显示 `--`。

- 问题：卡片原来只显示 `工具 x/y`（在线/总数），无法一眼看出已部署工具里有多少是静态页面、多少是带服务进程的工具，两类工具混合计数不够直观。
- 根因：`renderToolsCard()` 只取 `tools.total/online`，没有消费 `tools.items[].type`；摘要区域是单行文本容器，无法承载两列指标。
- 解决：新增纯函数模块 `views/more-view.js`：`classifyTools()` 将 `type === "static"`（或 `status === "static"`）计为静态、`type === "app"` 计为服务、`link` 不计入；`toolsCountLabel()` 生成 `静态 N · 服务 M` 无障碍文案。`#moreSummary` 改为两列 `.more-count`（标签 11–11.5px，数字桌面 34px / ≤720px 32px / ≤380px 30px），`renderToolsCard()` 只更新 `#moreStaticCount` / `#moreServiceCount` 与 `aria-label`，保留单格卡片尺寸与状态区等高。
- 预防：卡片摘要中新增分类统计必须与 Tools Center 原始 `type` 口径一致并补纯函数单测（`test/more-view.test.mjs`）；布局修改需回归 320/360/390/768/1024/1440 无溢出、数字不截断、卡片与温度卡等高。

### 问题：手机端导航栏与首排卡片之间多出一层空带

**TL;DR**：移动端导航栏下边距改为 0、首排卡片紧接导航栏；安全区 `env(safe-area-inset-*)` 只在主屏幕 standalone 模式生效。

- 问题：手机端 44px 导航栏下方仍有 8px 空带，加上部分浏览器/应用内 WebView 已避开系统栏却仍返回 `safe-area-inset-top`，顶部看起来叠了两层高度。
- 根因：≤720px 的 `.topbar` 保留了 `margin: 0 0 8px` 与 `padding-top: env(safe-area-inset-top)`，且未区分 standalone 与普通浏览器/应用内 WebView。
- 解决：≤720px `.topbar` 改为 `height:44px; margin:0; padding-top:0`，`.shell` 默认底部 24px；新增 `@media (max-width:720px) and (display-mode: standalone)` 才叠加顶部/底部安全区。导航栏仍保持 44px 与 ≥44×44px 触控目标，390px 下首排磁贴 y 从 52 变为 44。
- 预防：安全区只用于页面真正铺满屏幕的 standalone 场景；改移动端顶部布局需回归 320/360/390 的导航栏高度、首排磁贴位置与卡片等高关系（Playwright 断言 `cpu.y === topbar.h`）。

### 问题：Docker 弹层底部灰色说明多余、原生 select 排序不贴合 Apple HIG 暗色页面

**TL;DR**：删掉 `#dockerNote` / `.panel-note` 与 `docker-view.js` 的 `noteText` / `hiddenSuffix` / `missingStats`，排序由 `<select>` 改为 `.sort-seg` 分段控件（4 个隐藏 radio + 可见 span，异常优先 / CPU / 内存 / 名称），口径说明只在展开「已隐藏 N」时出现。

- 问题：Docker 弹窗最下方总挂着一行灰字（经只读代理读取全部容器…已隐藏 N 个），在列表短时占用弹窗高度且与页面风格割裂；原生 `<select>` 排序控件在暗色圆角弹层里是系统样式，移动端触控尺寸与视觉都不统一。
- 解决：`public/index.html` 删除 `#dockerNote`，`.sort-field` 整块替换为 `<div class="sort-seg" id="dockerSort" role="radiogroup" aria-label="Docker 容器排序">` + 4 个 `<label class="sort-seg-item"><input type="radio" name="dockerSort" …><span>…</span></label>`；`public/js/views/docker.js` 新增导出 `syncDockerSort(available)`（同步 checked/disabled），`docker-actions.js` 监听 `change` 读 `ev.target.name === "dockerSort"`；`public/style.css` 新增 `.sort-seg*`（44px 高、选中段 `rgba(118,118,128,.36)` 高亮、禁用 0.45 透明度、`:focus-visible` 沿用到 radio），`≤380px` 时 `.sort-seg{flex:1 1 100%}` + `.sort-seg-item{flex:1 1 0}` 让四段等宽占满一行、`#hiddenToggle` 换行右对齐，保证任何宽度每段都 ≥44px。
- 踩坑：分段控件按内容宽自适应时，320–360px 下「内存」「名称」只有 38–41px 宽、且 `padding:0 8px` 会让触控宽度跌破 44px；必须让段在窄屏用 `flex:1 1 0` 等分整行，而不是继续缩 padding/字号。
