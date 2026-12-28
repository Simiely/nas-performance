// 已部署工具卡片的纯函数视图模型（无 DOM，可 Node 单测）
// Tools Center 工具类型：app（托管进程/带服务）、static（静态站点，无进程无端口）、link（外部链接，不计入已部署工具计数）
export function isServiceTool(t) {
  return !!(t && typeof t === "object" && t.type === "app");
}

export function isStaticTool(t) {
  return !!(t && typeof t === "object" && (t.type === "static" || t.status === "static"));
}

// 统一排序：服务在前、静态在后、其余（外部链接/未知类型）最后；不可用时返回 null 以便 UI 区分空列表与故障
export function groupTools(tools) {
  if (!tools || tools.available === false) return null;
  const items = Array.isArray(tools.items) ? tools.items : [];
  const services = [], statics = [], others = [];
  for (const t of items) {
    if (!t || typeof t !== "object") continue;
    if (isServiceTool(t)) services.push(t);
    else if (isStaticTool(t)) statics.push(t);
    else others.push(t);
  }
  return { services, statics, others };
}

export function classifyTools(tools) {
  const g = groupTools(tools);
  if (!g) return { staticCount: null, serviceCount: null };
  return { staticCount: g.statics.length, serviceCount: g.services.length };
}

export function toolsCountLabel(staticCount, serviceCount) {
  if (staticCount === null || serviceCount === null) return "工具列表不可用";
  return `服务 ${serviceCount} · 静态 ${staticCount}`;
}
