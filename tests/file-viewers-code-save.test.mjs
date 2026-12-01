import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function createViewerHarness({ withRealHighlight = false, draftStorage, checkDisk = () => "unchanged" } = {}) {
  const source = await readFile(new URL("../advanced/ignorance.file-viewers/viewers/code/viewer.js", import.meta.url), "utf8");
  const highlightSource = withRealHighlight
    ? await readFile(new URL("../advanced/ignorance.file-viewers/viewers/code/highlight.js", import.meta.url), "utf8")
    : null;

  const elements = new Map();
  const docListeners = new Map();

  const makeNode = (tag) => ({
    tagName: tag,
    className: "",
    textContent: "",
    children: [],
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === "string") this.children.push({ nodeType: 3, textContent: n });
        else if (n?.isFragment) this.children.push(...n.children);
        else this.children.push(n);
      }
    },
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
      this.textContent = this.children.map((c) => c.textContent ?? "").join("");
    },
  });

  const makeEl = (id) => {
    const listeners = new Map();
    const el = {
      id,
      value: "",
      textContent: "",
      innerHTML: "",
      srcdoc: "",
      hidden: false,
      disabled: false,
      readOnly: false,
      scrollTop: 0,
      scrollLeft: 0,
      selectionStart: 0,
      selectionEnd: 0,
      children: [],
      attrs: new Map(),
      focus() {},
      setSelectionRange(start, end) {
        this.selectionStart = start;
        this.selectionEnd = end;
      },
      setRangeText(replacement, start, end) {
        this.value = this.value.slice(0, start) + replacement + this.value.slice(end);
      },
      setAttribute(k, v) { this.attrs.set(k, v); },
      getAttribute(k) { return this.attrs.get(k); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      emit(type, ev = {}) {
        let last;
        for (const fn of listeners.get(type) ?? []) last = fn(ev);
        return last;
      },
      append(...nodes) {
        for (const n of nodes) {
          if (typeof n === "string") this.children.push({ nodeType: 3, textContent: n });
          else if (n?.isFragment) this.children.push(...n.children);
          else this.children.push(n);
        }
      },
      get childNodes() { return this.children; },
      removeChild(node) {
        this.children.splice(this.children.indexOf(node), 1);
        this.textContent = this.children.map((c) => c.textContent ?? "").join("");
      },
      insertBefore(fragment, anchor) {
        const index = anchor ? this.children.indexOf(anchor) : this.children.length;
        this.children.splice(index, 0, ...fragment.children);
        this.textContent = this.children.map((c) => c.textContent ?? "").join("");
      },
      replaceChildren(...nodes) {
        this.children = [];
        this.append(...nodes);
        this.textContent = this.children.map((c) => c.textContent ?? "").join("");
      },
    };
    elements.set(id, el);
    return el;
  };
  for (const id of ["bar", "ta", "hl", "gutter", "render-mode", "dirty", "save", "info", "name", "modes", "editor", "preview", "m-src", "m-view", "m-narrow", "m-split", "m-refresh", "m-wrap", "layout"]) {
    makeEl(id);
  }
  let onOpenHandler;
  const dirtyHistory = [];
  const savedCalls = [];
  const fileStates = new Map();
  let currentPath;
  let onMessage;
  let saveImpl = async (text) => { savedCalls.push(text); };

  const view = {
    storage: draftStorage && {
      async get(key) { return draftStorage.get(key); },
      async set(key, value) { draftStorage.set(key, value); },
      async remove(key) { draftStorage.delete(key); },
    },
    onMessage(fn) { onMessage = fn; },
    postMessage(message) {
      Promise.resolve(checkDisk(message.expected)).then((status) => {
        onMessage({ type: "disk-check-result", id: message.id, status });
      });
    },
    onOpen(fn) { onOpenHandler = fn; },
    async setState(state) { fileStates.set(currentPath, state); },
    setDirty(flag) { dirtyHistory.push(flag); },
    save(text) { return saveImpl(text); },
  };
  const doc = {
    getElementById: (id) => elements.get(id),
    createElement: (tag) => makeNode(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    createDocumentFragment: () => ({
      isFragment: true,
      children: [],
      append(...nodes) {
        for (const n of nodes) {
          if (typeof n === "string") this.children.push({ nodeType: 3, textContent: n });
          else if (n?.isFragment) this.children.push(...n.children);
          else this.children.push(n);
        }
      },
    }),
    execCommand: () => false,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    emit(type, ev = {}) {
      let last;
      for (const fn of docListeners.get(type) ?? []) last = fn(ev);
      return last;
    },
  };
  const context = {
    window: { typora: { view } },
    document: doc,
    globalThis: {},
    TextDecoder,
    TextEncoder,
    setTimeout,
    clearTimeout,
  };
  context.globalThis = context;
  if (highlightSource) {
    runInNewContext(highlightSource, context);
  } else {
    context.codeHighlight = {
      highlight: (_ext, text) => text,
      tokenize: (_ext, text) => (text ? [{ cls: null, text }] : []),
    };
  }
  runInNewContext(source, context);

  return {
    elements,
    document: doc,
    dirtyHistory,
    savedCalls,
    setExecCommand(fn) { doc.execCommand = fn; },
    setSaveImpl(fn) { saveImpl = fn; },
    openFile(name, content, ro = false, extOverride) {
      const bytes = content instanceof Uint8Array ? content : new TextEncoder().encode(content);
      const ext = extOverride ?? (name.includes(".") ? name.split(".").pop() : "js");
      currentPath = name;
      return onOpenHandler({ name, path: name, bytes, ext, size: bytes.length, readonly: ro, state: fileStates.get(name) });
    },
    type(text) {
      elements.get("ta").value = text;
      elements.get("ta").emit("input");
    },
    clickSave() {
      return elements.get("save").emit("click");
    },
    clickMode(mode) {
      return elements.get(mode === "view" ? "m-view" : "m-src").emit("click");
    },
    pressKey(target, opts) {
      const ev = {
        key: opts.key,
        metaKey: Boolean(opts.metaKey),
        ctrlKey: Boolean(opts.ctrlKey),
        shiftKey: Boolean(opts.shiftKey),
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
      };
      if (target === "document") return doc.emit("keydown", ev);
      const res = elements.get("ta").emit("keydown", ev);
      if (!ev.defaultPrevented) doc.emit("keydown", ev);
      return res;
    },
  };
}

test("typing during an in-flight save keeps dirty state instead of marking new edits saved", async () => {
  const h = await createViewerHarness();
  const d = deferred();
  const written = [];
  h.setSaveImpl((text) => {
    written.push(text);
    return d.promise;
  });

  h.openFile("a.js", "v0");
  h.type("v1");
  const saving = h.clickSave();
  // User continues typing while save("v1") is still in flight.
  h.type("v2");
  d.resolve();
  await saving;

  assert.deepEqual(written, ["v1"]);
  assert.equal(h.elements.get("dirty").hidden, false, "editor should remain dirty after saving stale snapshot");
  assert.equal(h.elements.get("save").disabled, false, "save button should stay enabled for unsaved v2");
  assert.equal(h.dirtyHistory.at(-1), true, "host dirty flag must remain true");
});

test("consecutive saves serialize in order and second save awaits actual completion of latest snapshot", async () => {
  const h = await createViewerHarness();
  const d1 = deferred();
  const d2 = deferred();
  const written = [];
  h.setSaveImpl((text) => {
    written.push(text);
    return written.length === 1 ? d1.promise : d2.promise;
  });

  h.openFile("a.js", "v0");
  h.type("v1");
  const p1 = h.clickSave();
  await new Promise(setImmediate);

  h.type("v2");
  const p2 = h.clickSave();
  let p2Settled = false;
  p2.then(() => { p2Settled = true; });

  assert.deepEqual(written, ["v1"], "second save must wait until first finishes");
  d1.resolve();
  await new Promise((r) => setTimeout(r, 0));

  assert.deepEqual(written, ["v1", "v2"], "queued save should flush v2 after v1 completes");
  assert.equal(p2Settled, false, "second save promise must not resolve before v2 actually completes");

  h.type("v3");
  d2.resolve();
  await Promise.all([p1, p2]);

  assert.equal(p2Settled, true);
  assert.equal(h.elements.get("dirty").hidden, false, "edits typed during v2 save must remain dirty");
  assert.equal(h.elements.get("save").disabled, false);
});

test("in-flight save completing after switching files does not corrupt new file state", async () => {
  const h = await createViewerHarness();
  const d = deferred();
  h.setSaveImpl(() => d.promise);

  h.openFile("a.js", "a0");
  h.type("a1");
  const saving = h.clickSave();

  h.openFile("b.js", "b0");
  h.type("b1");
  d.resolve();
  await saving;

  assert.equal(h.elements.get("dirty").hidden, false, "b.js must remain dirty");
  assert.equal(h.elements.get("name").textContent, "b.js");
});

test("saving a newly opened file while previous file save is still in flight works cleanly", async () => {
  const h = await createViewerHarness();
  const dA = deferred();
  const dB = deferred();
  const written = [];
  h.setSaveImpl((text) => {
    written.push(text);
    return written.length === 1 ? dA.promise : dB.promise;
  });

  h.openFile("a.js", "a0");
  h.type("a1");
  const saveA = h.clickSave();
  await new Promise(setImmediate);

  h.openFile("b.js", "b0");
  h.type("b1");
  const saveB = h.clickSave();
  let bSettled = false;
  saveB.then(() => { bSettled = true; });

  dA.reject(new Error("stale file error"));
  await saveA;
  await new Promise((r) => setTimeout(r, 0));

  assert.deepEqual(written, ["a1", "b1"]);
  assert.equal(bSettled, false, "b.js save must not resolve when a.js save settles");
  assert.notEqual(h.elements.get("info").textContent, "保存失败", "stale failure must not overwrite b.js info");

  dB.resolve();
  await saveB;

  assert.equal(bSettled, true);
  assert.equal(h.elements.get("dirty").hidden, true);
  assert.equal(h.elements.get("save").disabled, true);
  assert.equal(h.dirtyHistory.at(-1), false);
});

test("failed save keeps dirty state, supports manual retry, and clears error when reverted", async () => {
  const h = await createViewerHarness();
  let shouldFail = true;
  const written = [];
  h.setSaveImpl((text) => {
    written.push(text);
    return shouldFail ? Promise.reject(new Error("disk full")) : Promise.resolve();
  });

  h.openFile("a.js", "a0");
  h.type("a1");
  await h.clickSave();

  assert.equal(h.elements.get("info").textContent, "保存失败");
  assert.equal(h.elements.get("dirty").hidden, false);
  assert.equal(h.elements.get("save").disabled, false);
  assert.equal(h.dirtyHistory.at(-1), true);

  // Revert back to saved content should clear the stale error message.
  h.type("a0");
  assert.equal(h.elements.get("dirty").hidden, true);
  assert.notEqual(h.elements.get("info").textContent, "保存失败");

  // Edit again, fail once, then retry and succeed.
  h.type("a2");
  await h.clickSave();
  assert.equal(h.elements.get("info").textContent, "保存失败");

  shouldFail = false;
  await h.clickSave();
  assert.deepEqual(written, ["a1", "a2", "a2"]);
  assert.equal(h.elements.get("dirty").hidden, true);
  assert.equal(h.elements.get("save").disabled, true);
  assert.equal(h.elements.get("info").textContent, "2 B");
});

test("queued save does not auto-retry after first save fails", async () => {
  const h = await createViewerHarness();
  const d1 = deferred();
  const written = [];
  h.setSaveImpl((text) => {
    written.push(text);
    return d1.promise;
  });

  h.openFile("a.js", "v0");
  h.type("v1");
  const p1 = h.clickSave();
  await new Promise(setImmediate);
  h.type("v2");
  const p2 = h.clickSave();

  d1.reject(new Error("io error"));
  await Promise.all([p1, p2]);

  assert.deepEqual(written, ["v1"]);
  assert.equal(h.elements.get("info").textContent, "保存失败");
  assert.equal(h.elements.get("dirty").hidden, false);
});

test("readonly file blocks save button, Cmd/Ctrl+S, and Tab indent", async () => {
  const h = await createViewerHarness();
  const written = [];
  h.setSaveImpl(async (text) => { written.push(text); });

  h.openFile("ro.js", "const a = 1;", true);
  assert.equal(h.elements.get("ta").readOnly, true);
  assert.equal(h.elements.get("save").hidden, true);
  assert.equal(h.elements.get("save").disabled, true);
  assert.equal(h.elements.get("bar").hidden, false, "header bar stays visible so readonly files can toggle word wrap");

  // Toggle word wrap on and off.
  assert.equal(h.elements.get("m-wrap").getAttribute("aria-pressed"), "false");
  h.elements.get("m-wrap").emit("click");
  assert.equal(h.elements.get("m-wrap").getAttribute("aria-pressed"), "true");
  assert.equal(h.elements.get("editor").getAttribute("data-wrap"), "true");
  assert.equal(h.elements.get("ta").getAttribute("wrap"), "soft");
  h.elements.get("m-wrap").emit("click");
  assert.equal(h.elements.get("m-wrap").getAttribute("aria-pressed"), "false");
  assert.equal(h.elements.get("editor").getAttribute("data-wrap"), "false");
  assert.equal(h.elements.get("ta").getAttribute("wrap"), "off");

  await h.clickSave();
  h.pressKey("ta", { key: "s", metaKey: true });
  h.pressKey("ta", { key: "Tab" });

  assert.deepEqual(written, []);
  assert.equal(h.elements.get("ta").value, "const a = 1;");
});

test("Tab and Shift+Tab indent/outdent single line at start and multi-line selections, and Cmd+S works from document", async () => {
  const h = await createViewerHarness();
  const written = [];
  h.setSaveImpl(async (text) => { written.push(text); });

  h.openFile("indent.js", "abc\ndef");
  const ta = h.elements.get("ta");

  // Single caret Tab inserts two spaces.
  ta.setSelectionRange(0, 0);
  h.pressKey("ta", { key: "Tab" });
  assert.equal(ta.value, "  abc\ndef");
  assert.equal(ta.selectionStart, 2);

  // Single caret at line start (column 0) Shift+Tab still outdents leading spaces.
  ta.setSelectionRange(0, 0);
  h.pressKey("ta", { key: "Tab", shiftKey: true });
  assert.equal(ta.value, "abc\ndef");
  assert.equal(ta.selectionStart, 0);

  // Multi-line indent then Shift+Tab outdent even when selection ends mid-indent on line 2.
  ta.setSelectionRange(0, ta.value.length);
  h.pressKey("ta", { key: "Tab" });
  assert.equal(ta.value, "  abc\n  def");

  ta.setSelectionRange(2, 7); // "abc\n "
  h.pressKey("ta", { key: "Tab", shiftKey: true });
  assert.equal(ta.value, "abc\ndef");

  // Cmd+S dispatched at document level saves when editor is dirty.
  ta.setSelectionRange(0, 0);
  h.pressKey("ta", { key: "Tab" });
  await h.pressKey("document", { key: "s", metaKey: true });
  assert.deepEqual(written, ["  abc\ndef"]);
});

test("HTML preview iframe disables scripts, injects strict CSP, clears on switch, and avoids innerHTML", async () => {
  const htmlFile = await readFile(new URL("../advanced/ignorance.file-viewers/viewers/code/index.html", import.meta.url), "utf8");
  assert.match(htmlFile, /<iframe\s+id="preview"\s+(?:title="[^"]*"\s+)?sandbox=""\s+hidden><\/iframe>/, "preview iframe must use sandbox=\"\" without allow-scripts");
  assert.doesNotMatch(htmlFile, /allow-scripts/i, "preview iframe must never enable allow-scripts");

  const viewerSource = await readFile(new URL("../advanced/ignorance.file-viewers/viewers/code/viewer.js", import.meta.url), "utf8");
  assert.doesNotMatch(viewerSource, /\.innerHTML\s*=/, "code viewer must not assign user content via innerHTML");

  const h = await createViewerHarness({ withRealHighlight: true });
  const payload = '<!doctype html><html><head><title>x</title></head><body><script>alert(1)</script><img src="https://example.com/a.png"></body></html>';
  h.openFile("PAGE.HTML", payload, false, "HTML");

  assert.equal(h.elements.get("modes").hidden, false, "uppercase .HTML must still expose preview toggle");
  assert.equal(h.elements.get("hl").innerHTML, "", "highlight layer must use DOM nodes rather than innerHTML");
  assert.equal(h.elements.get("hl").textContent, payload + "\n");

  h.clickMode("view");
  const srcdoc = h.elements.get("preview").srcdoc;
  assert.match(srcdoc, /Content-Security-Policy/i);
  assert.match(srcdoc, /script-src 'none'/i);
  assert.match(srcdoc, /default-src 'none'/i);
  assert.match(srcdoc, /img-src data:/i);

  // Switching back to source or opening another file clears preview srcdoc.
  h.clickMode("src");
  assert.equal(h.elements.get("preview").srcdoc, "");

  h.clickMode("view");
  assert.ok(h.elements.get("preview").srcdoc.length > 0);
  h.openFile("other.js", "const x = 1;");
  assert.equal(h.elements.get("preview").srcdoc, "");
});

test("non-UTF-8 bytes, binary NUL bytes, and mixed line endings lock editor to readonly", async () => {
  const h = await createViewerHarness();
  const written = [];
  h.setSaveImpl(async (text) => { written.push(text); });

  // 1. Invalid UTF-8 (e.g. GBK bytes)
  const gbkBytes = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]);
  h.openFile("gbk.js", gbkBytes, false, "js");
  assert.equal(h.elements.get("ta").readOnly, true);
  assert.equal(h.elements.get("save").hidden, true);
  assert.match(h.elements.get("info").textContent, /非 UTF-8.*只读/);
  await h.clickSave();
  assert.deepEqual(written, []);

  // 2. Binary file containing NUL byte
  const binBytes = new Uint8Array([0x61, 0x00, 0x62]);
  h.openFile("bin.js", binBytes, false, "js");
  assert.equal(h.elements.get("ta").readOnly, true);
  assert.equal(h.elements.get("save").hidden, true);
  assert.match(h.elements.get("info").textContent, /二进制.*只读/);
  await h.clickSave();
  assert.deepEqual(written, []);

  // 3. Mixed CRLF and LF line endings
  h.openFile("mixed.js", "line1\r\nline2\nline3", false, "js");
  assert.equal(h.elements.get("ta").readOnly, true);
  assert.equal(h.elements.get("save").hidden, true);
  assert.match(h.elements.get("info").textContent, /混合换行.*只读/);
  await h.clickSave();
  assert.deepEqual(written, []);
});

