import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const ROOT = "/验收";
const ADVANCED = "../advanced/";

async function until(predicate) {
  for (let i = 0; i < 80; i++) {
    const value = await predicate();
    if (value) return value;
    await delay(50);
  }
  throw new Error("模拟宿主没有收到预期结果");
}

function createHost(t, { notes, current, settings = {}, demand = {}, folders }) {
  const values = new Map(Object.entries(demand));
  const files = new Map();
  const commands = new Map();
  const resolvers = new Map();
  const locks = new Map();
  const notices = [];
  const docChangeListeners = new Set();
  const state = {
    reads: 0,
    writes: 0,
    blockId: "first-block",
    current,
    folders: folders ?? [ROOT],
    notes: { ...notes },
  };
  const noop = () => ({ dispose() {} });
  const api = {
    settings: { get: (key) => key ? settings[key] : settings, onDidChange: noop },
    workspace: {
      folders: () => state.folders,
      listFiles: () => Object.keys(state.notes).map((name) => `${ROOT}/${name}`),
      readFile: (path) => {
        state.reads++;
        const rel = path.slice(ROOT.length + 1);
        if (!Object.hasOwn(state.notes, rel)) throw new Error("not found");
        return state.notes[rel];
      },
    },
    editor: { getMarkdown: () => state.notes[state.current] ?? "", replaceDocument: () => { state.writes++; } },
    document: {
      info: () => ({ path: state.current ? `${ROOT}/${state.current}` : "" }),
      getBlocks: () => (state.blockId ? [{ id: state.blockId, type: "heading" }] : []),
      onDidChange: (listener) => {
        docChangeListeners.add(listener);
        return { dispose: () => docChangeListeners.delete(listener) };
      },
    },
    views: { registerFenceResolver: (id, value) => { resolvers.set(id, value); return noop(); } },
    commands: { register: (id, value) => { commands.set(id, value); return noop(); } },
    storage: {
      get: async (key) => values.get(key),
      set: async (key, value) => { values.set(key, value); },
      update: async (key, change) => {
        const value = change(values.get(key));
        values.set(key, value);
        return value;
      },
      keys: async () => [...values.keys()],
      remove: async (key) => { values.delete(key); },
      files: {
        readText: async (key) => {
          if (!files.has(key)) throw new Error("not found");
          return files.get(key);
        },
        list: async () => [...files.keys()],
        write: async (key, value) => { files.set(key, value); },
      },
    },
    runtime: {
      lock: (key, operation) => {
        const result = (locks.get(key) ?? Promise.resolve()).then(operation);
        locks.set(key, result.catch(() => {}));
        return result;
      },
    },
    ui: { toast: async (notice) => { notices.push(notice); } },
  };
  const saved = globalThis.typora;
  globalThis.typora = api;
  const subscriptions = [];
  t.after(() => {
    subscriptions.forEach((subscription) => subscription.dispose());
    globalThis.typora = saved;
  });
  const emitDocChange = () => { for (const listener of docChangeListeners) listener(); };
  return { values, files, commands, resolvers, notices, state, subscriptions, emitDocChange };
}

async function render(host, id, source) {
  let onMessage;
  let model;
  const panel = { postMessage: (next) => { model = next; }, onMessage: (callback) => { onMessage = callback; } };
  host.resolvers.get(id).resolve({ source }, panel);
  onMessage("ready");
  try {
    await until(() => {
      if (!model || /建立索引/.test(model.message ?? "")) {
        void onMessage("refresh");
        return false;
      }
      return true;
    });
  } catch (error) {
    throw new Error(`${error.message}：${JSON.stringify(model)}`);
  }
  return model;
}

const STAR = "---\nowner: 甲\ndate: 2026-11-16\n睡眠: 7\n---\n\n# 星河\n\n- [ ] 买菜 📅 2026-11-25\n\n问题 :: 答案\n";
const REVIEW = "---\ndate: 2026-11-18\n睡眠: 7.5h\n---\n\n评审引用 [[星河]]\n";

