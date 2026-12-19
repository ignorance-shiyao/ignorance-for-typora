import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const KG_DIR = path.resolve("advanced/ignorance.knowledge-graphs");
const matchCode = fs.readFileSync(path.join(KG_DIR, "views/graph-match.js"), "utf8");
const graphCode = fs.readFileSync(path.join(KG_DIR, "views/graph.js"), "utf8");
const readmeText = fs.readFileSync(path.join(KG_DIR, "README.md"), "utf8");

class FakeClassList {
  constructor(owner) {
    this.owner = owner;
    this.set = new Set();
  }
  _syncFromAttr(value) {
    this.set = new Set(String(value || "").split(/\s+/).filter(Boolean));
  }
  _syncToAttr() {
    this.owner._attrs.set("class", [...this.set].join(" "));
  }
  add(...names) { names.forEach((n) => n && this.set.add(n)); this._syncToAttr(); }
  remove(...names) { names.forEach((n) => this.set.delete(n)); this._syncToAttr(); }
  toggle(name, force) {
    const on = force === undefined ? !this.set.has(name) : Boolean(force);
    if (on) this.set.add(name); else this.set.delete(name);
    this._syncToAttr();
    return on;
  }
  contains(name) { return this.set.has(name); }
}

class FakeElement {
  constructor(tag, ns = null) {
    this.tagName = tag.toLowerCase();
    this.namespaceURI = ns;
    this._attrs = new Map();
    this._listeners = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.open = false;
    this.value = "";
    this.title = "";
    this.type = "";
    this.placeholder = "";
    this._text = "";
    this.classList = new FakeClassList(this);
  }
  get className() { return this._attrs.get("class") ?? ""; }
  set className(v) { this._attrs.set("class", String(v)); this.classList._syncFromAttr(v); }
  get textContent() {
    if (this.childNodes.length === 0) return this._text;
    return this.childNodes.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }
  set textContent(v) {
    this.childNodes = [];
    this._text = String(v ?? "");
  }
  get firstChild() { return this.childNodes[0] ?? null; }
  setAttribute(name, value) {
    this._attrs.set(name, String(value));
    if (name === "class") this.classList._syncFromAttr(value);
  }
  getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }
  hasAttribute(name) { return this._attrs.has(name); }
  append(...items) {
    for (const item of items) {
      if (item === undefined || item === null) continue;
      if (typeof item === "string") {
        this.childNodes.push(item);
      } else {
        item.parentNode = this;
        this.childNodes.push(item);
      }
    }
  }
  replaceChildren(...items) {
    this.childNodes = [];
    this._text = "";
    this.append(...items);
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatchEvent(event) {
    event.target = event.target ?? this;
    event.preventDefault = event.preventDefault ?? (() => { event.defaultPrevented = true; });
    event.stopPropagation = event.stopPropagation ?? (() => { event._stopped = true; });
    let cursor = this;
    while (cursor && !event._stopped) {
      for (const fn of [...(cursor._listeners.get(event.type) ?? [])]) fn(event);
      cursor = cursor.parentNode;
    }
    return !event.defaultPrevented;
  }
  click() { this.dispatchEvent({ type: "click" }); }
  closest(selector) {
    let cursor = this;
    while (cursor && cursor instanceof FakeElement) {
      if (matchesSimple(cursor, selector)) return cursor;
      cursor = cursor.parentNode;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (!(child instanceof FakeElement)) continue;
        if (matchesSimple(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 560 }; }
  setPointerCapture() {}
}

function matchesSimple(el, selector) {
  if (selector === "circle[data-id]") return el.tagName === "circle" && el.hasAttribute("data-id");
  const parts = selector.split(" ").filter(Boolean);
  if (parts.length > 1) {
    const last = parts[parts.length - 1];
    if (!matchesSimple(el, last)) return false;
    let p = el.parentNode;
    const rest = parts.slice(0, -1).join(" ");
    while (p && p instanceof FakeElement) {
      if (matchesSimple(p, rest)) return true;
      p = p.parentNode;
    }
    return false;
  }
  const attrMatch = /^([a-z0-9_-]*)(?:\.([a-z0-9_.-]+))?(?:\[([^\]=]+)(?:="([^"]*)")?\])?$/i.exec(selector);
  if (!attrMatch) return false;
  const [, tag, classes, attrName, attrVal] = attrMatch;
  if (tag && el.tagName !== tag.toLowerCase()) return false;
  if (classes && !classes.split(".").every((c) => el.classList.contains(c))) return false;
  if (attrName) {
    if (!el.hasAttribute(attrName)) return false;
    if (attrVal !== undefined && el.getAttribute(attrName) !== attrVal) return false;
  }
  return true;
}

function createGraphHarness({ storage = {}, toolbar = false, initialPrefs = {} } = {}) {
  const store = new Map(Object.entries(storage));
  const ls = new Map();
  if (Object.keys(initialPrefs).length) ls.set("graph-view-prefs", JSON.stringify(initialPrefs));
  const doc = new FakeElement("#document");
  const output = new FakeElement("main");
  output.setAttribute("id", "output");
  doc.append(output);
  doc.documentElement = doc;
  doc.fullscreenElement = null;
  doc.createElement = (tag) => new FakeElement(tag);
  doc.createElementNS = (ns, tag) => new FakeElement(tag, ns);

  let docHandler;
  let fullsizeHandler;
  const intervals = [];
  const sdk = {
    capabilities: { toolbar },
    Toolbar: () => ({ ready: Promise.resolve() }),
    Button: (cfg) => cfg,
    storage: {
      get: async (key) => store.get(key),
      set: async (key, value) => { store.set(key, value); },
    },
    onDocument: (fn) => { docHandler = fn; },
    onFullsize: (fn) => { fullsizeHandler = fn; },
  };

  const sandbox = {
    document: doc,
    output,
    sdk,
    localStorage: {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => { ls.set(k, String(v)); },
    },
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval: () => {},
    setTimeout: (fn, ms) => (ms === 6000 ? 1 : setTimeout(fn, Math.min(ms ?? 0, 20))),
    clearTimeout: (id) => { if (typeof id !== "number") clearTimeout(id); },
    requestAnimationFrame: (fn) => { fn(); return 1; },
    console,
    Math, Date, Set, Map, JSON, Object, Array, Number, String, Boolean, Promise,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(matchCode, sandbox, { filename: "graph-match.js" });
  vm.runInContext(graphCode, sandbox, { filename: "graph.js" });

  return {
    doc,
    output,
    store,
    ls,
    sandbox,
    async openDocument(blockId) {
      docHandler({ blocks: [{ id: blockId }] });
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
    },
    async triggerFullsize(fullsize) {
      fullsizeHandler({ fullsize });
      await new Promise((r) => setTimeout(r, 0));
    },
    async pollRead() {
      for (const fn of intervals) await fn();
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

function makeSnapshot({ scope = "s1", current = "项目/n0.md", global, local1, info = {}, version = 1, globalId = "g1" }) {
  const local = [local1 ?? global, local1 ?? global, local1 ?? global];
  return {
    "detail-contexts": {
      "ctx-1": {
        graph: {
          current,
          overflow: false,
          scope,
          version,
          globalId,
          local,
          localInfo: info,
          size: { width: 1000, height: 700 },
          localSize: { width: 600, height: 420 },
        },
      },
    },
    "graph-workspaces": {
      [scope]: {
        id: globalId,
        at: Date.now(),
        bytes: 1000,
        graph: global,
        info,
      },
    },
  };
}

test("60 vs 61 notes: at 61 notes with 20 linked and 41 orphans, hidden orphans must appear in the bottom-left dock capsule", async () => {
  const buildSet = (total, linkedCount) => {
    const nodes = Array.from({ length: total }, (_, i) => ({
      id: `项目/n${i}.md`,
      name: `n${i}`,
      path: `项目/n${i}.md`,
      group: "项目",
      x: 100 + (i % 10) * 60,
      y: 100 + Math.floor(i / 10) * 60,
    }));
    const edges = [];
    for (let i = 1; i < linkedCount; i++) {
      edges.push({ source: `项目/n${i - 1}.md`, target: `项目/n${i}.md`, kind: "link" });
    }
    const info = Object.fromEntries(nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
    return { graph: { nodes, edges }, info };
  };

  // 60 notes: all shown on canvas, dock hidden
  const set60 = buildSet(60, 20);
  const h60 = createGraphHarness({ storage: makeSnapshot({ global: set60.graph, info: set60.info }) });
  await h60.openDocument("ctx-1");
  const select60 = h60.output.querySelector(".scope-select");
  select60.value = "global";
  select60.dispatchEvent({ type: "change" });
  assert.equal(h60.output.querySelectorAll("circle.graph-node").length, 60);
  assert.equal(h60.output.querySelector(".graph-dock").hidden, true);

  // 61 notes (20 linked + 41 orphans): canvas hides 41 orphans, dock MUST show them!
  const set61 = buildSet(61, 20);
  const h61 = createGraphHarness({ storage: makeSnapshot({ global: set61.graph, info: set61.info }) });
  await h61.openDocument("ctx-1");
  const select61 = h61.output.querySelector(".scope-select");
  select61.value = "global";
  select61.dispatchEvent({ type: "change" });
  assert.equal(h61.output.querySelectorAll("circle.graph-node").length, 20);
  const dock = h61.output.querySelector(".graph-dock");
  assert.equal(dock.hidden, false, "61 篇笔记时收起的 41 篇孤立笔记必须显示在左下角孤立胶囊中");
  assert.match(dock.textContent, /孤立 · 41/);
  // Expanding the dock lists orphan buttons and selecting one updates detail
  dock.querySelector(".dock-toggle").click();
  const orphanButtons = dock.querySelectorAll(".dock-panel .pill-link");
  assert.equal(orphanButtons.length, 41);
  orphanButtons[0].click();
  assert.equal(h61.output.querySelector(".graph-detail h2").textContent, orphanButtons[0].textContent);
});

test("61 all-orphan notes: current note stays on canvas and the dock count matches the orphan toggle count", async () => {
  const nodes = Array.from({ length: 61 }, (_, i) => ({
    id: `孤立/o${i}.md`,
    name: `o${i}`,
    path: `孤立/o${i}.md`,
    group: "孤立",
    x: 100 + (i % 10) * 60,
    y: 100 + Math.floor(i / 10) * 60,
  }));
  const info = Object.fromEntries(nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const h = createGraphHarness({
    storage: makeSnapshot({ current: "孤立/o0.md", global: { nodes, edges: [] }, info }),
  });
  await h.openDocument("ctx-1");
  const mode = h.output.querySelector(".scope-select");
  mode.value = "global";
  mode.dispatchEvent({ type: "change" });
  assert.equal(h.output.querySelectorAll("circle.graph-node").length, 1);
  const dock = h.output.querySelector(".graph-dock");
  assert.equal(dock.hidden, false, "全孤立 61 篇时不能让其余 60 篇孤立笔记消失");
  assert.match(dock.textContent, /孤立 · 61/, "胶囊计数应与顶部孤立计数一致");
  assert.equal(vm.runInContext("countRefs.orphans.textContent", h.sandbox), "61");
});

test("ellipse hull encloses every member node even on diagonal extremes", async () => {
  const nodes = [
    { id: "项目/a.md", name: "a", path: "项目/a.md", group: "项目", x: 100, y: 80 },
    { id: "项目/b.md", name: "b", path: "项目/b.md", group: "项目", x: 520, y: 360 },
  ];
  const edges = [{ source: "项目/a.md", target: "项目/b.md", kind: "link" }];
  const info = Object.fromEntries(nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const h = createGraphHarness({ storage: makeSnapshot({ current: "项目/a.md", global: { nodes, edges }, info }) });
  await h.openDocument("ctx-1");
  const ellipse = h.output.querySelector("ellipse.graph-hull-box");
  assert.ok(ellipse, "应绘制分组椭圆外框");
  const cx = Number(ellipse.getAttribute("cx"));
  const cy = Number(ellipse.getAttribute("cy"));
  const rx = Number(ellipse.getAttribute("rx"));
  const ry = Number(ellipse.getAttribute("ry"));
  for (const node of nodes) {
    const norm = ((node.x - cx) / rx) ** 2 + ((node.y - cy) / ry) ** 2;
    assert.ok(norm < 1, `节点 (${node.x}, ${node.y}) 必须在椭圆内，当前归一化距离平方为 ${norm.toFixed(3)}`);
  }
});

test("folder filter clears automatically when switching to a local scope that lacks that folder", async () => {
  const global = {
    nodes: [
      { id: "项目/a.md", name: "a", path: "项目/a.md", group: "项目", x: 200, y: 200 },
      { id: "项目/b.md", name: "b", path: "项目/b.md", group: "项目", x: 300, y: 200 },
      { id: "资料/c.md", name: "c", path: "资料/c.md", group: "资料", x: 500, y: 200 },
    ],
    edges: [{ source: "项目/a.md", target: "项目/b.md", kind: "link" }],
  };
  const local1 = {
    nodes: global.nodes.slice(0, 2),
    edges: global.edges,
  };
  const info = Object.fromEntries(global.nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const h = createGraphHarness({
    initialPrefs: { layout: "side", grouped: true },
    storage: makeSnapshot({ current: "项目/a.md", global, local1, info }),
  });
  await h.openDocument("ctx-1");
  const mode = h.output.querySelector(".scope-select");
  mode.value = "global";
  mode.dispatchEvent({ type: "change" });
  const shareParts = h.output.querySelectorAll(".share-part");
  const docsPart = shareParts.find((b) => b.title.startsWith("资料"));
  assert.ok(docsPart);
  docsPart.click();
  assert.equal(h.output.querySelectorAll("circle.graph-node").length, 1);

  // Switch back to local-1 where folder "资料" does not exist
  const mode2 = h.output.querySelector(".scope-select");
  mode2.value = "local-1";
  mode2.dispatchEvent({ type: "change" });
  assert.equal(h.output.querySelectorAll("circle.graph-node").length, 2, "切回不含已选目录的局部图时应自动清除目录过滤，避免画布变空死锁");
});

test("toggling grouped boundary persists preference and fullscreen+toolbar Esc clears node selection", async () => {
  const nodes = [
    { id: "项目/a.md", name: "a", path: "项目/a.md", group: "项目", x: 200, y: 200 },
    { id: "项目/b.md", name: "b", path: "项目/b.md", group: "项目", x: 360, y: 200 },
  ];
  const edges = [{ source: "项目/a.md", target: "项目/b.md", kind: "link" }];
  const info = Object.fromEntries(nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const h = createGraphHarness({ toolbar: true, storage: makeSnapshot({ current: "项目/a.md", global: { nodes, edges }, info }) });
  await h.openDocument("ctx-1");

  // Toggle grouped button
  const groupBtn = h.output.querySelector('button[aria-label="分组边界"]');
  assert.ok(groupBtn);
  groupBtn.click();
  const saved = JSON.parse(h.ls.get("graph-view-prefs") ?? "{}");
  assert.equal(saved.grouped, false, "切换分组边界后应持久化到 graph-view-prefs");

  // Enter host fullsize, select node b via arrow right, then press Esc to clear selection
  await h.triggerFullsize(true);
  const canvas = h.output.querySelector("svg.graph-canvas");
  canvas.dispatchEvent({ type: "keydown", key: "ArrowRight" });
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "b");
  canvas.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "a", "宿主全屏模式下按 Esc 应能取消节点选中并回到当前笔记");
});

test("small and tightly spaced degree-0 nodes hit reliably by nearest pointer proximity without occluding neighbours", async () => {
  const nodes = [
    { id: "项目/solo.md", name: "solo", path: "项目/solo.md", group: "项目", x: 200, y: 200 },
    { id: "项目/left.md", name: "left", path: "项目/left.md", group: "项目", x: 300, y: 200 },
    { id: "项目/right.md", name: "right", path: "项目/right.md", group: "项目", x: 314, y: 200 },
  ];
  const info = Object.fromEntries(nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const h = createGraphHarness({ storage: makeSnapshot({ current: "项目/solo.md", global: { nodes, edges: [] }, info }) });
  await h.openDocument("ctx-1");
  const canvas = h.output.querySelector("svg.graph-canvas");
  const [vx, vy, vw, vh] = canvas.getAttribute("viewBox").split(" ").map(Number);
  const box = canvas.getBoundingClientRect();
  const toScreen = (x, y) => ({
    clientX: box.left + ((x - vx) / vw) * box.width,
    clientY: box.top + ((y - vy) / vh) * box.height,
  });

  // Slightly off-center click (6px away from node left) still hits left without being stolen by right
  const nearLeft = toScreen(300, 200);
  canvas.dispatchEvent({ type: "pointerdown", pointerId: 1, clientX: nearLeft.clientX - 6, clientY: nearLeft.clientY });
  canvas.dispatchEvent({ type: "pointerup", pointerId: 1, clientX: nearLeft.clientX - 6, clientY: nearLeft.clientY });
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "left");

  // Direct center click on right hits right cleanly
  const onRight = toScreen(314, 200);
  canvas.dispatchEvent({ type: "pointerdown", pointerId: 1, clientX: onRight.clientX, clientY: onRight.clientY });
  canvas.dispatchEvent({ type: "pointerup", pointerId: 1, clientX: onRight.clientX, clientY: onRight.clientY });
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "right");

  // Clicking right again toggles selection off back to current note
  canvas.dispatchEvent({ type: "pointerdown", pointerId: 1, clientX: onRight.clientX, clientY: onRight.clientY });
  canvas.dispatchEvent({ type: "pointerup", pointerId: 1, clientX: onRight.clientX, clientY: onRight.clientY });
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "solo");
});

test("workspace switch resets folder filter and dock state; browser fullscreen Esc clears selection before exiting", async () => {
  const makeNodes = (prefix) => ({
    nodes: [
      { id: `${prefix}/a.md`, name: "a", path: `${prefix}/a.md`, group: prefix, x: 200, y: 200 },
      { id: `${prefix}/b.md`, name: "b", path: `${prefix}/b.md`, group: prefix, x: 360, y: 200 },
    ],
    edges: [{ source: `${prefix}/a.md`, target: `${prefix}/b.md`, kind: "link" }],
  });
  const g1 = makeNodes("旧库");
  const g2 = makeNodes("新库");
  const info1 = Object.fromEntries(g1.nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const info2 = Object.fromEntries(g2.nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const storage = makeSnapshot({ scope: "s1", current: "旧库/a.md", global: g1, info: info1, globalId: "gid1" });
  const h = createGraphHarness({ toolbar: false, initialPrefs: { layout: "side", grouped: true }, storage });
  await h.openDocument("ctx-1");

  // Browser fullscreen (no host toolbar): select node b, first Esc clears selection, second Esc exits fullscreen
  const fullBtn = h.output.querySelector('button[aria-label="全屏显示"]');
  fullBtn.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.output.classList.contains("graph-full"), true);
  let canvas = h.output.querySelector("svg.graph-canvas");
  canvas.dispatchEvent({ type: "keydown", key: "ArrowRight" });
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "b");
  canvas.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "a", "第一次按 Esc 应取消节点选择");
  assert.equal(h.output.classList.contains("graph-full"), true, "取消选择时不应同时退出全屏");
  canvas = h.output.querySelector("svg.graph-canvas");
  canvas.dispatchEvent({ type: "keydown", key: "Escape" });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.output.classList.contains("graph-full"), false, "无选中节点时再次按 Esc 应退出全屏");

  // Switch workspace scope: folder filter from s1 must not hide nodes in s2
  const s2 = makeSnapshot({ scope: "s2", current: "新库/a.md", global: g2, info: info2, globalId: "gid2" });
  h.store.set("detail-contexts", s2["detail-contexts"]);
  h.store.set("graph-workspaces", s2["graph-workspaces"]);
  await h.pollRead();
  assert.equal(h.output.querySelectorAll("circle.graph-node").length, 2);
});

test("README clearly distinguishes local graph computation from optional model suggestions", () => {
  const firstParagraph = readmeText.split("\n\n")[1] ?? "";
  assert.ok(!/no network access/i.test(firstParagraph), "README 开头不应笼统写 no network access，需与后文可选模型整理区分");
  assert.match(readmeText, /可选|optional/i);
});

test("AI suggestion hides stale result when revision, model, maxChars, or scope changes, and shows model name", async () => {
  const nodes = [
    { id: "项目/a.md", name: "a", path: "项目/a.md", group: "项目", x: 200, y: 200 },
  ];
  const info = { "项目/a.md": { open: 0, done: 0, due: null, cards: 0, tags: ["规划"], props: [] } };
  const snap = makeSnapshot({ scope: "s1", current: "项目/a.md", global: { nodes, edges: [] }, info, version: 1, globalId: "g1" });
  snap["detail-contexts"]["ctx-1"].graph.revision = "rev-1";
  snap["detail-contexts"]["ctx-1"].graph.aiModel = "gpt-test";
  snap["detail-contexts"]["ctx-1"].graph.aiMaxChars = 3000;

  const h = createGraphHarness({ storage: snap });
  await h.openDocument("ctx-1");

  // Trigger AI request and provide immediate response in storage
  const aiBtn = h.output.querySelector("button.chip.ai");
  assert.ok(aiBtn);
  const origSet = h.sandbox.sdk.storage.set;
  h.sandbox.sdk.storage.set = async (k, v) => {
    await origSet(k, v);
    if (k.startsWith("graph-ai-")) {
      h.store.set("graph-ai-done", {
        [k]: { model: "gpt-test", result: { summary: "旧摘要", tags: ["旧标签"], related: [], matches: [] }, at: Date.now() },
      });
    }
  };
  aiBtn.click();
  await new Promise((r) => setTimeout(r, 650));
  assert.match(h.output.querySelector(".graph-ai").textContent, /旧摘要/);
  assert.match(h.output.querySelector(".graph-ai").textContent, /gpt-test/, "结果旁应显示生成模型名");

  // Body edit without link change -> revision changes, version stays 1 -> stale result hidden, 0 new AI calls
  let callsAfter = 0;
  h.sandbox.sdk.storage.set = async (k, v) => {
    if (k.startsWith("graph-ai-")) callsAfter++;
    await origSet(k, v);
  };
  for (const patch of [{ revision: "rev-2" }, { aiMaxChars: 6000 }, { aiModel: "gpt-other" }, { scope: "s2" }]) {
    const nextSnap = structuredClone(snap["detail-contexts"]);
    Object.assign(nextSnap["ctx-1"].graph, patch);
    h.store.set("detail-contexts", nextSnap);
    await h.pollRead();
    assert.doesNotMatch(h.output.querySelector(".graph-ai").textContent, /旧摘要/, `变更 ${Object.keys(patch)[0]} 后旧模型建议不应继续显示`);
  }
  assert.equal(callsAfter, 0, "旧建议失效时不得自动重新调用模型");
});

test("0.2.0: 1,000 orphan notes in dock are all reachable via search or load-more, and selecting one reveals it on canvas", async () => {
  const nodes = Array.from({ length: 1002 }, (_, i) => ({
    id: i < 2 ? `核心/c${i}.md` : `孤立/o${String(i - 2).padStart(4, "0")}.md`,
    name: i < 2 ? `c${i}` : `o${String(i - 2).padStart(4, "0")}`,
    path: i < 2 ? `核心/c${i}.md` : `孤立/o${String(i - 2).padStart(4, "0")}.md`,
    group: i < 2 ? "核心" : "孤立",
    x: 100 + (i % 40) * 20,
    y: 100 + Math.floor(i / 40) * 20,
  }));
  const edges = [{ source: "核心/c0.md", target: "核心/c1.md", kind: "link" }];
  const info = Object.fromEntries(nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const h = createGraphHarness({ storage: makeSnapshot({ current: "核心/c0.md", global: { nodes, edges }, info }) });
  await h.openDocument("ctx-1");
  const mode = h.output.querySelector(".scope-select");
  mode.value = "global";
  mode.dispatchEvent({ type: "change" });

  h.output.querySelector(".dock-toggle").click();
  // Load-more pagination without searching reaches past item 60
  assert.equal(h.output.querySelectorAll(".dock-list .pill-link").length, 60);
  const moreBtn = h.output.querySelector(".dock-more");
  assert.ok(moreBtn, "超过 60 篇孤立笔记时应有显示更多按钮");
  moreBtn.click();
  assert.equal(h.output.querySelectorAll(".dock-list .pill-link").length, 120);

  const dockInput = h.output.querySelector(".dock-search");
  assert.ok(dockInput, "孤立笔记超过 60 篇时胶囊内应提供筛选框");
  // Redrawing canvas (e.g. hover) while dock is open must keep the same dock-search input node so typing never loses focus
  h.doc.activeElement = dockInput;
  h.output.querySelector("svg.graph-canvas").dispatchEvent({ type: "pointerleave" });
  h.output.querySelector('button[aria-label="箭头"]').click();
  assert.equal(h.output.querySelector(".dock-search"), dockInput, "画布重绘时不应销毁重建孤立胶囊筛选框导致失焦");

  dockInput.value = "o0999";
  dockInput.dispatchEvent({ type: "input" });
  const btns = h.output.querySelectorAll(".dock-list .pill-link");
  assert.equal(btns.length, 1);
  assert.equal(btns[0].textContent, "o0999");
  btns[0].click();
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "o0999");
  assert.ok(h.output.querySelector('circle.graph-node[data-id="孤立/o0999.md"]'), "从胶囊选中被隐藏的孤立节点后应在画布上临时显示");
});

test("0.2.0: selecting an offscreen node pans it into view without changing zoom, and dragging cancels pan", async () => {
  const nodes = [
    { id: "项目/a.md", name: "a", path: "项目/a.md", group: "项目", x: 100, y: 100 },
    { id: "项目/far.md", name: "far", path: "项目/far.md", group: "项目", x: 920, y: 620 },
  ];
  const edges = [{ source: "项目/a.md", target: "项目/far.md", kind: "link" }];
  const info = Object.fromEntries(nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const h = createGraphHarness({ initialPrefs: { layout: "side", grouped: true }, storage: makeSnapshot({ current: "项目/a.md", global: { nodes, edges }, info }) });
  await h.openDocument("ctx-1");
  const mode = h.output.querySelector(".scope-select");
  mode.value = "global";
  mode.dispatchEvent({ type: "change" });

  // Zoom in tightly around center so (920, 620) is offscreen
  const zoomIn = h.output.querySelector('button[aria-label="放大"]');
  for (let i = 0; i < 6; i++) zoomIn.click();
  const canvas = h.output.querySelector("svg.graph-canvas");
  const before = canvas.getAttribute("viewBox").split(" ").map(Number);

  // Click "far" from the side tree -> viewBox should pan to include (920, 620) while keeping width unchanged
  const farBtn = h.output.querySelectorAll(".tree-item").find((b) => b.textContent.includes("far"));
  farBtn.click();
  const after = canvas.getAttribute("viewBox").split(" ").map(Number);
  assert.ok(Math.abs(after[2] - before[2]) < 0.01, "平移居中时不得改变缩放倍率");
  assert.ok(920 >= after[0] && 920 <= after[0] + after[2] && 620 >= after[1] && 620 <= after[1] + after[3], "目标节点应在平移后的视野内");

  // Dragging mid-animation cancels pending pan frames so canvas never snaps back
  let queuedFrame;
  let canceled = false;
  h.sandbox.performance = { now: () => 1000 };
  h.sandbox.requestAnimationFrame = (fn) => { queuedFrame = fn; return 42; };
  h.sandbox.cancelAnimationFrame = (id) => { if (id === 42) { canceled = true; queuedFrame = undefined; } };
  const aBtn = h.output.querySelectorAll(".tree-item").find((b) => b.textContent.includes("a"));
  aBtn.click();
  assert.ok(queuedFrame, "应启动平滑平移帧");
  canvas.dispatchEvent({ type: "pointerdown", pointerId: 9, clientX: 200, clientY: 200 });
  assert.equal(canceled, true, "拖动开始时必须取消进行中的平移动画");
  canvas.dispatchEvent({ type: "pointermove", pointerId: 9, clientX: 240, clientY: 200 });
  const dragged = canvas.getAttribute("viewBox").split(" ").map(Number);
  canvas.dispatchEvent({ type: "pointerup", pointerId: 9, clientX: 240, clientY: 200 });
  assert.equal(queuedFrame, undefined);
  assert.deepEqual(canvas.getAttribute("viewBox").split(" ").map(Number), dragged);
});

test("0.2.0: selecting a node filtered out by folder filter does not pan canvas to empty space", async () => {
  const nodes = [
    { id: "项目/a.md", name: "a", path: "项目/a.md", group: "项目", x: 100, y: 100 },
    { id: "资料/far.md", name: "far", path: "资料/far.md", group: "资料", x: 920, y: 620 },
  ];
  const edges = [{ source: "项目/a.md", target: "资料/far.md", kind: "link" }];
  const info = Object.fromEntries(nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const h = createGraphHarness({ initialPrefs: { layout: "side", grouped: true }, storage: makeSnapshot({ current: "项目/a.md", global: { nodes, edges }, info }) });
  await h.openDocument("ctx-1");
  const mode = h.output.querySelector(".scope-select");
  mode.value = "global";
  mode.dispatchEvent({ type: "change" });

  // Filter to folder "项目", so "资料/far.md" is not on canvas
  h.output.querySelectorAll(".share-part").find((b) => b.title.startsWith("项目")).click();
  const zoomIn = h.output.querySelector('button[aria-label="放大"]');
  for (let i = 0; i < 4; i++) zoomIn.click();
  const canvas = h.output.querySelector("svg.graph-canvas");
  const before = canvas.getAttribute("viewBox").split(" ").map(Number);

  // Click "far" from detail outbound pill -> detail switches to "far", but canvas must NOT pan to (920, 620)
  const farPill = h.output.querySelectorAll(".graph-detail .pill-link").find((b) => b.textContent === "far");
  assert.ok(farPill);
  farPill.click();
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "far");
  assert.deepEqual(canvas.getAttribute("viewBox").split(" ").map(Number), before, "被目录过滤隐藏的节点不在画布上，不应平移画布到空白位置");
});

test("0.2.1: search Enter/Shift+Enter cycles matches (ignoring IME composing), canvas gestures, and clearable folder filter pill", async () => {
  const nodes = [
    { id: "项目/甲.md", name: "甲", path: "项目/甲.md", group: "项目", x: 200, y: 200 },
    { id: "项目/甲二.md", name: "甲二", path: "项目/甲二.md", group: "项目", x: 320, y: 200 },
    { id: "资料/乙.md", name: "乙", path: "资料/乙.md", group: "资料", x: 460, y: 200 },
  ];
  const edges = [
    { source: "项目/甲.md", target: "项目/甲二.md", kind: "link" },
    { source: "项目/甲二.md", target: "资料/乙.md", kind: "link" },
  ];
  const info = Object.fromEntries(nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const h = createGraphHarness({ initialPrefs: { layout: "side", grouped: true }, storage: makeSnapshot({ current: "项目/甲.md", global: { nodes, edges }, info }) });
  await h.openDocument("ctx-1");

  const search = h.output.querySelector(".search-input");
  search.value = "甲";
  search.dispatchEvent({ type: "input" });
  const countEl = h.output.querySelector(".search-count");
  assert.ok(countEl && countEl.textContent.includes("2"), "搜索框应显示匹配总数");

  // IME composing Enter must be ignored
  search.dispatchEvent({ type: "keydown", key: "Enter", isComposing: true });
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "甲");

  // Enter cycles to 1st, then 2nd; Shift+Enter goes back
  search.dispatchEvent({ type: "keydown", key: "Enter" });
  assert.match(countEl.textContent, /1\/2/);
  search.dispatchEvent({ type: "keydown", key: "Enter" });
  assert.match(countEl.textContent, /2\/2/);
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "甲二");
  search.dispatchEvent({ type: "keydown", key: "Enter", shiftKey: true });
  assert.match(countEl.textContent, /1\/2/);

  // Clear search
  search.value = "";
  search.dispatchEvent({ type: "input" });

  // Dragging starting on a node pans without selecting it; clicking blank clears selection
  const canvas = h.output.querySelector("svg.graph-canvas");
  const [vx, vy, vw, vh] = canvas.getAttribute("viewBox").split(" ").map(Number);
  const box = canvas.getBoundingClientRect();
  const toScreen = (x, y) => ({ clientX: box.left + ((x - vx) / vw) * box.width, clientY: box.top + ((y - vy) / vh) * box.height });
  const pB = toScreen(460, 200);
  canvas.dispatchEvent({ type: "pointerdown", pointerId: 1, clientX: pB.clientX, clientY: pB.clientY });
  canvas.dispatchEvent({ type: "pointermove", pointerId: 1, clientX: pB.clientX + 20, clientY: pB.clientY });
  canvas.dispatchEvent({ type: "pointerup", pointerId: 1, clientX: pB.clientX + 20, clientY: pB.clientY });
  assert.notEqual(h.output.querySelector(".graph-detail h2").textContent, "乙", "从节点起手拖动时只平移不选中");

  // Single click on blank canvas clears selection back to current note "甲"
  const treeB = h.output.querySelectorAll(".tree-item").find((b) => b.textContent.includes("乙"));
  treeB.click();
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "乙");
  canvas.dispatchEvent({ type: "pointerdown", pointerId: 2, clientX: 5, clientY: 5 });
  canvas.dispatchEvent({ type: "pointerup", pointerId: 2, clientX: 5, clientY: 5 });
  assert.equal(h.output.querySelector(".graph-detail h2").textContent, "甲", "单击画布空白应取消选中回到当前笔记");

  // Zoom in then double-click blank resets viewBox (fit)
  const initialVw = canvas.getAttribute("viewBox").split(" ").map(Number)[2];
  h.output.querySelector('button[aria-label="放大"]').click();
  const zoomedVw = canvas.getAttribute("viewBox").split(" ").map(Number)[2];
  assert.ok(zoomedVw < initialVw);
  canvas.dispatchEvent({ type: "dblclick", clientX: 5, clientY: 5 });
  const resetVw = canvas.getAttribute("viewBox").split(" ").map(Number)[2];
  assert.ok(Math.abs(resetVw - initialVw) < 0.01, "双击画布空白应重置适应画布");

  // Search counter reflects actual selected match rather than stale searchIndex
  search.value = "甲";
  search.dispatchEvent({ type: "input" });
  search.dispatchEvent({ type: "keydown", key: "Enter" });
  assert.equal(countEl.textContent, "1/2");
  treeB.click(); // select non-matching node "乙"
  assert.equal(countEl.textContent, "2", "选中非搜索命中节点后不应再显示 1/2");
  search.value = "";
  search.dispatchEvent({ type: "input" });

  // Folder filter pill is visible and clears filter on click
  const docsShare = h.output.querySelectorAll(".share-part").find((b) => b.title.startsWith("资料"));
  docsShare.click();
  const pill = h.output.querySelector("button.group-pill");
  assert.ok(pill && !pill.hidden, "激活目录筛选时应显示可见的目录筛选胶囊");
  assert.match(pill.textContent, /资料/);
  pill.click();
  assert.equal(pill.hidden, true, "点击目录筛选胶囊应一键清除筛选");
  assert.equal(h.output.querySelectorAll("circle.graph-node").length, 3);
});

test("view prefs survive a host restart that wipes localStorage (A7)", async () => {
  const nodes = [{ id: "项目/a.md", name: "a", path: "项目/a.md", group: "项目", x: 200, y: 200 }];
  const info = { "项目/a.md": { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] } };
  const h = createGraphHarness({ storage: makeSnapshot({ current: "项目/a.md", global: { nodes, edges: [] }, info }) });
  await h.openDocument("ctx-1");
  h.output.querySelector('button[aria-label="分组边界"]').click();
  h.output.querySelector('button[aria-label="上下布局，点击切换"]').click();
  await new Promise((r) => setTimeout(r, 0));

  // Restart: extension storage persists, localStorage is empty.
  const kept = Object.fromEntries(h.store);
  const h2 = createGraphHarness({ storage: kept });
  await h2.openDocument("ctx-1");
  assert.ok(h2.output.querySelector(".graph-body.side"), "重启后应保持左右布局");
  assert.ok(h2.output.querySelector('button[aria-label="分组边界"]'));
  assert.equal(vm.runInContext("state.grouped", h2.sandbox), false, "重启后分组边界应保持关闭");
});

test("leaving fullscreen into stack layout drops the folder filter (A8)", async () => {
  const nodes = [
    { id: "项目/a.md", name: "a", path: "项目/a.md", group: "项目", x: 200, y: 200 },
    { id: "其他/b.md", name: "b", path: "其他/b.md", group: "其他", x: 360, y: 200 },
  ];
  const info = Object.fromEntries(nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const h = createGraphHarness({ toolbar: true, storage: makeSnapshot({ current: "项目/a.md", global: { nodes, edges: [] }, info }) });
  await h.openDocument("ctx-1");
  await h.triggerFullsize(true);
  vm.runInContext('toggleGroup("其他")', h.sandbox);
  assert.equal(vm.runInContext("state.group", h.sandbox), "其他");
  await h.triggerFullsize(false);
  assert.equal(vm.runInContext("state.group", h.sandbox), undefined, "退出全屏回到上下布局后，目录过滤应被清除");
});

test("filter counts follow the folder filter (A8 counts)", async () => {
  const nodes = [
    { id: "项目/a.md", name: "a", path: "项目/a.md", group: "项目", x: 200, y: 200 },
    { id: "项目/b.md", name: "b", path: "项目/b.md", group: "项目", x: 260, y: 200 },
    { id: "其他/c.md", name: "c", path: "其他/c.md", group: "其他", x: 360, y: 200 },
    { id: "其他/d.md", name: "d", path: "其他/d.md", group: "其他", x: 420, y: 200 },
    { id: "其他/e.md", name: "e", path: "其他/e.md", group: "其他", x: 480, y: 200 },
  ];
  const info = Object.fromEntries(nodes.map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));
  const h = createGraphHarness({ toolbar: true, storage: makeSnapshot({ current: "项目/a.md", global: { nodes, edges: [] }, info }) });
  await h.openDocument("ctx-1");
  await h.triggerFullsize(true);
  assert.equal(vm.runInContext("countRefs.orphans.textContent", h.sandbox), "5");
  vm.runInContext('toggleGroup("其他")', h.sandbox);
  assert.equal(vm.runInContext("countRefs.orphans.textContent", h.sandbox), "3", "目录过滤后孤立计数应只统计该目录");
});

const blankInfo = (nodes) => Object.fromEntries(nodes.filter((n) => n.path).map((n) => [n.path, { open: 0, done: 0, due: null, cards: 0, tags: [], props: [] }]));

test("a label that collides on the right moves to another side instead of disappearing (A13 broken label)", async () => {
  const nodes = [
    { id: "项目/a.md", name: "很长的当前笔记名称", path: "项目/a.md", group: "项目", x: 200, y: 200 },
    { id: "broken:不存在的笔记", name: "不存在的笔记", broken: true, x: 230, y: 200 },
  ];
  const edges = [{ source: "项目/a.md", target: "broken:不存在的笔记", kind: "link" }];
  const h = createGraphHarness({ storage: makeSnapshot({ current: "项目/a.md", global: { nodes, edges }, info: blankInfo(nodes), local1: { nodes, edges } }) });
  await h.openDocument("ctx-1");
  const labels = h.output.querySelectorAll("svg.graph-canvas text.graph-label").map((t) => t.textContent);
  assert.ok(labels.includes("很长的当前笔记名称"));
  assert.ok(labels.includes("不存在的笔记"), "断链节点标签应换位显示而不是被隐藏");
});

test("the minimap stays hidden while the whole graph is in view and appears after zooming in (A13 minimap)", async () => {
  const nodes = [
    { id: "项目/a.md", name: "a", path: "项目/a.md", group: "项目", x: 100, y: 100 },
    { id: "项目/b.md", name: "b", path: "项目/b.md", group: "项目", x: 400, y: 300 },
  ];
  const edges = [{ source: "项目/a.md", target: "项目/b.md", kind: "link" }];
  const h = createGraphHarness({ storage: makeSnapshot({ current: "项目/a.md", global: { nodes, edges }, info: blankInfo(nodes) }) });
  await h.openDocument("ctx-1");
  const mini = () => h.output.querySelector("svg.graph-mini");
  assert.ok(mini().classList.contains("off"), "整图可见时不显示缩略图");
  h.output.querySelector('button[aria-label="放大"]').click();
  assert.ok(!mini().classList.contains("off"), "放大后显示缩略图");
});

test("an empty graph shows an empty-state glyph (A4)", async () => {
  const h = createGraphHarness({ storage: makeSnapshot({ current: "a.md", global: { nodes: [], edges: [] }, local1: { nodes: [], edges: [] }, info: {} }) });
  await h.openDocument("ctx-1");
  const empty = h.output.querySelector(".graph-empty");
  assert.ok(empty, "应有空状态");
  assert.equal(empty.hidden, false);
  assert.equal(empty.getAttribute("aria-label"), "没有可显示的笔记");
});