test("UTF-8 BOM and CRLF line endings are preserved on save without breaking dirty state", async () => {
  const h = await createViewerHarness();
  const written = [];
  h.setSaveImpl(async (text) => { written.push(text); });

  const bomCrlf = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("a\r\nb\r\n")]);
  h.openFile("win.js", bomCrlf, false, "js");
  assert.equal(h.elements.get("ta").readOnly, false);
  assert.equal(h.elements.get("ta").value, "a\nb\n");
  assert.equal(h.elements.get("dirty").hidden, true);

  h.type("a\nb\nc\n");
  assert.equal(h.elements.get("dirty").hidden, false);
  await h.clickSave();

  assert.deepEqual(written, ["\uFEFFa\r\nb\r\nc\r\n"]);
  assert.equal(h.elements.get("dirty").hidden, true);
  assert.equal(h.elements.get("save").disabled, true);
});

test("saving preserves a leading content marker after the UTF-8 BOM", async () => {
  const h = await createViewerHarness();
  const written = [];
  h.setSaveImpl(async (text) => { written.push(text); });

  h.openFile("double-bom.js", "\uFEFF\uFEFFconst a = 1;\n");
  assert.equal(h.elements.get("ta").value, "\uFEFFconst a = 1;\n");
  h.type("\uFEFFconst a = 2;\n");
  await h.clickSave();
  assert.deepEqual(written, ["\uFEFF\uFEFFconst a = 2;\n"]);
});

