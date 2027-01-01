---
id: docs.architecture
title: 架构、路由与部署
summary: nas-performance 的组件边界、后端路由、compose 部署、前端结构与验收标准。
type: explanation
kind: note
status: active
owner: "@simiely"
tier: normal
topics: [development, deployment]
source_type: doc
source: src/main.rs
last_reviewed: 2027-01-01
related: []
---
# nas-performance · 架构与路由规划

## 1. 定位

部署在 Tools Center 里的 `app` 型工具，公开只读展示 NAS 与 Tools Center 的实时运行状态：

- 工具 ID：`nas-performance`
- 入口：`bin/nas-performance`（Rust 原生单体二进制；`manifest.json` 声明 `runtime: rust`、`entry: bin/nas-performance`）
- 健康检查：`/health`
- 访问地址：`http://<NAS_IP>:2626/tool/nas-performance/`
- 平台端口：`8100`（由 Tools Center 分配并登记于 `tools-center/docs/ports.md`，`manifest.json` 声明）
- 外部依赖：运行期零（仅 Rust 依赖 `serde_json` + `libc`，静态 musl 二进制；前端原生 Canvas/CSS）

## 2. 总体架构

```
浏览器 /tool/nas-performance/
        │  GET /api/metrics（每 2 秒）
        ▼
Tools Center 反向代理（剥离 /tool/nas-performance 前缀）
        ▼
nas-performance app（127.0.0.1:8100，Rust 单体二进制 bin/nas-performance）
  ├─ src/main.rs    —— 入口：<port> 启动主服务；net-exporter 子命令启动 host sidecar
  ├─ src/server.rs  —— 显式路由表 + 静态白名单（/js/*.js、/shared/*.mjs，ETag/304/内存缓存）
  ├─ src/app.rs     —— 用例编排：指标 500ms 代际缓存 / 存储 TTL 单飞 / Docker 3s 缓存 / 偏好写入统一失效
  ├─ src/notices.rs / src/preferences.rs / src/storage.rs —— 纯领域策略与校验（阈值、提醒、归一化）
  ├─ src/procfs.rs / src/thermal.rs / src/host_sidecar.rs / src/tools_center.rs / src/docker.rs —— 采集与外部 IO
  ├─ src/http_core.rs / src/http_client.rs / src/exporter.rs —— HTTP 解析/客户端与 host sidecar
  ├─ public/shared/contract.mjs —— 前端唯一真源（Rust 侧对应常量逐项镜像）
  ├─ /proc/stat             → CPU 使用率 / 每核使用率
  ├─ /proc/cpuinfo          → CPU 型号 / 核心数
  ├─ /proc/meminfo          → 内存 / Swap
  ├─ /sys/fs/cgroup/...     → 容器内存限制（可选）
  ├─ /proc/uptime           → 运行时长
  ├─ /app/data/host-net.sock → host 网络 sidecar：/net 路由器 WAN 口收发计数；/disks 宿主机外挂盘挂载状态与容量
  ├─ libc::statfs()         → sidecar 内对 /host/mnt/usb* 外挂盘做容量采样（主容器不直接读外挂盘）
  ├─ /sys/class/thermal、hwmon → 温度与传感器（当前 NAS 容器可读）
  ├─ smartctl / 磁盘设备     → SMART（容器内不可用，明确显示「需宿主权限」）
  ├─ 127.0.0.1:8080/api/tools → Tools Center 工具运行状态
  └─ http://docker-proxy:2375 → Docker 只读代理（全部容器列表 + 统计）

DATA_DIR/{ignored-notices,hidden-containers}.json → 提醒忽略 / 容器隐藏持久化
```

### 模块分层与依赖方向

```
public/index.html + public/js/*（浏览器 ESM）
        │ 相对路径加载 /js/*.js 与 /shared/contract.mjs
        ▼
src/server.rs（路由 / 静态白名单 / 请求边界）
        ▼
src/app.rs（指标缓存单飞 / 存储缓存单飞 / Docker 缓存 / 偏好写入）
        ▼
src/notices.rs · src/preferences.rs · src/storage.rs（纯领域）  ← public/shared/contract.mjs（前端真源，常量镜像）
        ▲
src/procfs.rs · src/thermal.rs · src/host_sidecar.rs · src/tools_center.rs · src/docker.rs · src/http_client.rs · src/exporter.rs
```

- Rust 为单进程单体：`src/main.rs` 只做入口与模式分发，`src/server.rs` 负责路由与静态资源，`src/app.rs` 负责用例编排与缓存单飞，纯领域在 `src/notices.rs` / `src/preferences.rs` / `src/storage.rs`，所有 IO 在 `src/procfs.rs` / `src/thermal.rs` / `src/host_sidecar.rs` / `src/tools_center.rs` / `src/docker.rs` / `src/http_client.rs` / `src/exporter.rs`。每连接一线程，无异步运行时、无后台定时采样。
- `public/shared/contract.mjs` 仍是前端唯一真源：`THRESHOLDS` 区分状态胶囊阈值（CPU/内存 75/90，温度 70/85）与提醒阈值（CPU/内存/存储 90/95、温度 70/85；`SEVERITY_ORDER`）、`LIMITS`（忽略/隐藏最多 200、请求体 4096 字节）、`NOTICE_ID_RE` 与 `CONTAINER_NAME_RE`。Rust 侧 `src/notices.rs`、`src/preferences.rs`、`src/http_core.rs` 逐项镜像同一组常量/校验规则，修改时两侧必须同步。
- 4 个写接口（`/api/notices/ignore|restore`、`/api/docker/hide|unhide`）统一由 `src/app.rs` 的 `ignore_notice` / `restore_notices` / `hide_docker` / `unhide_docker` 校验并原子写入，成功后调用 `invalidate_metrics()` 失效 500ms 指标缓存；HTTP 层不直接触碰缓存或 JSON 文件。指标缓存带 `generation` 防御性代际令牌（失效时递增并清空，完成时仅代际未变才写入）；进入采集时一次性读取 `/proc/stat`、`/proc/loadavg`、`/proc/cpuinfo` 快照供 CPU/system 复用，存储/网络/工具/版本/Docker 并行采集。
- `src/server.rs` 对白名单静态文件做进程内缓存（按绝对路径，`mtime + size` 失效），响应带 SHA-256 强 ETag、`Last-Modified`、`Cache-Control: no-cache`、`Content-Length`；`If-None-Match`（含 `W/` 与 `*`）命中返回 304，支持 HEAD；目录穿越与未知路径继续拒绝。
- `src/app.rs` 的 `get_storage()` 对 `/disks` 采集做 `STORAGE_CACHE_MS`（默认 5000ms，`0` 禁用）短 TTL 单飞缓存，`/api/storage` 与 `/api/metrics` 共享同一 in-flight/结果；采集器整体不可用（`key:"host"` 失败项）不缓存以便恢复后立即生效，部分盘失败仍缓存短 TTL。

