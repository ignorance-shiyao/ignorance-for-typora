import assert from "node:assert/strict";
import test from "node:test";

class Element extends EventTarget {
  children = [];
  style = {};
  hidden = false;
  open = false;
  value = "";
  attrs = new Map();

  constructor(tag = "") {
    super();
    this.tag = tag;
  }

  get textContent() { return this.children.map((c) => typeof c === "string" ? c : c.textContent).join(""); }
  set textContent(text) { this.children = [String(text)]; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attrs.set(name, value); }
  focus() {}
  select() {}
}

test("outline view refreshes preview when switching tabs even if first block id matches", async (t) => {
  let onDoc;
  let stored = {
    b1: { mode: "branch", markdown: "- 旧标签项", stamp: 1, targets: { branch: [], depth: [] } },
  };
  const byId = new Map();
  const doc = {
    querySelector(selector) {
      if (!byId.has(selector)) byId.set(selector, new Element(selector));
      return byId.get(selector);
    },
    createElement: (tag) => new Element(tag),
    createDocumentFragment: () => new Element("fragment"),
  };
  const replace = (name, value) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : Reflect.deleteProperty(globalThis, name));
  };
  replace("window", {
    typora: {
      view: {
        onDocument(cb) { onDoc = cb; },
        storage: { async get() { return stored; } },
      },
    },
  });
  replace("document", doc);
  const timers = [];
  replace("setInterval", (fn) => { timers.push(fn); return timers.length; });

  await import(`../advanced/ignorance.advanced/outline/view.js?${encodeURIComponent(t.name)}`);
  const preview = doc.querySelector("#preview");

  onDoc({ blocks: [{ id: "b1", type: "paragraph", text: "旧" }], switched: true });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(preview.value, "- 旧标签项");

  // Switch to another tab whose first block happens to have the same id, with empty storage.
  stored = {};
  onDoc({ blocks: [{ id: "b1", type: "paragraph", text: "新" }], switched: true });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(preview.value, "");
});
