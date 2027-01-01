# nas-performance

## 平台内使用说明（先看这里）

| 项 | 值 |
|---|---|
| 工具 id | `nas-performance` |
| 访问地址 | `http://192.168.2.1:2626/tool/nas-performance/` |
| 健康检查 | `/health` |
| 平台端口 | **8100**（由 tools-center 统一分配，改端口前查 `tools-center/docs/ports.md`） |

### 页面怎么用

- 打开页面看四个核心磁贴：运行时间、CPU 使用率、内存使用率、Docker 健康度；点击 CPU/内存磁贴看最近趋势，点击 Docker 磁贴看容器列表。
- Docker 弹窗支持按「异常优先 / CPU / 内存 / 名称」排序；长按容器行（桌面端悬停/键盘聚焦）显示隐藏按钮，隐藏后不参与异常高亮与提醒，可随时恢复。
- 顶部「值得注意」按钮/铃铛显示提醒数量，点开可单条忽略或一键恢复；状态区展示 WAN 网络使用、外挂硬盘逐盘容量、温度与「已部署工具」入口。
- 页面未打开、已关闭或后台时不请求指标；打开后约每 2 秒轮询；容量只在打开页面时读取一次。

### 给 AI / 外部接入的只读数据源

`manifest.json` 已声明两个 `ai.read` 只读数据源（Tools Center `list_tools` 会返回 `dataSources`）：

| dataSource id | 路径 | 格式 | 内容 |
|---|---|---|---|
| `metrics` | `/api/metrics` | json | 系统实时指标 |
| `storage` | `/api/storage` | json | 外挂硬盘容量与挂载健康 |

读取方式：

- MCP / REST 工具：`read_tool_data { tool: "nas-performance", source: "metrics" }` 或 `source: "storage"`。
- MCP 资源：`tc://tools/nas-performance/data/metrics`、`tc://tools/nas-performance/data/storage`。
- 直接 GET（内网）：`http://192.168.2.1:2626/tool/nas-performance/api/metrics`、`.../api/storage`。

字段速查：

- `metrics` 顶层：`ok/ts/generatedAt/system/cpu/memory/storage/network/thermal/smart/tools/docker/notices/ignoredNoticeCount/hiddenContainers/notes`。常用：`cpu.usagePct/perCorePct/load1/load5/load15/cores`；`memory.totalBytes/usedBytes/availableBytes/usagePct/swap*/cgroup`；`system.runtime/platform/arch/node/cpuModel/cores/uptimeSec/tcVersion`（`node` 字段为兼容保留，Rust 版固定为 `null`）；`network.scope/available/interface/rxBytesPerSec/txBytesPerSec/rxTotalBytes/txTotalBytes/note`；`docker.available/total/running/healthy/unhealthy/pending/stopped/items`；`tools.available/total/running/online/healthy/items`；`thermal.available/sensors/maxCelsius`；`smart.available/reason/disks`。
- `storage` 顶层：`ok/ts/storage[]`，每项：`key/label/path/ok/totalBytes/usedBytes/freeBytes/usagePct`。

数据边界：CPU/内存是容器可见的整机 `/proc` 口径（不是单工具限额）；外挂盘只展示宿主机 `/mnt/usb*` 挂载与容量，SMART 物理健康需宿主权限；Docker 计数按全部容器统计，隐藏只影响页面展示与提醒；所有接口只读（页面忽略/隐藏偏好除外），不暴露命令执行、管理密码、Docker socket 或 AI 令牌。平台 `read_tool_file` 可直接读取本文档：`id: "nas-performance", path: "README.md"`。

---

Tools Center 托管的 NAS 性能监控仪表盘：按 Apple HIG 暗色 Graphite 风格设计、手机优先、Rust 原生零 Node 运行时依赖（仅 `serde_json` + `libc`，静态 musl 二进制）。核心信息优先呈现 **运行时间、CPU、内存、Docker 健康度**，并常驻 **WAN 网络使用、温度、宿主机外挂硬盘占用**；**CPU/内存趋势与可排序/隐藏的 Docker 容器列表收进点击磁贴打开的弹层**；**「值得注意」以页面顶部按钮 + 数量徽标呈现，点击弹层查看详情**；**「已部署工具」在桌面端以整行一张卡片展开全部 Tools Center 工具入口，服务在前、静态在后（其余类型最后）；≤960px 以与状态卡同尺寸的单格卡片呈现，点击打开弹窗查看**。

