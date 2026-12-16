import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { setTimeout as delay } from "node:timers/promises";

const WORKSPACE = "../advanced/ignorance.workspace/";

test("Bug A 复现：relations 视图在 detail-contexts 仅有其他侧栏数据时不应误报无关系", async () => {
  const storage = new Map([
    ["detail-contexts", {
      "block-1": { updated: Date.now(), week: { view: "table", columns: [], count: 0, groups: [] } },
    }],
  ]);
  const output = { textContent: "正在建立索引", childNodes: [], replaceChildren() { this.childNodes = []; }, append() {} };
  let onDoc;
  const timers = [];
  const sdk = {
    storage: {
      get: async (key) => storage.get(key),
      set: async (key, value) => { storage.set(key, value); },
    },
    onDocument: (fn) => { onDoc = fn; },
  };
  const context = {
    window: { typora: { view: sdk }, addEventListener() {} },
    document: {
      hidden: false,
      querySelector: () => output,
      createElement: () => ({ append() {}, setAttribute() {}, addEventListener() {} }),
      addEventListener() {},
    },
    setInterval: (fn) => { timers.push(fn); return timers.length; },
    clearInterval() {},
  };
  runInNewContext(await readFile(new URL(WORKSPACE + "views/relations.js", import.meta.url), "utf8"), context);
  onDoc({ blocks: [{ id: "block-1" }] });
  await delay(30);
  assert.equal(output.textContent, "正在建立索引", "未计算 relations 前不应误报没有当前笔记的关系");

  // 当主线程显式写入 relations: null（当前笔记不在工作区）时，才显示无关系
  storage.set("detail-contexts", {
    "block-1": { updated: Date.now(), relations: null },
  });
  await timers[0]();
  await delay(30);
  assert.equal(output.textContent, "没有当前笔记的关系");
});

test("Bug B 复现：fence 缓存在跨日后即使 revision 未变也应重新计算", async () => {
  const { registerIndexFence } = await import(WORKSPACE + "index/fences.js");
  let incomplete = false;
  let currentDay = "2026-11-28";
  let runs = 0;
  let resolver;
  const api = {
    views: { registerFenceResolver: (_id, value) => { resolver = value; return { dispose() {} }; } },
  };
  const index = {
    state: async () => ({ status: "ready", scope: "s1", revision: "rev-1", records: [], incomplete }),
  };
  const subscriptions = [];
  registerIndexFence(
    api,
    index,
    subscriptions,
    "tasks",
    () => ({}),
    (_parsed, _records, today) => {
      runs++;
      return { day: today ?? currentDay };
    },
    "views/tasks.html",
    { today: () => currentDay },
  );
  let onMessage;
  let lastModel;
  resolver.resolve({ source: "" }, {
    postMessage: (m) => { lastModel = m; },
    onMessage: (cb) => { onMessage = cb; },
  });
  await onMessage("ready");
  assert.equal(runs, 1);
  incomplete = true;
  await onMessage("refresh");
  assert.deepEqual(lastModel.indexWarning, { indexed: 0 });
  incomplete = false;
  await onMessage("refresh");
  assert.equal(lastModel.indexWarning, undefined);
  assert.equal(lastModel.day, "2026-11-28");

  await onMessage("refresh");
  assert.equal(runs, 1, "同一天且 revision 未变时继续命中缓存");

  currentDay = "2026-11-29";
  await onMessage("refresh");
  assert.equal(runs, 2, "跨日后即使 revision 未变也必须重新计算");
  assert.equal(lastModel.day, "2026-11-29");
});

