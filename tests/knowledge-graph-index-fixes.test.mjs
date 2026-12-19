import { test } from "node:test";
import assert from "node:assert/strict";
import { scanNotes } from "../advanced/ignorance.knowledge-graphs/index/scan.js";
import { createIndex } from "../advanced/ignorance.knowledge-graphs/index/controller.js";

const ROOT = "/synthetic-vault";
const hash = async (text) => `h${text.length}:${text}`;
const notes = (count, prefix = "n") => Array.from({ length: count }, (_, i) => `${ROOT}/${prefix}${i}.md`);
const fsFor = (files) => ({ listFiles: async () => files, readFile: async () => "# 合成" });

test("exactly 5,000 notes is within the limit (D1)", async () => {
  const result = await scanNotes(fsFor(notes(5000)), ROOT, undefined, { hash });
  assert.equal(result.entries.length, 5000);
  assert.equal(result.limit, false);
});

test("5,001 notes is over the limit and keeps 5,000 (D2)", async () => {
  const result = await scanNotes(fsFor(notes(5001)), ROOT, undefined, { hash });
  assert.equal(result.entries.length, 5000);
  assert.equal(result.limit, true);
});

test("non-note and excluded files do not use up the 5,000 slots (D3)", async () => {
  const assets = Array.from({ length: 3000 }, (_, i) => `${ROOT}/assets/a${i}.png`);
  const archived = notes(1000, "archive/x");
  const files = [...assets, ...archived, ...notes(2000)];
  const result = await scanNotes(fsFor(files), ROOT, undefined, { hash, exclude: ["archive"] });
  assert.equal(result.entries.length, 2000);
  assert.equal(result.limit, false);
});

test("a note saved for the first time joins the index without a rebuild (C1)", async () => {
  const disk = new Map([[`${ROOT}/a.md`, "# 甲"]]);
  const kv = new Map();
  const blobs = new Map();
  let active = null;
  let markdown = "";
  const api = {
    workspace: { folders: async () => [ROOT], listFiles: async () => [...disk.keys()], readFile: async (f) => disk.get(f) },
    document: { info: async () => (active ? { path: active } : null) },
    editor: { getMarkdown: async () => markdown },
    settings: { get: () => "" },
    storage: {
      get: async (k) => kv.get(k), set: async (k, v) => { kv.set(k, v); },
      files: { list: async () => [...blobs.keys()], readText: async (k) => blobs.get(k), write: async (k, v) => { blobs.set(k, v); } },
    },
    runtime: { lock: async (_k, work) => work() },
    ui: { toast: async () => {} },
  };
  const index = createIndex(api);
  await index.rebuild();
  assert.equal((await index.state()).records.length, 1);

  markdown = "# 乙\n\n[[a]]";
  disk.set(`${ROOT}/新建.md`, markdown);
  active = `${ROOT}/新建.md`;
  await index.updateCurrent();
  const records = (await index.state()).records;
  assert.equal(records.length, 2, "首次保存的新笔记应进入索引");
  assert.ok(records.some((r) => r.path === "新建.md"));
});

function memoryApi(root, files) {
  const kv = new Map();
  const blobs = new Map();
  const api = {
    workspace: { folders: async () => [root], listFiles: async () => Object.keys(files), readFile: async (f) => files[f] },
    document: { info: async () => null },
    editor: { getMarkdown: async () => "" },
    settings: { get: () => "" },
    storage: {
      get: async (k) => kv.get(k), set: async (k, v) => { kv.set(k, v); }, remove: async (k) => { kv.delete(k); },
      files: { list: async () => [...blobs].map(([path, v]) => ({ path, size: v.length, mtime: 0 })), readText: async (k) => blobs.get(k), write: async (k, v) => { blobs.set(k, v); }, delete: async (k) => { blobs.delete(k); } },
    },
    runtime: { lock: async (_k, work) => work() },
    ui: { toast: async () => {} },
  };
  return { api, kv, blobs };
}

test("only the five most recently used workspace caches are kept (D4)", async () => {
  const { api, kv, blobs } = memoryApi(ROOT, { [`${ROOT}/a.md`]: "# 甲" });
  for (let i = 0; i < 7; i++) { blobs.set(`index-old${i}.json`, "{}"); kv.set(`index-old${i}.json-revision`, "r"); }
  blobs.set("other.bin", "keep");
  await createIndex(api).rebuild();
  const caches = [...blobs.keys()].filter((k) => k.startsWith("index-"));
  assert.equal(caches.length, 5);
  assert.ok(blobs.has("other.bin"), "只清理索引缓存文件");
  const deleted = [...Array(7).keys()].map((i) => `index-old${i}.json`).filter((k) => !blobs.has(k));
  assert.equal(deleted.length, 3);
  assert.ok(deleted.every((k) => !kv.has(`${k}-revision`)));
});

test("a quota error frees older caches and retries the write once (D4)", async () => {
  const { api, blobs } = memoryApi(ROOT, { [`${ROOT}/a.md`]: "# 甲" });
  blobs.set("index-old.json", "{}");
  const write = api.storage.files.write;
  api.storage.files.write = async (k, v) => {
    if (blobs.has("index-old.json")) throw new Error("Storage quota exceeded.");
    return write(k, v);
  };
  await createIndex(api).rebuild();
  assert.ok(!blobs.has("index-old.json"));
  assert.equal([...blobs.keys()].filter((k) => k.startsWith("index-")).length, 1);
});

