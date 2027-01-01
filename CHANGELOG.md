## v2.0.0 — 2027-01-01

### 后端整体迁移为 Rust 原生单体二进制（移除 Node 运行时依赖）

- **Rust 重写**：`server.mjs`、`src/**/*.mjs`、`net-exporter.mjs` 整体替换为 Rust crate（`src/main.rs` 入口 + `src/server.rs` / `src/app.rs` / `src/notices.rs` / `src/preferences.rs` / `src/storage.rs` / `src/procfs.rs` / `src/thermal.rs` / `src/host_sidecar.rs` / `src/tools_center.rs` / `src/docker.rs` / `src/http_core.rs` / `src/http_client.rs` / `src/exporter.rs` / `src/config.rs` / `src/util.rs`），仅依赖 `serde_json` 与 `libc`，可静态交叉编译 `x86_64-unknown-linux-musl` 为 `bin/nas-performance`。
- **sidecar 合入同一二进制**：`nas-net-collector` compose entrypoint 改为 `/app/tools/nas-performance/bin/nas-performance net-exporter`（`/health`、`/net`、`/disks` Unix socket 协议与错误文案保持不变）；`manifest.json` 升级为 `runtime: rust` / `entry: bin/nas-performance` / `version: 2.0.0`，`ai.read` 数据源与端口 8100 不变。
- **契约与行为对拍**：`/api/metrics`、`/api/storage`、4 个写接口（忽略/恢复提醒、隐藏/恢复容器）、4096 字节请求体上限、跨站 403、静态白名单与 SHA-256 ETag/304/HEAD、指标 500ms 代际缓存、外挂盘 `STORAGE_CACHE_MS` 单飞 TTL 与失败不缓存、Docker 4 并发 stats 与快照差值、温度/提醒阈值全部保留；`system.node` 固定为 `null` 保留字段兼容，其余字段不变。
- **测试**：Rust 领域单测 + `tests/integration.rs` 黑盒集成测试（mock Unix sidecar / Tools Center / Docker 代理、缓存单飞 TTL、静态协商缓存、请求边界与跨站拒绝）；原 Node 后端测试文件删除，保留前端纯函数视图单测 `test/docker-view.test.mjs` 与 `test/more-view.test.mjs`；CI 增加 `cargo test --locked --all-targets`。
- **文档**：同步 README / AGENTS / schema/agents.template / DEVELOPMENT / docs/architecture / docs/usage / CHANGELOG。

## v1.8.8 — 2026-12-28

### 桌面端已部署工具整行展开卡片，服务在前、静态在后

- **桌面端整行展开**：`>960px` 隐藏 `.status-grid` 内的 `#moreTile`，在状态区下方新增整行一张 `#toolsExpanded` 卡片，标题旁显示「在线 N / M」，卡片内分组列出全部 Tools Center 工具入口（服务在前、静态在后，外部链接/未知类型归「其他」最后），工具行保持可点击直达链接、状态胶囊与 44px+ 触控高度；≤960px 保留原单格 `#moreTile` + 居中 `#moreSheet` 弹窗。
- **排序与计数统一**：`views/more-view.js` 新增 `isServiceTool()` / `isStaticTool()` / `groupTools()`，`groupTools` 返回 `services → statics → others`；`classifyTools()` 复用同一分组口径；摘要文案改为「服务 N · 静态 M」，移动端单格卡片同样按服务在前、静态在后显示，弹窗内工具列表按服务→静态→其他排序。
- **样式与测试**：桌面卡片分组网格 `repeat(auto-fill, minmax(240px, 1fr))`、工具行圆角浅底与悬停高亮；`test/more-view.test.mjs` 新增分组排序/异常输入测试并更新摘要断言成 19 项测试；`npm run check` 50 files OK、`npm test` 19/19 通过；Playwright 验证 320/360/390/768/960 保持单格+弹窗、961/1024/1440 显示整行卡片且无横向溢出/裁剪。

## v1.8.7 — 2026-12-28

### 运行时间的天与小时数字统一大号显示

- **小时数字升级为大号**：`public/index.html` 将运行时间拆为 `#uptimeHours` 与 `#uptimeHoursUnit`，`views/vitals.js` 将小时数值与「小时」单位分开渲染；天数和小时数字共用磁贴主字号，分钟保持小号辅助（`#uptimeRest`），`title` 仍保留完整「N 天 N小时M分」。
- **多断点防溢出**：桌面（42/34/24px）、≤720px（`clamp(25px, 8vw, 34px)` 起）、≤380px、≤340px 与新增 `721–960px` 四列窄磁贴区间逐级收紧；381–380px 补充 `.uptime-value` 字号覆盖，避免 `.tile-value` 38px 反向覆盖；分钟与单位最小 11px，保持 `tabular-nums`。
- **验证**：`npm run check` 50 files OK，`npm test` 18/18 通过；Playwright 以 1/86/999/1234 天 + 23 小时 59 分在 320/340/360/390/768/1024/1440 验证：天与小时主字号一致、所有子项不超出磁贴内边距、卡片宽高不变（移动 128/129.3px、窄桌面 145px）。

## v1.8.6 — 2026-12-27

### 运行时间增加分钟显示且不改变卡片尺寸

