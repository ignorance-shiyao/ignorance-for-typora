// Code viewer page (L1, sandboxed): source with line numbers, syntax colours (highlight.js) and plain
// editing; HTML files also get a script-free sandboxed preview of the current buffer.
const view = window.typora.view;
const $ = (id) => document.getElementById(id);
const ta = $("ta");
const MAX_HIGHLIGHT_CHARS = 256 * 1024;
const MAX_HIGHLIGHT_LINE = 16 * 1024;
const MAX_HIGHLIGHT_TOKENS = 16000;
let gutterLines = 0;
const PREVIEW_CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';";

let ext = "";
let saved = "";
let savedSize = 0;
let readonly = true;
let readonlyReason = "";
let fileHasBom = false;
let fileEol = "\n";
let fileToken = 0;
let ioPending = null;
let activeSave = null;
let saveFailed = false;
let draft = null;
let draftKey = null;
let draftBase = null;
let draftConflict = false;

function formatSize(size) {
  return size > 1024 * 1024
    ? `${(size / 1024 / 1024).toFixed(1)} MB`
    : size > 1024 ? `${(size / 1024).toFixed(1)} KB` : `${size} B`;
}

function showSize(size) {
  const base = formatSize(size);
  $("info").textContent = readonlyReason ? `${base} · ${readonlyReason}` : base;
}

function inspectSource(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? 0);
  if (u8.includes(0)) {
    const text = new TextDecoder().decode(u8).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    return { text, hasBom: false, eol: "\n", readonlyReason: "二进制内容，已只读" };
  }
  let raw;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(u8);
  } catch {
    const text = new TextDecoder().decode(u8).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    return { text, hasBom: false, eol: "\n", readonlyReason: "非 UTF-8 编码，已只读" };
  }
  // TextDecoder consumes one BOM. Any subsequent U+FEFF belongs to the source.
  const hasBom = u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf;
  const body = raw;
  const hasCrlf = body.includes("\r\n");
  const hasBareLf = /(?:^|[^\r])\n/.test(body);
  const hasBareCr = /\r(?!\n)/.test(body);
  if ((hasCrlf && hasBareLf) || hasBareCr) {
    return { text: body.replace(/\r\n?/g, "\n"), hasBom, eol: "\n", readonlyReason: "混合换行，已只读" };
  }
  return {
    text: hasCrlf ? body.replace(/\r\n/g, "\n") : body,
    hasBom,
    eol: hasCrlf ? "\r\n" : "\n",
    readonlyReason: "",
  };
}

function serializeForSave(text) {
  const withEol = fileEol === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
  return fileHasBom ? `\uFEFF${withEol}` : withEol;
}

