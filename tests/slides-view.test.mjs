import assert from "node:assert/strict";
import test from "node:test";

class Element extends EventTarget {
  children = [];
  dataset = {};
  clientHeight = 720;
  style = { setProperty() {} };
  classes = new Set();
  classList = {
    toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name),
    contains: (name) => this.classes.has(name),
  };

  constructor(tag = "") {
    super();
    this.tag = tag;
  }

  get scrollHeight() { return this.textContent.includes("长页") ? 2000 : 320; }
  get firstElementChild() { return this.children.find((child) => child instanceof Element); }
  get textContent() { return this.children.map((child) => typeof child === "string" ? child : child.textContent).join(""); }
  set textContent(text) { this.replaceChildren(text); }

  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute() {}
  removeAttribute() {}
  getBoundingClientRect() { return { width: 1280, height: 720 }; }
  querySelector(selector) {
    return this.children.find((child) => child.className === selector.slice(1) || child.querySelector?.(selector));
  }
}

async function openSlides(t) {
  let update;
  const elements = new Map();
  const doc = new Element();
  doc.body = new Element();
  doc.documentElement = new Element();
  doc.createElement = (tag) => new Element(tag);
  doc.getElementById = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const replace = (name, value) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : Reflect.deleteProperty(globalThis, name));
  };
  replace("window", { typora: { view: { onDocument(callback) { update = callback; } } } });
  replace("document", doc);
  replace("requestAnimationFrame", (callback) => callback());
  replace("getComputedStyle", () => ({ paddingTop: "64px", paddingBottom: "64px" }));
  replace("ResizeObserver", class { observe() {} disconnect() {} });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await import(`../advanced/ignorance.advanced/slides/view.js?${encodeURIComponent(t.name)}`);
  return {
    stage: doc.getElementById("stage"),
    counter: doc.getElementById("counter"),
    outline: doc.getElementById("outline"),
    next() { doc.getElementById("next").dispatchEvent(new Event("click")); },
    update(blocks) {
      update({ blocks });
      t.mock.timers.tick(250);
    },
  };
}

const block = (id, type, text) => ({ id, type, text, parent: null });
const page = (id, text) => block(id, "paragraph", text);
const separator = block("separator", "hr", "---");
const definition = (text) => block("note", "def_footnote", `[^note]: ${text}`);

test("updates the shown slide when a definition changes on another page", async (t) => {
  const { stage, counter, update } = await openSlides(t);
  const first = page("first", "跨页脚注[^note]");
  const last = page("last", "末页");
  update([first, separator, last, definition("修改前")]);
  assert.match(stage.textContent, /修改前/);

  update([first, separator, last, definition("修改后")]);
  assert.match(stage.textContent, /修改后/);
  assert.doesNotMatch(stage.textContent, /修改前/);
  assert.equal(counter.textContent, "1 / 2");

  update([first, separator, last]);
  assert.match(stage.textContent, /\[\^note\]/);
  assert.doesNotMatch(stage.textContent, /修改后/);

  update([first, separator, last, definition("恢复定义")]);
  assert.match(stage.textContent, /恢复定义/);
});

test("keeps the long page scroll position when editing another page after navigation", async (t) => {
  const { stage, next, counter, update } = await openSlides(t);
  const last = page("last", "长页");
  update([page("first", "第一页"), separator, last, definition("原脚注")]);
  next();
  const viewport = stage.firstElementChild.firstElementChild;
  assert.equal(stage.firstElementChild.classList.contains("is-scrollable"), true);
  viewport.scrollTop = 350;

  update([page("first", "第一页有改动"), separator, last, definition("修改无引用的脚注")]);
  assert.equal(stage.firstElementChild.firstElementChild.scrollTop, 350);
  assert.equal(counter.textContent, "2 / 2");
});

test("keeps the current page highlighted when the outline is refreshed", async (t) => {
  const { next, outline, update } = await openSlides(t);
  const last = page("last", "第二页");
  update([page("first", "第一页"), separator, last]);
  next();
  assert.equal(outline.children[1].classList.contains("active"), true);

  update([page("first", "第一页的新标题"), separator, last]);
  assert.match(outline.children[0].textContent, /第一页的新标题/);
  assert.equal(outline.children[0].classList.contains("active"), false);
  assert.equal(outline.children[1].classList.contains("active"), true);
});
