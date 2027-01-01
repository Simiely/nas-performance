# AGENTS.md · nas-performance 项目规则

> 📌 **文档基线**：2027-01-01（v2.0.0）—— 后端整体迁移为 Rust 原生单体二进制（manifest `runtime: rust` / `entry: bin/nas-performance`；host sidecar 为同一二进制 `net-exporter` 子命令），不再依赖 Node/Python 运行时
> **更新文档/代码后，请更新此行**（日期 + 新 commit hash），并在 CHANGELOG 追加版本

本仓库是 Tools Center 托管的 NAS 性能监控应用（Apple HIG 暗色、手机优先、Rust 原生后端零 Node 运行时依赖）。回答相关问题前先读这份，再读 [docs/index.md](docs/index.md)。

## 技术栈（精确版本）

- 运行时：Rust（stable，edition 2021），后端仅依赖 `serde_json` 与 `libc`（纯 Rust 依赖，可静态交叉编译 `x86_64-unknown-linux-musl`）；生产交付单个静态二进制 `bin/nas-performance`，不依赖 Node/Python
- 前端：原生 HTML/CSS/JS + Canvas，无框架、无外部 CDN；Node 仅用于开发期前端静态脚本语法检查与纯函数视图单测
- 平台：tools-center（manifest V2：`runtime: rust`、`entry: bin/nas-performance`、`port: 8100`、`health: /health`；服务以 `<port>` 启动主服务，以 `net-exporter` 子命令启动 host sidecar）
- 机器层：repo-kit `2.10.0` / 单项目规范 `3.0.0` / profile `monorepo`（文档校验依赖见 `requirements.txt`）
- **端口 8100 由 tools-center 统一分配，登记表 `tools-center/docs/ports.md`；改端口 = 改登记表 + 登记文件 + README/AGENTS 多处同步**

## 关键坑（3~5 条，越具体越好）