test("Bug C 复现：已打开工作区但当前为未保存新笔记时，侧栏搜索仍应返回结果", async (t) => {
  const { registerSearch } = await import(WORKSPACE + "index/search-controller.js");
  const { parseVaultNote } = await import(WORKSPACE + "core/parse.js");
  const storage = new Map([
    ["search-request-unsaved-block", { id: "req-1", query: "星河", at: Date.now() }],
  ]);
  const subscriptions = [];
  t.after(() => subscriptions.forEach((s) => s.dispose()));
  const api = {
    document: {
      info: async () => ({ path: "" }),
      getBlocks: async () => [{ id: "unsaved-block", type: "paragraph" }],
    },
    storage: {
      get: async (k) => storage.get(k),
      set: async (k, v) => { storage.set(k, v); },
      remove: async (k) => { storage.delete(k); },
      keys: async () => [...storage.keys()],
    },
    commands: { register: () => ({ dispose() {} }) },
    ui: { input: async () => null, toast: async () => {}, quickPick: async () => null },
  };
  const record = parseVaultNote("项目/星河.md", "# 星河\n正文内容");
  const index = {
    state: async () => ({ status: "ready", scope: "s1", revision: "r1", records: [record] }),
    onChange: () => ({ dispose() {} }),
  };
  registerSearch(api, index, subscriptions);
  for (let i = 0; i < 20; i++) {
    if (storage.get("search-response-unsaved-block")?.results) break;
    await delay(50);
  }
  const response = storage.get("search-response-unsaved-block");
  assert.ok(response?.results?.length === 1, "未保存新笔记上下文也应收到搜索结果");
  assert.equal(response.results[0].name, "星河");
});

test("Bug D 复现：track 的 goal 显式单位与数据显式单位冲突时应拒绝绘制", async () => {
  const { parseTrack, runTrack } = await import(WORKSPACE + "index/track.js");
  const notes = [
    { path: "日记/2026-11-20.md", properties: { date: "2026-11-20", 专注: "2h" }, tags: [] },
    { path: "日记/2026-11-21.md", properties: { date: "2026-11-21", 专注: "3h" }, tags: [] },
  ];
  const result = runTrack(parseTrack("field: 专注\ngoal: 90min"), notes, "2026-11-21");
  assert.equal(result.points.length, 0);
  assert.match(result.message ?? "", /单位不一致/);
});

test("Bug E 复现：双 Worker 并发处理同一卡片的不同评分请求时应按 scope 锁串行且只计一次", async (t) => {
  const { createReview } = await import(WORKSPACE + "index/review-controller.js");
  const { parseVaultNote } = await import(WORKSPACE + "core/parse.js");
  const { buildCards } = await import(WORKSPACE + "index/review.js");

  const note = parseVaultNote("项目/甲.md", "问题 :: 答案");
  const [card] = await buildCards([note]);
  const storage = new Map();
  const locks = new Map();
  const lockKeys = [];
  const subscriptions = [];
  t.after(() => subscriptions.forEach((s) => s.dispose()));

  const sharedStorage = {
    get: async (k) => storage.get(k),
    set: async (k, v) => { storage.set(k, v); },
    remove: async (k) => { storage.delete(k); },
    keys: async () => [...storage.keys()],
    update: async (k, fn) => {
      const before = storage.get(k);
      // 模拟跨 Worker 异步读-改-写延迟：如果没有按 scope-review 加锁，两个并发 update 会互相覆盖
      await delay(25);
      const next = fn(before);
      storage.set(k, next);
      return next;
    },
  };
  const sharedRuntime = {
    lock: (key, work) => {
      lockKeys.push(key);
      const next = (locks.get(key) ?? Promise.resolve()).then(work);
      locks.set(key, next.catch(() => {}));
      return next;
    },
  };
  const makeWorker = () => createReview(
    {
      settings: { get: () => false },
      storage: sharedStorage,
      runtime: sharedRuntime,
      ui: { toast() {} },
    },
    { state: async () => ({ status: "ready", scope: "scope-dup", revision: "r1", records: [note] }) },
    subscriptions,
  );

  // 启动两个独立 Worker 实例模拟双窗口
  makeWorker();
  makeWorker();
  storage.set("review-request-win1", { card: card.id, version: 0, quality: 4, scope: "scope-dup", at: Date.now() });
  storage.set("review-request-win2", { card: card.id, version: 0, quality: 5, scope: "scope-dup", at: Date.now() });

  let responses;
  for (let i = 0; i < 40; i++) {
    responses = storage.get("review-responses");
    if (responses?.["review-request-win1"] && responses?.["review-request-win2"]) break;
    await delay(50);
  }
  assert.ok(responses?.["review-request-win1"] && responses?.["review-request-win2"]);
  const errors = [responses["review-request-win1"].error, responses["review-request-win2"].error].sort();
  assert.equal(errors[0], "", "应恰好有一次评分成功");
  assert.match(errors[1], /其他窗口/, "第二次并发评分必须被拒绝");
  const saved = storage.get("scope-dup-review");
  assert.equal(saved.records[card.id].version, 1);
  assert.deepEqual(Object.values(saved.history), [1]);
  assert.ok(lockKeys.includes("scope-dup-review"), "评分写存储必须持有 scope 级锁");
});

