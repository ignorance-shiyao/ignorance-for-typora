// Pure parser and controller for the data viewer (JSON, YAML, TOML, XML).
export const MAX_TREE_BYTES = 10 * 1024 * 1024;
const MAX_DEPTH = 64;
const PAGE = 200;

export function formatParseError(ext, err) {
  const kind = String(ext ?? "").toLowerCase();
  const raw = String(err && err.message ? err.message : err).trim();
  if (!raw) return "格式有误，无法解析为树视图";

  if (kind === "xml") {
    let cleaned = raw
      .replace(/^This page contains the following errors:\s*/i, "")
      .replace(/\s*Below is a rendering of the page up to the first error\.?\s*$/i, "")
      .trim();
    const loc = /^error on line (\d+) at column (\d+):\s*/i.exec(cleaned);
    let pos = "";
    if (loc) {
      pos = `（第 ${loc[1]} 行第 ${loc[2]} 列）`;
      cleaned = cleaned.slice(loc[0].length).trim();
    }
    const reason = cleaned
      .replace(/^Opening and ending tag mismatch:\s*/i, "标签未正确闭合：")
      .replace(/^Premature end of data in tag\s*/i, "内容不完整，缺少结束标签：")
      .replace(/^Extra content at the end of the document/i, "文档末尾有多余内容")
      .replace(/^Specification mandates value for attribute/i, "属性缺少值")
      .replace(/^StartTag:\s*invalid element name/i, "起始标签名无效")
      .replace(/^EntityRef:\s*expecting ';'/i, "实体引用缺少分号")
      .replace(/^xmlParseEntityRef:\s*no name/i, "未转义的 & 符号");
    return `XML 格式有误${pos}：${reason}`;
  }

  if (kind === "toml") {
    const cleaned = raw
      .replace(/^Invalid TOML document:\s*/i, "")
      .replace(/^invalid value\b/i, "值格式无效")
      .replace(/^unterminated\b/i, "内容未闭合")
      .replace(/^expected\b/i, "缺少预期符号")
      .replace(/\n{2,}/g, "\n");
    return `TOML 格式有误：${cleaned}`;
  }

  if (kind === "json") {
    const cleaned = raw
      .replace(/^Unexpected end of JSON input/i, "内容不完整，缺少闭合符号")
      .replace(/^Expected property name or '}' in JSON at position (\d+)/i, "第 $1 个字符附近缺少属性名或闭合花括号")
      .replace(/^Expected ',' or '}' after property value in JSON at position (\d+)/i, "第 $1 个字符附近缺少逗号或闭合花括号")
      .replace(/^Expected ',' or ']' after array element in JSON at position (\d+)/i, "第 $1 个字符附近缺少逗号或闭合中括号")
      .replace(/^Unexpected token\s+/i, "出现非法字符 ");
    return `JSON 格式有误：${cleaned}`;
  }

  if (kind === "yaml" || kind === "yml") {
    const cleaned = raw
      .replace(/^unexpected end of the stream/i, "内容不完整")
      .replace(/^bad indentation of a mapping entry/i, "缩进不对齐")
      .replace(/^duplicated mapping key/i, "存在重复的键名");
    return `YAML 格式有误：${cleaned}`;
  }

  return raw;
}

export function formatSize(size) {
  return size > 1024 * 1024
    ? `${(size / 1024 / 1024).toFixed(1)} MB`
    : size > 1024 ? `${(size / 1024).toFixed(1)} KB` : `${size} B`;
}

export function toTreeNode(key, value, ancestors = new Set(), depth = 0) {
  if (value === null || value === undefined) return { key, type: "null", value: "null" };
  if (value instanceof Date) return { key, type: "str", value: value.toISOString() };
  if (typeof value === "object") {
    if (ancestors.has(value)) return { key, type: "null", value: "[循环引用]" };
    if (depth >= MAX_DEPTH) return { key, type: "null", value: "[层级过深]" };
    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        return { key, type: "arr", kids: value.map((v, i) => toTreeNode(i, v, ancestors, depth + 1)) };
      }
      return { key, type: "obj", kids: Object.entries(value).map(([k, v]) => toTreeNode(k, v, ancestors, depth + 1)) };
    } finally {
      ancestors.delete(value);
    }
  }
  switch (typeof value) {
    case "number":
    case "bigint":
      return { key, type: "num", value: String(value) };
    case "boolean":
      return { key, type: "bool", value: String(value) };
    default:
      return { key, type: "str", value: JSON.stringify(String(value)) };
  }
}