- `fmtUptimeParts` 新增 `minutes`，`views/vitals.js` 将运行时间渲染为「N天 N小时M分」，并同步 `title` 中的 `/proc/uptime` 详情。
- 运行时间磁贴保持原有高度与网格尺寸：3 位天数使用 `.is-long`、4 位及以上使用 `.is-xl` 逐级收紧字号；320/340/360/390/768/1024/1440 与 1/86/999/1234 天场景验证无横向溢出、无裁剪、卡片高度不变（移动 128/129.3px、桌面 145px）。
- `test/domain.test.mjs` 更新运行时间格式化断言，覆盖 0 天 23 小时 59 分与空值；`npm run check` 50 files OK，`npm test` 18/18 通过。

## v1.8.5 — 2026-12-26

### AI 只读数据源声明（manifest.ai）

- `manifest.json` 新增 `ai: { version: 1, read: [...] }`：声明 `metrics`（`/api/metrics`，json，系统实时指标）与 `storage`（`/api/storage`，json，外挂硬盘容量）两个只读数据源，供 Tools Center 的 `list_tools.dataSources` / `read_tool_data` 与 MCP `tc://tools/nas-performance/data/<source>` 读取。
- 不新增任何业务接口、不改变现有响应结构与页面行为；平台只读执行器固定 GET `127.0.0.1:<端口>`，禁重定向、5 秒超时、512KB 上限、不转发令牌。
- README 补充 AI 只读数据源说明；`npm run check` / `npm test` 回归通过。

## v1.8.4 — 2026-12-26

### Docker 弹层去掉底部灰色说明、排序改为分段控件

- **移除弹窗底部「UI 补充信息」**：删除 `#dockerNote`（`.panel-note`）及 `public/js/views/docker-view.js` 返回的 `noteText` / `hiddenSuffix` / `missingStats`，`docker.js` 里两处 `setText($("dockerNote"))` 一并删除；只读代理口径说明只在展开「已隐藏 N」列表时以提示文案出现。
- **排序控件改 Apple HIG 暗色分段控件**：`<select id="dockerSort">` 替换为 `.sort-seg`（`role="radiogroup"`，4 个 `input[type=radio]` 隐藏 + `span` 高亮，异常优先 / CPU / 内存 / 名称），支持点击、方向键切换与 `localStorage` 持久化；`docker.js` 新增 `syncDockerSort(available)` 同步选中与禁用态，代理不可用时四段 0.45 透明度禁用；`:focus-visible` 青绿描边作用在 radio 上。
- **窄屏触控 ≥44×44px**：≤380px 时 `.sort-seg{flex:1 1 100%}`、`.sort-seg-item{flex:1 1 0}`（font 11.5px、padding 0 6px），四段等宽占满一行、「已隐藏 N」换到下一行右对齐，320/340/360 每段实测 60.5/65.5/70.5px 宽、44px 高；390 及以上单行高 50px；`.sort-seg-item span` 加 `min-width: 44px; flex: 1 1 auto`，确保 Windows 真实字体下「CPU」段也 ≥44px 宽。
- **版本与文档**：版本号 1.8.4；同步 README / AGENTS / schema 模板 / DEVELOPMENT / docs/architecture；`npm run check` 50 files OK，`npm test` 18/18 通过；Playwright Mock 320/340/360/390/768/1024/1440 无横向溢出、无 <11px 文本、无小触控目标、无 JS 报错，排序点击/方向键/刷新持久化、隐藏列表展开/恢复与遮罩关闭均验证；代理不可用时四段 radio 全部禁用。

## v1.8.3 — 2026-12-26

### 手机端顶部收紧：只保留一层导航高度

- **去掉导航栏与首排卡片之间的空带**：≤720px 时 `.topbar` 下边距由 8px 改为 0，`.shell` 顶部不再叠加额外间距，首排核心磁贴紧接 44px 导航栏（390px 下磁贴 y 由 52 变为 44）；导航栏仍保持 44px 与全部 ≥44×44px 触控目标。
- **安全区只在主屏幕独立 Web App 生效**：移动端默认 `.topbar` 高 44px、无 `padding-top`，`.shell` 底部 24px；仅在 `@media (max-width:720px) and (display-mode: standalone)` 下才叠加 `env(safe-area-inset-top)` 与底部安全区，避免普通浏览器/应用内 WebView 已经避开系统栏后又额外多出一层安全区空白。
- **版本与文档**：版本号 1.8.3；同步 README / AGENTS / schema 模板 / DEVELOPMENT / docs/architecture；`npm run check` 50 files OK，`npm test` 18/18 通过；Playwright 320/360/390/768/1024/1440 无溢出/裁剪/小触控目标，移动端顶部到首张卡片为 44px，卡片等高等宽关系不变。

## v1.8.2 — 2026-12-26

### 已部署工具卡片分为静态 / 服务两列大号数字

