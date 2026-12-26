# CHANGELOG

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