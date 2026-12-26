import fs from "node:fs";

export function safeRead(p) {
  try { return fs.readFileSync(p, "utf8"); } catch { return null; }
}

export function readDir(p) {
  try { return fs.readdirSync(p); } catch { return []; }
}