test("workspace：从激活到 query、tasks、track 三个代码块出结果且只扫描一次工作区", async (t) => {
  const host = createHost(t, { notes: { "项目/星河.md": STAR, "项目/评审.md": REVIEW, "项目/空白.md": "没有属性\n" }, current: "项目/星河.md" });
  const { activate } = await import(ADVANCED + "ignorance.workspace/main.js");
  activate({ subscriptions: host.subscriptions });

  const qModel = await render(host, "query", "from: 项目/\nwhere: owner = \"甲\"\nfields: 文件, owner");
  assert.deepEqual(qModel.groups[0].rows[0].cells, ["星河", "甲"]);

  const tModel = await render(host, "tasks", "status: open");
  assert.equal(tModel.count, 1);
  assert.match(tModel.groups[0].rows[0].cells.join(" "), /买菜/);

  const vModel = await render(host, "track", "from: 项目/\nfield: 睡眠\nrange: last 3660d");
  assert.deepEqual(vModel.points.map(({ value }) => value), [7, 7.5]);
  assert.equal(vModel.skipped, 1);

  assert.equal(host.state.reads, 3, "six modules in workspace share one scan");
  assert.equal(host.state.writes, 0);
});

test("workspace：关系、未来七天任务与复习侧栏可同时活跃且互不覆盖", async (t) => {
  const future = Date.now() + 60_000;
  const host = createHost(t, {
    notes: { "项目/星河.md": STAR, "项目/评审.md": REVIEW },
    current: "项目/星河.md",
    settings: { reviewReminders: false },
    demand: {
      "relations-demand": { "first-block": future },
      "week-demand": { "first-block": future },
      "review-demand": { "first-block": future },
    },
  });
  const { activate } = await import(ADVANCED + "ignorance.workspace/main.js");
  activate({ subscriptions: host.subscriptions });
  const ctx = await until(() => {
    const entry = host.values.get("detail-contexts")?.["first-block"];
    return entry?.relations && entry?.week && entry?.review ? entry : undefined;
  });
  assert.equal(ctx.relations.incoming.length, 1);
  assert.equal(ctx.relations.incoming[0].name, "评审");
  assert.equal(typeof ctx.week.count, "number");
  assert.equal(ctx.review.next.question, "问题");
});

test("workspace：搜索请求得到带高亮片段的结果，不写文档", async (t) => {
  const host = createHost(t, { notes: { "项目/星河.md": STAR, "项目/评审.md": REVIEW }, current: "项目/星河.md" });
  const { activate } = await import(ADVANCED + "ignorance.workspace/main.js");
  activate({ subscriptions: host.subscriptions });
  host.values.set("search-request-first-block", { id: "search-one", query: "星河", at: Date.now() });
  const result = await until(() => host.values.get("search-response-first-block")?.results);
  assert.equal(result[0].name, "星河");
  assert.ok(result[0].snippet.some(({ match }) => match));
  assert.equal(host.state.writes, 0);
  assert.ok(host.commands.has("search-workspace"));
});

test("workspace：重复评分只计一次，重建索引复用缓存且不写文档", async (t) => {
  const host = createHost(t, {
    notes: { "项目/星河.md": STAR },
    current: "项目/星河.md",
    settings: { reviewReminders: false },
    demand: { "review-demand": { "first-block": Date.now() + 60_000, "replacement-block": Date.now() + 60_000 } },
  });
  const { activate } = await import(ADVANCED + "ignorance.workspace/main.js");
  activate({ subscriptions: host.subscriptions });
  const model = await until(() => host.values.get("detail-contexts")?.["first-block"]?.review?.next && host.values.get("detail-contexts")["first-block"].review);
  const card = model.next;
  assert.equal(card.question, "问题");
  for (const key of ["review-request-one", "review-request-two"]) {
    host.values.set(key, { card: card.id, version: 0, quality: 4, scope: model.scope, at: Date.now() });
  }
  const responses = await until(() => {
    const result = host.values.get("review-responses");
    return result?.["review-request-one"] && result?.["review-request-two"] && result;
  });
  assert.equal(responses["review-request-one"].error, "");
  assert.match(responses["review-request-two"].error, /其他窗口/);
  const review = host.values.get(model.scope + "-review");
  assert.equal(review.records[card.id].version, 1);
  assert.deepEqual(Object.values(review.history), [1]);
  assert.equal(host.state.writes, 0);

  host.state.blockId = "replacement-block";
  assert.ok(host.commands.has("rebuild-flashcards"));
  assert.ok(host.commands.has("rebuild-workspace"));
  await host.commands.get("rebuild-flashcards")();
  assert.ok(host.notices.some((notice) => notice.includes("复用 1 个文件的解析缓存")));
  const replacement = await until(() => host.values.get("detail-contexts")?.["replacement-block"]?.review);
  assert.equal(replacement.reviewedToday, 1);
  assert.equal(replacement.next, null);
});

