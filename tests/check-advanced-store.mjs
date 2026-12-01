import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const MiB = 1024 * 1024;
const root = resolve(process.argv[2] ?? ".");
const source = resolve(root, "advanced/ignorance.advanced");
const output = resolve(root, "store/extensions/ignorance.advanced");
const storeImages = new Set(["cover.webp", "screenshot.webp"]);
const vendorEntries = ["LICENSE-lucide.txt", "katex", "lucide-icons.js", "package.json"];
const unsupportedPackages = /^(?:echarts|mermaid|@mermaid-js\/[^/]+)(?:\/|$)/i;
const unsupportedFiles = /(?:^|\/)(?:echarts|mermaid)(?:[.-][\w.-]+)?\.m?js$/i;
const dependencyFields = ["dependencies", "optionalDependencies", "peerDependencies", "bundledDependencies", "bundleDependencies"];
const scriptReferences = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*|<script\b[^>]*\bsrc\s*=\s*)["']([^"']+)["']/gi;

function inventory(base, { sourceTree = false } = {}) {
  assert(lstatSync(base).isDirectory(), `扩展目录不可用：${base}`);
  const files = new Map();
  function visit(dir) {
    for (const entry of readdirSync(resolve(base, dir), { withFileTypes: true })) {
      const name = dir ? `${dir}/${entry.name}` : entry.name;
      assert(!entry.isSymbolicLink(), `扩展含符号链接：${name}`);
      if (entry.name === ".DS_Store") {
        assert(sourceTree && entry.isFile(), `构建产物含 .DS_Store：${name}`);
        continue;
      }
      if (entry.isDirectory()) {
        visit(name);
        continue;
      }
      assert(entry.isFile(), `扩展含非普通文件：${name}`);
      const bytes = readFileSync(resolve(base, name));
      assert(bytes.length <= MiB, `扩展文件超过 1 MiB：${name}`);
      files.set(name, { size: bytes.length, hash: createHash("sha256").update(bytes).digest("hex") });
    }
  }
  visit("");
  return files;
}

function checkDependencies(files) {
  assert.deepEqual(readdirSync(resolve(output, "vendor")).sort(), vendorEntries, "vendor 内容变化，需要核对第三方依赖及许可证");
  for (const name of files.keys()) {
    assert(!unsupportedFiles.test(name), `构建产物含独立的 ECharts 或 Mermaid 脚本：${name}`);
    if (/(^|\/)package\.json$/.test(name)) {
      const pkg = JSON.parse(readFileSync(resolve(output, name), "utf8"));
      const dependencies = dependencyFields.flatMap((field) => {
        const value = pkg[field];
        return Array.isArray(value) ? value : Object.keys(value ?? {});
      });
      assert(![pkg.name ?? "", ...dependencies].some((item) => unsupportedPackages.test(item)), `引入了 ECharts 或 Mermaid 包：${name}`);
    }
    if (name.startsWith("vendor/") || !/\.(?:m?js|html)$/.test(name)) continue;
    const text = readFileSync(resolve(output, name), "utf8");
    for (const [, specifier] of text.matchAll(scriptReferences)) {
      assert(!unsupportedPackages.test(specifier), `引入了 ECharts 或 Mermaid 包：${name}`);
    }
  }
}

const expected = inventory(source, { sourceTree: true });
const actual = inventory(output);
assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort(), "构建产物与源码的文件清单不同");
for (const [name, entry] of actual) {
  assert.deepEqual(entry, expected.get(name), `构建文件内容与源码不同：${name}`);
}
const total = [...actual].reduce((sum, [name, { size }]) => sum + (storeImages.has(name) ? 0 : size), 0);
assert(total <= 5 * MiB, `扩展包超过 5 MiB：${total} 字节`);
checkDependencies(actual);

process.stdout.write("path\tbytes\tsha256\n");
for (const name of [...actual.keys()].sort()) {
  const { size, hash } = actual.get(name);
  process.stdout.write(`${name}\t${size}\t${hash}\n`);
}
console.error(`文件 ${actual.size} 个，扣除封面和截图后为 ${total} 字节，逐文件 SHA-256 一致`);