## 平台版（tools-center）

| 项 | 值 |
|---|---|
| 工具 id | `nas-performance` |
| 平台端口 | **8100** |
| 健康检查 | `/health` |
| 访问地址 | `http://192.168.2.1:2626/tool/nas-performance/` |
| 声明文件 | `manifest.json`（V2，`runtime: rust` + `entry: bin/nas-performance`；`ai.read` 声明 `metrics` / `storage` 只读数据源） |

> ⚠️ **端口由 [tools-center](https://github.com/Simiely/tools-center) 统一分配**，
> 登记表见 [`docs/ports.md`](https://github.com/Simiely/tools-center/blob/main/docs/ports.md)。
> **改端口前必须先查登记表**，改完同步更新登记表、`manifest.json` 与 README/AGENTS.md。

## 功能特性

- **四个核心磁贴**：运行时间（显示天 + 小时 + 分钟，天与小时的数字统一大号呈现、分钟为小号辅助；3 位天数与 4 位及以上天数自动收紧字号，不改变卡片尺寸）、CPU 使用率、内存使用率、Docker 健康度（全部 Docker 容器运行中/总数；状态胶囊按未隐藏容器判定异常，隐藏容器不再黄色高亮或提醒），大号等宽数字置顶。CPU、内存、Docker 磁贴为可点击按钮，分别打开趋势弹层与 Docker 容器弹层。
- **「值得注意」顶部按钮 + 弹层**：桌面端顶部显示全宽提醒按钮，移动端收进顶部栏铃铛图标按钮（均带数量徽标），点击打开居中详情弹窗（移动端与桌面统一居中 dialog，支持 Esc / 遮罩关闭与焦点回退）；聚合 Docker 不可用、容器异常/重启/暂停/已停止/统计失败、Tools Center 不可用、WAN 不可用、存储挂载异常、温度/CPU/内存/存储阈值等（被隐藏容器的 Docker 提醒自动跳过）；单条可忽略并持久化到 `/app/data/ignored-notices.json`，忽略后按钮与弹层数字立即减少，支持一键恢复已忽略。原页面底部常驻「注意事项」已移除。
- **网络使用（WAN）**：展示 NAS 宿主路由器默认路由接口（如 `eth0`）的下行/上行实时速率与累计字节；不把容器网卡流量误当整机 WAN。
- **外挂硬盘（每块盘一张卡片）**：每块宿主机外挂盘单独一张卡片（如 `16T 外挂硬盘`、`4T 外挂硬盘`），显示状态胶囊、大号使用率、`已用 x / 共 y` 与容量条；异常盘单独标红。
- **状态区卡片统一**：桌面端（>960px）网络使用 / 16T 硬盘 / 4T 硬盘 / 温度四张卡同行等宽等高，下方另起整行一张「已部署工具」展开卡片；≤960px 两列，网络使用整行，两块硬盘并排各占一格，温度与单格「已部署工具」卡片并排各占一格（≤720px 温度卡隐藏传感器胶囊，保留大号温度与副文案）；961–1120px 桌面四列时收窄网络卡内边距、隐藏硬盘路径、温度仅展示前 2 个传感器胶囊，避免窄列换行与裁剪。
- **轮询与资源优化**：静态资源带强 ETag / Last-Modified 协商缓存（`Cache-Control: no-cache`，命中 `If-None-Match` 返回 304，进程内按 mtime + size 缓存文件内容）；`/api/metrics` 500ms 缓存带代际令牌与 `/proc/stat`、`/proc/loadavg` 单次快照；外挂硬盘 `/disks` 采集 5 秒短 TTL 单飞（整体采集器不可用时不缓存以便立即恢复）；前端轮询使用 `AbortController`（暂停/进入后台立即中止在途请求并丢弃过期响应），只对有变化的结构/签名重建 DOM（Docker 行结构不变时仅替换指标 HTML，温度、工具列表按签名守卫），弹层打开时背景设置 `inert` + `aria-hidden`。
- **温度**：读取容器可见的 thermal/hwmon 最高温度与传感器分组；不可用时明确显示「不可用/需宿主权限」，不伪造数据。
- **外挂硬盘健康与占用**：「外挂硬盘」卡（单格卡片，移动端位于网络使用卡下方）只展示宿主机外挂盘（如 `16T 外挂硬盘 /mnt/usb2`、`4T 外挂硬盘 /mnt/usb1`，对应 `HOST_DISK_NAME_RE` 识别的 `/mnt/usb*` 挂载点），不再展示容器 `/app/tools`、`/app/data` 目录；每块盘显示健康状态、使用率、`已用 x / 共 y` 与独立容量条；正常时标题胶囊显示「健康」，任一外挂盘未挂载或采集器不可用显示「部分异常 / 加载失败」、该行标红并生成 `storage:unavailable:<key>` 提醒。容量只在每次打开页面时通过 `GET /api/storage` 读取一次，不随 2 秒轮询刷新。SMART/物理硬盘健康仍以「需宿主权限」占位，不伪造数据。
- **CPU / 内存趋势弹层**：点击 CPU 或内存磁贴打开对应指标趋势弹层（当前值、平均/最高/最低、0/50/100% 轴、最近 60 个采样点、2 秒/次、桌面悬停 tooltip）；点击弹层任意位置（图表内容或空白区域）即可关闭，支持 Esc 与焦点回退；弹层打开时随轮询实时更新。
- **Docker 全容器弹层**：点击 Docker 健康磁贴打开居中的 Docker 容器弹窗（移动端与桌面统一居中 dialog），经只读 Docker socket proxy 读取全部容器，展示状态/健康、CPU 整机占比、内存占用与上限；使用 `one-shot=1` + 并发 + 快照差值避免默认 stats 双采样超时。工具栏用分段控件按**异常优先 / CPU / 内存 / 名称**排序（`localStorage` 记忆；窄屏 ≤380px 四段等宽占满一行，「已隐藏 N」换到下一行右侧），并支持隐藏单个容器（持久化到 `/app/data/hidden-containers.json`）；行尾眼睛按钮平时隐藏，**触屏长按容器行约 0.46 秒**（桌面悬停/键盘聚焦）才展开，点击外部收起；「已隐藏 N」可展开恢复单个或全部，隐藏仅过滤列表展示，并让被隐藏容器不再触发黄色状态胶囊与「值得注意」提醒；运行数/总数与磁贴副文案「N 未运行」仍按全部容器统计。点击遮罩、关闭按钮或 Esc 关闭弹层，弹层内排序/隐藏/恢复不触发关闭，容器多时列表区域独立滚动；弹窗底部不再有灰色「UI 补充信息」口径说明（口径只在展开隐藏列表时以提示文案出现）。
- **按需采样**：页面未打开、已关闭或处于后台时前端不请求 `/api/metrics`；后端无后台定时采样，只有收到 `/api/metrics` 请求时才采集。
- **已部署工具卡片（桌面展开 / 移动弹窗）**：>960px 在状态区下方以一张整行 `#toolsExpanded` 卡片展开全部 Tools Center 工具入口，按「服务（app）→ 静态（static）→ 其他（link/未知）」分组展示，组内工具行可点击直达并显示名称、ID/端口、状态胶囊与 chevron（桌面分组网格 `minmax(240px, 1fr)`）；≤960px 保留单格 `#moreTile`（≤720px 与温度卡并排同尺寸），以「服务 / 静态」两列大号数字按服务在前、静态在后显示数量（`link` 不计入；不可用时两列 `--`），点击打开居中 `#moreSheet` 弹窗（最多 560px 宽，内容超出内部滚动，列表同样按服务→静态→其他排序），支持遮罩/关闭按钮/Esc 关闭与焦点回退；硬盘与主机运行环境只在各自卡片展示，不在此重复。
- **AI 只读数据源**：`manifest.json` 的 `ai.read` 声明 `metrics`（`/api/metrics`，json）与 `storage`（`/api/storage`，json）；Tools Center 通过 `list_tools.dataSources` 发现后用 `read_tool_data` 或 MCP 资源 `tc://tools/nas-performance/data/metrics` / `.../storage` 只读读取，不新增接口、不改变现有页面响应。

## 代码结构（Rust 原生单体）

```text
Cargo.toml / Cargo.lock     # Rust 包（name = nas-performance，release 静态 musl 构建）
src/main.rs                 # 入口：<port> 启动主服务；net-exporter 子命令启动 host sidecar
src/config.rs               # 环境变量与路径配置
src/server.rs               # 显式路由表、静态白名单（ETag/304/内存缓存）、请求体边界
src/http_core.rs            # HTTP/1.1 请求解析与响应输出（TcpStream / UnixStream 共用）
src/http_client.rs          # 轻量 HTTP 客户端（Tools Center / Docker 代理 / sidecar Unix socket）
src/app.rs                  # 应用编排：指标 500ms 代际缓存、存储 TTL 单飞、Docker 3s 缓存、偏好写入统一失效
src/notices.rs              # 提醒策略（阈值、严重级别排序、隐藏容器过滤）
src/preferences.rs          # 提醒忽略 / 容器隐藏校验与原子持久化
src/storage.rs              # 外挂硬盘归一化与容量标签
src/procfs.rs               # CPU / 内存 / cgroup / 运行时间 / 负载 / 型号采集
src/thermal.rs              # thermal / hwmon 温度采集
src/host_sidecar.rs         # host sidecar 客户端（/net、/disks）与错误文案映射
src/tools_center.rs         # Tools Center 工具列表 / 版本读取
src/docker.rs               # Docker 只读代理采集、并发 stats 与快照差值
src/exporter.rs             # net-exporter sidecar（Unix socket：/health、/net、/disks）
public/shared/contract.mjs  # 前端唯一真源（阈值 / 严重级别 / 校验上限；Rust 侧常量镜像）
tests/integration.rs        # 黑盒集成测试（mock sidecar / Tools Center / Docker 代理）
public/js/                  # 原生 ESM 前端：main / runtime / render / api / store / views/*
```

Rust 侧为每连接一线程的同步模型，无异步运行时、无后台定时采样；`serde_json` 与 `libc` 之外的 Rust 标准库承担全部能力。前端阈值/校验以 `public/shared/contract.mjs` 为唯一真源，Rust `src/notices.rs` / `src/preferences.rs` / `src/http_core.rs` 中的常量与校验规则逐项镜像并需同步修改。Unix socket 相关代码仅 `cfg(unix)` 编译，Windows 本地测试会跳过需 Unix socket 的用例，Linux CI 全量覆盖。

## 数据口径与边界

| 数据 | 来源 | 说明 |
|---|---|---|
| CPU / 内存 / 运行时间 | 容器内 `/proc`、cgroup | 为容器可见的整机 `/proc` 视图（容器与宿主共享内核），非单容器限额；无 cgroup 限额时按整机内存展示 |
| 外挂硬盘 | host sidecar `/disks`（读取 `/host/mnt` 外挂盘挂载点 + `statfs`） | 宿主机 `/mnt/usb*` 外挂盘是否已挂载及容量；内部盘（如 `/mnt/locadocker`）与容器目录不展示；不代表物理硬盘 SMART 健康度 |
| Docker | 只读代理 `DOCKER_PROXY_URL` | 全部宿主机容器；代理不可用时明确报错，不影响其他指标 |
| WAN 网络 | host 网络 sidecar + Unix socket | 只读 `/proc/net/dev` 与 `/proc/net/route`，仅页面请求时采样；采集器未连接时显示 WAN 不可用，不回退容器网卡 |
| 温度 | `/sys/class/thermal`、hwmon | 容器内可见传感器的最高值；无传感器时显示占位说明 |
| Tools Center 工具 | `TC_API_URL` | 工具运行状态与 `/tool/<id>/` 直达入口 |

所有接口只读（除忽略/恢复提醒与隐藏/显示容器写入数据目录中的 JSON），不暴露命令执行、文件写入、管理密码、Docker socket 或 AI 令牌。

## 快速开始

要求 Rust stable（cargo）；仅依赖 `serde_json` 与 `libc`。Node 仅用于开发期前端脚本检查与纯函数视图单测。

```bash
cargo build --release
./target/release/nas-performance 8100    # Windows 为 .\target\release\nas-performance.exe 8100
# 打开 http://127.0.0.1:8100/
```

Linux 静态二进制（Tools Center 托管交付 `bin/nas-performance`）：

```bash
rustup target add x86_64-unknown-linux-musl
cargo build --release --target x86_64-unknown-linux-musl
# 无 C 工具链（如 Windows 交叉编译）时可指向 rust-lld：
# CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER=<rust-lld 路径>
# CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_RUSTFLAGS="-C link-self-contained=yes"
```

host sidecar 由同一二进制启动：`bin/nas-performance net-exporter`（见 compose 片段与 `src/exporter.rs`）。

常用环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` / 位置参数 | `8140`（平台托管时传 `8100`） | 监听 `127.0.0.1:<port>` |
| `TC_PORT` / `TC_API_URL` / `TC_VERSION_URL` | `8080` / 自动推导 | Tools Center 状态接口 |
| `DOCKER_PROXY_URL` | `http://docker-proxy:2375` | 设为 `off` 可关闭 Docker 采集 |
| `HOST_NET_SOCKET` | `/app/data/host-net.sock` | WAN 与外挂盘采集 sidecar 的 Unix socket（`/net`、`/disks`） |
| `DATA_DIR` | `/app/data` | 数据目录（密码/日志/AI 令牌/设置） |
| `HOST_MNT_DIR` / `HOST_MNT_PREFIX` | `/host/mnt` / `/mnt` | sidecar 容器内外挂盘挂载根目录与返回给界面的宿主机路径前缀 |
| `HOST_DISK_NAME_RE` | `^usb` | sidecar 识别外挂盘挂载点目录名的正则（默认 `usb1`、`usb2`） |
| `STORAGE_CACHE_MS` | `5000` | 外挂硬盘 `/disks` 单飞结果短 TTL 缓存毫秒数；`0` 表示禁用缓存（测试用） |

## NAS 部署

部署由三部分组成：Tools Center 主容器托管 `nas-performance`、只读 Docker socket proxy、host 网络命名空间的 `nas-net-collector` sidecar（读取路由器 WAN 口与宿主机外挂盘；需只读挂载 `/mnt:/host/mnt:ro`）。完整 compose 片段、路由表与数据边界见 [`docs/architecture.md`](docs/architecture.md)。

部署后验证：

```bash
curl http://192.168.2.1:2626/tool/nas-performance/health
curl http://192.168.2.1:2626/tool/nas-performance/api/metrics
curl http://192.168.2.1:2626/tool/nas-performance/api/storage
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查 `{"ok":true,"ts":...}` |
| GET | `/api/metrics` | 指标 JSON 快照（页面每 2 秒请求，500ms 缓存合并并发；包含 `notices`、`ignoredNoticeCount`、`hiddenContainers`） |
| GET | `/api/storage` | 外挂硬盘健康与容量 `{"ok":true,"ts":...,"storage":[...]}`（页面每次打开请求一次；服务端 5 秒短 TTL 单飞，`/api/metrics` 共享同一采集结果；`label` 如 `16T 外挂硬盘`，`path` 如 `/mnt/usb2`） |
| GET/HEAD | `/`、`/index.html`、`/style.css`、`/js/*.js`、`/shared/*.mjs` | 前端静态资源（原生 ESM 模块，无构建步骤；强 ETag/Last-Modified，`If-None-Match` 命中返回 304，支持 HEAD） |
| POST | `/api/notices/ignore` | body `{"id":"..."}` 持久化忽略单条提醒 |
| POST | `/api/notices/restore` | 清空忽略列表，恢复全部提醒 |
| POST | `/api/docker/hide` | body `{"name":"<容器名>"}` 持久化隐藏容器（隐藏后不再触发状态高亮与提醒；原始计数不变） |
| POST | `/api/docker/unhide` | body `{"name":"<容器名>"}` 恢复单个，或 `{"all":true}` 恢复全部隐藏容器 |

请求边界：POST 体上限 4096 字节，超过返回 400 JSON「请求体过大」（不会直接断开连接）；需要 JSON 请求体的写接口遇到非法 JSON 返回 400「请求体不是合法 JSON」（`/api/notices/restore` 不要求请求体，忽略空体/非法体以保持兼容）；`Sec-Fetch-Site: cross-site` 的写入请求返回 403「禁止跨站写入」；未知异常统一记录服务端日志并对外返回 500「服务器内部错误」。

## 开发与验收

```bash
cargo test      # Rust 领域单测 + 黑盒集成测试（mock sidecar / Tools Center / Docker 代理；Unix socket 用例在 Linux CI 全量运行）
npm run check   # 前端静态脚本语法校验（scripts/check.mjs）
npm test        # 前端纯函数视图单测（docker-view / more-view）
```

前端验收标准：无外部 CDN、无 JS 报错；320/360/390/768/1024/1440 无横向溢出、无文本裁剪、无小于 11px 文本；CPU/内存行高一致、≤380px 硬盘副文案使用紧凑格式、≤960px 隐藏 Docker 标签额外字样、961–1120px 网络标签不换行、温度与路径不裁剪；移动端顶部导航栏 44px、与首排卡片之间无额外空带，且「值得注意」为顶部栏图标按钮（不占整行卡片）、卡片顺序为网络→（16T 硬盘与 4T 硬盘并排）→（温度与已部署工具并排）；>960px 状态区四卡同行、下方「已部署工具」整行展开卡片按服务→静态→其他分组且无溢出，≤960px 保持单格卡片与弹窗；每块硬盘独立卡片、移动状态区卡片同宽同高；所有按钮与工具行触控区 ≥44×44px；移动端卡片只占一个网格位置（无跨列）；通知、趋势、Docker、已部署工具四个弹层在移动端统一居中展示且不超出视口；CPU/内存磁贴打开趋势弹层且点击内容或空白即关闭，Docker 磁贴打开容器弹层且点击遮罩/关闭按钮/Esc 关闭，移动端已部署工具卡片以服务/静态两列大号数字展示数量且打开弹窗内部点击不关闭、遮罩/Esc 关闭，弹窗内工具排序服务在前静态在后；「值得注意」弹层支持 Esc/遮罩关闭与焦点回退，忽略后数量即时减少；外挂硬盘卡只展示宿主机外挂盘（如 `16T 外挂硬盘 /mnt/usb2`、`4T 外挂硬盘 /mnt/usb1`）、不出现 `/app/tools` `/app/data` 目录，且 `/api/storage` 每次打开只请求一次；Docker 隐藏按钮平时隐藏、长按（桌面悬停/聚焦）展开且长按不误触跳转，隐藏/恢复不改变运行数与总数，但隐藏后状态胶囊不再因这些容器黄色高亮且相关提醒消失。

仓库校验命令（repo-kit 机器层）见 [`docs/usage.md`](docs/usage.md)。

## 文档

- [`AGENTS.md`](AGENTS.md) — AI / 维护者入口：技术栈、关键坑、约定、命令
- [`DEVELOPMENT.md`](DEVELOPMENT.md) — 项目概览、架构总览与关键问题记录
- [`docs/architecture.md`](docs/architecture.md) — 架构、路由、部署 compose 与验收细则
- [`docs/usage.md`](docs/usage.md) — 文档校验命令、新页清单与报错处理
- [`docs/index.md`](docs/index.md) — 文档导航
- [`CHANGELOG.md`](CHANGELOG.md) — 版本记录

## 边界

本仓库按 knowledge-base 单项目规范 v3.0.0（repo-kit 2.10.0，`monorepo` profile）维护。机器层只保结构、链接、真源与新鲜度；语义正确性靠人审。