test("workspace：没有被使用时不扫描工作区", async (t) => {
  const host = createHost(t, { notes: { "项目/星河.md": STAR }, current: "项目/星河.md" });
  const { activate } = await import(ADVANCED + "ignorance.workspace/main.js");
  activate({ subscriptions: host.subscriptions });
  await delay(400);
  assert.equal(host.state.reads, 0);
  assert.equal(host.files.size, 0);
});

test("workspace：编辑防抖更新共用索引且新建笔记无需重建即可被查询与搜索", async (t) => {
  const host = createHost(t, { notes: { "项目/星河.md": STAR, "项目/评审.md": REVIEW }, current: "项目/星河.md" });
  const { activate } = await import(ADVANCED + "ignorance.workspace/main.js");
  activate({ subscriptions: host.subscriptions });

  const initial = await render(host, "query", 'from: 项目/\nwhere: owner = "丙"');
  assert.equal(initial.count, 0);
  const readsAfterInitial = host.state.reads;

  // 新建笔记并通过 document.onDidChange 触发 300ms 防抖写入
  host.state.current = "项目/火星.md";
  host.state.notes["项目/火星.md"] = "---\nowner: 丙\n---\n\n# 火星计划\n\n- [ ] 火星任务 📅 2026-11-29\n";
  host.emitDocChange();
  await delay(420);

  const afterQuery = await render(host, "query", 'from: 项目/\nwhere: owner = "丙"');
  assert.equal(afterQuery.count, 1);
  assert.equal(afterQuery.groups[0].rows[0].cells[0], "火星");

  host.values.set("search-request-first-block", { id: "search-mars", query: "火星计划", at: Date.now() });
  const searchResult = await until(() => {
    const res = host.values.get("search-response-first-block");
    return res?.id === "search-mars" ? res.results : undefined;
  });
  assert.equal(searchResult[0].name, "火星");
  assert.equal(host.state.reads, readsAfterInitial, "新建笔记增量写入不应重新扫描整个工作区");
});

test("workspace：停用后清理所有定时器与防抖回调，不再扫描或响应请求", async (t) => {
  const host = createHost(t, { notes: { "项目/星河.md": STAR }, current: "项目/星河.md" });
  const { activate } = await import(ADVANCED + "ignorance.workspace/main.js");
  activate({ subscriptions: host.subscriptions });

  // 触发防抖编辑后立即停用
  host.emitDocChange();
  while (host.subscriptions.length) host.subscriptions.pop().dispose();

  host.values.set("relations-demand", { "first-block": Date.now() + 60_000 });
  host.values.set("search-request-first-block", { id: "after-dispose", query: "星河", at: Date.now() });
  await delay(450);

  assert.equal(host.state.reads, 0, "停用后不应再触发工作区扫描");
  assert.equal(host.values.get("search-response-first-block"), undefined, "停用后不应再响应搜索请求");
  assert.equal(host.values.get("detail-contexts"), undefined, "停用后不应再刷新侧栏快照");
});