test("unsaved edits survive switching files and clear after saving", async () => {
  const h = await createViewerHarness();
  h.openFile("first.js", "original");
  h.type("unsaved edit");
  h.openFile("second.js", "other file");
  assert.equal(h.elements.get("ta").value, "other file");
  assert.deepEqual(h.savedCalls, []);

  h.openFile("first.js", "original");
  assert.equal(h.elements.get("ta").value, "unsaved edit");
  assert.equal(h.elements.get("dirty").hidden, false);
  await h.clickSave();
  assert.deepEqual(h.savedCalls, ["unsaved edit"]);

  h.openFile("second.js", "other file");
  h.openFile("first.js", "later disk edit");
  assert.equal(h.elements.get("ta").value, "later disk edit");
  assert.equal(h.elements.get("dirty").hidden, true);
});

test("draft survives a new viewer session and is removed after saving", async () => {
  const draftStorage = new Map();
  const before = await createViewerHarness({ draftStorage });
  await before.openFile("/samples/code.js", "disk");
  before.type("unsaved draft");

  const after = await createViewerHarness({ draftStorage });
  await after.openFile("/samples/code.js", "disk");
  assert.equal(after.elements.get("ta").value, "unsaved draft");
  assert.equal(after.elements.get("dirty").hidden, false);
  assert.deepEqual(after.savedCalls, []);

  await after.clickSave();
  assert.deepEqual(after.savedCalls, ["unsaved draft"]);
  const reopened = await createViewerHarness({ draftStorage });
  await reopened.openFile("/samples/code.js", "new disk revision");
  assert.equal(reopened.elements.get("ta").value, "new disk revision");
});

