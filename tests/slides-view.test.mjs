import assert from "node:assert/strict";
import test from "node:test";

class Element extends EventTarget {
  children = [];
  dataset = {};
  clientHeight = 720;
  hidden = false;
  style = { setProperty() {} };
  classes = new Set();
  classList = {
    toggle: (name, on) => {
      const next = on === undefined ? !this.classes.has(name) : Boolean(on);
      if (next) this.classes.add(name);
      else this.classes.delete(name);
      return next;
    },
    add: (...names) => names.forEach((n) => this.classes.add(n)),
    remove: (...names) => names.forEach((n) => this.classes.delete(n)),
    contains: (name) => this.classes.has(name),
  };

  constructor(tag = "") {
    super();
    this.tag = tag;
  }

  get scrollHeight() { return this.textContent.includes("长页") ? 2000 : 320; }
  get firstElementChild() { return this.children.find((child) => child instanceof Element); }
  get childElementCount() { return this.children.filter((child) => child instanceof Element).length; }
  get textContent() { return this.children.map((child) => typeof child === "string" ? child : child.textContent).join(""); }
  set textContent(text) { this.replaceChildren(text); }

  append(...children) {
    for (const child of children) {
      if (child instanceof Element) child.parentElement = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }
  setAttribute() {}
  removeAttribute() {}
  focus() {}
  scrollIntoView() {}
  closest() { return null; }
  getBoundingClientRect() { return { width: 320, height: 180 }; }
  querySelector(selector) {
    const cls = selector.startsWith(".") ? selector.slice(1) : null;
    for (const child of this.children) {
      if (!(child instanceof Element)) continue;
      if (cls && (child.className?.split(/\s+/).includes(cls) || child.classes.has(cls))) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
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
    if (!elements.has(id)) {
      const el = new Element();
      if (id === "overview" || id === "jump-hud" || id === "checks" || id === "empty" || id === "notes") el.hidden = true;
      elements.set(id, el);
    }
    return elements.get(id);
  };
  const replace = (name, value) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : Reflect.deleteProperty(globalThis, name));
  };
  const observed = [];
  replace("window", { typora: { view: { onDocument(callback) { update = callback; } } } });
  replace("document", doc);
  replace("requestAnimationFrame", (callback) => callback());
  replace("getComputedStyle", () => ({ paddingTop: "64px", paddingBottom: "64px" }));
  replace("ResizeObserver", class { observe() {} disconnect() {} });
  replace("IntersectionObserver", class {
    constructor(cb) { this.cb = cb; }
    observe(target) { observed.push({ observer: this, target }); }
    unobserve() {}
    disconnect() { observed.length = 0; }
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await import(`../advanced/ignorance.advanced/slides/view.js?${encodeURIComponent(t.name)}`);
  return {
    doc,
    stage: doc.getElementById("stage"),
    counter: doc.getElementById("counter"),
    outline: doc.getElementById("outline"),
    overview: doc.getElementById("overview"),
    overviewGrid: doc.getElementById("overview-grid"),
    jumpHud: doc.getElementById("jump-hud"),
    notes: doc.getElementById("notes"),
    notesBody: doc.getElementById("notes-body"),
    observed,
    next() { doc.getElementById("next").dispatchEvent(new Event("click")); },
    press(key, extra = {}) {
      const event = new Event("keydown", { cancelable: true });
      Object.assign(event, { key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...extra });
      doc.dispatchEvent(event);
      return event;
    },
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

test("typing digits and Enter jumps to that page; out-of-range input stays on current page", async (t) => {
  const { counter, jumpHud, press, update } = await openSlides(t);
  update([page("1", "第一页"), separator, page("2", "第二页"), separator, page("3", "第三页")]);
  assert.equal(counter.textContent, "1 / 3");

  press("3");
  assert.equal(jumpHud.hidden, false);
  assert.match(jumpHud.textContent, /3\s*\/\s*3/);
  press("Enter");
  assert.equal(counter.textContent, "3 / 3");
  assert.equal(jumpHud.hidden, true);

  press("9");
  press("9");
  press("Enter");
  assert.equal(counter.textContent, "3 / 3");
  assert.equal(jumpHud.hidden, true);

  press("1");
  press("Backspace");
  assert.equal(jumpHud.hidden, true);

  press("2");
  const esc = press("Escape");
  assert.equal(esc.defaultPrevented, true);
  assert.equal(jumpHud.hidden, true);
  assert.equal(counter.textContent, "3 / 3");
});

test("overview toggles with keyboard, jumps on card click, and Esc closes overview first", async (t) => {
  const { counter, overview, overviewGrid, jumpHud, press, update } = await openSlides(t);
  update([page("1", "第一页"), separator, page("2", "第二页"), separator, page("3", "第三页")]);
  assert.equal(overview.hidden, true);

  press("o");
  assert.equal(overview.hidden, false);
  assert.equal(overviewGrid.children.length, 3);
  assert.equal(overviewGrid.children[0].classList.contains("active"), true);

  // Esc cancels pending page jump before closing overview.
  press("2");
  assert.equal(jumpHud.hidden, false);
  const esc1 = press("Escape");
  assert.equal(esc1.defaultPrevented, true);
  assert.equal(jumpHud.hidden, true);
  assert.equal(overview.hidden, false);

  // Next Esc closes overview before exiting presentation.
  const esc2 = press("Escape");
  assert.equal(esc2.defaultPrevented, true);
  assert.equal(overview.hidden, true);

  // Clicking a card jumps to that slide and closes overview.
  press("g");
  assert.equal(overview.hidden, false);
  overviewGrid.children[2].dispatchEvent(new Event("click"));
  assert.equal(overview.hidden, true);
  assert.equal(counter.textContent, "3 / 3");
});

test("overview lazily renders only visible thumbnails for a 100-slide deck without corrupting stage footnotes", async (t) => {
  const { stage, overview, overviewGrid, observed, press, update } = await openSlides(t);
  const blocks = [];
  for (let i = 0; i < 100; i++) {
    if (i) blocks.push(block(`sep-${i}`, "hr", "---"));
    blocks.push(page(`p-${i}`, i === 0 ? "首页[^fn]" : `第 ${i + 1} 页`));
  }
  blocks.push(block("fn", "def_footnote", "[^fn]: 初始脚注"));
  update(blocks);

  press("o");
  assert.equal(overview.hidden, false);
  assert.equal(overviewGrid.children.length, 100);
  const renderedCount = () => overviewGrid.children.filter((card) => card.querySelector(".slide")).length;
  assert.ok(renderedCount() > 0 && renderedCount() <= 16, `expected <= 16 rendered slides, got ${renderedCount()}`);

  // Simulating scroll intersection renders that specific card on demand.
  const targetEntry = observed.find(({ target }) => target === overviewGrid.children[50]);
  assert.ok(targetEntry);
  targetEntry.observer.cb([{ target: targetEntry.target, isIntersecting: true }]);
  assert.ok(overviewGrid.children[50].querySelector(".slide"));

  // Updating footnote still refreshes main stage (overview did not clobber shownFootnotes).
  press("Escape");
  blocks[blocks.length - 1] = block("fn", "def_footnote", "[^fn]: 更新后脚注");
  update(blocks);
  assert.match(stage.textContent, /更新后脚注/);
});

test("jump HUD clears after timeout and overview closes on document switch or empty doc", async (t) => {
  const { counter, overview, jumpHud, press, update } = await openSlides(t);
  update([page("1", "第一页"), separator, page("2", "第二页")]);

  press("2");
  assert.equal(jumpHud.hidden, false);
  t.mock.timers.tick(2200);
  assert.equal(jumpHud.hidden, true);
  press("Enter");
  assert.equal(counter.textContent, "1 / 2");

  press("o");
  assert.equal(overview.hidden, false);
  update([]);
  assert.equal(overview.hidden, true);
});

test("speaker notes show only in the sidebar preview and stay off the slide stage", async (t) => {
  const { stage, notes, notesBody, next, update } = await openSlides(t);
  update([
    page("1", "首页正文"),
    block("n1", "html_block", "<!-- note: 开场问候并介绍背景 -->"),
    separator,
    page("2", "第二页无备注"),
  ]);
  assert.doesNotMatch(stage.textContent, /开场问候/);
  assert.equal(notes.hidden, false);
  assert.match(notesBody.textContent, /开场问候并介绍背景/);

  next();
  assert.equal(notes.hidden, true);
  assert.equal(notesBody.textContent, "");
});

test("overview supports arrow key navigation and Enter to jump to the focused slide", async (t) => {
  const { counter, overview, overviewGrid, jumpHud, press, update } = await openSlides(t);
  update([page("1", "第一页"), separator, page("2", "第二页"), separator, page("3", "第三页"), separator, page("4", "第四页")]);

  press("o");
  assert.equal(overview.hidden, false);
  assert.equal(overviewGrid.children[0].classList.contains("active"), true);

  press("ArrowRight");
  assert.equal(overviewGrid.children[1].classList.contains("active"), true);
  assert.equal(overviewGrid.children[0].classList.contains("active"), false);

  press("End");
  assert.equal(overviewGrid.children[3].classList.contains("active"), true);

  press("ArrowLeft");
  assert.equal(overviewGrid.children[2].classList.contains("active"), true);

  // Moving focus with arrows clears any pending jump buffer.
  press("4");
  assert.equal(jumpHud.hidden, false);
  press("ArrowLeft");
  assert.equal(jumpHud.hidden, true);
  assert.equal(overviewGrid.children[1].classList.contains("active"), true);

  press("Enter");
  assert.equal(overview.hidden, true);
  assert.equal(counter.textContent, "2 / 4");
});
