#!/usr/bin/env node
// Extract the CHANGELOG.md section for a version and write the GitHub Release body.
// Usage: node scripts/release-notes.mjs <version> [output.md]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const rawVersion = (process.argv[2] || "").replace(/^v/, "").trim();
const outPath = path.resolve(process.cwd(), process.argv[3] || "release-body.md");
if (!/^\d+\.\d+\.\d+/.test(rawVersion)) {
  console.error("usage: release-notes.mjs <version> [output.md]");
  process.exit(1);
}
const changelogPath = path.join(ROOT, "CHANGELOG.md");
const lines = fs.readFileSync(changelogPath, "utf8").split(/\r?\n/);
let start = -1;
for (let i = 0; i < lines.length; i++) {
  const m = lines[i].match(/^##\s+\[?v?([0-9]+\.[0-9]+\.[0-9]+[^\s\]]*)/);
  if (m && m[1] === rawVersion) {
    start = i;
    break;
  }
}
if (start < 0) {
  console.error(`未在 CHANGELOG.md 中找到版本 ${rawVersion} 的更新日志，请先补充 ## ${rawVersion} 段落`);
  process.exit(1);
}
let end = lines.length;
for (let i = start + 1; i < lines.length; i++) {
  if (/^##\s+/.test(lines[i])) {
    end = i;
    break;
  }
}
const section = lines.slice(start + 1, end).join("\n").trim();
if (!section) {
  console.error(`CHANGELOG.md 中版本 ${rawVersion} 的内容为空`);
  process.exit(1);
}
const body = `# 小宠 v${rawVersion}\n\n${section}\n\n---\n\n安装包：\n- macOS（universal）：\`小宠_${rawVersion}.dmg\`\n- Windows（x64）：\`小宠_${rawVersion}.msi\`\n`;
fs.writeFileSync(outPath, body, "utf8");
console.log(`release notes for v${rawVersion} written to ${outPath}`);