test("draft recovered after an external edit cannot overwrite that disk revision", async () => {
  const draftStorage = new Map();
  const before = await createViewerHarness({ draftStorage });
  await before.openFile("/samples/code.js", "original");
  before.type("local draft");

  const after = await createViewerHarness({ draftStorage });
  await after.openFile("/samples/code.js", "external change");
  assert.equal(after.elements.get("ta").value, "local draft");
  assert.match(after.elements.get("info").textContent, /外部修改/);
  await after.clickSave();
  assert.deepEqual(after.savedCalls, []);
});

test("direct save preserves the draft and disk if the open file changed externally", async () => {
  const h = await createViewerHarness({ checkDisk: (expected) => expected === "external" ? "unchanged" : "changed" });
  h.openFile("conflict.js", "original");
  h.type("local draft");
  await h.clickSave();
  assert.deepEqual(h.savedCalls, []);
  assert.equal(h.elements.get("ta").value, "local draft");
  assert.equal(h.elements.get("dirty").hidden, false);
  assert.match(h.elements.get("info").textContent, /外部修改/);
});

test("direct save stops when the host cannot read the disk file", async () => {
  let readable = false;
  const h = await createViewerHarness({ checkDisk: () => readable ? "unchanged" : "unavailable" });
  h.openFile("unavailable.js", "original");
  h.type("local draft");
  await h.clickSave();
  assert.deepEqual(h.savedCalls, []);
  assert.match(h.elements.get("info").textContent, /无法核对/);
  readable = true;
  await h.clickSave();
  assert.deepEqual(h.savedCalls, ["local draft"]);
});