### Docker 只读代理部署（NAS compose 追加）

`nas-performance` 默认请求 `DOCKER_PROXY_URL`（默认 `http://docker-proxy:2375`）；在同一 compose 项目中追加只读代理，不暴露宿主机端口：

```yaml
services:
  docker-proxy:
    image: ghcr.io/tecnativa/docker-socket-proxy:lts
    container_name: tools-center-docker-proxy
    restart: unless-stopped
    environment:
      CONTAINERS: "1"
      POST: "0"
      PING: "1"
      VERSION: "1"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
```

- 代理只允许 GET/HEAD 与 `/containers/*`（`POST=0` 拒绝所有写操作），不需要给主容器挂载 Docker socket。
- 主容器 `web` 可选加 `DOCKER_PROXY_URL=http://docker-proxy:2375`；不设置时代码默认就是该地址。
- 代理不可用时页面明确显示「Docker 只读代理未连接」和具体原因，不影响 CPU/内存/温度等其他指标。
- 若镜像拉取失败，可将镜像改为 `tecnativa/docker-socket-proxy:lts`；若日志提示 socket 被 SELinux/AppArmor 拦截，再评估为该容器加最小权限策略。

### 路由器 WAN 流量与外挂硬盘采集 sidecar（NAS compose 追加）

宿主机是 iStoreOS 路由器（默认路由接口由 sidecar 自动识别，当前为 `eth0`）；容器内 `/proc/net/dev` 只能看到 Tools Center 容器自己的网卡，所以 WAN 统计由 host 网络命名空间的只读 sidecar 提供。外挂硬盘（当前 `/mnt/usb2` 16T、`/mnt/usb1` 4T）也不在主容器命名空间内，由同一 sidecar 通过只读挂载的 `/host/mnt` 读取 `/proc/self/mounts` 中 `usb*` 挂载点并 `statfs` 采样。sidecar 通过共享数据卷的 Unix socket `/app/data/host-net.sock` 响应 `/net` 与 `/disks` 请求，不监听 TCP 端口、不挂 Docker socket；只有页面请求相关接口时才读取，无后台定时采样。

```yaml
services:
  nas-net-collector:
    image: ghcr.io/simiely/tools-center:main
    container_name: tools-center-net-collector
    user: root
    network_mode: host
    restart: unless-stopped
    entrypoint: ["/app/tools/nas-performance/bin/nas-performance", "net-exporter"]
    environment:
      - NET_SOCKET=/app/data/host-net.sock
      # 可选：默认按默认路由自动识别（当前为 eth0）
      # - WAN_IFACE=eth0
      # 可选：外挂盘挂载根目录与返回路径前缀（默认如下）
      # - HOST_MNT_DIR=/host/mnt
      # - HOST_MNT_PREFIX=/mnt
      # - HOST_DISK_NAME_RE=^usb
    volumes:
      - /path/to/tools-center/tools:/app/tools:ro
      - /path/to/tools-center/data:/app/data
      - /mnt:/host/mnt:ro
```

- `nas-net-collector` 与 `web` 必须共享同一个数据卷（示例中的 `/path/to/tools-center/data` → `/app/data`），以传递 Unix socket。
- 必须给 `nas-net-collector` 只读挂载 `/mnt:/host/mnt:ro`；sidecar 只列出 `/host/mnt` 下名字匹配 `HOST_DISK_NAME_RE`（默认 `^usb`）且由挂载表确认的挂载点，自动忽略 `/mnt/locadocker` 等内部盘；同名目录存在但未挂载时返回 `ok:false`、`error:"未挂载"`。
- 采集器未启动时，网络卡显示「WAN 不可用」与「WAN 采集器未连接」，外挂硬盘卡显示「加载失败」与采集器未连接说明；两者都不回退容器网卡或容器目录，避免把容器流量/容器目录误当整机指标。

### Rust 构建、测试与发布

- 本地校验：`cargo test`（Windows 本地跳过需 Unix socket 的测试，Linux CI 全量运行）、`npm run check`、`npm test`、`python tools/repo-kit/check_repo.py --root .`、`python tools/repo-kit/generate.py --root . --check`。
- 静态交叉编译：`rustup target add x86_64-unknown-linux-musl`；`cargo build --release --target x86_64-unknown-linux-musl`。无 C 工具链（如 Windows 本机）时设置 `CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER=<rust-lld 路径>` 与 `CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_RUSTFLAGS="-C link-self-contained=yes"`。
- 交付物：仓库 `bin/nas-performance`（Linux x86_64 静态二进制，manifest `entry` 指向它；`bin/` 与 `target/` 不入库）；主容器由平台按 `runtime: rust` 以 `<entry> <port>` 启动，sidecar 以 `<entry> net-exporter` 启动。
- 线上更新后复核：`/health`、`/api/metrics`（system/storage/network/docker/tools/notices）、`/api/storage`、静态页面与 sidecar `/net`、`/disks` 响应，以及工具边界扫描 `compat=0 fail=0`。

