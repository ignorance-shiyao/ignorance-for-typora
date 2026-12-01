import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

async function loadJsYaml() {
  const src = await readFile(new URL("../advanced/ignorance.file-viewers/viewers/data/js-yaml.js", import.meta.url), "utf8");
  const ctx = { window: {}, self: {}, globalThis: {} };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  runInNewContext(src, ctx);
  return ctx.jsyaml;
}

class FakeXmlElement {
  constructor(tagName, attrs = [], childNodes = []) {
    this.nodeType = 1;
    this.tagName = tagName;
    this.attributes = attrs;
    this.childNodes = childNodes;
  }
}

class FakeXmlText {
  constructor(value, nodeType = 3) {
    this.nodeType = nodeType;
    this.nodeValue = value;
  }
}

class FakeDOMParser {
  parseFromString(source) {
    const trimmed = source.trim();
    if (!trimmed || trimmed.includes("<broken") || !trimmed.startsWith("<")) {
      const errNode = { textContent: "XML Parsing Error: malformed tag" };
      return {
        documentElement: null,
        querySelector: (sel) => (sel === "parsererror" ? errNode : null),
        getElementsByTagName: (tag) => (tag === "parsererror" ? [errNode] : []),
      };
    }
    // Minimal parser for test fixtures like <root id="1"><item>ok</item></root>
    const root = new FakeXmlElement(
      "root",
      [{ name: "id", value: "1" }],
      [new FakeXmlElement("item", [], [new FakeXmlText("ok")])],
    );
    return {
      documentElement: root,
      querySelector: () => null,
      getElementsByTagName: () => [],
    };
  }
}

test("data viewer core parses JSON, YAML, TOML, XML and handles circular YAML safely", async () => {
  const jsyaml = await loadJsYaml();
  const { parseData, toTreeNode } = await import("../advanced/ignorance.file-viewers/viewers/data/core.js");
  const { parse: parseToml } = await import("../advanced/ignorance.file-viewers/viewers/data/smol-toml/index.js");

  const deps = { parseYaml: (s) => jsyaml.load(s), parseToml, DOMParser: FakeDOMParser };

  const jsonTree = parseData("JSON", '{"a": 1, "b": [true, null]}', deps);
  assert.equal(jsonTree.type, "obj");
  assert.equal(jsonTree.kids[0].key, "a");
  assert.equal(jsonTree.kids[0].value, "1");

  const yamlTree = parseData("YML", "name: demo\nitems:\n  - one\n  - two\n", deps);
  assert.equal(yamlTree.type, "obj");
  assert.equal(yamlTree.kids[1].type, "arr");
  assert.equal(yamlTree.kids[1].kids.length, 2);

  const tomlTree = parseData("toml", '[server]\nport = 8080\n', deps);
  assert.equal(tomlTree.type, "obj");
  assert.equal(tomlTree.kids[0].key, "server");

  const xmlTree = parseData("XML", '<root id="1"><item>ok</item></root>', deps);
  assert.equal(xmlTree.key, "root");
  assert.equal(xmlTree.kids[0].key, "@id");
  assert.equal(xmlTree.kids[1].key, "item");
  assert.equal(xmlTree.kids[1].value, '"ok"');

  // Self-referential YAML anchor must not throw RangeError (stack overflow).
  const cyclic = parseData("yaml", "node: &self\n  child: *self\n", deps);
  assert.equal(cyclic.type, "obj");
  assert.equal(cyclic.kids[0].kids[0].value, "[循环引用]");

  // Shared non-cyclic reference should still render normally.
  const shared = { k: 1 };
  const sharedTree = toTreeNode(null, { a: shared, b: shared });
  assert.equal(sharedTree.kids[0].kids[0].value, "1");
  assert.equal(sharedTree.kids[1].kids[0].value, "1");

  // Malformed inputs throw readable errors for each format.
  assert.throws(() => parseData("json", "{bad", deps));
  assert.throws(() => parseData("yaml", "a: [1, 2", deps));
  assert.throws(() => parseData("toml", "a = [", deps));
  assert.throws(() => parseData("xml", "<broken>", deps));
});