- **单格卡片内分类计数**：「已部署工具」卡片保持一个方块，摘要改为「静态 / 服务」两列大号数字：`type === "static"`（或状态 `static`）计入静态，`type === "app"` 计入服务，`link` 外部链接不计入；桌面 34px、≤720px 32px、≤380px 30px，工具列表不可用时两列显示 `--`，无障碍文案为「工具列表不可用」。
- **纯函数视图模型 + 单测**：新增 `public/js/views/more-view.js`（`classifyTools()` / `toolsCountLabel()`）与 `test/more-view.test.mjs`，覆盖混合分类、仅服务、外部链接排除、不可用兜底与摘要文案；`renderToolsCard()` 用 `setText`/`setAttr` 更新计数与 `aria-label`，不再重写 `#moreSummary` 子节点。
- **版本与文档**：版本号 1.8.2；同步 README / AGENTS / schema 模板 / DEVELOPMENT / docs/architecture；`npm run check` 50 files OK，`npm test` 18/18 通过；Playwright 320/360/390/768/1024/1440 无溢出/裁剪/小触控目标，数字列无截断，卡片与温度卡等高。

## v1.8.1 — 2026-12-26

### 底部「已部署工具」卡片与弹窗精简

- **卡片与弹窗只展示 Tools Center 工具**：底部「更多信息」卡片更名为「已部署工具」，摘要只保留单行 `工具 x/y`（工具列表不可用时显示「工具列表不可用」），不再拼接「硬盘 N 块健康」；`#moreSheet` 移除「运行环境」子卡（处理器、核心/负载、运行时、内存视图、硬盘 SMART）与 `.more-grid` 两栏布局，只保留单张全宽 `.tools-card` 工具列表，弹窗最大宽收紧为 560px。
- **删除重复数据通道**：移除 `renderMoreInfo()` 与 `render.js` 中的调用；删除 `state.storageSummary`、`views/disks.js` 中 `updateMoreSummary` 耦合与摘要赋值；清理未使用的 `.more-grid`、`.kv` 及相关响应式样式。
- **文档与测试**：同步更新 README / AGENTS / schema 模板 / DEVELOPMENT / docs/architecture；`npm run check` 48 files OK，`npm test` 15/15 通过；Playwright Mock 复验 320/360/390/768/1024/1440 无溢出/裁剪/小触控目标，弹窗仅含 1 张工具子卡且居中。

## v1.8.0 — 2026-12-26

### 按《The Pragmatic Programmer》第二轮优化：缓存协商、采集单飞、DOM 最小更新与 UI 细节

- **HTTP 静态资源协商缓存**：`src/http/static.mjs` 增加进程内文件缓存（按绝对路径 + `mtimeMs + size` 失效）、SHA-256 强 ETag、`Last-Modified`、`Cache-Control: no-cache`（替代 `no-store`）、`Content-Length`、`If-None-Match`（含 `W/` 与 `*`）304 响应与 HEAD 支持，保留白名单与防目录穿越校验。
- **请求边界加固**：`src/http/http-utils.mjs` 的 `readJsonBody` 改为分块字符串收集、字节上限 400 与统一监听清理，超限时排空请求流后返回 JSON 400 而非重置连接；`src/http/handler.mjs` 删除字符串匹配式错误分派，统一按 `AppError` 状态/消息响应，未知异常只记日志并对外返回通用 500；POST 校验 `Sec-Fetch-Site: cross-site` 返回 403（`/api/notices/restore` 不要求请求体，继续忽略空体/非法体以保持兼容）。
- **指标缓存代际与系统快照**：`metrics-service` 缓存加入 `generation` 防御性代际令牌（失效时递增并清空，旧 promise 不写入新代缓存）；进入采集时一次性读取 `os.cpus()` 与 `os.loadavg()` 快照供 CPU / system 复用，避免重复调用；说明：Node 单线程下原缓存失效后同步区段内不会插入新 POST，因此旧 promise 读到旧偏好并非已复现竞态，代际令牌属于防御性加固。
- **外挂硬盘短 TTL 单飞**：`config.mjs` 新增 `STORAGE_CACHE_MS`（默认 5000，`0` 禁用）；`host-sidecar.readStorage()` 对 `/disks` 并发请求共享同一 in-flight promise 并短 TTL 缓存，`/api/storage` 与 `/api/metrics` 共享结果；采集器整体不可用时不缓存，恢复后下一次请求立即可见，部分盘失败仍缓存短 TTL。
- **前端轮询 DOM 最小更新与中止**：`runtime.js` 增加 `AbortController`，暂停/进入后台立即中止在途请求并在解析后丢弃已暂停/后台的响应；`store.js` 与各视图按结构/内容签名守卫重建，Docker 列表结构不变时只 patch 变化的指标 HTML、标题与按钮类，保留长按/焦点/点击状态；新增 `views/docker-view.js` 纯函数模块（隐藏名归一、状态文案、指标 HTML、排序、行标题、视图摘要），可 Node 单测；`renderTools` 与温度传感器按签名避免重复 innerHTML；新增 `dom.setText/setAttr`。
- **UI 细节修复（全面 Playwright 审核后）**：1024 窄桌面四列收紧网络卡内边距并禁止 `.net-label` 换行、隐藏硬盘路径、温度只展示前 2 个传感器，消除标签换行与裁剪；≤960px 隐藏 Docker 标签 `.tile-label-extra` 解决 768 标签截断；「更多信息」卡摘要紧接标题、「点击查看」锚定底部；≤380px 硬盘副文案切换紧凑格式（如 `7.28 TB / 14.6 TB`）避免 320 截断；核心指标网格 `grid-auto-rows: 1fr` 统一手机两行高度；`.icon-btn[hidden]{display:none}` 修复不支持全屏时按钮隐藏；弹层打开对 `.topbar` / `.shell` 设置 `inert` + `aria-hidden`，趋势/弹层触发按钮同步 `aria-expanded`；清理未使用的 `.thin` / `.tiny-row` / `.tools-count` 样式与过时注释。
- **测试与文档**：新增 `test/http.test.mjs`（ETag/304、HEAD、404、405、非法 JSON、超大请求体、跨站 403、通用 500）、`test/storage-cache.test.mjs`（并发单飞、TTL、采集器失败不缓存）、`test/docker-view.test.mjs`（Docker 视图纯函数与全部隐藏/隐藏停止容器口径）；`test/api.test.mjs` 显式设置 `STORAGE_CACHE_MS=0` 保留时序断言；`npm test` 由 7 项增至 15 项。同步更新 README / DEVELOPMENT / docs/architecture / AGENTS 与版本号 1.8.0。