export function xmlNode(el, depth = 0) {
  if (depth >= MAX_DEPTH) return { key: el.tagName, type: "null", value: "[层级过深]" };
  const kids = [];
  for (const a of el.attributes ?? []) kids.push({ key: "@" + a.name, type: "str", value: JSON.stringify(a.value) });
  for (const c of el.childNodes ?? []) {
    if (c.nodeType === 1) kids.push(xmlNode(c, depth + 1));
    else if ((c.nodeType === 3 || c.nodeType === 4) && c.nodeValue.trim()) {
      kids.push({ key: "#text", type: "str", value: JSON.stringify(c.nodeValue.trim()) });
    }
  }
  if (kids.length === 1 && kids[0].key === "#text") return { key: el.tagName, type: "str", value: kids[0].value };
  return { key: el.tagName, type: "obj", kids };
}

export function parseData(ext, source, { parseYaml, parseToml, DOMParser: XmlParser }) {
  const kind = String(ext ?? "").toLowerCase();
  if (kind === "json") return toTreeNode(null, JSON.parse(source));
  if (kind === "yaml" || kind === "yml") return toTreeNode(null, parseYaml(source));
  if (kind === "toml") return toTreeNode(null, parseToml(source));
  if (kind === "xml") {
    const doc = new XmlParser().parseFromString(source, "application/xml");
    const bad = doc.getElementsByTagName?.("parsererror")?.[0] || doc.querySelector?.("parsererror");
    if (bad) throw new Error(bad.textContent.trim());
    if (!doc.documentElement) throw new Error("无效的 XML 文档");
    return xmlNode(doc.documentElement);
  }
  throw new Error("不支持的类型：" + ext);
}

export function copyValue(node) {
  return node.type === "str" && node.value.startsWith('"') ? JSON.parse(node.value) : node.value;
}

export function nodePath(parent, key) {
  return key === null ? parent : parent + "[" + JSON.stringify(key) + "]";
}

export function filterTree(model, query) {
  const term = query.toLowerCase();
  let remaining = PAGE;
  let limited = false;

  function visit(node, position) {
    const matched = (node.key !== null && String(node.key).toLowerCase().includes(term)) ||
      (!node.kids && copyValue(node).toLowerCase().includes(term));
    if (matched && --remaining < 0) {
      limited = true;
      return null;
    }
    const kids = [];
    for (let i = 0; i < (node.kids?.length ?? 0) && !limited; i++) {
      const child = visit(node.kids[i], i);
      if (child) kids.push(child);
    }
    if (!matched && !kids.length) return null;
    return { ...node, position, ...(node.kids ? { kids, count: node.kids.length } : {}) };
  }

  return { root: model ? visit(model, 0) : null, limited };
}

