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

test("0.1.1：核对文件列表时自动增量索引外部新增笔记，跳过排除目录与非笔记文件且不重读旧文件", async () => {
  const { createIndex } = await import("../packages/vault-core/controller.js");
  const disk = new Map([["/库/甲.md", "# 甲\n旧内容"]]);
  const meta = new Map();
  const files = new Map();
  const readCalls = [];
  const api = {
    settings: { get: (k) => (k === "excludeFolders" ? "templates/" : "") },
    ui: { toast: async () => {} },
    runtime: { lock: async (_key, task) => task() },
    storage: {
      get: async (key) => meta.get(key),
      set: async (key, value) => { meta.set(key, value); },
      files: { readText: async (key) => files.get(key), write: async (key, value) => { files.set(key, value); } },
    },
    workspace: {
      folders: async () => ["/库"],
      listFiles: async () => [...disk.keys()],
      readFile: async (file) => {
        readCalls.push(file);
        if (!disk.has(file)) throw new Error("ENOENT");
        return disk.get(file);
      },
    },
    document: { info: async () => undefined },
    editor: { getMarkdown: async () => "" },
  };
  const index = createIndex(api, undefined, { reconcileInterval: 0 });
  await index.rebuild();
  readCalls.length = 0;

  // 在 Typora 外部新增一篇合法笔记、一篇排除目录笔记和一个非笔记文件
  disk.set("/库/新增.md", "# 新增\n来自外部");
  disk.set("/库/templates/模板.md", "# 不应入库");
  disk.set("/库/图片.png", "binary");

  const state = await index.state();
  assert.deepEqual(state.records.map((r) => r.path).sort(), ["新增.md", "甲.md"]);
  assert.equal(state.records.find((r) => r.path === "新增.md").headings[0].text, "新增");
  assert.deepEqual(readCalls, ["/库/新增.md"], "只应读取新增的合法笔记，不重读已有文件");
});

test("0.1.1：双窗口下互不清除对方未保存草稿与未保存新笔记，窗口关闭后正常清理", async () => {
  const { createIndex } = await import("../packages/vault-core/controller.js");
  const disk = new Map([
    ["/库/甲.md", "甲已保存"],
    ["/库/乙.md", "乙已保存"],
  ]);
  const meta = new Map();
  const files = new Map();
  const locks = new Map();
  let openWindows = [{ id: "w1" }, { id: "w2" }];
  const shared = {
    settings: { get: () => "" },
    ui: { toast: async () => {} },
    runtime: {
      windows: async () => openWindows,
      lock(key, task) {
        const next = (locks.get(key) ?? Promise.resolve()).then(task, task);
        locks.set(key, next.catch(() => {}));
        return next;
      },
    },
    storage: {
      get: async (key) => meta.get(key),
      set: async (key, value) => { meta.set(key, value); },
      files: { readText: async (key) => files.get(key), write: async (key, value) => { files.set(key, value); } },
    },
    workspace: {
      folders: async () => ["/库"],
      listFiles: async () => [...disk.keys()],
      readFile: async (file) => disk.get(file),
    },
  };
  let docA = "/库/甲.md";
  let textA = "甲草稿";
  const winA = createIndex({
    ...shared,
    document: { info: async () => (docA ? { path: docA } : undefined) },
    editor: { getMarkdown: async () => textA },
  }, undefined, { reconcileInterval: 0 });
  const winB = createIndex({
    ...shared,
    document: { info: async () => ({ path: "/库/乙.md" }) },
    editor: { getMarkdown: async () => "乙已保存" },
  }, undefined, { reconcileInterval: 0 });

  await winA.rebuild();
  await winA.updateCurrent();
  // 窗口 A 另开一份未保存新笔记
  docA = "/库/草稿新建.md";
  textA = "未保存新笔记";
  await winA.updateCurrent();
  // 窗口 A 切回甲.md 并再次写入甲草稿（模拟两窗口各自有未保存草稿场景：先验证 B 核对不误删 A 的未保存新笔记）
  const afterB = await winB.state();
  assert.ok(afterB.records.some((r) => r.path === "草稿新建.md"), "双窗口下 B 核对不应删除 A 的未保存新笔记");
  assert.equal(afterB.records.find((r) => r.path === "甲.md")?.body, "甲草稿", "双窗口下 B 核对不应清除 A 的未保存草稿");

  // 窗口 A 自己切换文档时，清理自己不再打开的旧草稿（甲.md），但保留自己当前打开的草稿新建.md
  const afterA = await winA.state();
  assert.equal(afterA.records.find((r) => r.path === "甲.md")?.body, "甲已保存", "窗口 A 应清理自己不再打开的甲.md 草稿");
  assert.ok(afterA.records.some((r) => r.path === "草稿新建.md"), "窗口 A 当前打开的草稿新建.md 保持存在");

  // 窗口 A 关闭（只剩单窗口 B）：B 核对时应清理已关闭窗口残留的草稿新建.md
  openWindows = [{ id: "w2" }];
  const afterClose = await winB.state();
  assert.deepEqual(afterClose.records.map((r) => r.path).sort(), ["乙.md", "甲.md"]);
});