### 数据边界

- 容器内可真实获取：CPU、内存、运行时长、Tools Center 工具状态、温度（实测当前 NAS 容器可读 thermal/hwmon）。
- 通过 Docker 只读代理可获取：全部 Docker 容器名称、镜像、状态/健康、CPU 占比、内存占用与上限、容器网络累计字节数。
- 通过 host 网络 sidecar 可获取：路由器 WAN 口（默认路由接口）的上行/下行实时速率与累计字节数，以及宿主机外挂盘挂载点容量。
- 容器内通常不可获取：硬盘 SMART、物理硬盘健康度、其他非路由网卡信息；页面明确显示「需宿主权限」或「不可用」而不是伪造。外挂硬盘卡仅判断挂载点是否正确加载，不代表 SMART 健康度。
- 所有接口只读，不提供命令执行、文件写入、管理密码、Docker socket 或 AI 令牌操作；仅 `/api/notices/ignore|restore` 与 `/api/docker/hide|unhide` 会向数据目录的 `ignored-notices.json` / `hidden-containers.json` 写入界面状态（原子写、数量上限 200）。

## 3. 后端路由

| 方法 | 路径 | 返回 | 说明 |
|---|---|---|---|
| GET | `/health` | `{"ok":true,"ts":...}` | 平台健康检查 |
| GET | `/api/metrics` | 指标 JSON 快照 | 页面每 2 秒调用；500ms 缓存防抖 |
| GET | `/api/storage` | `{"ok":true,"ts":...,"storage":[...]}` | 宿主机外挂硬盘挂载健康与容量（经 sidecar `/disks`）；页面每次打开只调用一次，不随轮询刷新 |
| GET | `/`、`/index.html` | HTML | 监控大屏页面 |
| GET | `/style.css` | CSS | Apple HIG 暗色 Graphite 样式（系统字体、材质卡片、连续圆角） |
| GET/HEAD | `/js/*.js`、`/shared/*.mjs` | JS | 原生 ESM 模块（白名单校验 + 防目录穿越）；`js/main.js` 为前端入口；返回强 ETag/Last-Modified，`If-None-Match` 命中 304 |
| POST | `/api/notices/ignore` | `{"ok":true,"id":"...","ignoredNoticeCount":N}` | 持久化忽略某条提醒（写入 `/app/data/ignored-notices.json`） |
| POST | `/api/notices/restore` | `{"ok":true,"ignoredNoticeCount":0}` | 清空已忽略提醒，恢复全部提醒 |
| POST | `/api/docker/hide` | `{"ok":true,"name":"...","hiddenContainers":[...],"hiddenContainerCount":N}` | 校验容器名后持久化隐藏（写入 `/app/data/hidden-containers.json`，最多 200 个） |
| POST | `/api/docker/unhide` | `{"ok":true,"hiddenContainers":[...],"hiddenContainerCount":N}` | body `{"name":"..."}` 恢复单个；`{"all":true}` 恢复全部 |
| 其他 | `*` | 404 JSON / 405 JSON | 不暴露其他文件；静态资源仅允许 `index.html`、`style.css`、`/js/*.js`、`/shared/*.mjs`；不支持的方法返回 405 + `Allow: GET, HEAD, POST` |

`src/main.rs` 解析端口时优先使用位置参数（平台传入 `<port>`），只监听 `127.0.0.1:<port>`，生产环境由 Tools Center 反代访问；直接访问端口不可从外部进入。`src/http_core.rs` 的 `parse_json_body` 上限来自 `public/shared/contract.mjs` 的 `LIMITS.maxJsonBodyBytes`（4096 字节）：先排空请求体避免客户端 RST，超限返回 400 JSON「请求体过大」；需要请求体的写接口非法 JSON 返回 400「请求体不是合法 JSON」（`/api/notices/restore` 不要求请求体，空体/非法体按恢复全部处理）；`Sec-Fetch-Site: cross-site` 的 POST 返回 403「禁止跨站写入」。Content-Type / Origin 写入校验因 Tools Center 反代改写 Host 与外部调用兼容性暂未启用（如需启用先核查线上请求头与外层鉴权）。

采集是纯按需的：进程内没有后台采样定时器，`/health` 只返回存活状态，只有收到 `/api/metrics` 请求时才读取 `/proc`、host sidecar（WAN/外挂盘）、Tools Center 工具列表等（500ms 缓存合并并发请求）。没有页面打开时不会采集指标。

### `/api/metrics` 返回结构

