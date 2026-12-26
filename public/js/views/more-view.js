// 已部署工具卡片的纯函数视图模型（无 DOM，可 Node 单测）
// Tools Center 工具类型：app（托管进程/带服务）、static（静态站点，无进程无端口）、link（外部链接，不计入已部署工具）
export function classifyTools(tools) {
  if (!tools || tools.available === false) return { staticCount: null, serviceCount: null };
  const items = Array.isArray(tools.items) ? tools.items : [];
  let staticCount = 0;
  let serviceCount = 0;
  for (const t of items) {
    if (!t || typeof t !== "object") continue;
    if (t.type === "static" || t.status === "static") staticCount += 1;
    else if (t.type === "app") serviceCount += 1;
  }
  return { staticCount, serviceCount };
}

export function toolsCountLabel(staticCount, serviceCount) {
  if (staticCount === null || serviceCount === null) return "工具列表不可用";
  return `静态 ${staticCount} · 服务 ${serviceCount}`;
}