test("0.1.1：三窗口下某窗口正常停用（dispose）后，其残留草稿立即清理，不影响其余窗口草稿", async () => {
  const { createIndex } = await import("../packages/vault-core/controller.js");
  const disk = new Map([["/库/甲.md", "甲已保存"], ["/库/乙.md", "乙已保存"]]);
  const meta = new Map();
  const files = new Map();
  const locks = new Map();
  const openWindows = [{ id: "w1" }, { id: "w2" }, { id: "w3" }];
  const shared = {
    settings: { get: () => "" },
    ui: { toast: async () => {} },
    runtime: {
      windows: async () => openWindows,
      lock(key, task) {
        const next = (locks.get(key) ?? Promise.resolve()).then(task, task);
        locks.set(key, next.catch(() => {}));
        return next;
      },
    },
    storage: {
      get: async (key) => meta.get(key),
      set: async (key, value) => { meta.set(key, value); },
      files: { readText: async (key) => files.get(key), write: async (key, value) => { files.set(key, value); } },
    },
    workspace: {
      folders: async () => ["/库"],
      listFiles: async () => [...disk.keys()],
      readFile: async (file) => disk.get(file),
    },
  };
  const winA = createIndex({
    ...shared,
    document: { info: async () => ({ path: "/库/甲.md" }) },
    editor: { getMarkdown: async () => "甲草稿" },
  }, undefined, { reconcileInterval: 0 });
  const winB = createIndex({
    ...shared,
    document: { info: async () => ({ path: "/库/乙.md" }) },
    editor: { getMarkdown: async () => "乙草稿" },
  }, undefined, { reconcileInterval: 0 });
  await winA.rebuild();
  await winA.updateCurrent();
  await winB.updateCurrent();
  await winA.dispose();
  const afterDispose = await winB.state();
  assert.equal(afterDispose.records.find((r) => r.path === "甲.md")?.body, "甲已保存");
  assert.equal(afterDispose.records.find((r) => r.path === "乙.md")?.body, "乙草稿");
});

test("0.1.1：外部修改已索引笔记内容后，未重建前沿用缓存，重建索引后同步新内容", async () => {
  const { createIndex } = await import("../packages/vault-core/controller.js");
  const disk = new Map([["/库/甲.md", "# 甲\n初始内容"]]);
  const meta = new Map();
  const files = new Map();
  const readCalls = [];
  const api = {
    settings: { get: () => "" },
    ui: { toast: async () => {} },
    runtime: { lock: async (_key, task) => task() },
    storage: {
      get: async (key) => meta.get(key),
      set: async (key, value) => { meta.set(key, value); },
      files: { readText: async (key) => files.get(key), write: async (key, value) => { files.set(key, value); } },
    },
    workspace: {
      folders: async () => ["/库"],
      listFiles: async () => [...disk.keys()],
      readFile: async (file) => { readCalls.push(file); return disk.get(file); },
    },
    document: { info: async () => undefined },
    editor: { getMarkdown: async () => "" },
  };
  const index = createIndex(api, undefined, { reconcileInterval: 0 });
  await index.rebuild();
  readCalls.length = 0;

  // 其他软件直接修改磁盘内容（listFiles 不带修改时间，不做全库重读）
  disk.set("/库/甲.md", "# 甲\n外部修改后的内容");
  const beforeRebuild = await index.state();
  assert.equal(beforeRebuild.records[0].body, "# 甲\n初始内容");
  assert.deepEqual(readCalls, [], "未重建索引前不应重读已索引文件");

  await index.rebuild();
  const afterRebuild = await index.state();
  assert.equal(afterRebuild.records[0].body, "# 甲\n外部修改后的内容");
});