```jsonc
{
  "ok": true,
  "ts": 1790000000000,
  "generatedAt": "2026-12-26T...",
  "system": { "runtime": "Tools Center Docker 容器", "platform": "linux", "arch": "x64", "node": null, "cpuModel": "...", "cores": 8, "loadavg": [0.2, 0.1, 0.05], "uptimeSec": 123456, "tcVersion": "0.19.0" },
  "cpu": { "usagePct": 12.3, "perCorePct": [10, 14, ...], "load1": 0.2, "load5": 0.1, "load15": 0.05, "cores": 8 },
  "memory": { "totalBytes": 0, "usedBytes": 0, "availableBytes": 0, "usagePct": 0, "swapTotalBytes": 0, "swapUsedBytes": 0, "cgroup": null },
  "storage": [
    { "key": "usb2", "label": "16T 外挂硬盘", "path": "/mnt/usb2", "ok": true, "totalBytes": 0, "usedBytes": 0, "freeBytes": 0, "usagePct": 0 },
    { "key": "usb1", "label": "4T 外挂硬盘",  "path": "/mnt/usb1", "ok": true, "totalBytes": 0, "usedBytes": 0, "freeBytes": 0, "usagePct": 0 }
  ],
  "network": { "scope": "wan", "available": true, "interface": "eth0", "rxBytesPerSec": 0, "txBytesPerSec": 0, "rxTotalBytes": 0, "txTotalBytes": 0, "interfaces": ["eth0", "eth1", "..."] },
  "notices": [
    { "id": "docker:stopped:navidrome", "severity": "info", "category": "docker", "title": "容器已停止：navidrome", "detail": "Exited (0) 10 days ago" }
  ],
  "ignoredNoticeCount": 0,
  "hiddenContainers": ["navidrome"],
  "thermal": { "available": false, "reason": "容器内未暴露温度传感器（需挂载宿主机 /sys/class/thermal）", "sensors": [] },
  "smart": { "available": false, "reason": "容器内无 smartctl / 磁盘设备访问权限（需宿主机采集）", "disks": [] },
  "tools": { "available": true, "total": 2, "running": 2, "healthy": 2, "items": [ { "id": "trae-credits", "name": "积分仪表盘", "type": "app", "status": "running", "health": "ok", "paused": false, "port": 8133, "url": "/tool/trae-credits/" } ] },
  "docker": {
    "available": true, "source": "docker-socket-proxy",
    "total": 6, "running": 4, "healthy": 3, "unhealthy": 1, "pending": 0, "stopped": 2,
    "items": [
      { "id": "aaaaaaaaaaaa", "name": "media-server", "image": "ghcr.io/example/media-server:1.4", "state": "running", "status": "Up 3 hours (unhealthy)", "health": "unhealthy", "statsAvailable": true, "cpuPct": 8.6, "memBytes": 692000000, "memLimitBytes": 2147483648, "memPct": 32.2, "netRxBytes": 123456789, "netTxBytes": 23456789 }
    ]
  }
}
```

- Docker CPU 口径：`(cpu_delta / system_delta) * 100`，与整机 CPU 磁贴同为「占整机 0–100%」，不是 `docker stats` 单核 100% 口径。
- Docker 内存口径：`memory_stats.usage - 缓存`（优先 `total_inactive_file`，兼容 `inactive_file` / `cache`）；无内存上限时 `memLimitBytes=null`。
- Docker 列表每 3 秒缓存一次；运行中容器以 4 并发请求 `/containers/{id}/stats?stream=false&one-shot=1`（单请求超时 3000ms，避免等待 Docker 默认两个采样周期导致多容器超时），CPU 用本服务上一次快照与本次快照的差值按整机占比计算；列表失败时 `available=false` 并返回可读错误。
- 外挂硬盘 `/disks` 采集带 `STORAGE_CACHE_MS` 短 TTL 单飞缓存；`/api/storage` 与 `/api/metrics` 在 TTL 内共享结果，采集器整体不可用时不缓存。
`hiddenContainers` 为隐藏列表：前端据此过滤 Docker 列表展示，并用未隐藏容器计算 Docker 状态胶囊的异常高亮；服务端 `buildNotices()` 跳过隐藏容器的 Docker 提醒。`docker.total` / `running` / `stopped` 等原始计数及卡片副文案「N 未运行」仍按全部容器统计；`hidden-containers.json` 缺失或损坏时按空列表降级。
- 外挂硬盘读取失败（`storage[].ok=false`，含未挂载目录与 sidecar 不可用）时生成稳定提醒 `storage:unavailable:<key>`（如 `storage:unavailable:usb1`、`storage:unavailable:host`）；使用率阈值仍为 `storage:high:<key>`。

## 4. 前端结构（Apple HIG 暗色 Graphite 版）