test("disk checks use the host's BOM-stripped text, while saves retain BOM and CRLF", async () => {
  const h = await createViewerHarness({
    checkDisk: (expected) => expected === "original\r\n" ? "unchanged" : "changed",
  });
  h.openFile("bom.js", "\uFEFForiginal\r\n");
  h.type("edited\n");
  await h.clickSave();
  assert.deepEqual(h.savedCalls, ["\uFEFFedited\r\n"]);
});

test("long single lines use plain text and highlighting resumes after shortening", async () => {
  const h = await createViewerHarness({ withRealHighlight: true });
  const source = "const value = " + "a".repeat(100 * 1024);
  h.openFile("long.js", source);
  assert.equal(h.elements.get("render-mode").hidden, false);
  assert.equal(h.elements.get("hl").hidden, true);
  assert.equal(h.elements.get("hl").textContent, "");
  h.type(source + "\nnext line");
  assert.equal(h.elements.get("ta").value, source + "\nnext line");
  assert.equal(h.elements.get("gutter").textContent, "1\n2");
  assert.equal(h.elements.get("hl").textContent, "");
  h.type("const value = 1;");
  assert.equal(h.elements.get("render-mode").hidden, true);
  assert.equal(h.elements.get("hl").hidden, false);
  assert.ok(h.elements.get("hl").children.some((node) => node.className));
});