test("索引不完整详情展示上限、目录深度和失败路径", async () => {
  const document = {
    createElement(tag) {
      return {
        tag, children: [], textContent: "",
        get childElementCount() { return this.children.length; },
        append(...nodes) { this.children.push(...nodes); },
        addEventListener() {},
      };
    },
  };
  const context = { document };
  runInNewContext(await readFile(new URL(WORKSPACE + "views/index-warning.js", import.meta.url), "utf8"), context);
  const details = context.indexWarningNode({
    indexed: 4999, limit: true, depthLimit: true, unreadable: ["示例/<未读>.md"],
  });
  const [summary, count, reasons] = details.children;
  assert.equal(summary.textContent, "索引不完整");
  assert.equal(count.textContent, "已索引 4999 篇笔记");
  assert.match(reasons.children[0].textContent, /5,000/);
  assert.match(reasons.children[1].textContent, /8 层/);
  assert.equal(reasons.children[2].children[0].children[0].textContent, "示例/<未读>.md");
});

test("重建索引不保留已放弃的草稿内容", async () => {
  const { scanNotes } = await import("../packages/vault-core/scan.js");
  const workspace = {
    listFiles: async () => ["/示例/甲.md"],
    readFile: async () => "已保存",
  };
  const first = await scanNotes(workspace, "/示例");
  const [entry] = first.entries;
  const previous = { ...first, entries: [{ ...entry, live: { ...entry.note, body: "草稿" }, liveHash: "x" }] };
  const rebuilt = await scanNotes(workspace, "/示例", previous);
  assert.equal(rebuilt.entries[0].live, undefined);
  assert.equal(rebuilt.reused, 1);
});

test("读取索引时核对文件列表：删除文件、放弃新笔记和关闭未保存草稿不残留", async () => {
  const { createIndex } = await import("../packages/vault-core/controller.js");
  const disk = new Map([["/库/甲.md", "已保存"], ["/库/乙.md", "乙"]]);
  const meta = new Map();
  const files = new Map();
  let doc;
  let editor = "";
  const api = {
    settings: { get: () => "" },
    ui: { toast: async () => {} },
    runtime: { lock: async (key, task) => task() },
    storage: {
      get: async (key) => meta.get(key), set: async (key, value) => { meta.set(key, value); },
      files: { readText: async (key) => files.get(key), write: async (key, value) => { files.set(key, value); } },
    },
    workspace: { folders: async () => ["/库"], listFiles: async () => [...disk.keys()], readFile: async (file) => disk.get(file) },
    document: { info: async () => (doc ? { path: doc } : undefined) },
    editor: { getMarkdown: async () => editor },
  };
  const index = createIndex(api, undefined, { reconcileInterval: 0 });
  await index.rebuild();
  doc = "/库/甲.md"; editor = "草稿";
  await index.updateCurrent();
  doc = "/库/新建.md"; editor = "新笔记";
  await index.updateCurrent();
  assert.equal((await index.state()).records.length, 3, "打开中的未保存新笔记保留");
  doc = undefined;
  disk.delete("/库/乙.md");
  const state = await index.state();
  assert.deepEqual(state.records.map((note) => note.path), ["甲.md"]);
  assert.equal(state.records[0].body, "已保存");
});