export function createDataController({ document, parseYaml, parseToml, DOMParser: XmlParser }) {
  const $ = (id) => document.getElementById(id);
  let model = null;
  let xml = false;

  function span(cls, content) {
    const s = document.createElement("span");
    s.className = cls;
    s.textContent = content;
    return s;
  }

  // Large arrays and objects are drawn PAGE children at a time so opening one does not freeze the page.
  function appendKids(box, kids, from, depth, path, searching) {
    const end = Math.min(from + PAGE, kids.length);
    for (let i = from; i < end; i++) box.append(render(kids[i], depth + 1, searching || depth + 1 < 2, path, i, searching));
    if (end >= kids.length) return;
    const more = document.createElement("button");
    more.className = "more";
    more.textContent = `再显示 ${Math.min(PAGE, kids.length - end)} 项，还有 ${kids.length - end} 项`;
    more.addEventListener("click", () => {
      more.remove();
      appendKids(box, kids, end, depth, path, searching);
    });
    box.append(more);
  }

  function copy(text, button) {
    const field = $("copy-text");
    field.hidden = false;
    field.value = text;
    field.focus();
    field.select();
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      // Some hosts deny clipboard writes from extension frames.
    }
    $("copy-status").textContent = copied ? "已复制" : "请按系统复制快捷键";
    if (copied) {
      field.hidden = true;
      button.focus();
    }
  }

  function copyButton(label, getText) {
    const button = document.createElement("button");
    button.className = "copy";
    button.textContent = label;
    button.addEventListener("click", () => copy(getText(), button));
    return button;
  }

  function render(n, depth, open, parentPath = "$", position = 0, searching = false) {
    const path = xml && depth > 0
      ? nodePath(nodePath(parentPath, n.position ?? position), n.key)
      : nodePath(parentPath, n.key);
    const wrap = document.createElement("div");
    const row = document.createElement("div");
    row.className = "row";
    const branch = n.kids && n.kids.length > 0;
    const tog = span("tog" + (branch ? "" : " leaf"), branch ? "▸" : "");
    row.append(tog);
    if (n.key !== null) {
      row.append(span(typeof n.key === "number" ? "idx" : "key", String(n.key)), span("sep", ":"));
    }
    if (n.kids) {
      const count = n.count ?? n.kids.length;
      row.append(span("count", n.type === "arr" ? `[${count}]` : `{${count}}`));
    } else row.append(span("v-" + n.type, n.value));
    const actions = document.createElement("div");
    actions.className = "node-actions";
    if (!n.kids) actions.append(copyButton("复制值", () => copyValue(n)));
    actions.append(copyButton("复制路径", () => path));
    row.append(actions);
    wrap.append(row);
    if (branch) {
      let box = null;
      const toggle = (force) => {
        const show = force ?? !box;
        if (show && !box) {
          box = document.createElement("div");
          box.className = "kids";
          appendKids(box, n.kids, 0, depth, path, searching);
          wrap.append(box);
          tog.textContent = "▾";
        } else if (!show && box) {
          box.remove();
          box = null;
          tog.textContent = "▸";
        }
      };
      tog.addEventListener("click", () => toggle());
      row.addEventListener("dblclick", () => toggle());
      wrap._toggle = toggle;
      if (open) toggle(true);
    }
    return wrap;
  }

  function setAll(open) {
    const walk = (el, depth) => {
      for (const w of el.children) {
        if (w._toggle) {
          w._toggle(open);
          if (open && depth < 6) {
            const box = w.querySelector(":scope > .kids");
            if (box) walk(box, depth + 1);
          }
        }
      }
    };
    walk($("tree"), 0);
  }

  function collapseTop() {
    for (const w of $("tree").firstChild?.querySelectorAll(":scope > .kids > div") ?? []) {
      w._toggle && w._toggle(false);
    }
  }

  function drawTree() {
    const tree = $("tree");
    tree.replaceChildren();
    if (model) tree.append(render(model, 0, true));
  }

  function search(query) {
    const term = query.trim();
    const results = $("results");
    if (!results) return;
    $("tree").hidden = Boolean(term);
    results.hidden = !term;
    results.replaceChildren();
    $("expand").disabled = $("collapse").disabled = Boolean(term);
    $("copy-text").hidden = true;
    $("copy-status").textContent = "";
    if (!term) return;
    const { root, limited } = filterTree(model, term);
    if (limited) results.append(span("status", "仅显示前 200 个匹配项，请缩小搜索范围"));
    results.append(root ? render(root, 0, true, "$", 0, true) : span("status", "无匹配项"));
  }

  let wrap = false;
  let rawText = "";
  let srcRendered = false;

  function setWrap(enabled) {
    wrap = Boolean(enabled);
    $("src").setAttribute("data-wrap", String(wrap));
    if ($("m-wrap")) $("m-wrap").setAttribute("aria-pressed", String(wrap));
  }

  function mode(name) {
    const tree = name === "tree";
    if (!tree && !srcRendered) {
      $("src").textContent = rawText;
      srcRendered = true;
    }
    const toolbar = $("tree-tools");
    if (toolbar) {
      toolbar.hidden = !tree;
      if (tree) search($("search").value);
      else $("results").hidden = true;
    }
    $("tree").hidden = !tree || Boolean($("search")?.value.trim());
    $("src").hidden = tree;
    $("expand").hidden = $("collapse").hidden = !tree;
    if ($("m-wrap")) $("m-wrap").hidden = tree;
    $("m-tree").setAttribute("aria-pressed", String(tree));
    $("m-src").setAttribute("aria-pressed", String(!tree));
  }

  function open({ name, bytes, ext, size }) {
    $("name").textContent = name;
    const dataKind = String(ext ?? "data").toLowerCase();
    const icon = $("icon");
    if (icon) {
      if (icon.dataset) icon.dataset.kind = dataKind;
      icon.title = dataKind.toUpperCase();
    }
    rawText = new TextDecoder().decode(bytes).replace(/^\uFEFF/, "");
    srcRendered = false;
    $("src").textContent = "";
    const actualSize = Math.max(Number(size) || 0, bytes?.byteLength ?? 0);
    $("info").textContent = formatSize(actualSize);
    model = null;
    xml = String(ext).toLowerCase() === "xml";
    if ($("search")) {
      $("search").value = "";
      search("");
    }
    $("tree").replaceChildren();
    $("m-tree").disabled = false;
    $("err").hidden = true;
    $("err").textContent = "";

    if (actualSize > MAX_TREE_BYTES) {
      $("m-tree").disabled = true;
      $("err").hidden = false;
      $("err").setAttribute("data-tone", "info");
      $("err").textContent = `文件超过 ${formatSize(MAX_TREE_BYTES)}，已仅显示源码`;
      mode("src");
      return;
    }
    try {
      model = parseData(ext, rawText, { parseYaml, parseToml, DOMParser: XmlParser });
      drawTree();
      mode("tree");
    } catch (e) {
      model = null;
      $("tree").replaceChildren();
      $("m-tree").disabled = true;
      $("err").hidden = false;
      $("err").setAttribute("data-tone", "error");
      $("err").textContent = formatParseError(ext, e);
      mode("src");
    }
  }

  return { open, mode, setAll, collapseTop, search, setWrap };
}
