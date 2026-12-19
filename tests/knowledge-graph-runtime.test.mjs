import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { activate as activateGraph } from "../advanced/ignorance.knowledge-graphs/main.js";
import { AI_PREFIX, AI_DONE } from "../advanced/ignorance.knowledge-graphs/index/graph-ai.js";
import { REFRESH_PREFIX, REFRESH_DONE } from "../advanced/ignorance.knowledge-graphs/index/graph-refresh.js";
import { cacheFile } from "../advanced/ignorance.knowledge-graphs/index/store.js";

function createFakeTypora({ files = {}, currentPath = null, currentMarkdown = "", settings = {}, aiStatus = { ready: true, model: "synthetic-model" }, aiReply = "{}" } = {}) {
  const fileMap = new Map(Object.entries(files));
  const kv = new Map();
  const storageFiles = new Map();
  const commands = new Map();
  const toasts = [];
  const aiCalls = [];
  const docListeners = [];
  const settingListeners = [];
  const root = "/synthetic-vault";
  let activePath = currentPath;
  let activeMarkdown = currentMarkdown;

  const api = {
    workspace: {
      folders: async () => [root],
      listFiles: async () => [...fileMap.keys()],
      readFile: async (f) => {
        if (!fileMap.has(f)) throw new Error(`missing: ${f}`);
        return fileMap.get(f);
      },
    },
    document: {
      info: async () => (activePath ? { path: activePath } : null),
      getBlocks: async () => (activePath ? [{ id: `blk:${activePath}` }] : []),
      onDidChange: (fn) => { docListeners.push(fn); return { dispose() {} }; },
    },
    editor: {
      getMarkdown: async () => activeMarkdown,
    },
    settings: {
      get: (key) => (key ? settings[key] : settings),
      onDidChange: (fn) => { settingListeners.push(fn); return { dispose() {} }; },
    },
    storage: {
      keys: async () => [...kv.keys()],
      get: async (k) => kv.get(k),
      set: async (k, v) => { kv.set(k, v); },
      remove: async (k) => { kv.delete(k); },
      update: async (k, fn) => { kv.set(k, fn(kv.get(k))); },
      files: {
        list: async () => [...storageFiles].map(([path, v]) => ({ path, size: v.length, mtime: 0 })),
        readText: async (k) => storageFiles.get(k),
        write: async (k, v) => { storageFiles.set(k, v); },
        delete: async (k) => { storageFiles.delete(k); },
      },
    },
    runtime: {
      lock: async (_key, work) => work(),
    },
    commands: {
      register: (id, fn) => { commands.set(id, fn); return { dispose() {} }; },
    },
    ui: {
      toast: async (msg) => { toasts.push(msg); },
    },
    ai: {
      status: async () => aiStatus,
      complete: async (req) => { aiCalls.push(req); return typeof aiReply === "function" ? aiReply(req) : aiReply; },
    },
  };

  return {
    api,
    root,
    kv,
    fileMap,
    storageFiles,
    commands,
    toasts,
    aiCalls,
    setCurrent(p, md = "") { activePath = p; activeMarkdown = md; },
  };
}

async function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error("timed out waiting for condition");
}