test("0.2.0：任务侧栏支持逾期/今天/未来七天/无日期切换并显示逾期数量，窄宽度下折叠元信息", async () => {
  const css = await readFile(new URL(WORKSPACE + "views/tasks.css", import.meta.url), "utf8");
  assert.match(css, /@media\s*\(max-width:\s*420px\)/, "窄侧栏应有响应式媒体查询");
  assert.doesNotMatch(css, /border-(?:left|right):\s*[2-9]px/, "不得使用单侧粗色条");

  const { sidebarTasks } = await import(WORKSPACE + "index/tasks.js");
  const { parseVaultNote } = await import(WORKSPACE + "core/parse.js");
  const sample = [
    parseVaultNote("甲.md", "- [ ] 逾期项 📅 2026-11-20 ⏫\n- [ ] 今天项 📅 2026-11-22\n- [ ] 无日期项"),
  ];
  const weekModel = sidebarTasks(sample, "2026-11-22");
  const storage = new Map([["detail-contexts", { "blk-1": { updated: Date.now(), week: weekModel } }]]);
  const makeNode = (tag) => {
    const node = {
      tag,
      className: "",
      textContent: "",
      attrs: {},
      listeners: {},
      children: [],
      hasAttribute: () => false,
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
      replaceChildren(...items) { this.children = [...items]; },
      append(...items) { this.children.push(...items); },
      click() { for (const fn of this.listeners.click ?? []) fn(); },
    };
    return node;
  };
  const output = makeNode("main");
  let onDoc;
  const sdk = {
    storage: {
      get: async (k) => storage.get(k),
      set: async (k, v) => { storage.set(k, v); },
    },
    onDocument: (fn) => { onDoc = fn; },
    getState: async () => undefined,
    setState: async () => {},
  };
  const context = {
    window: { typora: { view: sdk }, addEventListener() {} },
    document: {
      hidden: false,
      querySelector: () => output,
      createElement: makeNode,
      createTextNode: (text) => ({ nodeType: 3, textContent: text }),
      addEventListener() {},
    },
    setInterval: () => 1,
    clearInterval() {},
  };
  runInNewContext(await readFile(new URL(WORKSPACE + "views/tasks.js", import.meta.url), "utf8"), context);
  onDoc({ blocks: [{ id: "blk-1" }] });
  await delay(30);

  const tablist = output.children.find((node) => node.attrs?.role === "tablist");
  assert.ok(tablist, "侧栏顶部应渲染标签切换栏");
  const tabs = tablist.children;
  const overdueTab = tabs.find((b) => b.textContent.includes("逾期") && b.attrs?.["data-tab"] === "overdue");
  assert.ok(overdueTab, "应有逾期标签");
  assert.match(overdueTab.textContent, /1/, "有逾期时应显示逾期数量");
  const noneTab = tabs.find((b) => b.attrs?.["data-tab"] === "none");
  assert.ok(noneTab, "应有无日期标签");
  noneTab.click();
  await delay(10);
  const allText = JSON.stringify(output);
  assert.match(allText, /无日期项/);
  assert.doesNotMatch(allText, /逾期项/);
});