test("workspace：空工作区与多视图交替切换表现准确且不互相覆盖", async (t) => {
  const host = createHost(t, {
    notes: { "项目/星河.md": STAR, "项目/评审.md": REVIEW },
    current: "项目/星河.md",
    folders: [],
  });
  const { activate } = await import(ADVANCED + "ignorance.workspace/main.js");
  activate({ subscriptions: host.subscriptions });

  const emptyFence = await render(host, "query", "from: 项目/");
  assert.match(emptyFence.message ?? "", /打开工作区/);
  assert.equal(host.state.reads, 0);

  // 打开工作区后，先只激活 week 侧栏，再切入 relations，再切换当前文档
  host.state.folders = [ROOT];
  const future = Date.now() + 60_000;
  host.values.set("week-demand", { "first-block": future });
  await host.commands.get("rebuild-workspace")();
  const weekOnly = await until(() => host.values.get("detail-contexts")?.["first-block"]);
  assert.ok(weekOnly.week);
  assert.equal(Object.hasOwn(weekOnly, "relations"), false, "未请求 relations 时不应写入空 relations 字段");

  host.values.set("relations-demand", { "first-block": future });
  // 未保存路径时 details.js 跳过刷新，不应把空值写入已有上下文
  host.state.current = "";
  await delay(120);
  assert.equal(Object.hasOwn(host.values.get("detail-contexts")?.["first-block"] ?? {}, "relations"), false);
  host.state.current = "项目/评审.md";
  host.state.blockId = "review-block";
  host.values.set("week-demand", { "review-block": future });
  host.values.set("relations-demand", { "review-block": future });
  await host.commands.get("rebuild-workspace")();
  const switched = await until(() => {
    const entry = host.values.get("detail-contexts")?.["review-block"];
    return entry?.week && entry?.relations ? entry : undefined;
  });
  assert.equal(switched.relations.current.name, "评审");
  assert.equal(switched.relations.outgoing[0].path, "项目/星河.md");
});

test("workspace：扫描不完整时重建卡片索引跳过清理，保留既有复习排期", async (t) => {
  const host = createHost(t, {
    notes: { "项目/星河.md": STAR, "项目/损坏.md": "无法读取" },
    current: "项目/星河.md",
    settings: { reviewReminders: false },
    demand: { "review-demand": { "first-block": Date.now() + 60_000 } },
  });
  const origRead = globalThis.typora.workspace.readFile;
  globalThis.typora.workspace.readFile = (path) => {
    if (path.endsWith("损坏.md")) throw new Error("EACCES");
    return origRead(path);
  };

  const { activate } = await import(ADVANCED + "ignorance.workspace/main.js");
  activate({ subscriptions: host.subscriptions });
  const model = await until(() => host.values.get("detail-contexts")?.["first-block"]?.review);
  assert.deepEqual(host.values.get("detail-contexts")["first-block"].indexWarning, {
    indexed: 1, limit: false, depthLimit: false, unreadable: ["项目/损坏.md"],
  });
  const existingRecord = { ease: 2.5, repetitions: 2, interval: 6, due: "2026-12-04", reviewed: "2026-11-28", version: 2 };
  host.values.set(model.scope + "-review", { records: { "orphan-card-in-unreadable-note": existingRecord }, history: {} });

  await host.commands.get("rebuild-flashcards")();
  const after = host.values.get(model.scope + "-review");
  assert.deepEqual(after.records["orphan-card-in-unreadable-note"], existingRecord, "扫描不完整时不得清理排期记录");
});

test("workspace：完整扫描后重建工作区或卡片索引仍保留失联排期", async (t) => {
  const host = createHost(t, {
    notes: { "项目/星河.md": STAR },
    current: "项目/星河.md",
    settings: { reviewReminders: false },
    demand: { "review-demand": { "first-block": Date.now() + 60_000 } },
  });
  const { activate } = await import(ADVANCED + "ignorance.workspace/main.js");
  activate({ subscriptions: host.subscriptions });
  const model = await until(() => host.values.get("detail-contexts")?.["first-block"]?.review);
  const existingRecord = { ease: 2.5, repetitions: 2, interval: 6, due: "2026-12-04", reviewed: "2026-11-28", version: 2 };
  host.values.set(model.scope + "-review", { records: { "moved-card": existingRecord }, history: {} });

  for (const command of ["rebuild-workspace", "rebuild-flashcards"]) {
    await host.commands.get(command)();
    assert.deepEqual(host.values.get(model.scope + "-review").records["moved-card"], existingRecord, command);
  }
});