- 视觉方向：按 Apple Human Interface Guidelines 设计的暗色 Graphite 界面。系统暗色材质（页面 `#050607`、分组卡片 `#1c1c1e`、次级卡片 `#2c2c2e`）、系统字体栈（SF Pro / PingFang SC / Segoe UI）、`-0.02em~-0.045em` 标题与数字字距、统一 18–22px 连续圆角、发丝分隔线；绿色 / 蓝色 / 橙色 / 红色状态色仅用于语义，强调色为青绿 `#5fe0d0`。
- 信息层级（DOM 自上而下）：
  1. 全宽半透明毛玻璃粘性导航栏（移动 44px 且下边距 0，安全区只在 standalone 模式叠加 / 桌面 56px）：品牌 mark + 标题、连接状态胶囊（实时连接 / 已暂停 / 后台暂停 / 连接中断）、桌面时钟与更新时间、右侧 44×44pt 圆形图标按钮。移动端从左到右为品牌、连接胶囊、值得注意铃铛（含数量徽标）、暂停/继续、全屏/退出全屏（320px 宽度隐藏品牌文字以容纳三枚 44pt 图标）；桌面端为品牌、连接胶囊、时钟、暂停/继续、全屏/退出全屏。
  2. **顶部「值得注意」按钮**：桌面端为全宽卡片式按钮（56px 高：左侧铃铛按最高严重级别着色 clear 绿 / info 蓝 / warning 橙 / critical 红，中部标题 + 副文案，右侧数量徽标与 chevron）；移动端隐藏整行卡片，改为顶部导航栏内的 44pt 铃铛图标按钮（`#noticeBtnMobile`，颜色按最高严重级别着色，右上角数量徽标 0 时隐藏），点击打开同一详情弹层，首屏顶部不再被整行提醒卡占用。原页面底部常驻「注意事项」已移除，口径说明只保留在本文档与 README。
  3. 四个核心指标以 2×2 磁贴置顶（桌面 4 列一行）：CPU 使用率、内存、运行时间、Docker 健康度（全部 Docker 容器运行中/总数；状态胶囊仅按未隐藏容器判定异常/未运行，隐藏的未运行容器仍保留在副文案计数中但不黄色高亮）。每卡使用标签 12.5–13px、大数字 40–42px（等宽数字 `tabular-nums`）、状态胶囊、12px 辅助说明；核心指标网格 `grid-auto-rows: 1fr` 且 `.vitals-grid .tile{height:100%}` 保证两行等高（390px 两行均 129.3px，320/360px 均 128px）；桌面行高 145px。**运行时间显示「天 + 小时 + 分钟」**：天数与小时数值均使用磁贴主字号呈现（桌面 42px，移动端按 `clamp(25px, 8vw, 34px)` 等规则自适应；721–960px 四列窄磁贴另行收紧），后接小号「天」「小时」单位，分钟以 `#uptimeRest` 小号辅助呈现（最小 11px）；3 位天数通过 `.is-long`、4 位及以上通过 `.is-xl` 逐级收紧，保持卡片高度与网格不变且不溢出（320/340/360/390/768/1024/1440 验证）。CPU、内存、Docker 三张磁贴使用原生 `<button class="card tile tile-action">`，带 `aria-haspopup="dialog"` / `aria-controls` 与随指标更新的 `aria-label`：点击 CPU/内存分别打开 `#trendSheet`，点击 Docker 打开 `#dockerSheet`。移动端 Docker 标签隐藏 `.tile-label-extra`（只显示「Docker」），避免状态胶囊挤压导致标签截断。
  4. **网络使用 / 两块外挂硬盘 / 温度 / 已部署工具**共用 `.status-grid`，每个卡片只占一个网格位置、不跨列，统一使用 `--status-card-h` 最小高度（桌面 158px、≤720px 132px、≤380px 124px）与 `grid-auto-rows: 1fr`（所有自动行等高）：`.shell` 与顶部栏最大宽 1200px，桌面端（>960px）`grid-template-columns: repeat(4, minmax(0, 1fr))`，网络使用 / 首块硬盘 / 第二块硬盘 / 温度四张卡片同行等宽等高，`#moreTile` 在该断点隐藏，所有已部署工具改由下方整行一张 `#toolsExpanded` 卡片展开（服务在前、静态在后、其他最后）；≤960px 改为两列，`.net-panel` 占整行（`grid-column: 1 / -1`），两块硬盘并排各占一格，温度卡与 `#moreTile` 在下一行左右并排各占一格（固定顺序网络 → 硬盘 1 + 硬盘 2 → 温度 + 已部署工具），同时隐藏 Docker 标签 `.tile-label-extra`；961–1120px 四列窄桌面收紧网络卡内边距与字号、`.net-label{white-space:nowrap}`、隐藏 `.disk-path`、温度只展示前 2 个传感器胶囊，避免换行/裁剪；≤380px 硬盘副文案切换为紧凑格式（如 `7.28 TB / 14.6 TB`）。网络卡展示路由器 WAN 口（默认路由接口，如 `eth0 · WAN 口`）的 WAN 下行 / WAN 上行实时速率（大号数字）+ 累计字节数；采集器未连接时显示 `--` 与「WAN 不可用」。温度卡展示最高温度（40–42px 等宽数字 + °C 单位）、状态胶囊与「最高 · N 个传感器」副文案；桌面端额外展示代表传感器胶囊（最高 4 个，完整列表在 `title`），≤720px 隐藏传感器胶囊。温度不可用时显示 `--` 与「需宿主权限」占位。
  5. **外挂硬盘健康与占用卡片（每块盘一张卡）**：硬盘卡片直接作为 `.status-grid` 栅格子项（不套中间容器，避免 `display: contents` 导致语义节点从无障碍树移除），`renderStorage()` 先移除旧 `.disk-panel` 再在 `#tempPanel` 前插入每块宿主机外挂盘对应的独立 `article.card.panel.disk-panel`（`16T 外挂硬盘`、`4T 外挂硬盘`），标题 + 状态胶囊（健康 / 空间不足 / 未加载）、大号使用率（40px 桌面 / 36px 移动）、`已用 x / 共 y`、桌面端「剩余 x」副行与独立容量条；移动端隐藏路径与「剩余」副行以保持与温度/已部署工具卡等高。失败外挂盘单独标红显示「未加载」与错误原因；所有盘读取失败或未发现时显示单张「外挂硬盘」占位卡（加载失败 / 未发现）。数据只在页面打开时由 `GET /api/storage` 读取一次（不随 2 秒轮询刷新）；`/api/metrics` 的 `storage[]` 仅用于 `storage:unavailable:<key>` / `storage:high:<key>` 提醒。不再展示容器 `/app/tools`、`/app/data` 目录；只判断挂载点是否正确加载，不代表 SMART/物理盘健康。
  6. **CPU / 内存趋势弹层**（`#trendSheet`，点击 CPU 或内存磁贴打开）：移动端与桌面统一居中 dialog；标题随指标切换为「CPU 使用率趋势」或「内存趋势」，显示当前值大号读数与平均 / 最高 / 最低统计。Canvas 仅保留 0/50/100% 三条水平网格线、11px 轴标签、2px 圆角折线 + 对应色渐隐填充（CPU 青绿 `#5fe0d0`、内存蓝色 `#64d2ff`）、桌面悬停毛玻璃 tooltip；最近 60 个采样点、2 秒/次、窗口 2 分钟。**点击弹层任意位置（图表内容或空白遮罩）即关闭**，同时支持 Esc、Tab 焦点循环与关闭后焦点回退；弹层打开时随 2 秒轮询实时更新当前值、统计与曲线。
  7. **Docker 容器弹层**（`#dockerSheet`，点击 Docker 健康磁贴打开，移动端与桌面统一居中 dialog，最大宽 620px；桌面最大高 `min(86dvh, 760px)`，移动端左右 16px 边距、最大高 82dvh、内容自适应高度）：标题栏含运行数/总数副文案与状态胶囊；工具栏是分段控件 `#dockerSort`（`.sort-seg`，`role="radiogroup"`，4 个隐藏 `input[type=radio]` + 可见 `span` 高亮态，支持点击与方向键切换）：异常优先（`default`）/ CPU（`cpu`）/ 内存（`mem`）/ 名称（`name`），写入 `localStorage` key `nas-performance.docker-sort`；≤380px 时 `.sort-seg` 占满一行、四段等宽、`#hiddenToggle` 换到下一行右对齐（避免出现 <44px 触控段）；工具栏与弹窗底部都没有灰色「UI 补充信息」说明（`#dockerNote` / `.panel-note` 已删除，口径说明只在展开隐藏列表时显示）与「已隐藏 N」按钮（点击展开隐藏列表，可逐个「显示」或「全部显示」，注明「隐藏后不再计入异常高亮与提醒；总数与未运行计数仍按全部容器统计」）。容器行含语义状态点、容器名、CPU 整机占比与内存占用（有上限时显示上限和百分比）、状态文字、`tools-center` 入口（带 chevron）及行尾 44×44 眼睛图标隐藏按钮（`data-hide-container`）。**隐藏按钮默认隐藏**（`width:0`、`opacity:0`、不占位、`pointer-events:none`）：触屏长按容器行约 460ms 展开（移动超过 10px 取消；`actions-open` 类），桌面鼠标悬停或键盘聚焦（`:focus-within`）展开；点击已展开行以外区域收起；长按触发后 600ms 内抑制 `click`，并禁用容器行 `contextmenu`；每次轮询重绘保持 `actions-open` 状态。隐藏仅过滤列表展示，并让被隐藏容器不再触发黄色状态胶囊与「值得注意」提醒；磁贴运行数/总数与副文案「N 未运行」仍按全部容器统计；全部容器被隐藏时显示空态提示。**仅点击遮罩、关闭按钮或按 Esc 关闭弹层，弹层内部排序、隐藏/恢复与点击行不触发关闭**；容器较多时 `.docker-sheet-body` 独立滚动。代理未连接时显示明确错误占位，不伪造数据。
  8. **已部署工具卡片（桌面展开 / 移动单格+弹窗）**：桌面端（>960px）在状态区下方渲染整行 `#toolsExpanded` 卡片（`article.card.tools-expanded`），标题旁显示「在线 N / M」，内部按 `groupTools()` 分组为「服务（app）→ 静态（static）→ 其他（link/未知）」顺序，每组显示组名 + 数量胶囊与 `repeat(auto-fill, minmax(240px, 1fr))` 工具行网格，工具行复用 `.tool-row`（圆角浅底、44px+ 触控高度、状态胶囊与 chevron）并保留可点击直达链接；`#moreTile` 仅在 ≤960px 显示，与状态卡片同尺寸，`#moreSummary` 以「服务 / 静态」先服务后静态两列大号数字显示数量（`link` 不计入；不可用显示 `--` 且 `title`/`aria-label` 为「工具列表不可用」），点击打开居中 `#moreSheet` 弹窗，弹窗内 `#toolList` 同样按服务→静态→其他排序并保留可点击直达链接；`.more-sheet` 最大宽 560px，`.more-sheet-body` 独立滚动。主机运行环境、硬盘容量、硬盘 SMART 等只在各自卡片展示，不在此重复。
