import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";

const DIR = path.resolve("advanced/ignorance.knowledge-graphs");
const read = (file) => fs.readFileSync(path.join(DIR, file), "utf8");
const source = read("index/graph-ai.js");
const constant = (pattern) => Number(source.match(pattern)?.[1]);

test("README 披露本地索引与模型发送范围，数量与源码一致", () => {
  const readme = read("README.md");
  assert.match(readme, /## 本地索引与缓存/);
  assert.match(readme, /尚未保存的文本/);
  assert.doesNotMatch(readme, /no `network` permission/);
  assert.match(readme, new RegExp(`最多 ${constant(/headings\.slice\(0, (\d+)\)/)} 个小节标题`));
  assert.match(readme, new RegExp(`最多 ${constant(/const CANDIDATES = (\d+)/)} 篇候选笔记`));
  assert.match(readme, new RegExp(`最多 ${constant(/request\.sources\) \? request\.sources : \[\]\)\.slice\(0, (\d+)\)/)} 篇引用`));
  assert.match(readme, new RegExp(`最多 ${constant(/similarNames\(records, name, limit = (\d+)\)/)} 篇候选笔记`));
  assert.match(readme, new RegExp(`每篇最多 ${constant(/note\.tags\.slice\(0, (\d+)\)/)} 个标签`));
});

test("模型设置说明写明未保存文本与断链发送范围", () => {
  const manifest = JSON.parse(read("typora-extension.json"));
  const text = manifest.contributes.configuration.properties.graphAi.description;
  assert.match(text, /未保存/);
  assert.match(text, /断链/);
  assert.equal(manifest.contributes.configuration.properties.graphAi.default, false);
  assert.deepEqual(manifest.permissions, { workspace: "read", document: "read", ai: true });
});

test("vendor 登记文件与 js-yaml 实际哈希一致", () => {
  const vendor = JSON.parse(read(".typora/vendor.json"));
  const entry = vendor["vendor/js-yaml.js"];
  assert.equal(entry.from, "npm:js-yaml@4.3.2/dist/js-yaml.js");
  const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(DIR, "vendor/js-yaml.js"))).digest("hex");
  assert.equal(hash, entry.sha256);
});