test("0.2.0：搜索视图支持方向键选择、回车展开、Esc 清空、切回保留词、同名目录与一键复制路径", async () => {
  const storage = new Map();
  let savedState = { query: "发布" };
  const copied = [];
  const makeNode = (tag) => {
    const node = {
      tag,
      className: "",
      textContent: "",
      value: "",
      hidden: false,
      attrs: {},
      listeners: {},
      children: [],
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
      replaceChildren(...items) { this.children = [...items]; },
      append(...items) { this.children.push(...items); },
      scrollIntoView() {},
      focus() {},
      click() { for (const fn of this.listeners.click ?? []) fn(); },
      dispatch(type, event = {}) {
        const ev = { preventDefault() {}, ...event };
        for (const fn of this.listeners[type] ?? []) fn(ev);
      },
    };
    return node;
  };
  const input = makeNode("input");
  const matches = makeNode("div");
  const docListeners = {};
  let onDoc;
  let pollFn;
  const sdk = {
    storage: {
      get: async (k) => storage.get(k),
      set: async (k, v) => { storage.set(k, v); },
    },
    getState: async () => savedState,
    setState: async (next) => { savedState = next; },
    onDocument: (fn) => { onDoc = fn; },
    log() {},
  };
  const context = {
    window: { typora: { view: sdk }, addEventListener() {} },
    navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } },
    document: {
      querySelector: (sel) => (sel === "#query" ? input : matches),
      createElement: makeNode,
      addEventListener(type, fn) { (docListeners[type] ??= []).push(fn); },
    },
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    setInterval: (fn) => { pollFn = fn; return 1; },
    clearInterval() {},
  };
  runInNewContext(await readFile(new URL(WORKSPACE + "views/search.js", import.meta.url), "utf8"), context);
  await delay(10);
  assert.equal(input.value, "发布", "重新进入搜索视图时应恢复上次搜索词");

  onDoc({ blocks: [{ id: "blk-s" }] });
  await delay(10);
  const req = storage.get("search-request-blk-s");
  assert.equal(req?.query, "发布");
  storage.set("search-response-blk-s", {
    id: req.id,
    results: [
      { name: "计划", path: "项目A/计划.md", folder: "项目A", heading: "排期", snippet: [{ text: "发布", match: true }] },
      { name: "计划", path: "项目B/计划.md", folder: "项目B", heading: "排期", snippet: [{ text: "发布", match: true }] },
    ],
  });
  await pollFn();
  await delay(10);

  assert.equal(matches.children.length, 2);
  assert.match(JSON.stringify(matches.children[0]), /项目A/, "同名笔记应直接显示区分目录");

  // 方向键选中第 1 项，再向下到第 2 项，回车展开第 2 项路径
  input.dispatch("keydown", { key: "ArrowDown" });
  assert.equal(matches.children[0].attrs["aria-selected"], "true");
  input.dispatch("keydown", { key: "ArrowDown" });
  assert.equal(matches.children[1].attrs["aria-selected"], "true");
  input.dispatch("keydown", { key: "Enter" });
  const secondCode = matches.children[1].children.find((n) => n.tag === "code");
  assert.equal(secondCode.hidden, false, "回车应展开当前选中项路径");

  // 点击一键复制路径
  const copyBtn = matches.children[1].children
    .flatMap((n) => (n.children?.length ? n.children : [n]))
    .find((n) => n.tag === "button" && n.textContent === "复制路径");
  assert.ok(copyBtn, "应提供一键复制路径按钮");
  copyBtn.click();
  await delay(10);
  assert.deepEqual(copied, ["项目B/计划.md"]);

  // Esc 清空搜索词与结果
  input.dispatch("keydown", { key: "Escape" });
  assert.equal(input.value, "");
  assert.equal(savedState.query, "");
  assert.equal(matches.textContent, "请输入关键词");
});