- **弹层交互（Apple HIG dialog，四个弹层共用）**：
  - 移动端与桌面端统一为居中 dialog：`.sheet-backdrop` 使用 `align-items:center; justify-content:center`，移动端四周留 16px 边距，`.sheet` 最大高度 82dvh、统一 22px 圆角、缩放淡入动画 `sheet-pop`（不再使用底部 sheet / `align-items:flex-end` / 安全区贴底）；通知最大宽 520px、趋势最大宽 560px、Docker 最大宽 620px、已部署工具最大宽 560px；背景为半透明毛玻璃遮罩。
  - 关闭规则：通知、Docker、已部署工具仅点击遮罩/关闭按钮/Esc 关闭（点击内容不关闭）；趋势弹层点击任意位置（图表内容或空白遮罩）都关闭；四者均支持 Esc、Tab 焦点循环与关闭后焦点回退到触发元素，打开时通过 `syncSheetBodyLock()` 统一维护 `body.sheet-open` 锁定背景滚动。
  - 无障碍：容器 `role="dialog"`、`aria-modal="true"`、`aria-labelledby`；打开后焦点移至各自关闭按钮。
  - 列表项显示严重级别圆点、标题、详情与 44pt「忽略」按钮；忽略成功后按钮徽标、副文案与弹层副标题立即减少，底部显示「已忽略 N 条」与「恢复已忽略 N」；恢复后数字与列表恢复。空态显示绿色圆点「当前没有值得注意的异常或提醒」。