- **WAN 不是容器网卡**：Tools Center 容器在独立网络命名空间，`/proc/net/dev` 只能看到容器自己的网卡；WAN 必须由 host 网络 sidecar（`bin/nas-performance net-exporter`，Rust 同一二进制子命令）经共享卷 Unix socket `/app/data/host-net.sock` 提供。采集器不可用时显示「WAN 不可用」，**不要回退容器网卡**。
- **Docker stats 用 `one-shot=1` + 并发 + 快照差值**：默认 `stream=false` 会等两个采样周期，多容器并发容易超时；CPU 口径为 `(cpu_delta / system_delta) * 100`（占整机 0–100%，非单核 100%）；列表每 3 秒缓存一次。
- **按需采样**：后端不得添加后台定时器；只有 `/api/metrics` 被调用时才读取 `/proc`、statfs、Docker、WAN socket。前端页面不可见/暂停时必须停止轮询（`visibilitychange` / `pagehide` / `pageshow`）。
- **「值得注意」提醒 ID 必须稳定**（如 `docker:unhealthy:<name>`、`docker:stopped:<name>`、`wan:unavailable`、`storage:unavailable:<key>`）；忽略列表持久化到 `DATA_DIR/ignored-notices.json`（最多 200 条，只接受 `[A-Za-z0-9_.:-]{1,160}`），不要在内存里做唯一状态。
- **容器隐藏 = 不再高亮/提醒，但原始计数不变**：`DATA_DIR/hidden-containers.json` 保存隐藏列表（原子写、名称校验、最多 200 个）；前端过滤 Docker 列表并用未隐藏容器判定状态胶囊异常高亮，`src/notices.rs` 的 `build_notices()` 跳过隐藏容器提醒；`docker.total/running/stopped` 等原始计数与副文案「N 未运行」仍按全部容器统计，恢复单个用 `{name}`、恢复全部用 `{all:true}`。排序偏好仅存 `localStorage`（`nas-performance.docker-sort`）；Docker 弹窗排序是 `.sort-seg` 分段控件（4 个隐藏 radio + 可见 span，异常优先 / CPU / 内存 / 名称），`syncDockerSort(available)` 同步选中与禁用态，≤380px 四段 `flex:1 1 0` 等宽占满一行、「已隐藏 N」换行右对齐，禁止改回 `<select>`，也禁止把弹窗底部灰色说明（`#dockerNote` / `.panel-note`）加回来。
- **外挂硬盘走 host sidecar，不读容器目录**：`src/host_sidecar.rs` 的 `fetch_storage_fresh()` 经 `/app/data/host-net.sock` 的 `/disks` 读取宿主机 `/host/mnt/usb*`（`nas-net-collector` 必须只读挂载 `/mnt:/host/mnt:ro`），按 `/proc/self/mounts` 确认挂载点并忽略 `/mnt/locadocker` 内部盘；不得回退显示容器 `/app/tools`、`/app/data` 目录。`label` 按容量生成（如 `16T 外挂硬盘`），`path` 保留宿主机路径 `/mnt/usb2`。
- **移动端顶部与单格布局**：≤720px「值得注意」整行卡片隐藏，改用顶部栏 44pt 铃铛按钮 `#noticeBtnMobile`（与桌面 `#noticeBtn` 共用弹层与徽标更新），顶部栏 44px 且下边距 0（导航栏与首排卡片之间无额外空带），安全区 `env(safe-area-inset-*)` 仅在 `@media (max-width:720px) and (display-mode: standalone)` 下叠加；`.status-grid` 桌面（>960px）为 `repeat(4, minmax(0,1fr))`（网络 / 16T 硬盘 / 4T 硬盘 / 温度四张等宽等高同行，`#moreTile` 在桌面隐藏；`.shell`/顶部栏最大宽 1200px），所有已部署工具改由状态区下方整行 `#toolsExpanded` 卡片展开（服务组在前、静态组在后、其他最后，工具行可点击直达）；≤960px 改两列，仅 `.net-panel` 占整行，每块盘一张 `article.disk-panel` 直接作为栅格子项插在 `#tempPanel` 前（不套中间容器）并排各占半格，温度与 `#moreTile` 并排各占半格；状态区卡片统一 `--status-card-h`（桌面 158px、≤720px 132px、≤380px 124px）且 `.status-grid` 使用 `grid-auto-rows: 1fr` 保证所有行等高，≤720px 隐藏 `.temp-panel .sensor-list` 与硬盘卡路径/剩余副行；`#moreTile` 不再固定方形/`aspect-ratio:1`。`#moreTile` 仅在 ≤960px 显示，打开 `#moreSheet` 弹窗，弹窗内只保留单列全宽 `.tools-card` 展示 Tools Center 工具（按服务→静态→其他排序）。除网络在窄屏按设计整行外，移动端卡片禁止跨列；改布局需回归 320/360/390/768/1024/1440 的同宽同高与 960/961 断点。
- **居中弹窗与趋势/Docker/已部署工具**：主页面不再常驻趋势图、Docker 列表与更多指标折叠条；四个弹层（`noticeSheet` / `trendSheet` / `dockerSheet` / `moreSheet`）在移动端与桌面均为居中 dialog（`.sheet-backdrop align-items:center`，移动端 16px 边距、最大高 82dvh、22px 圆角、`sheet-pop` 动画），禁止恢复底部 `align-items:flex-end` 贴底 sheet。CPU/内存磁贴打开 `#trendSheet`，**点击弹层任意位置（内容或空白）关闭**；Docker 磁贴打开 `#dockerSheet`，仅遮罩/关闭按钮/Esc 关闭，内部排序、长按隐藏、已隐藏恢复正常，长列表在 `.docker-sheet-body` 内独立滚动；`#moreTile`（仅 ≤960px 显示，`.status-grid .more-tile` 与状态卡同尺寸，标题「已部署工具」）打开 `#moreSheet`，仅遮罩/关闭按钮/Esc 关闭，弹窗只保留 Tools Center 工具列表（单列全宽 `.tools-card`，`.more-sheet` 最大宽 560px），不展示主机运行环境/硬盘摘要/硬盘 SMART 等已在其他卡片出现的信息；桌面端由 `#toolsExpanded` 整行卡片直接展示全部工具（分组顺序服务→静态→其他）。四者共用 `sheetFocusables` / `trapSheetTab` / `syncSheetBodyLock`（`body.sheet-open` 锁滚动，开弹层列表必须含 `moreSheet`）；`renderDocker()` 同时更新磁贴与弹层状态胶囊/副文案；`#moreSummary` 以「服务 / 静态」先服务后静态两列大号数字展示 Tools Center `app` / `static` 工具数（`views/more-view.js` 的 `groupTools()` / `classifyTools()` 纯函数分组排序与计数，`link` 外部链接不计入、归「其他」最后，不可用时两列 `--` 且 `aria-label` 为「工具列表不可用」），不再拼接硬盘/运行环境摘要。移动端 Docker 标签隐藏 `.tile-label-extra` 只显示「Docker」，避免状态胶囊挤压截断。
- **运行时间显示天+小时+分钟**：`fmtUptimeParts` 返回 `days/unit/hours/minutes`，`views/vitals.js` 将天与小时数值（`#uptimeMain` / `#uptimeHours`）用同一主字号大号渲染，「天」「小时」单位与分钟为小号（分钟 `#uptimeRest` 最小 11px）；3 位天数加 `.is-long`、4 位及以上加 `.is-xl` 逐级收紧字号，721–960px 四列窄磁贴与 ≤380px 需覆盖字号，只改字号不改卡片高度/网格，新增内容不得撑开 `vitals-grid`（320–390、768 等宽度需无溢出、无裁剪）。
- **慢变化数据与渐进披露**：外挂硬盘容量只在页面打开时调用一次 `GET /api/storage`（`storage[].label` 纯名称、`path` 单独字段），不要放进 2 秒 `/api/metrics` 轮询渲染；Docker 隐藏按钮默认隐藏，触屏长按 460ms（移动 >10px 取消）/ 桌面悬停 / 键盘聚焦才展开，长按抬手 600ms 内抑制 `click` 防误触 `tools-center` 跳转，轮询重绘按 `state.revealedDocker` 保持展开并恢复聚焦按钮。
- **只读边界与工具跳转**：主容器不挂 docker.sock、不提供命令执行/文件写入，只允许 `/api/notices/ignore|restore`、`/api/docker/hide|unhide` 写数据目录中的忽略/隐藏 JSON；工具链接必须用根路径 `/tool/<id>/`，不要写死平台域名或端口。UI 遵循 Apple HIG：系统字体与 `tabular-nums`、语义状态色、正文 ≥11px、触控目标 ≥44×44px、`prefers-reduced-motion`；「值得注意」弹层需 `role=dialog`、`aria-modal`、Esc/遮罩关闭、焦点循环与回退；改布局复测 320/360/390/1440 无溢出与裁剪。外挂硬盘卡只显示 `storage[].ok` 挂载加载状态与容量，不得用 `ok` 推断物理盘 SMART 健康。