test("data viewer HTML places #err before #src and CSS has no unused #dirty rule", async () => {
  const html = await readFile(new URL("../advanced/ignorance.file-viewers/viewers/data/index.html", import.meta.url), "utf8");
  assert.ok(html.indexOf('id="err"') < html.indexOf('id="src"'), "#err should appear above #src so errors are visible without scrolling");

  const css = await readFile(new URL("../advanced/ignorance.file-viewers/viewers/data/viewer.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /#dirty\b/, "data viewer CSS should not keep unused #dirty rules");
});

test("data viewer resets tree button and clears stale tree after error or oversized file", async () => {
  const jsyaml = await loadJsYaml();
  const { parse: parseToml } = await import("../advanced/ignorance.file-viewers/viewers/data/smol-toml/index.js");
  const { createDataController, MAX_TREE_BYTES } = await import("../advanced/ignorance.file-viewers/viewers/data/core.js");

  const elements = new Map();
  const makeNode = (tag) => ({
    tagName: tag,
    className: "",
    textContent: "",
    children: [],
    listeners: new Map(),
    attrs: new Map(),
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    remove() {},
    focus() {},
    select() { this.selected = true; },
    addEventListener(t, fn) { this.listeners.set(t, fn); },
    setAttribute(k, v) { this.attrs.set(k, v); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  });
  for (const id of ["name", "info", "tree", "src", "err", "m-tree", "m-src", "m-wrap", "expand", "collapse", "tree-tools", "search", "results", "copy-text", "copy-status"]) {
    const el = makeNode("div");
    el.id = id;
    el.hidden = false;
    el.disabled = false;
    elements.set(id, el);
  }
  const doc = {
    getElementById: (id) => elements.get(id),
    createElement: (tag) => makeNode(tag),
    execCommand: () => false,
  };

  const controller = createDataController({
    document: doc,
    parseYaml: (s) => jsyaml.load(s),
    parseToml,
    DOMParser: FakeDOMParser,
  });

  // 1. Open valid JSON -> tree mode enabled.
  const okBytes = new TextEncoder().encode('{"ok": {"branch": {"leaf": true}}}');
  controller.open({ name: "ok.json", bytes: okBytes, ext: "json", size: okBytes.length });
  assert.equal(elements.get("m-tree").disabled, false);
  assert.equal(elements.get("tree").hidden, false);
  assert.equal(elements.get("err").hidden, true);
  assert.equal(elements.get("tree").children.length, 1);

  const originalRoot = elements.get("tree").children[0];
  const collapsed = originalRoot.children[1].children[0].children[1].children[0];
  assert.equal(collapsed.children.length, 1);
  elements.get("search").value = "leaf";
  controller.search("leaf");
  assert.equal(elements.get("tree").hidden, true);
  const resultRoot = elements.get("results").children[0];
  const resultLeaf = resultRoot.children[1].children[0].children[1].children[0].children[1].children[0];
  const [copyValueButton, copyPathButton] = resultLeaf.children[0].children.at(-1).children;
  copyValueButton.listeners.get("click")();
  assert.equal(elements.get("copy-text").value, "true");
  assert.equal(elements.get("copy-text").selected, true);
  assert.equal(elements.get("copy-text").hidden, false);
  copyPathButton.listeners.get("click")();
  assert.equal(elements.get("copy-text").value, '$["ok"]["branch"]["leaf"]');

  elements.get("search").value = "";
  controller.search("");
  assert.equal(elements.get("results").hidden, true);
  assert.equal(elements.get("tree").hidden, false);
  assert.equal(elements.get("tree").children[0], originalRoot);
  assert.equal(collapsed.children.length, 1);
  assert.equal(elements.get("copy-text").hidden, true);

  // 2. Open malformed JSON -> falls back to source, disables tree, clears old tree.
  const badBytes = new TextEncoder().encode("{not json");
  controller.open({ name: "bad.json", bytes: badBytes, ext: "json", size: badBytes.length });
  assert.equal(elements.get("m-tree").disabled, true);
  assert.equal(elements.get("src").hidden, false);
  assert.equal(elements.get("err").hidden, false);
  assert.equal(elements.get("tree").children.length, 0);

  // 3. Open valid YAML after error -> m-tree MUST be re-enabled!
  const yamlBytes = new TextEncoder().encode("k: v\n");
  controller.open({ name: "ok.yaml", bytes: yamlBytes, ext: "yaml", size: yamlBytes.length });
  assert.equal(elements.get("m-tree").disabled, false, "tree mode button must re-enable after opening a valid file");
  assert.equal(elements.get("tree").hidden, false);
  assert.equal(elements.get("err").hidden, true);
  assert.equal(elements.get("tree").children.length, 1);

  // 4. Open oversized input (> MAX_TREE_BYTES) -> source only, neutral info tone, clears old tree.
  const bigBytes = new Uint8Array(MAX_TREE_BYTES + 10);
  bigBytes.fill(0x20);
  controller.open({ name: "huge.json", bytes: bigBytes, ext: "json", size: bigBytes.length });
  assert.equal(elements.get("m-tree").disabled, true);
  assert.equal(elements.get("src").hidden, false);
  assert.equal(elements.get("err").hidden, false);
  assert.equal(elements.get("err").attrs.get("data-tone"), "info");
  assert.match(elements.get("err").textContent, /10\.0 MB.*仅显示源码/);
  assert.equal(elements.get("tree").children.length, 0);
  assert.match(elements.get("info").textContent, /MB$/);

  // 5. Open valid TOML after oversized file -> tree recovers cleanly.
  const tomlBytes = new TextEncoder().encode("a = 1\n");
  controller.open({ name: "small.toml", bytes: tomlBytes, ext: "toml", size: tomlBytes.length });
  assert.equal(elements.get("m-tree").disabled, false);
  assert.equal(elements.get("tree").hidden, false);
  assert.equal(elements.get("err").hidden, true);

  // 6. Word wrap toggle controls source view wrapping and hides in tree mode.
  assert.equal(elements.get("m-wrap").hidden, true);
  assert.equal(elements.get("src").textContent, "", "source DOM should stay empty until user switches to source mode");
  controller.mode("src");
  assert.equal(elements.get("src").textContent, "a = 1\n", "source DOM should populate lazily when switching to source mode");
  assert.equal(elements.get("m-wrap").hidden, false);
  controller.setWrap(true);
  assert.equal(elements.get("src").attrs.get("data-wrap"), "true");
  assert.equal(elements.get("m-wrap").attrs.get("aria-pressed"), "true");
  controller.setWrap(false);
  assert.equal(elements.get("src").attrs.get("data-wrap"), "false");
});

test("data viewer raises tree limit to 10 MB and formats TOML/XML/JSON parse errors into clean Chinese", async () => {
  const { MAX_TREE_BYTES, formatParseError } = await import("../advanced/ignorance.file-viewers/viewers/data/core.js");
  assert.equal(MAX_TREE_BYTES, 10 * 1024 * 1024);

  const tomlMsg = formatParseError("toml", new Error("Invalid TOML document: invalid value\n\n1:  broken = [\n              ^"));
  assert.match(tomlMsg, /^TOML 格式有误/);
  assert.doesNotMatch(tomlMsg, /Invalid TOML document/i);
  assert.match(tomlMsg, /broken = \[/);

  const xmlMsg = formatParseError(
    "xml",
    new Error("This page contains the following errors:error on line 1 at column 20: Opening and ending tag mismatch: item line 1 and root\nBelow is a rendering of the page up to the first error."),
  );
  assert.match(xmlMsg, /^XML 格式有误（第 1 行第 20 列）：标签未正确闭合/);
  assert.doesNotMatch(xmlMsg, /This page contains the following errors|Below is a rendering/i);

  const jsonMsg = formatParseError("json", new SyntaxError("Unexpected end of JSON input"));
  assert.match(jsonMsg, /^JSON 格式有误/);
});

test("tree search finds keys and nested values past the first page without changing original paths", async () => {
  const { toTreeNode, filterTree, nodePath, copyValue } = await import("../advanced/ignorance.file-viewers/viewers/data/core.js");
  const tree = toTreeNode(null, { "a.b": Array.from({ length: 201 }, (_, i) => i === 200 ? { uniqueKey: "Needle" } : i), other: false });
  const { root } = filterTree(tree, "needle");
  assert.equal(root.kids.length, 1);
  const arr = root.kids[0];
  assert.equal(arr.kids[0].key, 200);
  assert.equal(arr.kids[0].kids[0].key, "uniqueKey");
  assert.equal(filterTree(tree, "UNIQUEKEY").root.kids[0].kids[0].key, 200);
  assert.equal(filterTree(tree, "missing").root, null);
  assert.equal(tree.kids[0].kids.length, 201);
  assert.equal(nodePath(nodePath(nodePath("$", "a.b"), 200), "uniqueKey"), '$["a.b"][200]["uniqueKey"]');
  assert.equal(copyValue(arr.kids[0].kids[0]), "Needle");
  const bounded = filterTree(toTreeNode(null, Array(250).fill("match")), "match");
  assert.equal(bounded.root.kids.length, 200);
  assert.equal(bounded.limited, true);
});