- 报错与异常态：`alertBar` 位于导航栏下方，橙色/红色 Apple 风格内联横幅（采集失败、忽略/隐藏/恢复请求失败时出现，恢复后自动隐藏）；网络类错误统一转中文「无法连接采集接口」，保留旧数据。
- Docker 健康度口径：`running/total` 与副文案计数统计全部 Docker 容器（不受隐藏过滤影响）；状态胶囊的高亮判定只统计未隐藏容器：`unhealthy` 归为异常，`starting` 归为检测中，未运行容器归入已停止，全部异常容器被隐藏时显示「健康」；服务端 Docker 提醒跳过隐藏容器。Tools Center 工具运行状态单独列在「已部署工具」弹窗中，不混入 Docker 健康数。
- 无障碍与可读性：正文最小字号 11px（无 10.5px 及以下文本）；关键文字对比度按 WCAG AA 校准；全部按钮、排序分段控件（`.sort-seg-item input`，每段实测 ≥44×44px）、隐藏/恢复按钮、行尾眼睛按钮与工具行触控区 ≥44×44px；`focus-visible` 青绿描边；`prefers-reduced-motion` 下关闭动画与过渡；支持 `viewport-fit=cover`；`env(safe-area-inset-*)` 只在移动端 `display-mode: standalone` 生效，普通浏览器/应用内 WebView 不叠加安全区。
- 响应式实测（Chromium Headless，富数据 Mock：4 条提醒含 critical/warning/info、2 条已忽略、8 个 Docker 容器含 unhealthy/restarting/starting/paused/长名/2 个已隐藏、5 个工具、两块盘 50%/86.2%、4 个温度传感器）：
  - 390×844：移动端顶部导航栏 44px、整行「值得注意」卡片隐藏为顶部栏图标按钮，首屏顶部到核心磁贴 44px（导航栏下边距 0）；主页面顺序为四核心磁贴 → 网络使用（整行）→ 16T 硬盘（左半格）+ 4T 硬盘（右半格）→ 温度（左半格）+ 已部署工具（右半格）（趋势图、Docker 列表与已部署工具详情不在移动端常驻主页面）；无横向溢出、无裁剪文本、无 <11px 文本。
  - 320/360/390：全部卡片不超出视口、无 <11px 文本；Docker 磁贴在状态胶囊为「2 未运行」时标题仍完整显示；两块硬盘卡、温度卡与已部署工具卡均等宽等高（320/360 124px、390 132px 高），两块硬盘同一行、温度与已部署工具同一行；移动端四个弹层均居中且不超出视口（上下左右留边距），Docker 弹层内容自适应、长列表时容器列表区域独立滚动；Docker 工具栏在 320/340/360 宽度下分两行（分段控件一行四段等宽 + 「已隐藏 N」一行右对齐，工具栏高 94px），375/390 及以上为单行（高 50px），全部控件无 <44×44px 触控区。
  - 768 两列（网络整行 → 两块硬盘并排 → 温度 + 单格已部署工具并排，点击打开居中弹窗）；1024/1440 桌面（>960px）为四列状态卡（网络使用 / 16T 硬盘 / 4T 硬盘 / 温度四张等宽等高同行），下方整行一条 `#toolsExpanded` 卡片展开全部工具（服务组在前、静态组在后、其他最后），分组网格按宽度自适应列数、无横向溢出，工具行可点击直达；960/961 边界分别为移动单格+弹窗与桌面整行展开卡片。
  - 轮询最小更新/中止验收：暂停时延迟返回的在途响应不渲染（恢复后立即渲染最新值）；Docker 行指标变化时行节点保留、仅替换指标 HTML；无变化轮询时温度传感器与工具行节点保留；弹层打开时背景 `.topbar`/`.shell` 具有 `inert` 与 `aria-hidden`。
  - 交互自动化校验：点击「值得注意」打开弹层，忽略一条后徽标 3→2、已忽略 1、恢复后恢复 3；Esc 关闭且 `aria-expanded=false`；点击 CPU/内存磁贴分别打开对应趋势弹层（当前值、平均/最高/最低、Canvas 有绘制、采样点数增长），点击弹层内容与空白均关闭；点击 Docker 磁贴打开容器弹层，点击内部不影响关闭，点击遮罩关闭，弹层内隐藏/恢复后磁贴与弹层状态胶囊同步；≤960px 点击已部署工具卡片打开居中弹窗，内部点击不关闭、遮罩/Esc 关闭并恢复 `aria-expanded` 与 `body.sheet-open`，弹窗内顺序为服务→静态→其他；>960px 直接展示整行展开卡片（链接可点击）；四个弹层在 390×844 与 1440×900 均居中展示；Docker 排序分段控件 default→CPU→内存→名称首项符合预期（点击切换且 `localStorage` 持久化、方向键可切换、刷新后保持选中）；隐藏 redis 后容器列表移除但 `Docker 健康` 总数仍为 6、`已隐藏 1`，恢复单个与全部正常；隐藏未运行容器后状态胶囊不再黄色高亮且相关提醒消失、副文案计数保留；0 条提醒空态、全部容器隐藏空态均正常且无控制台错误。
