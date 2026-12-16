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