test("line numbers stay correct through paste, newline removal and restored content", async () => {
  const h = await createViewerHarness();
  h.openFile("lines.js", "a\nb");
  assert.equal(h.elements.get("gutter").textContent, "1\n2");
  h.type("ax\nb");
  assert.equal(h.elements.get("gutter").textContent, "1\n2");
  h.type("ax\nb\nc\n");
  assert.equal(h.elements.get("gutter").textContent, "1\n2\n3\n4");
  h.type("axbc");
  assert.equal(h.elements.get("gutter").textContent, "1");
  h.type("ax\nb\nc\n");
  assert.equal(h.elements.get("gutter").textContent, "1\n2\n3\n4");
});

test("highlight repaint keeps unchanged nodes and updates multiline token boundaries", async () => {
  const h = await createViewerHarness({ withRealHighlight: true });
  const prefix = "const before = 1;\n";
  const suffix = "\nconst after = 2;";
  h.openFile("repaint.js", prefix + "value" + suffix);
  const layer = h.elements.get("hl");
  const first = layer.children[0];
  const last = layer.children.at(-2);
  const edited = prefix + "/* multiline\ncomment */" + suffix;
  h.type(edited);
  assert.equal(layer.textContent, edited + "\n");
  assert.equal(layer.children[0], first);
  assert.equal(layer.children.at(-2), last);
  assert.ok(layer.children.some((node) => node.textContent === "/* multiline\ncomment */" && node.className));
});