test("standalone activation handles empty vault, broken links, same-named notes, refresh, and explicit-only AI", async () => {
  const prevTypora = globalThis.typora;

  // 1. Empty vault (or all excluded)
  {
    const env = createFakeTypora({
      files: { "/synthetic-vault/templates/tpl.md": "# 模板" },
      currentPath: "/synthetic-vault/templates/tpl.md",
      settings: { excludeFolders: "templates/, archive/", graphAi: false },
    });
    globalThis.typora = env.api;
    const ctx = { subscriptions: [] };
    try {
      activateGraph(ctx);
      await waitFor(() => env.kv.get("detail-contexts")?.["blk:/synthetic-vault/templates/tpl.md"]?.graph);
      const snapshot = env.kv.get("detail-contexts")["blk:/synthetic-vault/templates/tpl.md"].graph;
      assert.equal(snapshot.error, undefined);
      assert.equal(snapshot.local[0].nodes.length, 0);
      assert.equal(env.aiCalls.length, 0);
    } finally {
      ctx.subscriptions.forEach((s) => s.dispose());
      globalThis.typora = prevTypora;
    }
  }

  // 2. Same-named notes, broken links, parent hierarchy, explicit AI gating
  {
    const files = {
      "/synthetic-vault/项目/云岭.md": "---\ntags: [规划]\n---\n# 云岭\n[[星河]] [[不存在的笔记]]",
      "/synthetic-vault/项目/星河.md": "---\nparent: 云岭\n---\n# 星河\n- [ ] 待办事项 📅 2026-12-01\n",
      "/synthetic-vault/归档外/云岭.md": "# 另一个云岭",
      "/synthetic-vault/归档外/记录.md": "[[云岭]]",
      "/synthetic-vault/孤立笔记.md": "没有链接",
    };
    const settings = { excludeFolders: "templates/, archive/", graphAi: false, graphAiMaxChars: 500 };
    const env = createFakeTypora({
      files,
      currentPath: "/synthetic-vault/项目/云岭.md",
      settings,
      aiReply: JSON.stringify({ summary: "合成摘要", tags: ["合成标签"], related: [{ path: "孤立笔记.md", reason: "合成理由" }] }),
    });
    globalThis.typora = env.api;
    const ctx = { subscriptions: [] };
    try {
      activateGraph(ctx);
      const scope = await cacheFile(env.root);
      await waitFor(() => env.kv.get("graph-workspaces")?.[scope]?.graph);
      const workspaceGraph = env.kv.get("graph-workspaces")[scope].graph;
      const nodeIds = workspaceGraph.nodes.map((n) => n.id);
      assert.ok(nodeIds.includes("项目/云岭.md") && nodeIds.includes("归档外/云岭.md"), "同名笔记应作为独立节点保留");
      assert.ok(nodeIds.includes("broken:不存在的笔记"), "断链应生成 broken 节点");
      assert.ok(workspaceGraph.edges.some((e) => e.source === "归档外/记录.md" && e.target === "归档外/云岭.md"), "同名链接优先匹配最近目录");
      assert.ok(workspaceGraph.edges.some((e) => e.kind === "parent" && e.source === "项目/星河.md" && e.target === "项目/云岭.md"));
      assert.equal(env.aiCalls.length, 0, "未触发时不得自动调用外部模型");

      // Trigger AI while switch is OFF -> error reported, 0 calls
      const offReq = `${AI_PREFIX}off-1`;
      await env.api.storage.set(offReq, { at: Date.now(), scope, kind: "note", path: "项目/云岭.md", name: "云岭", sources: [] });
      await waitFor(() => env.kv.get(AI_DONE)?.[offReq]);
      assert.match(env.kv.get(AI_DONE)[offReq].error, /未开启/);
      assert.equal(env.aiCalls.length, 0);

      // Enable switch and trigger explicitly -> calls model once, does not mutate files
      settings.graphAi = true;
      const onReq = `${AI_PREFIX}on-1`;
      await env.api.storage.set(onReq, { at: Date.now(), scope, kind: "note", path: "项目/云岭.md", name: "云岭", sources: [] });
      await waitFor(() => env.kv.get(AI_DONE)?.[onReq]);
      assert.equal(env.aiCalls.length, 1);
      assert.equal(env.kv.get(AI_DONE)[onReq].result.summary, "合成摘要");

      // Refresh request round-trip
      const refReq = `${REFRESH_PREFIX}r1`;
      await env.api.storage.set(refReq, { at: Date.now(), scope });
      await waitFor(() => env.kv.get(REFRESH_DONE)?.[refReq]);
      assert.equal(env.kv.get(REFRESH_DONE)[refReq].error, "");
    } finally {
      ctx.subscriptions.forEach((s) => s.dispose());
      globalThis.typora = prevTypora;
    }
  }
});

test("Knowledge Graphs and Workspace manifests have no conflicting IDs, commands, detail views or fence renderers", () => {
  const kg = JSON.parse(fs.readFileSync(path.resolve("advanced/ignorance.knowledge-graphs/typora-extension.json"), "utf8"));
  const ws = JSON.parse(fs.readFileSync(path.resolve("advanced/ignorance.workspace/typora-extension.json"), "utf8"));

  assert.equal(kg.id, "ignorance.knowledge-graphs");
  assert.notEqual(kg.id, ws.id);

  const kgCmds = new Set((kg.contributes?.commands ?? []).map((c) => c.id));
  const wsCmds = new Set((ws.contributes?.commands ?? []).map((c) => c.id));
  for (const id of kgCmds) assert.ok(!wsCmds.has(id), `命令 ID 冲突: ${id}`);

  const kgViews = new Set((kg.contributes?.detailViews ?? []).map((v) => v.id));
  const wsViews = new Set((ws.contributes?.detailViews ?? []).map((v) => v.id));
  for (const id of kgViews) assert.ok(!wsViews.has(id), `侧栏视图 ID 冲突: ${id}`);

  assert.equal(kg.contributes?.fenceRenderers ?? undefined, undefined);
});

test("a note saved for the first time joins the graph without a document change event (C1 in host)", async () => {
  const prevTypora = globalThis.typora;
  const env = createFakeTypora({ files: { "/synthetic-vault/a.md": "# 甲" }, currentPath: "/synthetic-vault/a.md", currentMarkdown: "# 甲" });
  globalThis.typora = env.api;
  const ctx = { subscriptions: [] };
  try {
    activateGraph(ctx);
    const key = await cacheFile(env.root);
    await waitFor(() => env.storageFiles.has(key));
    env.fileMap.set("/synthetic-vault/新建.md", "# 新建\n\n[[a]]");
    env.setCurrent("/synthetic-vault/新建.md", "# 新建\n\n[[a]]");
    // The host does not report edits in tabs opened after activation, so nothing is emitted here.
    await waitFor(() => env.kv.get("graph-workspaces")?.[key]?.graph?.nodes?.some((n) => n.id === "新建.md"), 5000);
  } finally {
    ctx.subscriptions.forEach((s) => s.dispose());
    globalThis.typora = prevTypora;
  }
});