### 测试

- `npm run check`、`npm test` 15/15 通过；`repo-kit check_repo` / `generate --check` 通过。
- Playwright Mock 审核：320/360/390/768/1024/1440 无横向溢出/裁剪、无 <11px 文本、无 <44px 触控目标、无页面 JS 错误；四个弹层 390/1440 居中且无内部横向溢出；交互验收通过（提醒忽略/恢复、CPU/内存趋势、Docker 长按隐藏与恢复、暂停/继续）。
- Playwright 动态验收：暂停时在途延迟响应不渲染（恢复后立即渲染最新值）；Docker 行指标变化时行节点保留、仅指标 HTML 更新；无变化轮询时温度传感器与工具行节点保留。

## v1.7.0 — 2026-12-26

### 按《The Pragmatic Programmer》重构为零依赖模块化单体

- **共享契约单一真源**：新增 `public/shared/contract.mjs`，集中 `THRESHOLDS`（状态胶囊 75/90 与提醒阈值 90/95 分轨）、`SEVERITY_ORDER`、`LIMITS`、`NOTICE_ID_RE`、`CONTAINER_NAME_RE`；服务端 `health-policy` / `preferences` / `http-utils` 与浏览器 `format` / `notices` / `disks` 共同引用，消除前后端重复阈值与魔法数字。
- **后端分层**：`server.mjs` 收敛为 10 行组合根（只装配 `createRequestHandler()` 并监听端口）；新增 `src/config.mjs`、纯领域层 `src/domain/{health-policy,preferences,storage}.mjs`、适配器层 `src/adapters/{procfs,fs-util,thermal,host-sidecar,tools-center,docker-proxy,preferences-store}.mjs`、应用层 `src/application/{metrics-service,preferences-service}.mjs`、HTTP 层 `src/http/{handler,http-utils,static}.mjs`；依赖方向固定为 `http → application → domain`，domain 无 IO。
- **统一缓存失效与持久化**：4 个写接口（忽略/恢复提醒、隐藏/显示容器）不再各自修改 `metricsCache.at = 0`，统一由 `preferences-service` 校验并调用 `invalidateMetricsCache()`；`json` 原子写与清洗集中在 `preferences-store`，重复代码消除。
- **前端 ESM 拆分**：删除 1,367 行 `public/app.js`，改为 `public/js/` 原生 ESM 模块（`main` / `runtime` / `render` / `api` / `store` / `format` / `ui` / `dialogs` / `chart` / `dom` / `icons` + `views/{vitals,network,disks,thermal,notices,docker,docker-actions,docker-gestures,more,trend}.js`）；`public/index.html` 改为 `<script type="module" src="js/main.js">`，静态服务新增 `/js/*.js` 与 `/public/shared/contract.mjs` 白名单及防目录穿越；页面 DOM id、CSS 类、交互与 `/api/*` JSON 字段保持不变。
- **测试与门禁**：新增 `scripts/check.mjs` 跨平台逐文件语法检查（44 个文件）；新增 `test/domain.test.mjs` 领域单测（共享契约阈值/前后端状态函数、偏好校验与上限、硬盘标签归一化、提醒阈值/严重级别/隐藏容器过滤），`npm test` 由 3 项增至 7 项全过；CI PR 路径过滤补充 `src/**`、`shared/**`、`scripts/**`。

### 测试

- `npm run check`（44 files OK）、`npm test` 7/7 通过（3 个黑盒集成测试保持原样 + 4 个领域单测）。
- Playwright Mock：320/360/390/768/1024/1440 布局断言与 2 个旧版验收脚本全部通过；新增交互验收覆盖提醒忽略/恢复、CPU/内存趋势弹窗、Docker 长按隐藏/恢复、暂停/继续，全程无页面错误。
- `repo-kit check_repo` / `generate --check` 通过。

# CHANGELOG

## v1.6.2 — 2026-12-26

### 外挂硬盘拆分为独立卡片，状态区卡片尺寸统一

