// 索引边界探针：切换工作区、放弃未保存草稿、删除文件、外部新增文件、双窗口草稿隔离。
// 用内存中的合成工作区模拟 Typora API，只验证 vault-core 的索引逻辑，不代表 Typora 宿主表现。
// 文件列表核对间隔设为 0，实际插件按 5 秒间隔核对。
// 用法：node scripts/probe-index-boundaries.mjs [日志路径]
import { writeFile } from "node:fs/promises";
import { createIndex } from "../packages/vault-core/controller.js";

function fakeHost() {
  const disk = new Map();
  const store = new Map();
  const files = new Map();
  const locks = new Map();
  const host = { root: "/合成/A", docPath: undefined, editorText: "" };
  host.disk = disk;
  host.api = {
    settings: { get: () => "" },
    ui: { toast: async () => {} },
    runtime: {
      lock(key, task) {
        const next = (locks.get(key) ?? Promise.resolve()).then(task, task);
        locks.set(key, next.catch(() => {}));
        return next;
      },
    },
    storage: {
      get: async (key) => store.get(key),
      set: async (key, value) => { store.set(key, value); },
      files: {
        readText: async (key) => files.get(key),
        write: async (key, value) => { files.set(key, value); },
        list: async () => [...files.keys()],
      },
    },
    workspace: {
      folders: async () => (host.root ? [host.root] : []),
      listFiles: async (root) => [...disk.keys()].filter((file) => file.startsWith(root + "/")),
      readFile: async (file) => {
        if (!disk.has(file)) throw new Error("ENOENT");
        return disk.get(file);
      },
    },
    document: { info: async () => (host.docPath ? { path: host.docPath } : undefined) },
    editor: { getMarkdown: async () => host.editorText },
  };
  return host;
}

async function ready(index) {
  for (let i = 0; i < 20; i++) {
    const state = await index.state();
    if (state.status === "ready") return state;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("索引未就绪");
}

const paths = (state) => state.records.map((note) => note.path).sort();
const bodyOf = (state, path) => state.records.find((note) => note.path === path)?.body ?? null;
const results = [];
function record(boundary, step, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  results.push({ boundary, step, actual, expected, pass });
}

// 1. 切换工作区不串入旧库结果
{
  const host = fakeHost();
  host.disk.set("/合成/A/甲.md", "# 甲\nA 库内容");
  host.disk.set("/合成/B/乙.md", "# 乙\nB 库内容");
  const index = createIndex(host.api, undefined, { reconcileInterval: 0 });
  await index.rebuild();
  record("切换工作区", "A 库", paths(await ready(index)), ["甲.md"]);
  host.root = "/合成/B";
  const first = await index.state();
  record("切换工作区", "切到 B 后首次读取不含 A 的结果", paths(first), first.status === "ready" ? ["乙.md"] : []);
  record("切换工作区", "B 库就绪", paths(await ready(index)), ["乙.md"]);
  host.root = "/合成/A";
  record("切换工作区", "切回 A", paths(await ready(index)), ["甲.md"]);
  host.root = undefined;
  record("切换工作区", "关闭工作区", (await index.state()).status, "no-workspace");
}

// 2. 放弃未保存草稿后不残留草稿内容
{
  const host = fakeHost();
  host.disk.set("/合成/A/甲.md", "已保存");
  const index = createIndex(host.api, undefined, { reconcileInterval: 0 });
  await index.rebuild();
  host.docPath = "/合成/A/甲.md";
  host.editorText = "草稿内容";
  await index.updateCurrent();
  record("放弃草稿", "编辑中显示草稿", bodyOf(await ready(index), "甲.md"), "草稿内容");
  // 放弃修改：磁盘不变，编辑器回到已保存内容
  host.editorText = "已保存";
  await index.updateCurrent();
  record("放弃草稿", "编辑器回到已保存内容后", bodyOf(await ready(index), "甲.md"), "已保存");
  // 放弃修改并关闭文档：不会再触发 updateCurrent
  host.editorText = "第二份草稿";
  await index.updateCurrent();
  host.docPath = undefined;
  record("放弃草稿", "关闭不保存后（未重建）", bodyOf(await ready(index), "甲.md"), "已保存");
  await index.rebuild();
  record("放弃草稿", "关闭不保存后（重建索引）", bodyOf(await ready(index), "甲.md"), "已保存");
  // 未保存的新笔记被放弃
  host.docPath = "/合成/A/新建.md";
  host.editorText = "新笔记草稿";
  await index.updateCurrent();
  host.docPath = undefined;
  record("放弃草稿", "放弃未保存新笔记（未重建）", paths(await ready(index)), ["甲.md"]);
  await index.rebuild();
  record("放弃草稿", "放弃未保存新笔记（重建索引）", paths(await ready(index)), ["甲.md"]);
}

// 3. 删除文件后结果消失
{
  const host = fakeHost();
  host.disk.set("/合成/A/甲.md", "甲");
  host.disk.set("/合成/A/乙.md", "乙");
  const index = createIndex(host.api, undefined, { reconcileInterval: 0 });
  await index.rebuild();
  host.disk.delete("/合成/A/乙.md");
  record("删除文件", "删除后（未重建）", paths(await ready(index)), ["甲.md"]);
  await index.rebuild();
  record("删除文件", "删除后（重建索引）", paths(await ready(index)), ["甲.md"]);
}

// 4. 外部新增文件自动增量入库
{
  const host = fakeHost();
  host.disk.set("/合成/A/甲.md", "甲");
  const index = createIndex(host.api, undefined, { reconcileInterval: 0 });
  await index.rebuild();
  host.disk.set("/合成/A/新增.md", "外部新增");
  record("新增文件", "外部新增后（未重建）", paths(await ready(index)), ["新增.md", "甲.md"]);
  record("新增文件", "外部新增内容可读", bodyOf(await ready(index), "新增.md"), "外部新增");
}

// 5. 双窗口草稿互不清除，停用或退回单窗口后清理
{
  const host = fakeHost();
  host.disk.set("/合成/A/甲.md", "甲已保存");
  host.disk.set("/合成/A/乙.md", "乙已保存");
  let openWindows = [{ id: "w1" }, { id: "w2" }];
  const baseRuntime = host.api.runtime;
  const runtime = { ...baseRuntime, windows: async () => openWindows };
  const winA = createIndex({
    ...host.api,
    runtime,
    document: { info: async () => ({ path: "/合成/A/甲.md" }) },
    editor: { getMarkdown: async () => "甲草稿" },
  }, undefined, { reconcileInterval: 0 });
  const winB = createIndex({
    ...host.api,
    runtime,
    document: { info: async () => ({ path: "/合成/A/乙.md" }) },
    editor: { getMarkdown: async () => "乙已保存" },
  }, undefined, { reconcileInterval: 0 });
  await winA.rebuild();
  await winA.updateCurrent();
  record("双窗口草稿", "窗口 B 核对保留窗口 A 草稿", bodyOf(await ready(winB), "甲.md"), "甲草稿");
  openWindows = [{ id: "w2" }];
  record("双窗口草稿", "窗口 A 关闭后窗口 B 清理残留草稿", bodyOf(await ready(winB), "甲.md"), "甲已保存");
}

const lines = results.map((item) => JSON.stringify(item));
const failed = results.filter((item) => !item.pass);
lines.push(JSON.stringify({ total: results.length, pass: results.length - failed.length, fail: failed.length }));
const output = lines.join("\n") + "\n";
process.stdout.write(output);
if (process.argv[2]) await writeFile(process.argv[2], output);
process.exitCode = failed.length ? 1 : 0;