test("editor shortcuts restore text, line numbers, and dirty status through undo and redo", async () => {
  const h = await createViewerHarness();
  h.openFile("undo.js", "a\nb");
  h.type("a\nx\nb");
  h.setExecCommand((command) => {
    if (command === "undo") h.type("a\nb");
    else if (command === "redo") h.type("a\nx\nb");
    else return false;
    return true;
  });
  h.pressKey("ta", { key: "z", metaKey: true });
  assert.equal(h.elements.get("ta").value, "a\nb");
  assert.equal(h.elements.get("gutter").textContent, "1\n2");
  assert.equal(h.elements.get("dirty").hidden, true);
  h.pressKey("ta", { key: "z", metaKey: true, shiftKey: true });
  assert.equal(h.elements.get("gutter").textContent, "1\n2\n3");
  assert.equal(h.elements.get("dirty").hidden, false);
});

test("HTML narrow preview changes only the viewport and resets for another file", async () => {
  const html = await readFile(new URL("../advanced/ignorance.file-viewers/viewers/code/index.html", import.meta.url), "utf8");
  assert.match(html, /<button id="m-narrow"[^>]*aria-pressed="false"[^>]*hidden[^>]*aria-label="窄屏预览"[^>]*><svg\b/);
  const h = await createViewerHarness();
  const narrow = h.elements.get("m-narrow");
  const preview = h.elements.get("preview");
  h.openFile("page.html", "<p>Original</p>");
  assert.equal(narrow.hidden, true);
  h.type("<p>Draft</p>");
  h.clickMode("view");
  assert.equal(narrow.hidden, false);
  assert.equal(narrow.getAttribute("aria-pressed"), "false");
  const markup = preview.srcdoc;
  assert.match(markup, /Draft/);
  assert.match(markup, /script-src 'none'/);
  narrow.emit("click");
  assert.equal(narrow.getAttribute("aria-pressed"), "true");
  assert.equal(preview.getAttribute("data-narrow"), "true");
  assert.equal(preview.srcdoc, markup);
  narrow.emit("click");
  assert.equal(preview.getAttribute("data-narrow"), "false");
  narrow.emit("click");
  h.clickMode("src");
  assert.equal(narrow.hidden, true);
  assert.equal(h.elements.get("ta").value, "<p>Draft</p>");
  h.clickMode("view");
  assert.equal(preview.getAttribute("data-narrow"), "true");
  h.openFile("other.htm", "<p>Other</p>");
  h.clickMode("view");
  assert.equal(preview.getAttribute("data-narrow"), "false");
  h.openFile("sample.js", "const value = 1;");
  assert.equal(narrow.hidden, true);
});

test("HTML split preview keeps edits in the editor until refreshed and clears on file switch", async () => {
  const h = await createViewerHarness();
  const split = h.elements.get("m-split");
  const preview = h.elements.get("preview");
  h.openFile("page.html", "<p>Original</p>");
  split.emit("click");
  assert.equal(split.getAttribute("aria-pressed"), "true");
  assert.equal(h.elements.get("editor").hidden, false);
  assert.equal(preview.hidden, false);
  assert.match(preview.srcdoc, /Original/);

  h.type("<p>Draft</p><script>alert(1)</script>");
  assert.match(preview.srcdoc, /Original/);
  h.elements.get("m-refresh").emit("click");
  assert.match(preview.srcdoc, /Draft/);
  assert.match(preview.srcdoc, /script-src 'none'/);
  h.type("<p>Stale</p>");
  h.openFile("other.js", "const value = 1;");
  assert.equal(h.elements.get("m-refresh").hidden, true);
  assert.equal(split.getAttribute("aria-pressed"), "false");
  assert.equal(h.elements.get("modes").hidden, true);
  assert.equal(preview.hidden, true);
  assert.equal(preview.srcdoc, "");
});