test("0.3.0：复习侧栏展示失联排期列表，支持手动关联与二次确认删除", async () => {
  const storage = new Map([
    ["detail-contexts", {
      "blk-r": {
        updated: Date.now(),
        review: {
          scope: "scope-orphan-ui",
          due: 0,
          reviewedToday: 0,
          streak: 0,
          upcoming: [],
          next: null,
          conflictCount: 0,
          orphans: [
            {
              id: "orphan-1",
              due: "2026-12-25",
              interval: 6,
              repetitions: 2,
              path: "旧目录/甲.md",
              prompt: "核心原则",
              candidates: [
                { id: "cand-1", path: "归档/副本1.md", name: "副本1", question: "核心原则" },
                { id: "cand-2", path: "归档/副本2.md", name: "副本2", question: "核心原则" },
              ],
            },
          ],
          unscheduledCards: [],
        },
      },
    }],
  ]);
  const makeNode = (tag) => {
    const node = {
      tag,
      className: "",
      textContent: "",
      value: "",
      hidden: false,
      disabled: false,
      attrs: {},
      listeners: {},
      children: [],
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
      replaceChildren(...items) { this.children = [...items]; },
      append(...items) {
        for (const item of items) {
          this.children.push(item);
          if (this.tag === "select" && item.tag === "option" && !this.value) this.value = item.value;
        }
      },
      click() { for (const fn of this.listeners.click ?? []) fn(); },
    };
    return node;
  };
  const output = makeNode("main");
  const migration = makeNode("section");
  let onDoc;
  let pollFn;
  const sdk = {
    storage: {
      get: async (k) => storage.get(k),
      set: async (k, v) => { storage.set(k, v); },
    },
    onDocument: (fn) => { onDoc = fn; },
    log() {},
  };
  const context = {
    window: { typora: { view: sdk }, addEventListener() {} },
    document: {
      hidden: false,
      querySelector: (sel) => (sel === "#output" ? output : migration),
      createElement: makeNode,
      addEventListener() {},
    },
    setInterval: (fn) => { pollFn = fn; return 1; },
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
  };
  runInNewContext(await readFile(new URL(WORKSPACE + "views/review.js", import.meta.url), "utf8"), context);
  onDoc({ blocks: [{ id: "blk-r" }] });
  await delay(30);

  const walk = (node, acc = []) => {
    if (!node || typeof node !== "object") return acc;
    acc.push(node);
    for (const child of node.children ?? []) walk(child, acc);
    return acc;
  };
  const findBtn = (label) => walk(output).find((n) => n.tag === "button" && n.textContent === label);
  const orphanDetails = walk(output).find((n) => n.tag === "details" && n.className === "orphan-section");
  assert.ok(orphanDetails, "有失联排期时应渲染失联排期区域");

  // 手动关联第 2 个候选
  const select = walk(orphanDetails).find((n) => n.tag === "select");
  assert.ok(select, "应提供候选卡片下拉框");
  select.value = "cand-2";
  const linkBtn = findBtn("关联");
  assert.ok(linkBtn);
  linkBtn.click();
  await delay(10);
  const linkKey = [...storage.keys()].find((k) => k.startsWith("review-link-request-"));
  assert.ok(linkKey, "点击关联应提交 review-link-request");
  assert.equal(storage.get(linkKey).orphanId, "orphan-1");
  assert.equal(storage.get(linkKey).targetCardId, "cand-2");

  // 模拟后端完成关联请求，解除 orphanBusy
  storage.set("review-responses", { [linkKey]: { error: "", linked: true, at: Date.now() } });
  pollFn();
  await delay(20);

  // 删除失联排期：先点「删除」不会直接发送请求，点「确认删除」才发送
  const delBtn = findBtn("删除");
  assert.ok(delBtn);
  delBtn.click();
  await delay(10);
  assert.equal([...storage.keys()].some((k) => k.startsWith("review-delete-request-")), false, "未二次确认不得发送删除请求");
  const confirmBtn = findBtn("确认删除");
  assert.ok(confirmBtn, "点击删除后应出现确认删除按钮");
  confirmBtn.click();
  await delay(10);
  const delKey = [...storage.keys()].find((k) => k.startsWith("review-delete-request-"));
  assert.ok(delKey, "确认删除后应提交 review-delete-request");
  assert.equal(storage.get(delKey).confirmed, true);
});

test("Workspace 所有视图样式不含单侧粗色条", async () => {
  const { findSideBars } = await import("../scripts/check-styles.mjs");
  for (const file of ["tasks.css", "search.css", "review.css", "query.css", "relations.css", "track.css"]) {
    const css = await readFile(new URL(WORKSPACE + "views/" + file, import.meta.url), "utf8");
    assert.deepEqual(findSideBars(css), [], `${file} 不应包含单侧粗色条`);
  }
});

test("0.2.0 边界：search-workspace 命令面板在同名笔记时显示区分目录", async (t) => {
  const { registerSearch } = await import(WORKSPACE + "index/search-controller.js");
  const { parseVaultNote } = await import(WORKSPACE + "core/parse.js");
  const subscriptions = [];
  t.after(() => subscriptions.forEach((s) => s.dispose()));
  let handler;
  let pickedItems;
  const api = {
    document: { info: async () => ({ path: "" }), getBlocks: async () => [] },
    storage: { get: async () => undefined, set: async () => {}, remove: async () => {}, keys: async () => [] },
    commands: { register: (id, fn) => { if (id === "search-workspace") handler = fn; return { dispose() {} }; } },
    ui: {
      input: async () => "发布排期",
      toast: async () => {},
      quickPick: async (items) => { pickedItems = items; return null; },
    },
  };
  const recs = [
    parseVaultNote("项目A/计划.md", "# 计划\n发布排期"),
    parseVaultNote("项目B/计划.md", "# 计划\n发布排期"),
  ];
  registerSearch(api, {
    state: async () => ({ status: "ready", scope: "s1", revision: "r1", records: recs }),
    onChange: () => ({ dispose() {} }),
  }, subscriptions);
  await handler();
  assert.equal(pickedItems.length, 2);
  assert.ok(pickedItems.some((item) => item.description.includes("项目A")), "quickPick 应展示同名笔记的区分目录");
  assert.ok(pickedItems.some((item) => item.description.includes("项目B")), "quickPick 应展示同名笔记的区分目录");
});