- **轮询与缓存边界（v1.8.0）**：静态资源带强 ETag/Last-Modified 协商缓存（`Cache-Control: no-cache`，`If-None-Match` 命中 304，支持 HEAD，进程内按 mtime + size 缓存文件内容）；`/api/metrics` 500ms 缓存带 generation 防御性代际令牌与单次 `/proc/stat`、`/proc/loadavg` 快照；外挂硬盘 `/disks` 在 `src/app.rs` 的 `get_storage()` 做 `STORAGE_CACHE_MS`（默认 5000ms、0 禁用）短 TTL 单飞，采集器整体不可用时不缓存；请求体上限 4096 字节超限返回 JSON 400（不要 `req.destroy()` 断连），未知异常统一 500 通用文案，`Sec-Fetch-Site: cross-site` 写入 403，Content-Type/Origin 校验因反代与兼容性暂未启用。前端 `AbortController` 在暂停/后台时中止在途请求并丢弃过期响应；Docker 列表按结构/隐藏列表签名重建、结构不变时仅 patch 指标 HTML（`views/docker-view.js` 为可单测纯函数模块），工具与温度按签名避免重复 innerHTML；弹层打开对背景设置 `inert` + `aria-hidden`；窄桌面 961–1120px 与 ≤960px 响应式细节见 `public/style.css`，改布局后必须复跑 320/360/390/768/1024/1440 审核。
- **Rust 原生单体与共享契约**：`src/main.rs` 只做入口与模式分发（`<port>` 主服务 / `net-exporter` sidecar），路由在 `src/server.rs`，用例编排与缓存单飞在 `src/app.rs`，纯领域在 `src/notices.rs` / `src/preferences.rs` / `src/storage.rs`，IO 在 `src/procfs.rs` / `src/thermal.rs` / `src/host_sidecar.rs` / `src/tools_center.rs` / `src/docker.rs` / `src/http_client.rs`，HTTP 解析与响应在 `src/http_core.rs`；Rust 默认不使用第三方异步运行时，每连接一线程，Unix socket 相关代码仅在 `cfg(unix)` 编译（Windows 本地 `cargo test` 会跳过相关用例，Linux CI 全量运行）。前端阈值/上限/校验正则仍以 `public/shared/contract.mjs` 为前端唯一真源，Rust 侧 `src/notices.rs`（提醒阈值）、`src/preferences.rs`（上限 200/正则等价校验）、`src/http_core.rs`（4096 字节）与之逐项镜像且必须同步修改；4 个写接口统一走 `src/app.rs` 的 `ignore_notice/restore_notices/hide_docker/unhide_docker` 并在成功写入后调用 `invalidate_metrics()`；前端为 `public/js/` 原生 ESM（入口 `js/main.js`，`public/app.js` 已删除），静态服务仅白名单 `/js/*.js`、`/shared/*.mjs`。改动后须通过 `cargo test`、`npm run check`（`scripts/check.mjs` 逐文件语法检查）与 `npm test`（前端纯函数视图单测）。