test("an open tab whose file is not on disk is not added to the index", async () => {
  const { api } = memoryApi(ROOT, { [`${ROOT}/a.md`]: "# 甲" });
  api.workspace.readFile = async (f) => { if (f !== `${ROOT}/a.md`) throw new Error("missing"); return "# 甲"; };
  api.document.info = async () => ({ path: `${ROOT}/未保存.md` });
  api.editor.getMarkdown = async () => "# 未保存";
  const index = createIndex(api);
  await index.rebuild();
  await index.updateCurrent();
  assert.equal((await index.state()).records.length, 1);
});

test("host 5,000-file cap warns even when all 5,000 are notes, without blocking new notes", async () => {
  const files = Object.fromEntries(notes(5000).map((f) => [f, "# 合成"]));
  const { api } = memoryApi(ROOT, files);
  const toasts = [];
  api.ui.toast = async (msg) => { toasts.push(msg); };
  const result = await scanNotes(api.workspace, ROOT, undefined, { hash });
  assert.equal(result.hostLimit, true);
  assert.equal(result.limit, false);

  const index = createIndex(api);
  await index.rebuild();
  assert.ok(toasts.some((m) => m.includes("Typora 最多返回 5,000 个文件，部分笔记可能未索引")), `应提示宿主 5,000 文件上限，实际：${toasts.join(" | ")}`);

  // hostLimit must not block a newly saved note from joining the index
  files[`${ROOT}/new-after-cap.md`] = "# 新建";
  api.document.info = async () => ({ path: `${ROOT}/new-after-cap.md` });
  api.editor.getMarkdown = async () => "# 新建";
  await index.updateCurrent();
  assert.equal((await index.state()).records.length, 5001, "hostLimit 不应阻挡新笔记入图");
  index.dispose();
});

test("host 5,000-file cap warns when attachments + notes reach 5,000, and stays silent at 4,999", async () => {
  const assets = Array.from({ length: 4000 }, (_, i) => [`${ROOT}/assets/a${i}.png`, ""]);
  const mds = notes(1000).map((f) => [f, "# 合成"]);
  const { api } = memoryApi(ROOT, Object.fromEntries([...assets, ...mds]));
  const toasts = [];
  api.ui.toast = async (msg) => { toasts.push(msg); };
  const index = createIndex(api);
  const built = await index.rebuild();
  assert.equal(built.entries.length, 1000);
  assert.equal(built.hostLimit, true);
  assert.equal(built.limit, false);
  assert.ok(toasts.some((m) => m.includes("Typora 最多返回 5,000 个文件，部分笔记可能未索引")));

  const below = await scanNotes(fsFor(notes(4999)), ROOT, undefined, { hash });
  assert.equal(below.hostLimit, false);
  assert.equal(below.limit, false);
});

test("continuous edits do not rewrite the main index file repeatedly, yet update state and survive restart", async () => {
  const disk = new Map([
    [`${ROOT}/a.md`, "# 甲"],
    [`${ROOT}/b.md`, "# 乙"],
  ]);
  const kv = new Map();
  const blobs = new Map();
  let mainWrites = 0;
  let active = `${ROOT}/a.md`;
  let markdown = "# 甲";
  const api = {
    workspace: { folders: async () => [ROOT], listFiles: async () => [...disk.keys()], readFile: async (f) => disk.get(f) },
    document: { info: async () => (active ? { path: active } : null) },
    editor: { getMarkdown: async () => markdown },
    settings: { get: () => "" },
    storage: {
      get: async (k) => kv.get(k),
      set: async (k, v) => { kv.set(k, v); },
      remove: async (k) => { kv.delete(k); },
      files: {
        list: async () => [...blobs].map(([path, v]) => ({ path, size: v.length, mtime: 0 })),
        readText: async (k) => blobs.get(k),
        write: async (k, v) => {
          if (/^index-.+\.json$/.test(k)) mainWrites++;
          blobs.set(k, v);
        },
        delete: async (k) => { blobs.delete(k); },
      },
    },
    runtime: { lock: async (_k, work) => work() },
    ui: { toast: async () => {} },
  };

  const index = createIndex(api, { flushDelayMs: 60 });
  await index.rebuild();
  assert.equal(mainWrites, 1);

  // Simulate 20 rapid edits while typing
  for (let i = 1; i <= 20; i++) {
    markdown = `# 甲\n\n编辑 ${i} [[b]]`;
    await index.updateCurrent();
  }
  assert.equal(mainWrites, 1, "连续编辑期间不得反复重写主缓存文件");
  const liveState = await index.state();
  const noteA = liveState.records.find((r) => r.path === "a.md");
  assert.ok(noteA.links.some((l) => l.target === "b"), "图谱索引应立即可见新链接");

  // Simulate restart before flush completes: disk contents remain intact
  const restarted = createIndex(api, { flushDelayMs: 60 });
  const afterRestart = await restarted.state();
  assert.equal(afterRestart.records.length, 2);
  assert.ok(afterRestart.records.some((r) => r.path === "b.md"));

  // Wait for debounced flush -> main cache written at most once
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(mainWrites, 2, "停止输入后应最多合并写入主缓存 1 次");

  // Switching to another note flushes previous note's live overlay before recording the new note
  markdown = "# 甲\n\n切走前编辑";
  await index.updateCurrent();
  assert.equal(mainWrites, 2);
  active = `${ROOT}/b.md`;
  markdown = "# 乙\n\n新编辑 [[a]]";
  await index.updateCurrent();
  assert.equal(mainWrites, 3, "切换到另一篇笔记时应把上一篇草稿合并写回主缓存");

  // Reverting live edit back to disk content removes the empty live storage key cleanly
  markdown = "# 乙";
  await index.updateCurrent();
  const liveKeys = [...kv.keys()].filter((k) => k.endsWith("-live") || k.endsWith("-live-revision"));
  assert.equal(liveKeys.length, 0, "撤回改动回到磁盘原文时应清除空的草稿存储键");
  index.dispose();
});