test("文件列表核对：间隔内不重复读取，读取失败时保留索引", async () => {
  const { createIndex } = await import("../packages/vault-core/controller.js");
  const disk = new Map([["/库/甲.md", "甲"], ["/库/乙.md", "乙"]]);
  const meta = new Map();
  const files = new Map();
  let listCalls = 0;
  let failList = false;
  const api = {
    settings: { get: () => "" },
    ui: { toast: async () => {} },
    runtime: { lock: async (key, task) => task() },
    storage: {
      get: async (key) => meta.get(key), set: async (key, value) => { meta.set(key, value); },
      files: { readText: async (key) => files.get(key), write: async (key, value) => { files.set(key, value); } },
    },
    workspace: {
      folders: async () => ["/库"],
      listFiles: async () => { listCalls += 1; if (failList) throw new Error("宿主拒绝"); return [...disk.keys()]; },
      readFile: async (file) => disk.get(file),
    },
    document: { info: async () => undefined },
    editor: { getMarkdown: async () => "" },
  };
  const throttled = createIndex(api);
  await throttled.rebuild();
  await throttled.state();
  const calls = listCalls;
  await throttled.state();
  assert.equal(listCalls, calls, "5 秒内不再调用 listFiles");
  const eager = createIndex(api, undefined, { reconcileInterval: 0 });
  failList = true;
  disk.delete("/库/乙.md");
  assert.equal((await eager.state()).records.length, 2, "读取失败时不删记录");
});

test("任务表的任务文字不重复截止日期和优先级标记", async () => {
  const { parseVaultNote } = await import("../advanced/ignorance.workspace/core/parse.js");
  const { parseTaskQuery, runTasks } = await import("../advanced/ignorance.workspace/index/tasks.js");
  const note = parseVaultNote("甲.md", "- [ ] 核对 📅 2026-12-17 ⏫\n- [ ] 补写 due:2026-12-20\n");
  const rows = runTasks(parseTaskQuery("status: open"), [note], "2026-12-16").groups.flatMap((group) => group.rows);
  assert.deepEqual(rows.map((row) => row.cells[1]), ["待完成 核对", "待完成 补写"]);
  assert.equal(rows[0].cells[2], "2026-12-17");
});

test("表格查询未列出文件时自动在首列加上文件", async () => {
  const { parseVaultNote } = await import("../advanced/ignorance.workspace/core/parse.js");
  const { parseQuery, runQuery } = await import("../advanced/ignorance.workspace/index/query.js");
  const note = parseVaultNote("项目/甲.md", "---\nstatus: 进行中\n---\n");
  const result = runQuery(parseQuery("fields: status"), [note], "2026-12-16");
  assert.deepEqual(result.columns, ["文件", "status"]);
  assert.deepEqual(result.groups[0].rows[0].cells, ["甲", "进行中"]);
  assert.deepEqual(runQuery(parseQuery("fields: status, 文件"), [note], "2026-12-16").columns, ["status", "文件"]);
});

test("任务表的文件、截止日期和优先级列不换行", async () => {
  const css = await readFile(new URL(WORKSPACE + "views/tasks.css", import.meta.url), "utf8");
  assert.match(css, /th, td:first-child, td:nth-child\(n \+ 3\) \{ white-space: nowrap; \}/);
});

test("窄侧栏里任务列保留最小宽度，不被其他列挤成逐字换行", async () => {
  const css = await readFile(new URL(WORKSPACE + "views/tasks.css", import.meta.url), "utf8");
  assert.match(css, /td:nth-child\(2\) \{[^}]*min-width: 8em;[^}]*overflow-wrap: break-word;[^}]*\}/);
});