- **一块硬盘一张卡片**：外挂硬盘不再合并在一张大卡里，`renderStorage()` 为每块宿主机外挂盘生成独立 `article.card.panel.disk-panel`（`#diskCards` 使用 `display: contents` 参与 `.status-grid` 布局），卡片标题为硬盘名称（`16T 外挂硬盘` / `4T 外挂硬盘`）、状态胶囊（健康 / 未加载 / 空间不足）、大号使用率、`已用 x / 共 y` 与独立容量条；失败盘单独标红显示原因，空态/读取失败显示单张占位卡。
- **桌面四列等宽**：`.shell` 与顶部栏最大宽扩至 1200px，`.status-grid` 桌面改为 `repeat(4, minmax(0, 1fr))`，网络使用 / 16T 硬盘 / 4T 硬盘 / 温度四张卡片同行等宽等高，「更多信息」与状态卡片同尺寸（不再是小方形），位于下一行左侧；`≤900px` 改为两列，网络使用整行，两块硬盘并排各占一格，温度与更多信息并排各占一格。
- **卡片高度统一**：状态区统一使用 `--status-card-h`（桌面 158px、≤720px 132px、≤380px 124px）并设置 `grid-auto-rows: 1fr` 令所有自动行等高（某行内容变高时更多信息所在行同步等高）；硬盘卡片直接插入 `#tempPanel` 前作为栅格子项，不套 `display: contents` 中间容器（避免语义节点从无障碍树移除），移动端硬盘卡隐藏路径与「剩余」副行以保持与温度/更多信息卡等高；≤720px 温度卡仍隐藏传感器胶囊，桌面保留。

### 测试

- `npm run check`、`npm test` 3/3 通过；`repo-kit check_repo` / `generate --check` 通过。
- Playwright Mock 验收：320/360/390 两块硬盘卡与温度/更多信息卡等宽等高（124/132px），桌面 768/1024/1440 网络/两块硬盘/温度同行等宽等高，更多信息卡与状态卡同尺寸；无横向溢出、无 <11px 文本、无卡片内文本溢出；更多信息居中弹窗正常。

## v1.6.1 — 2026-12-26

### 温度卡片单格布局

- **温度卡片改为单格**：`≤900px` 时 `.status-grid` 改为两列，网络使用与外挂硬盘各占整行，温度卡占左侧一格并与右侧「更多信息」方形卡片并排，不再跨两列占满整行；桌面端保持网络使用 / 外挂硬盘 / 温度三张等宽卡片同行，「更多信息」方形卡片位于下一行左侧。
- **移动端温度卡精简**：`≤720px` 隐藏 `#thermalSensors` 传感器胶囊，仅保留「温度」标题、状态胶囊、大号温度值与「最高 · N 个传感器」副文案；温度卡高度与「更多信息」方形卡片对齐（390px 下 132px，320px 下 124px）。传感器明细仍保留在卡片 `title` 与桌面端展示。

### 测试

- `npm run check`、`npm test` 3/3 通过。
- Playwright Mock 验收：390px 温度卡宽 174px、高 132px，与右侧 132×132「更多信息」卡同一行；320/360/390 温度卡均为半格宽且与更多信息卡等高并排；1440 桌面三张状态卡等宽同行、更多信息方形卡片位于下一行左侧；320/360/390/1440 无横向溢出、无 <11px 文本、无裁剪；弹窗居中与交互正常。

## v1.6.0 — 2026-12-26

### 布局与弹窗优化

- **所有弹窗统一改为居中弹窗**：通知、CPU/内存趋势、Docker 容器、更多信息四个弹层在移动端与桌面端都居中显示，毛玻璃遮罩 + 缩放淡入动画（`sheet-pop`），不再从底部升起；移动端四周保留 16px 边距、最大高度 82dvh、统一 22px 圆角，不再使用底部 sheet / 安全区贴底样式。
- **更多信息改为小方形卡片 + 弹窗**：移除主页面全宽「更多指标」折叠条；新增方形 `#moreTile`（桌面 168×168px，≤720px 132×132px，≤380px 124×124px），显示「更多信息」与两行摘要（`硬盘 N 块健康` / `工具 x/y`），点击打开居中 `#moreSheet` 弹窗展示运行环境与 Tools Center 工具；桌面端两个子卡等宽并排、≤720px 单列，内容超出时在 `.more-sheet-body` 内部滚动；支持遮罩、关闭按钮、Esc 关闭与焦点回退。
- **摘要文案精简**：更多信息方形卡片内摘要拆为「硬盘 N 块健康」与「工具 x/y」两行，避免窄卡片中换行截断；失败/空态同步缩短为「硬盘读取失败」「未发现硬盘」「硬盘 x/y 正常」。
- **部署侧清理**：NAS Tools Center 下线的「NAS 仪表盘风格方案」（`nas-style-demos`）静态页面不在本仓库内维护，本次部署时一并从工具目录移除。

### 测试

- `npm run check`、`npm test` 3/3 通过。
- Playwright Mock 验收：390/360/320/1440 无横向溢出、无 <11px 文本、无裁剪；更多信息卡在四种宽度均为正方形（132/124/124/168px），摘要包含「硬盘 2 块健康」「工具 2/2」；通知、趋势、Docker、更多信息四个弹层在 390×844 与 1440×900 均居中展示（含 `sheet-pop` 动画）；点击更多信息卡打开弹窗、内部点击不关闭、遮罩/Esc 关闭并恢复 `aria-expanded` 与 `sheet-open`；更多信息弹窗桌面两子卡等宽同行、移动端单列。

## v1.5.0 — 2026-12-26

### 布局与交互重构