function buildPreviewSrcdoc(source) {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`;
  const headPrefix = /^(\s*<!doctype\b[^>]*>)?(\s*<html\b[^>]*>)?(\s*<head\b[^>]*>)?/i.exec(source);
  if (headPrefix && headPrefix[0]) {
    const idx = headPrefix[0].length;
    return source.slice(0, idx) + cspMeta + source.slice(idx);
  }
  return `<!doctype html><meta charset="utf-8">${cspMeta}${source}`;
}

let previousTokens = null;

function sameToken(a, b) {
  return a.cls === b.cls && a.text === b.text;
}

function paint(hl) {
  const text = ta.value;
  const hlApi = globalThis.codeHighlight;
  if (typeof hlApi?.tokenize !== "function") {
    previousTokens = null;
    hl.textContent = text + "\n";
    return;
  }

  const tokens = hlApi.tokenize(ext, text);
  if (tokens.length > MAX_HIGHLIGHT_TOKENS) {
    previousTokens = null;
    hl.replaceChildren();
    hl.hidden = true;
    $("render-mode").hidden = false;
    return;
  }
  tokens.push({ cls: null, text: "\n" });
  const old = previousTokens;
  let start = 0;
  let end = tokens.length;
  let oldEnd = old?.length ?? 0;
  if (old) {
    while (start < end && start < oldEnd && sameToken(old[start], tokens[start])) start++;
    while (end > start && oldEnd > start && sameToken(old[oldEnd - 1], tokens[end - 1])) {
      end--;
      oldEnd--;
    }
  }
  const frag = document.createDocumentFragment();
  for (let i = start; i < end; i++) {
    const token = tokens[i];
    if (token.cls) {
      const span = document.createElement("span");
      span.className = token.cls;
      span.textContent = token.text;
      frag.append(span);
    } else {
      frag.append(document.createTextNode(token.text));
    }
  }
  if (!old || (start === 0 && oldEnd === old.length)) {
    hl.replaceChildren(frag);
  } else if (start !== end || start !== oldEnd) {
    // Both ends still match the new token stream, including multiline tokens.
    const anchor = hl.childNodes[oldEnd] ?? null;
    for (let i = oldEnd - 1; i >= start; i--) hl.removeChild(hl.childNodes[i]);
    hl.insertBefore(frag, anchor);
  }
  previousTokens = tokens;
}

function refresh() {
  const text = ta.value;
  const nextDraft = !readonly && text !== saved ? text : null;
  if (nextDraft !== draft) {
    draft = nextDraft;
    const state = draft === null ? null : { draft, base: draftBase };
    view.setState(state).catch(() => {});
    if (draftKey && view.storage) {
      const token = fileToken;
      const pending = state ? view.storage.set(draftKey, state) : view.storage.remove(draftKey);
      pending.catch(() => {
        if (token === fileToken) $("info").textContent = "无法更新本地草稿";
      });
    }
  }
  if (draftConflict && nextDraft === null && !readonly) {
    draftConflict = false;
    draftBase = serializeForSave(saved);
    showSize(savedSize);
  }
  let lines = 1;
  let start = 0;
  let useHighlight = text.length <= MAX_HIGHLIGHT_CHARS;
  for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", start)) {
    if (end - start > MAX_HIGHLIGHT_LINE) useHighlight = false;
    lines++;
    start = end + 1;
  }
  if (text.length - start > MAX_HIGHLIGHT_LINE) useHighlight = false;
  $("render-mode").hidden = useHighlight;
  const hl = $("hl");
  const modeChanged = hl.hidden === useHighlight;
  if (modeChanged) {
    hl.hidden = !useHighlight;
    if (!useHighlight) {
      hl.replaceChildren();
      previousTokens = null;
    }
  }
  if (useHighlight) paint(hl);
  const linesChanged = lines !== gutterLines;
  if (linesChanged) {
    $("gutter").textContent = Array.from({ length: lines }, (_, i) => i + 1).join("\n");
    gutterLines = lines;
  }
  if (useHighlight || modeChanged || linesChanged) syncScroll();
  const isDirty = text !== saved;
  if (!isDirty && saveFailed) {
    saveFailed = false;
    showSize(savedSize);
  }
  $("dirty").hidden = !isDirty;
  $("save").disabled = !isDirty || readonly || draftConflict;
  view.setDirty(isDirty);
}

function syncScroll() {
  const top = ta.scrollTop;
  const hl = $("hl");
  if (!hl.hidden) {
    hl.scrollTop = top;
    hl.scrollLeft = ta.scrollLeft;
  }
  $("gutter").scrollTop = top;
}

let diskCheckId = 0;
let pendingDiskCheck = null;

view.onMessage((message) => {
  if (message?.type === "disk-check-result" && message.id === pendingDiskCheck?.id) {
    pendingDiskCheck.finish(message.status);
  }
});

function checkDisk(expected) {
  return new Promise((resolve) => {
    const id = ++diskCheckId;
    const finish = (status) => {
      if (pendingDiskCheck?.id !== id) return;
      clearTimeout(timer);
      pendingDiskCheck = null;
      resolve(status);
    };
    const timer = setTimeout(() => finish("unavailable"), 5000);
    pendingDiskCheck = { id, finish };
    try {
      view.postMessage({ type: "check-disk", id, expected });
    } catch {
      finish("unavailable");
    }
  });
}

function save() {
  if (readonly || draftConflict || ta.value === saved) return Promise.resolve();
  if (activeSave && activeSave.token === fileToken) {
    activeSave.queued = true;
    return activeSave.promise;
  }
  const state = { token: fileToken, queued: false, promise: null };
  const work = async () => {
    while (true) {
      if (state.token !== fileToken || readonly || ta.value === saved) return;
      state.queued = false;
      const snapshot = ta.value;
      const payload = serializeForSave(snapshot);
      try {
        // Typora's workspace reader decodes UTF-8 and consumes the leading BOM.
        const expected = fileEol === "\r\n" ? saved.replace(/\n/g, "\r\n") : saved;
        const status = await checkDisk(expected);
        if (state.token !== fileToken) return;
        if (status !== "unchanged") {
          draftConflict = status === "changed";
          saveFailed = true;
          $("info").textContent = draftConflict
            ? "检测到外部修改，草稿无法保存"
            : status === "readonly" ? "磁盘文件为只读，未保存" : "无法核对磁盘文件，未保存";
          refresh();
          return;
        }
        await view.save(payload);
      } catch {
        if (state.token === fileToken) {
          saveFailed = true;
          $("info").textContent = "保存失败";
          refresh();
        }
        state.queued = false;
        return;
      }
      if (state.token !== fileToken) return;
      saved = snapshot;
      draftBase = payload;
      draft = snapshot;
      savedSize = new TextEncoder().encode(payload).length;
      saveFailed = false;
      showSize(savedSize);
      refresh();
      if (!state.queued) return;
    }
  };
  const prevIo = ioPending;
  let settled;
  const promise = (prevIo ? prevIo.then(work, work) : work()).finally(() => {
    if (activeSave === state) activeSave = null;
    if (ioPending === settled) ioPending = null;
  });
  settled = promise.catch(() => {});
  ioPending = settled;
  state.promise = promise;
  activeSave = state;
  return promise;
}

let wordWrap = false;

function setWordWrap(enabled) {
  wordWrap = Boolean(enabled);
  $("editor").setAttribute("data-wrap", String(wordWrap));
  ta.setAttribute("wrap", wordWrap ? "soft" : "off");
  if ($("m-wrap")) $("m-wrap").setAttribute("aria-pressed", String(wordWrap));
}

function setNarrowPreview(enabled) {
  $("m-narrow").setAttribute("aria-pressed", String(enabled));
  $("preview").setAttribute("data-narrow", String(enabled));
}

function updatePreview() {
  $("preview").srcdoc = buildPreviewSrcdoc(ta.value);
}

function mode(name) {
  const src = name === "src";
  $("layout").setAttribute("data-split", String(name === "split"));
  $("editor").hidden = name === "view";
  $("preview").hidden = src;
  $("m-narrow").hidden = src;
  $("m-refresh").hidden = name !== "split";
  if ($("m-wrap")) $("m-wrap").hidden = name === "view";
  $("m-src").setAttribute("aria-pressed", String(src));
  $("m-view").setAttribute("aria-pressed", String(name === "view"));
  $("m-split").setAttribute("aria-pressed", String(name === "split"));
  if (src) $("preview").srcdoc = "";
  else updatePreview();
}

view.onOpen(({ name, path, bytes, ext: e, size, readonly: ro, state }) => {
  const token = ++fileToken;
  previousTokens = null;
  $("hl").replaceChildren();
  mode("src");
  pendingDiskCheck?.finish("unavailable");
  activeSave = null;
  saveFailed = false;
  ext = String(e ?? "").toLowerCase();
  const icon = $("icon");
  if (icon) {
    if (icon.dataset) icon.dataset.kind = ext || "code";
    icon.title = ext ? ext.toUpperCase() : "代码";
  }
  const inspected = inspectSource(bytes);
  fileHasBom = inspected.hasBom;
  fileEol = inspected.eol;
  readonlyReason = inspected.readonlyReason;
  readonly = Boolean(ro) || Boolean(readonlyReason);
  saved = inspected.text;
  savedSize = size;
  draftKey = typeof path === "string" && path ? `code-draft:${path}` : null;
  const disk = serializeForSave(saved);
  const finish = (recovered) => {
    if (token !== fileToken) return;
    draft = typeof recovered?.draft === "string" ? recovered.draft : null;
    draftBase = typeof recovered?.base === "string" ? recovered.base : disk;
    draftConflict = draft !== null && draftBase !== disk;
    ta.value = !readonly && draft !== null ? draft : saved;
    ta.readOnly = readonly;
    $("name").textContent = name;
    showSize(savedSize);
    if (draftConflict) $("info").textContent = "检测到外部修改，草稿无法保存";
    $("save").hidden = readonly;
    $("modes").hidden = !(ext === "html" || ext === "htm");
    refresh();
    setNarrowPreview(false);
    setWordWrap(wordWrap);
    if ($("bar")) $("bar").hidden = false;
  };
  if (draftKey && view.storage) {
    // Render disk content immediately so file switches never stall on async draft IPC.
    ta.value = saved;
    ta.readOnly = true;
    $("name").textContent = name;
    showSize(savedSize);
    $("save").disabled = true;
    $("modes").hidden = !(ext === "html" || ext === "htm");
    readonly = true;
    refresh();
    return view.storage.get(draftKey).catch(() => null).then((record) => {
      if (token !== fileToken) return;
      readonly = Boolean(ro) || Boolean(readonlyReason);
      finish(record ?? state);
    });
  }
  finish(state);
});

// Edits go through execCommand so the browser keeps its undo history; assigning ta.value would clear it.
function replaceRange(start, end, text, selStart, selEnd) {
  ta.focus();
  ta.setSelectionRange(start, end);
  const ok = typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
  if (!ok) {
    if (typeof ta.setRangeText === "function") ta.setRangeText(text, start, end);
    else ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
    refresh();
  }
  ta.setSelectionRange(selStart, selEnd);
}

function indent(outdent) {
  const { selectionStart: s, selectionEnd: e, value } = ta;
  if (s === e && !outdent) return replaceRange(s, e, "  ", s + 2, s + 2);
  const from = value.lastIndexOf("\n", s - 1) + 1;
  const rawTo = e > s && value[e - 1] === "\n" ? e - 1 : e;
  const lineEnd = value.indexOf("\n", rawTo);
  const to = lineEnd === -1 ? value.length : lineEnd;
  const lines = value.slice(from, to).split("\n");
  const out = lines.map((line) => (outdent ? line.replace(/^(?: {1,2}|\t)/, "") : "  " + line));
  const text = out.join("\n");
  const firstDelta = out[0].length - lines[0].length;
  const totalDelta = text.length - (to - from);
  const newStart = Math.max(from, s + firstDelta);
  const lastLineStart = from + text.lastIndexOf("\n") + 1;
  const newEnd = s === e ? newStart : Math.max(lastLineStart, e + totalDelta);
  replaceRange(from, to, text, newStart, newEnd);
}

function onSaveKeydown(ev) {
  if (ev.defaultPrevented) return;
  if ((ev.metaKey || ev.ctrlKey) && String(ev.key).toLowerCase() === "s") {
    ev.preventDefault();
    return save();
  }
}

ta.addEventListener("input", refresh);
ta.addEventListener("scroll", syncScroll);
ta.addEventListener("keydown", (ev) => {
  const key = String(ev.key).toLowerCase();
  if (!readonly && !ev.defaultPrevented && !ev.altKey && !ev.isComposing &&
      (ev.metaKey || ev.ctrlKey) && (key === "z" || key === "y")) {
    ev.preventDefault();
    document.execCommand(key === "y" || ev.shiftKey ? "redo" : "undo");
    return;
  }
  if ((ev.metaKey || ev.ctrlKey) && String(ev.key).toLowerCase() === "s") {
    return onSaveKeydown(ev);
  }
  if (ev.key === "Tab" && !readonly) {
    ev.preventDefault();
    indent(ev.shiftKey);
  }
});
if (typeof document.addEventListener === "function") {
  document.addEventListener("keydown", onSaveKeydown);
}
$("save").addEventListener("click", save);
$("m-src").addEventListener("click", () => mode("src"));
$("m-view").addEventListener("click", () => mode("view"));
$("m-refresh").addEventListener("click", updatePreview);
$("m-split").addEventListener("click", () => mode("split"));

$("m-narrow").addEventListener("click", () => {
  setNarrowPreview($("m-narrow").getAttribute("aria-pressed") !== "true");
});
$("m-wrap")?.addEventListener("click", () => setWordWrap(!wordWrap));
