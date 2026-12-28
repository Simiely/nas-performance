import test from "node:test";
import assert from "node:assert/strict";
import { classifyTools, groupTools, toolsCountLabel } from "../public/js/views/more-view.js";

const item = (type, status = "") => ({ id: type + "-" + status, type, status });

test("tools view: 已部署工具按静态 / 服务分类统计", () => {
  assert.deepEqual(
    classifyTools({ available: true, items: [item("app", "running"), item("app", "stopped"), item("static", "static")] }),
    { staticCount: 1, serviceCount: 2 },
  );
  assert.deepEqual(
    classifyTools({ available: true, items: [item("app", "running"), item("app", "running")] }),
    { staticCount: 0, serviceCount: 2 },
  );
  assert.deepEqual(
    classifyTools({ available: true, items: [item("static", "static"), item("static", "static"), item("app", "paused")] }),
    { staticCount: 2, serviceCount: 1 },
  );
});

test("tools view: 外部链接不计入静态/服务，状态兜底 static 归静态", () => {
  assert.deepEqual(
    classifyTools({ available: true, items: [item("link", "link"), item("", "static"), item("unknown", "unknown")] }),
    { staticCount: 1, serviceCount: 0 },
  );
  assert.deepEqual(
    classifyTools({ available: false, items: [item("app")] }),
    { staticCount: null, serviceCount: null },
  );
  assert.deepEqual(classifyTools(null), { staticCount: null, serviceCount: null });
});

test("tools view: 分组排序为服务在前、静态在后、外部链接最后", () => {
  const link = { id: "docs", type: "link", status: "link", url: "https://example.com" };
  const g = groupTools({ available: true, items: [item("static", "static"), link, item("app", "running"), item("app", "stopped"), item("", "static")] });
  assert.deepEqual(g.services.map((t) => t.id), ["app-running", "app-stopped"]);
  assert.deepEqual(g.statics.map((t) => t.id), ["static-static", "-static"]);
  assert.deepEqual(g.others.map((t) => t.id), ["docs"]);
  assert.equal(groupTools(null), null);
  assert.equal(groupTools({ available: false, items: [item("app", "running")] }), null);
  assert.deepEqual(groupTools({ available: true, items: [null, "bad", item("app", "running")] }).services.map((t) => t.id), ["app-running"]);
});

test("tools view: 卡片摘要与无障碍文案（服务在前）", () => {
  assert.equal(toolsCountLabel(1, 3), "服务 3 · 静态 1");
  assert.equal(toolsCountLabel(0, 0), "服务 0 · 静态 0");
  assert.equal(toolsCountLabel(null, null), "工具列表不可用");
});