- **所有卡片统一单格**：`.status-grid` 改为桌面三列等宽（网络使用 / 外挂硬盘 / 温度各占一格），≤900px 单列且顺序为网络 → 外挂硬盘 → 温度，外挂硬盘卡不再跨两列；「更多指标」中的运行环境与 Tools Center 工具在桌面改为两列各占一格（≤720px 单列），不再使用 `grid-column: 1 / -1` 跨列。
- **CPU / 内存趋势改为弹层**：移除主页面常驻趋势卡；CPU 与内存磁贴改为可点击按钮，点击后打开趋势弹层（移动端底部 sheet / 桌面居中 dialog），显示对应指标的当前值、平均/最高/最低、0/50/100% 轴、最近 60 个采样点折线与桌面悬停 tooltip；**点击弹层任意位置（图表内容或空白遮罩）即关闭**，同时支持 Esc 与焦点回退；弹层打开期间随 2 秒轮询实时更新曲线。
- **Docker 容器列表改为弹层**：移除主页面常驻 Docker 列表；点击 Docker 健康磁贴打开 Docker 容器弹层，保留运行数/总数、状态胶囊、排序（异常优先/CPU/内存/名称）、已隐藏列表恢复、长按/悬停隐藏按钮、`tools-center` 跳转与口径说明；点击遮罩、关闭按钮或按 Esc 关闭，弹层内部交互（排序、隐藏/恢复、点击行）不触发关闭；容器多时列表区域独立滚动。
- **可点击磁贴与无障碍**：CPU、内存、Docker 磁贴改用原生 `<button>`，带 `aria-haspopup="dialog"` / `aria-controls` 与随数据更新的 `aria-label`；弹层共享 `body.sheet-open` 滚动锁定与 Tab 焦点循环。移动端 Docker 磁贴标题显示为「Docker」，避免状态胶囊挤压导致标签截断。
- **说明**：两个新弹层与「值得注意」弹层共用 Apple HIG sheet 视觉与焦点管理；桌面端保留全宽「值得注意」按钮，移动端保留顶部栏铃铛入口。

### 测试

- Playwright Mock 验收：无主页面常驻趋势图/Docker 列表；390px 移动端顶部栏 44px、核心磁贴 y=52、网络 → 硬盘 → 温度顺序；点击 CPU/内存分别打开对应趋势弹层、内容与空白点击均关闭；点击 Docker 磁贴打开容器弹层、内部点击不关闭、遮罩关闭、隐藏/恢复后弹层状态胶囊与磁贴同步；320/360/390/1440 无横向溢出、无 <11px 文本；1440 桌面端网络/硬盘/温度三卡等宽同行，「更多指标」两个子卡等宽同行且不跨列。

## v1.4.0 — 2026-12-26

### 新增与布局优化

- **移动端顶部压缩**：≤720px 时顶部导航栏由 48px 压到 44px、下边距 12px→8px；原全宽「值得注意」整行卡片在移动端收进顶部栏铃铛图标按钮（保留数量徽标与按最高严重级别着色），点击仍打开同一底部弹层，首屏内容比原来上移约 70px；桌面端保留原全宽「值得注意」按钮。320px 宽度下品牌文字自动隐藏以容纳三个 44pt 图标按钮。
- **外挂硬盘卡移到网络使用下方**：`.status-grid` 改为统一网格，移动端顺序为「网络使用 → 外挂硬盘 → 温度」，桌面端保持「网络使用 / 温度」并排、外挂硬盘全宽整行在下；不再出现温度插在网络与硬盘之间。

### 修复

- **隐藏容器不再触发 Docker 黄色状态高亮与提醒**：Docker 健康状态胶囊只按未隐藏容器判定异常/检测中/未运行；隐藏的未运行容器不再显示黄色「N 未运行」，全部隐藏问题时胶囊显示绿色「健康」。卡片副文案的「N 未运行」、运行数/总数仍按全部容器统计并保留（非高亮计数）。
- **服务端提醒跳过隐藏容器**：`buildNotices()` 接收 `hiddenContainers` 并跳过隐藏容器的 `docker:stopped` / `docker:unhealthy` / `docker:restarting` / `docker:paused` 与统计失败提醒；`docker.total/running/stopped` 原始字段保持不变，恢复显示后提醒恢复。
- **隐藏列表说明同步**：提示改为「隐藏后不再计入异常高亮与提醒；总数与未运行计数仍按全部容器统计」。

### 测试

- `test/api.test.mjs` 新增 mock Docker 代理测试：隐藏两个已停止容器后对应 `docker:stopped:*` 提醒消失，而 `docker.total/running/stopped` 保持 3/1/2；恢复全部后提醒重新出现。
- Chromium Headless 验收：隐藏 2 个未运行容器时 Docker 状态胶囊为绿色「健康」而副文案仍显示「2 未运行」；全部显示后恢复黄色「2 未运行」；320/360/390/1440 无横向溢出、无 <11px 文本、无 JS 报错。

## v1.3.0 — 2026-12-26

### 新增与变更