## 约定

- 注释、UI、文档全部中文；模块/变量命名英文。
- 敏感信息（密码、Cookie、AI 令牌、真实内网地址细节）不入库；部署路径文档用 `<占位>`。
- 数据目录（`data/`、`ignored-notices.json`）与日志不入库。
- 改真源时，**同一个提交**带上所有引用它的文档；同一命令、清单、报错表只允许一个权威位置（文档校验见 [docs/usage.md](docs/usage.md)，架构细则见 [docs/architecture.md](docs/architecture.md)）。
- 未验证的内容不写进正文；确需提及就标「暂未验证」；`docs/_generated/` 由生成器产出，不要手改。

## 常用命令

```bash
python3 tools/repo-kit/check_repo.py --root .
python3 tools/repo-kit/generate.py --root . --check
pwsh tools/update-repo-kit.ps1 -Check
cargo test        # Rust 领域单测 + 黑盒集成测试（Unix socket 用例在 Windows 跳过）
cargo run --release -- 8100   # 本地启动主服务（public 目录由仓库根推导）
npm run check     # 前端静态脚本语法校验（scripts/check.mjs）
npm test          # 前端纯函数视图单测（docker-view / more-view）
curl http://127.0.0.1:8100/health
```

## 当前规模

- 页面：3（critical=0）
- 按 type：explanation=1, how-to=1, reference=1
- 词表版本：2.10.0

## 边界

机器只保结构、链接、真源与新鲜度；语义正确性靠人审。不要把本文件写成第二本规范。