- `public/js/`（原生 ESM，无构建步骤，`public/app.js` 已删除，`index.html` 以 `<script type="module" src="js/main.js">` 加载）：
  - **入口与运行时**：`main.js` 仅绑定页面事件并启动（浏览器不支持 Fullscreen API 时隐藏 `#fsBtn`）；`runtime.js` 负责 2 秒轮询（`fetch(__BASE__ + "/api/metrics")` + `AbortController`，暂停/进入后台立即中止在途请求，解析后若已暂停/后台则丢弃响应）、暂停/继续、`visibilitychange/pagehide/pageshow` 后台暂停与恢复、失败保留旧数据并显示 `alertBar`；`render.js` 只做视图编排。
  - **状态与工具**：`store.js` 保存 UI 状态、轮询间隔、`MAX_POINTS=60`、`abortController`、各视图签名与 Docker 排序 `localStorage`（`nas-performance.docker-sort`）；`api.js` 集中接口地址与 `postJson`；`format.js` 从 `public/shared/contract.mjs` 读取阈值；`ui.js` / `dom.js`（含 `setText/setAttr` 比较后再写 DOM）/ `icons.js` / `dialogs.js` 提供连接胶囊、弹层焦点循环、`body.sheet-open` 锁定与背景 `inert`/`aria-hidden`。
  - **视图模块**：`views/vitals.js`（CPU/内存/运行时间）、`views/more.js`（工具卡片按 `state.toolsSignature` 守卫避免重复 innerHTML、桌面 `#toolsExpanded` 分组展开、移动单格 `#moreTile` 与 `#moreSheet` 弹窗及 `updateMoreSummary`）、`views/more-view.js`（无 DOM 纯函数：`groupTools()` 按服务→静态→其他分组排序、`classifyTools()` 计数与摘要文案，可 Node 单测）、`views/network.js`、`views/disks.js`（每块外挂盘一张卡片，完整/紧凑副文案双 span；只在初始化调用一次 `loadStorage()`，不随轮询刷新）、`views/thermal.js`（传感器 HTML 按签名守卫，title 变化才写）、`views/notices.js`（提醒渲染 + 忽略/恢复）、`views/docker.js`（Docker 列表、隐藏列表与弹层开关；按结构/隐藏列表签名重建，结构不变时 `patchDockerRows()` 仅替换变化的 `.docker-metrics.outerHTML`、title 与按钮类，保留长按/焦点/点击）、`views/docker-view.js`（无 DOM 纯函数：隐藏名归一、状态文案、指标 HTML、排序、行标题、视图摘要，可 Node 单测）、`views/docker-actions.js`（排序、隐藏/恢复事件）、`views/docker-gestures.js`（460ms 长按展开、600ms 抑制误触、点击外部收起）、`views/trend.js`（趋势摘要/弹层/悬停 tooltip，同步触发按钮 `aria-expanded`）+ `chart.js`（Canvas 绘制）。
  - 保存最近 60 个采样点；`drawTrendChart()` 在 `#trendSheet` 打开时按 `state.trendMetric` 单指标绘制（CPU `#5fe0d0` / 内存 `#64d2ff`，渐隐填充与桌面悬停 tooltip）；`openTrendSheet(metric)` / `closeTrendSheet()` 管理焦点、遮罩点击与 `body.sheet-open`；`openMoreSheet()` / `closeMoreSheet()` 管理已部署工具弹窗、`#moreTile` 的 `aria-expanded` 与焦点回退。
  - Docker 弹层：`openDockerSheet()` / `closeDockerSheet()` 管理焦点与遮罩关闭；`renderDocker()` 同步更新磁贴与弹层状态胶囊、`#dockerSheetSub` 运行/未运行文案与磁贴动态 `aria-label`；隐藏/显示调用 `/api/docker/hide` 与 `/api/docker/unhide`（支持 `all:true`），用接口返回的 `hiddenContainers` 更新 `state.lastData` 并重绘 Docker 列表；排序仅本地重绘当前 Docker 列表。
  - 提醒弹层 `renderNotices` 维护按钮徽标/副标题、弹层列表与忽略计数，忽略/恢复调用 `/api/notices/*` 后即时更新 UI 并继续轮询同步；`renderStorage()` 在 `#tempPanel` 前直接插入每块硬盘的 `article.disk-panel`；`initDockerLongPress()` 在 `docker-gestures.js` 中绑定 `#dockerList` 指针事件与 `contextmenu`。
  - 通用弹层工具：`sheetFocusables()` / `trapSheetTab()` / `syncSheetBodyLock()` 被通知、趋势、Docker、已部署工具四个弹层共用。
  - 暂停/继续、全屏切换按钮为 SVG 图标并同步 `aria-label`；暂停时停止轮询且连接胶囊变橙色。
- 采集生命周期：
  - 仅当页面处于前台可见时每 2 秒请求 `/api/metrics`；用户可手动暂停（实测暂停 4 秒 0 请求）。
  - `visibilitychange` / `pagehide` / `pageshow` 自动在后台暂停轮询、回到前台立即恢复并补采一次（实测隐藏 4 秒 0 请求）；后台隐藏超过 8 秒后返回时清空历史点，避免趋势图把空档按等距时间绘制。
  - 页面从未打开或关闭后，前端不再发请求；后端本身也没有后台定时采样。

## 5. 验收标准

1. 部署 `type=app` 成功，工具 `running` 且 `health=ok`。
2. `/tool/nas-performance/` 返回 HTML，页面 2 秒刷新后 CPU/内存/存储/网络/温度/工具状态有真实数据。
3. `/api/metrics` 返回合法 JSON，无敏感字段。
4. 页面无外部 CDN 请求、无 JS 报错；390/360/320 移动端与 1440 桌面端无横向溢出、无文本裁剪、无小于 11px 文本。
5. 温度/SMART/Docker 只读代理无法获取时显示明确占位说明，不伪造数据；Docker 代理可用时能看到全部容器状态及 CPU/内存占用。
6. 工具列表所有 `<a class="tool-row">` 的 `href` 为根路径 `/tool/<id>/`，四项均返回 HTTP 200 且点击可正确跳转。
7. 顶部「值得注意」按钮（桌面全宽 / 移动顶部栏图标）可打开弹层，忽略后两处徽标数字即时减少并持久化；移动端卡片不跨列（网络整行、两块硬盘并排、温度与单格已部署工具并排，单格卡片以服务/静态两列大号数字展示并打开弹窗）；桌面端四张状态卡等宽同行，下方整行一张已部署工具展开卡片按服务→静态→其他分组展示全部可点击工具入口；移动端弹窗与桌面端弹层统一居中；点击 CPU/内存打开趋势弹层且点击内容或空白即关闭，点击 Docker 打开容器弹层且仅遮罩/关闭按钮/Esc 关闭，Docker 排序分段控件、隐藏/恢复、隐藏后不再高亮/提醒但运行数/总数不变等行为保持，弹窗底部与工具栏不再有灰色说明文字；外挂硬盘卡只显示宿主机外挂盘（如 16T `/mnt/usb2`、4T `/mnt/usb1`）的挂载加载状态与容量，不显示容器目录，异常挂载进入提醒；运行时间显示天、小时与分钟，天与小时数字均大号、分钟小号（3/4 位天数自动收紧字号，不撑开卡片且不溢出）。