- **硬盘卡改为宿主机外挂硬盘**：不再显示容器内 `/app/tools`、`/app/data` 两个目录；改为经只读 host sidecar 采集宿主机 `/mnt/usb*` 外挂盘挂载点，按实际容量显示「16T 外挂硬盘 `/mnt/usb2`」「4T 外挂硬盘 `/mnt/usb1`」及各自使用率、`已用 x / 共 y` 与容量条；标题改为「外挂硬盘」。
- **外挂盘采集扩展**：`net-exporter.mjs` 的 Unix socket 新增 `GET /disks`，读取 `/host/mnt` 下由 `/proc/self/mounts` 确认的 `usb*` 挂载点；未挂载的同名目录返回 `ok:false / 未挂载`，内部盘（如 `/mnt/locadocker`）自动忽略；`nas-net-collector` 需只读挂载 `/mnt:/host/mnt:ro`。
- **提醒口径同步**：`/api/metrics` 的 `storage[]` 改由外挂盘列表生成，`storage:unavailable:<key>` / `storage:high:<key>` 对应外挂盘（如 `usb2` / `usb1`）；采集器不可用时返回外挂硬盘读取失败项，不回退到容器目录。
- **容量只在打开页面读取一次**：`GET /api/storage` 每次调用实时读取外挂盘容量，页面仅在初始化请求一次，不随 2 秒轮询刷新；「更多指标」摘要更新为 `外挂硬盘 N 块健康 · 工具 x/y`。

### 接口与测试

- `GET /api/storage` 返回 `storage[]` 字段不变：`{key,label,path,ok,totalBytes,usedBytes,freeBytes,usagePct,error?}`；外挂盘 `key` 为挂载点目录名（`usb2`、`usb1`），`label` 按容量生成（`16T 外挂硬盘` / `4T 外挂硬盘`）。
- `test/api.test.mjs`：覆盖 `/api/storage` 仅返回外挂盘、标签/路径/容量字段、部分未挂载生成 `storage:unavailable:usb1`、采集器不可用回退为 `host` 失败项；新增 `net-exporter.mjs` 外挂盘发现/内部盘过滤/未挂载目录单测。
- Chromium Headless 验收：320/360/390/1440 无横向溢出、无 <11px 文本；外挂硬盘卡两行（16T/4T）显示正常，不出现「工具目录/数据目录」，`/api/storage` 打开页面仅 1 次请求；未挂载/采集器失败态显示「部分异常/加载失败」与错误原因。

## v1.2.0 — 2026-12-26

### 新增与变更

- **硬盘卡改为按挂载点展示健康与占用**：顶部「硬盘」状态胶囊在所有挂载点正常时显示「健康」（任一失败显示「部分异常 / 加载失败」）；每个挂载点单独一行显示名称（工具目录 / 数据目录）、容器内路径（`/app/tools`、`/app/data`）、使用率大号百分比、`已用 x / 共 y` 与独立容量条；挂载失败时该行标红并显示「未加载」与错误原因。桌面端两列并排、移动端上下堆叠。
- **硬盘容量只读取一次**：新增 `GET /api/storage`，页面每次打开只请求一次并渲染硬盘卡，不再随 2 秒 `/api/metrics` 轮询刷新；`/api/metrics` 仍保留 `storage[]` 供挂载异常提醒使用。
- **Docker 隐藏按钮改为长按才显示**：容器行尾眼睛按钮平时隐藏（不占位、不干扰列表）；触屏长按容器行约 0.46 秒（或桌面鼠标悬停 / 键盘聚焦）展开 44×44 按钮，点击外部收起；长按后抬手不会误触 `tools-center` 跳转，并禁用容器行系统长按菜单。隐藏/恢复、排序与健康统计口径不变。
- **「更多指标」精简**：移除与硬盘卡重复的「存储挂载」子卡，只保留运行环境与 Tools Center 工具；摘要行显示 `硬盘 N 个挂载点健康 · 工具 x/y`。

### 接口与测试

- 新增 `GET /api/storage` → `{"ok":true,"ts":...,"storage":[{key,label,path,ok,totalBytes,usedBytes,freeBytes,usagePct}]}`；`storage[].label` 改为纯名称（`工具目录` / `数据目录`），路径由 `path` 字段提供。
- `test/api.test.mjs`：新增 `/api/storage` 结构断言（挂载点独立返回名称/路径/容量字段）与挂载失败时 `/api/storage` 立即反映 `tools.ok=false` 的断言。
- Chromium Headless 验收：320/360/390/1440 无横向溢出、无 <11px 文本；硬盘卡两挂载点健康显示与 `已用/共` 文案正确，5.2 秒内 `/api/storage` 仅 1 次请求而 `/api/metrics` 正常轮询；短按不展开隐藏按钮、触摸长按 0.9 秒展开且不跳转、点击眼睛隐藏后列表移除且 Docker 健康总数仍为 4；桌面悬停展开；挂载失败行展示「未加载」与错误原因。

## v1.1.0 — 2026-12-26

### 新增与变更

