// 逐文件语法检查（跨平台，不依赖 shell glob）
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const targets = ["server.mjs", "net-exporter.mjs"];
function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full);
    else if (/\.(m?js)$/.test(ent.name)) targets.push(path.relative(root, full));
  }
}
for (const dir of ["src", "public/js", "public/shared", "test", "scripts"]) { const full = path.join(root, dir); if (fs.existsSync(full)) walk(full); }
let failed = 0;
for (const file of targets) {
  const r = spawnSync(process.execPath, ["--check", path.join(root, file)], { stdio: "inherit" });
  if (r.status !== 0) failed++;
}
if (failed) process.exit(1);
console.log(`[check] ${targets.length} files OK`);