- **页面顶部「值得注意」按钮与弹层**：移除页面底部常驻「注意事项」；提醒改为顶部全宽按钮 + 数量徽标，点击打开详情弹层（移动端底部 sheet / 桌面居中 dialog，支持 Esc、遮罩关闭、焦点循环与焦点回退、背景滚动锁定）。单条忽略后按钮与弹层数字即时减少；弹层底部显示已忽略数量并支持恢复已忽略。
- **Docker 容器排序与隐藏**：容器列表支持「异常优先 / CPU 占用 / 内存占用 / 名称」排序（`localStorage` 记忆）；每个容器行尾提供 44×44 眼睛按钮隐藏容器，工具栏「已隐藏 N」可展开并逐个显示或全部显示。隐藏列表持久化到 `/app/data/hidden-containers.json`，只影响列表展示，不影响 Docker 健康统计与提醒。
- **CPU / 内存趋势图前移**：`.main-grid` 中趋势图排在 Docker 容器列表之前，≤900px 单列时也先显示趋势图。
- **硬盘加载状态卡**：新增全宽紧凑卡片展示 `/app/tools`、`/app/data` 挂载点是否加载成功（`storage[].ok`）与容量使用；`ok=false` 时显示「部分异常/加载失败」并生成稳定提醒 `storage:unavailable:<key>`。SMART 仍明确显示「需宿主权限」。
- **运行时间显示优化**：只显示天 + 小时，天数以大号数字（移动自适应 `clamp(30px, 10.2vw, 42px)`）呈现，移除分钟和秒。
- **更多指标**：存储子卡改为挂载明细列表（各挂载点加载状态与使用率）。

### 接口与持久化

- 新增 `POST /api/docker/hide`（body `{"name":"..."}`）与 `POST /api/docker/unhide`（body `{"name":"..."}` 或 `{"all":true}`）；容器名校验、去重、最多 200 个，原子写入 `DATA_DIR/hidden-containers.json`。
- `/api/metrics` 新增 `hiddenContainers` 数组；`/api/metrics` 写缓存清理由隐藏/恢复接口触发。
- 挂载失败提醒使用稳定 ID `storage:unavailable:<key>`，与容量阈值提醒 `storage:high:<key>` 区分。

### 测试与验收

- `test/api.test.mjs`：新增存储挂载 `ok=true` 断言、挂载失败 `storage:unavailable:tools` 提醒断言，以及容器隐藏校验/去重/持久化/单个恢复/全部恢复测试。
- Chromium Headless 自动化验收：390/360/320/1440 宽度无横向溢出、无 <11px 文本；提醒弹层打开/忽略数字 3→2/恢复 3、Esc 关闭；Docker 排序四种模式首项符合预期；隐藏 redis 后总数仍为 6、已隐藏 1、单个恢复与全部恢复正常；0 条提醒与全部容器隐藏空态无 JS 报错。

## v1.0.0 — 2026-12-26

### 新增

- **NAS 性能监控仪表盘**：Tools Center 托管 `app` 工具，Node.js ≥ 18、原生 ESM、零第三方依赖；`manifest.json` 声明 `runtime: node`、`entry: server.mjs`、端口 `8100`、健康检查 `/health`。
- **Apple HIG 暗色 Graphite 界面**：系统字体、材质分组卡片、连续圆角、语义状态色、等宽数字；手机优先，390/360/320 与 1440 宽度无溢出、无裁剪、无小于 11px 文本。
- **核心指标置顶**：运行时间、CPU、内存、Docker 健康度四磁贴；Docker 全容器列表（状态/健康、CPU 整机占比、内存占用/上限）经只读 socket proxy 采集，`one-shot=1` + 4 并发 + 快照差值避免默认 stats 双采样超时。
- **WAN 网络采集**：`net-exporter.mjs` 以 host 网络只读 sidecar 读取宿主路由器默认路由接口（如 `eth0`）`/proc/net/dev`，经共享数据卷 Unix socket 提供 WAN 下行/上行实时速率与累计字节；不再将容器网卡误当整机 WAN。
- **温度卡**：读取容器可见 thermal/hwmon 最高温度与传感器分组；不可用时明确占位说明。
- **「值得注意」提醒**：聚合 Docker/Tools Center/WAN/温度/资源阈值等异常与信息；单条可忽略并持久化到 `/app/data/ignored-notices.json`，支持一键「恢复已忽略」。
- **按需采样与能效**：页面未打开/关闭/后台时不请求指标；后端无后台定时采样；前台每 2 秒轮询，500ms 缓存合并并发。
- **Tools Center 集成**：工具列表可点击直达 `/tool/<id>/`；端口 `8100` 登记于 tools-center `docs/ports.md`。

### 文档与仓库规范

- 按 knowledge-base 单项目规范 v3.0.0（repo-kit `2.10.0`，`monorepo` profile）建立四件套：`README.md`、`AGENTS.md`、`DEVELOPMENT.md`、`CHANGELOG.md`。
- 新增 `docs/index.md`、`docs/usage.md`、`docs/architecture.md`、`docs/_template.md` 与生成索引；原 `ARCHITECTURE.md` 迁入 `docs/architecture.md` 并补齐 frontmatter。
- 安装机器层：`tools/repo-kit/check_repo.py`、`tools/repo-kit/generate.py`、`tools/update-repo-kit.ps1`、`schema/taxonomy.json`、`schema/sources.json`、`schema/kit.lock.json`、`schema/agents.template.md`；CI 校验文档契约、链接、生成物与版本锁，并运行 `npm run check` / `npm test`。

### 测试与验收

- `test/api.test.mjs`：验证健康检查、指标字段、WAN socket 采集、提醒忽略/恢复与持久化。
- `npm run check`、`npm test`、`python3 tools/repo-kit/check_repo.py --root .`、`python3 tools/repo-kit/generate.py --root . --check` 与 `KIT LOCK` 校验通过。