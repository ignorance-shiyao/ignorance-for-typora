// Pure parsers for the XML inside .xlsx and .pptx packages. `files` maps a path in the
// zip to its text, so these run the same in the viewer page and in node tests.

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
export const unescapeXml = (s) =>
  s.replace(/&(?:amp|lt|gt|quot|apos);|&#(\d+);|&#x([0-9a-fA-F]+);/g, (m, dec, hex) =>
    dec ? String.fromCodePoint(+dec) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[m]);

/** Joins every <t> run inside a fragment (rich text and plain text alike). */
const runs = (xml, tag) => {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g");
  let out = "";
  let m;
  while ((m = re.exec(xml))) out += unescapeXml(m[1]);
  return out;
};

export function columnIndex(ref) {
  let n = 0;
  for (const ch of ref.replace(/[^A-Z]/gi, "").toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}

export function columnName(i) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const attr = (tagText, name) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tagText);
  return m ? unescapeXml(m[1]) : null;
};

export function sharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  const re = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = re.exec(xml))) out.push(runs(m[1], "t"));
  return out;
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

const isDateFormat = (code) => /[ymdhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\.|_.|\*./g, ""));

/** Indexes of the cell formats (cellXfs) in styles.xml that show a date or time. */
export function dateStyles(xml) {
  const out = new Set();
  if (!xml) return out;
  const custom = new Map();
  for (const m of xml.matchAll(/<numFmt\b([^>]*?)\/?>/g)) custom.set(attr(m[1], "numFmtId"), attr(m[1], "formatCode") ?? "");
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
  if (!cellXfs) return out;
  let index = 0;
  for (const m of cellXfs[1].matchAll(/<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g)) {
    const id = attr(m[1], "numFmtId");
    if (BUILTIN_DATE_FORMATS.has(+id) || (custom.has(id) && isDateFormat(custom.get(id)))) out.add(index);
    index++;
  }
  return out;
}

const pad = (n) => String(n).padStart(2, "0");

/** Excel serial number to text: a date, a time, or both. */
export function serialToText(serial, date1904 = false) {
  const n = Number(serial);
  if (!Number.isFinite(n) || n < 0) return serial;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const ms = Math.round(n * 86400000);
  const d = new Date(epoch + ms);
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${d.getUTCSeconds() ? `:${pad(d.getUTCSeconds())}` : ""}`;
  if (n < 1) return time;
  return Number.isInteger(n) ? day : `${day} ${time}`;
}

export function parseSheet(xml, strings, dates = new Set(), date1904 = false, options = {}) {
  const maxRows = options.maxRows ?? Infinity;
  const maxCols = options.maxCols ?? Infinity;
  const rows = [];
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let m;
  while ((m = cellRe.exec(xml))) {
    const head = m[1];
    const ref = attr(head, "r");
    if (!ref) continue;
    const r = parseInt(ref.replace(/[^0-9]/g, ""), 10) - 1;
    const c = columnIndex(ref);
    if (!Number.isInteger(r) || r < 0 || c < 0) continue;
    if (r >= maxRows || c >= maxCols) {
      if (options.overflow && /<(?:v|is|f)(?:\s|>)/.test(m[2] ?? "")) {
        options.overflow.rows ||= r >= maxRows;
        options.overflow.cols ||= c >= maxCols;
      }
      continue;
    }
    const type = attr(head, "t");
    const body = m[2] ?? "";
    const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body);
    let value = "";
    if (type === "s" && v) value = strings[+v[1]] ?? "";
    else if (type === "inlineStr") value = runs(body, "t");
    else if (type === "b" && v) value = v[1] === "1" ? "TRUE" : "FALSE";
    else if (v) value = unescapeXml(v[1]);
    const styleAttr = attr(head, "s");
    if (v && (!type || type === "n") && styleAttr !== null && dates.has(Number(styleAttr))) {
      value = serialToText(value, date1904);
    }
    if (value === "") continue;
    (rows[r] ??= [])[c] = value;
  }
  return Array.from(rows, (row) => row ?? []);
}

const target = (rels, id) => {
  const re = /<Relationship\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(rels))) if (attr(m[1], "Id") === id) return attr(m[1], "Target");
  return null;
};

function resolveZipPath(relPath) {
  const raw = relPath.startsWith("/") ? relPath.slice(1) : `xl/${relPath}`;
  const out = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function parseCellCoord(ref) {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref.trim());
  if (!m) return null;
  return { r: parseInt(m[2], 10) - 1, c: columnIndex(m[1]) };
}

export function parseMergedCells(xml, maxRows = Infinity, maxCols = Infinity) {
  const merges = [];
  const re = /<mergeCell\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(xml))) {
    const ref = attr(m[1], "ref");
    if (!ref || !ref.includes(":")) continue;
    const [startRef, endRef] = ref.split(":");
    const a = parseCellCoord(startRef);
    const b = parseCellCoord(endRef);
    if (!a || !b) continue;
    const r1 = Math.min(a.r, b.r);
    const c1 = Math.min(a.c, b.c);
    const r2 = Math.min(Math.max(a.r, b.r), maxRows - 1);
    const c2 = Math.min(Math.max(a.c, b.c), maxCols - 1);
    if (r1 >= maxRows || c1 >= maxCols || (r1 === r2 && c1 === c2)) continue;
    merges.push({ r1, c1, r2, c2 });
  }
  return merges;
}

export function parseXlsx(files, options = {}) {
  const wb = files["xl/workbook.xml"] ?? "";
  const rels = files["xl/_rels/workbook.xml.rels"] ?? "";
  const strings = sharedStrings(files["xl/sharedStrings.xml"]);
  const dates = dateStyles(files["xl/styles.xml"]);
  const date1904 = /<workbookPr\b[^>]*date1904="(?:1|true)"/.test(wb);
  const sheets = [];
  const re = /<sheet\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(wb))) {
    const name = attr(m[1], "name");
    const rid = attr(m[1], "r:id");
    const t = rid && target(rels, rid);
    if (!t) continue;
    const path = resolveZipPath(t);
    const sheetXml = files[path] ?? "";
    const overflow = { rows: false, cols: false };
    const rows = parseSheet(sheetXml, strings, dates, date1904, { ...options, overflow });
    const merges = parseMergedCells(sheetXml, options.maxRows ?? Infinity, options.maxCols ?? Infinity);
    sheets.push({ name, rows, overflow, merges });
  }
  return sheets;
}

export function parsePptx(files) {
  const names = Object.keys(files)
    .filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
    .sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
  return names.map((p) => {
    const xml = files[p];
    let title = "";
    const paras = [];
    const shapeRe = /<(p:sp|a:tbl)\b[^>]*>([\s\S]*?)<\/\1>/g;
    let s;
    while ((s = shapeRe.exec(xml))) {
      const isTitle = s[1] === "p:sp" && /<p:ph\b[^>]*type="(?:title|ctrTitle)"/.test(s[0]);
      const paraRe = /<a:p\b(?![^>]*\/>)[^>]*>[\s\S]*?<\/a:p>/g;
      let q;
      while ((q = paraRe.exec(s[2]))) {
        const text = runs(q[0], "a:t").trim();
        if (!text) continue;
        if (isTitle && !title) title = text;
        else paras.push(text);
      }
    }
    return { title, paras };
  });
}

function resolveSlideTarget(baseDir, relTarget) {
  const raw = relTarget.startsWith("/") ? relTarget.slice(1) : `${baseDir}/${relTarget}`;
  const out = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function parsePptxTable(tblXml) {
  const rows = [];
  const rowRe = /<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g;
  let r;
  while ((r = rowRe.exec(tblXml))) {
    const cells = [];
    const cellRe = /<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/g;
    let c;
    while ((c = cellRe.exec(r[1]))) {
      const parts = [];
      const paraRe = /<a:p\b(?![^>]*\/>)[^>]*>[\s\S]*?<\/a:p>/g;
      let p;
      while ((p = paraRe.exec(c[1]))) {
        const t = runs(p[0], "a:t").trim();
        if (t) parts.push(t);
      }
      cells.push(parts.join("\n"));
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

export function parsePptxRich(files, mediaMap = {}) {
  const names = Object.keys(files)
    .filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
    .sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
  return names.map((p) => {
    const xml = files[p];
    const baseName = p.slice(p.lastIndexOf("/") + 1);
    const relsXml = files[`ppt/slides/_rels/${baseName}.rels`] ?? "";
    let title = "";
    const paras = [];
    const tables = [];
    const images = [];
    const notes = [];

    const blockRe = /<(p:sp|a:tbl)\b[^>]*>([\s\S]*?)<\/\1>/g;
    let b;
    while ((b = blockRe.exec(xml))) {
      if (b[1] === "a:tbl") {
        const tbl = parsePptxTable(b[2]);
        if (tbl.length) tables.push(tbl);
        continue;
      }
      const isTitle = /<p:ph\b[^>]*type="(?:title|ctrTitle)"/.test(b[0]);
      const paraRe = /<a:p\b(?![^>]*\/>)[^>]*>[\s\S]*?<\/a:p>/g;
      let q;
      while ((q = paraRe.exec(b[2]))) {
        const text = runs(q[0], "a:t").trim();
        if (!text) continue;
        if (isTitle && !title) title = text;
        else paras.push(text);
      }
    }

    if (relsXml) {
      const blipRe = /<a:blip\b([^>]*?)\/?>/g;
      const seenImg = new Set();
      let bl;
      while ((bl = blipRe.exec(xml))) {
        const rid = attr(bl[1], "r:embed");
        const t = rid && target(relsXml, rid);
        if (!t) continue;
        const resolved = resolveSlideTarget("ppt/slides", t);
        const dataUri = mediaMap[resolved];
        if (dataUri && !seenImg.has(resolved)) {
          seenImg.add(resolved);
          images.push(dataUri);
        }
      }
      const relRe = /<Relationship\b([^>]*?)\/?>/g;
      let rm;
      while ((rm = relRe.exec(relsXml))) {
        const t = attr(rm[1], "Target");
        if (!t || !/notesSlide\d+\.xml$/i.test(t)) continue;
        const notesPath = resolveSlideTarget("ppt/slides", t);
        const notesXml = files[notesPath];
        if (!notesXml) continue;
        const spRe = /<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/g;
        let nsp;
        while ((nsp = spRe.exec(notesXml))) {
          if (/<p:ph\b[^>]*type="sldNum"/.test(nsp[0])) continue;
          const paraRe = /<a:p\b(?![^>]*\/>)[^>]*>[\s\S]*?<\/a:p>/g;
          let np;
          while ((np = paraRe.exec(nsp[1]))) {
            const text = runs(np[0], "a:t").trim();
            if (text) notes.push(text);
          }
        }
      }
    }
    return { title, paras, tables, images, notes };
  });
}

const IMAGE_MIMES = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function buildDocxHtml(rawHtml) {
  const body = rawHtml || "<p>（空文档）</p>";
  const headings = [];
  let idx = 0;
  const withIds = body.replace(/<(h[1-3])\b([^>]*)>([\s\S]*?)<\/\1>/gi, (_m, tag, attrs, inner) => {
    const plain = inner.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    const id = `doc-h-${idx++}`;
    if (plain) headings.push({ level: Number(tag[1]), id, text: plain });
    return `<${tag}${attrs} id="${id}">${inner}</${tag}>`;
  });
  let toc = "";
  if (headings.length >= 2) {
    const items = headings
      .map((h) => `<li class="toc-l${h.level}"><a href="#${h.id}">${escHtml(h.text)}</a></li>`)
      .join("");
    toc = `<details class="doc-toc" open><summary>目录（${headings.length} 节）</summary><ol>${items}</ol></details>`;
  }
  return `${toc}<article class="doc-body">${withIds}</article>`;
}

const DOC_CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';";
const DOC_STYLE = `<style>
:root{color-scheme:light dark}
html{scroll-behavior:smooth}
body{font:15px/1.75 -apple-system,BlinkMacSystemFont,"PingFang SC",system-ui,sans-serif;max-width:760px;margin:24px auto;padding:0 28px 48px;color:CanvasText;background:Canvas;-webkit-font-smoothing:antialiased}
.doc-toc{margin:0 0 22px;padding:10px 14px;border:1px solid color-mix(in srgb,CanvasText 12%,Canvas);border-radius:10px;background:color-mix(in srgb,CanvasText 2.5%,Canvas);font-size:13px}
.doc-toc summary{cursor:pointer;font-weight:600;color:color-mix(in srgb,CanvasText 75%,Canvas);user-select:none}
.doc-toc ol{list-style:none;margin:8px 0 2px;padding:0}
.doc-toc li{margin:3px 0}
.doc-toc li.toc-l2{padding-left:14px}
.doc-toc li.toc-l3{padding-left:28px}
.doc-toc a{color:color-mix(in srgb,CanvasText 82%,Canvas);text-decoration:none}
.doc-toc a:hover{text-decoration:underline}
h1,h2,h3,h4{line-height:1.35;margin:1.35em 0 .55em;font-weight:600}
h1{font-size:1.65em}h2{font-size:1.35em}h3{font-size:1.12em}
p{margin:.65em 0}ul,ol{padding-left:1.5em;margin:.6em 0}li{margin:.25em 0}
table{border-collapse:collapse;margin:1em 0;width:100%;font-size:.94em}
td,th{border:1px solid color-mix(in srgb,CanvasText 16%,Canvas);padding:6px 10px;text-align:left}
th{background:color-mix(in srgb,CanvasText 5%,Canvas);font-weight:600}
blockquote{margin:1em 0;padding:10px 14px;border-radius:8px;background:color-mix(in srgb,CanvasText 4%,Canvas);color:color-mix(in srgb,CanvasText 80%,Canvas)}
code{font:0.9em ui-monospace,"SF Mono",Menlo,monospace;padding:1px 5px;border-radius:4px;background:color-mix(in srgb,CanvasText 6%,Canvas)}
img{max-width:100%;border-radius:6px}</style>`;

// Candidate resource limits (to be calibrated with host measurements before release).
export function parseDelimited(text, delimiter = ",", options = {}) {
  const maxRows = options.maxRows ?? Infinity;
  const maxCols = options.maxCols ?? Infinity;
  const overflow = { rows: false, cols: false };
  const input = String(text ?? "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let colIndex = 0;

  const pushField = () => {
    if (colIndex < maxCols) row.push(field);
    else overflow.cols = true;
    field = "";
    colIndex++;
  };

  const pushRow = () => {
    pushField();
    if (rows.length < maxRows) {
      rows.push(row);
    } else {
      overflow.rows = true;
    }
    row = [];
    colIndex = 0;
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushField();
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      pushRow();
      if (overflow.rows && overflow.cols) break;
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) pushRow();
  return { rows, overflow, merges: [] };
}

export const DEFAULT_OFFICE_LIMITS = {
  maxInputBytes: {
    docx: 50 * 1024 * 1024,
    xlsx: 50 * 1024 * 1024,
    pptx: 50 * 1024 * 1024,
    csv: 20 * 1024 * 1024,
    tsv: 20 * 1024 * 1024,
  },
  maxUncompressedBytes: 100 * 1024 * 1024,
};

export function createOfficeController({ document, JSZip, mammoth, maxRows = 5000, maxCols = 60, limits = {} }) {
  const $ = (id) => document.getElementById(id);
  const maxInputBytes = { ...DEFAULT_OFFICE_LIMITS.maxInputBytes, ...(limits.maxInputBytes ?? {}) };
  const maxUncompressedBytes = limits.maxUncompressedBytes ?? DEFAULT_OFFICE_LIMITS.maxUncompressedBytes;
  let fileToken = 0;

  const show = (id) => {
    for (const k of ["doc", "sheet", "slides", "err"]) $(k).hidden = k !== id;
  };
  const sizeText = (n) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n > 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  function checkDeclaredSize(entries) {
    let total = 0;
    for (const entry of entries) {
      // JSZip retains the declared size on loaded entries. It is a preflight estimate.
      const size = entry._data?.uncompressedSize;
      if (Number.isSafeInteger(size) && size > 0) total += size;
      if (total > maxUncompressedBytes) {
        throw new Error(`解压后体积过大（超过 ${sizeText(maxUncompressedBytes)} 上限），请点击右上角「打开」使用系统应用查看`);
      }
    }
  }

  async function unzipText(bytes, wanted, token) {
    const zip = await JSZip.loadAsync(bytes);
    if (token !== fileToken) return null;
    const targets = Object.keys(zip.files).filter((p) => !zip.files[p].dir && wanted(p));
    checkDeclaredSize(targets.map((p) => zip.files[p]));
    const files = {};
    const encoder = new TextEncoder();
    let actualTotal = 0;
    for (const p of targets) {
      if (token !== fileToken) return null;
      const content = await zip.files[p].async("string");
      actualTotal += encoder.encode(content).length;
      if (actualTotal > maxUncompressedBytes) {
        throw new Error(`解压后体积过大（超过 ${sizeText(maxUncompressedBytes)} 上限），请点击右上角「打开」使用系统应用查看`);
      }
      files[p] = content;
    }
    return files;
  }

  let currentSheet = null;
  let sheetWrap = false;
  let sheetQuery = "";

  function setWrap(enabled) {
    sheetWrap = Boolean(enabled);
    $("sheet").setAttribute("data-wrap", String(sheetWrap));
    if ($("m-wrap")) $("m-wrap").setAttribute("aria-pressed", String(sheetWrap));
  }

  function searchSheet(query) {
    sheetQuery = String(query ?? "").trim().toLowerCase();
    if (currentSheet) renderSheet(currentSheet);
  }

  const SHEET_PAGE_ROWS = 200;

  function renderSheet(sheet) {
    currentSheet = sheet;
    const rows = sheet.rows.slice(0, maxRows);
    const cols = Math.min(maxCols, Math.max(1, ...rows.map((r) => r.length)));
    const table = el("table");
    const head = el("tr");
    head.append(el("th", "rn", ""));
    for (let c = 0; c < cols; c++) head.append(el("th", "", columnName(c)));
    table.append(head);

    const useMerges = !sheetQuery && Array.isArray(sheet.merges) && sheet.merges.length > 0;
    const mergeStart = new Map();
    const mergeCovered = new Set();
    if (useMerges) {
      for (const mg of sheet.merges) {
        if (mg.r1 >= rows.length || mg.c1 >= cols) continue;
        const r2 = Math.min(mg.r2, rows.length - 1);
        const c2 = Math.min(mg.c2, cols - 1);
        mergeStart.set(`${mg.r1},${mg.c1}`, { rowSpan: r2 - mg.r1 + 1, colSpan: c2 - mg.c1 + 1 });
        for (let r = mg.r1; r <= r2; r++) {
          for (let c = mg.c1; c <= c2; c++) {
            if (r !== mg.r1 || c !== mg.c1) mergeCovered.add(`${r},${c}`);
          }
        }
      }
    }

    const visibleIndices = [];
    for (let i = 0; i < rows.length; i++) {
      if (sheetQuery) {
        const hitRow = rows[i].some((cell) => String(cell ?? "").toLowerCase().includes(sheetQuery));
        if (!hitRow) continue;
      }
      visibleIndices.push(i);
    }

    const sheetBox = $("sheet");
    sheetBox.replaceChildren(table);

    function appendBatch(from) {
      const end = Math.min(from + SHEET_PAGE_ROWS, visibleIndices.length);
      for (let idx = from; idx < end; idx++) {
        const i = visibleIndices[idx];
        const row = rows[i];
        const tr = el("tr");
        tr.append(el("td", "rn", String(i + 1)));
        for (let c = 0; c < cols; c++) {
          const key = `${i},${c}`;
          if (useMerges && mergeCovered.has(key)) continue;
          const v = row[c] ?? "";
          const isNum = v !== "" && !isNaN(Number(v));
          const isHit = sheetQuery && String(v).toLowerCase().includes(sheetQuery);
          const cls = [isNum ? "num" : "", isHit ? "hit" : ""].filter(Boolean).join(" ");
          const td = el("td", cls, v);
          const span = useMerges ? mergeStart.get(key) : null;
          if (span) {
            if (span.rowSpan > 1) td.rowSpan = span.rowSpan;
            if (span.colSpan > 1) td.colSpan = span.colSpan;
          }
          tr.append(td);
        }
        table.append(tr);
      }
      if (end < visibleIndices.length) {
        const remain = visibleIndices.length - end;
        const more = el("button", "more", `再显示 ${Math.min(SHEET_PAGE_ROWS, remain)} 行，还有 ${remain} 行`);
        more.type = "button";
        more.addEventListener("click", () => {
          more.remove();
          appendBatch(end);
        });
        sheetBox.append(more);
      }
    }

    appendBatch(0);

    const clipped = $("sheet-limit");
    const limits = [];
    if (sheet.overflow.rows) limits.push(`前 ${maxRows} 行`);
    if (sheet.overflow.cols) limits.push(`前 ${maxCols} 列`);
    if (sheetQuery) {
      clipped.textContent = `匹配 ${visibleIndices.length} 行` + (limits.length ? `（表格仅加载${limits.join("、")}）` : "");
      clipped.hidden = false;
    } else {
      clipped.textContent = limits.length ? "仅显示" + limits.join("、") : "";
      clipped.hidden = !limits.length;
    }
    show("sheet");
  }

  async function showDocx(bytes, token) {
    // Word conversion can expand images and document parts beyond the main XML.
    const zip = await JSZip.loadAsync(bytes);
    if (token !== fileToken) return;
    checkDeclaredSize(Object.values(zip.files).filter((entry) => !entry.dir));
    const result = await mammoth.convertToHtml({ arrayBuffer: bytes });
    if (token !== fileToken) return;
    const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${DOC_CSP}">`;
    $("doc").srcdoc = `<!doctype html><meta charset="utf-8">${cspMeta}${DOC_STYLE}${buildDocxHtml(result.value)}`;
    show("doc");
  }

  async function showXlsx(bytes, token) {
    const files = await unzipText(bytes, (p) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(p), token);
    if (!files || token !== fileToken) return;
    const sheets = parseXlsx(files, { maxRows, maxCols });
    if (!sheets.length) throw new Error("没有找到工作表");
    const tabs = $("tabs");
    tabs.replaceChildren();
    sheets.forEach((s, i) => {
      const b = el("button", "", s.name);
      b.type = "button";
      b.setAttribute("aria-pressed", String(i === 0));
      b.addEventListener("click", () => {
        for (const o of tabs.children) o.setAttribute("aria-pressed", String(o === b));
        renderSheet(s);
      });
      tabs.append(b);
    });
    tabs.hidden = sheets.length < 2;
    if ($("office-search")) $("office-search").hidden = false;
    if ($("m-wrap")) $("m-wrap").hidden = false;
    if ($("bar")) $("bar").hidden = false;
    setWrap(sheetWrap);
    renderSheet(sheets[0]);
  }

  async function showPptx(bytes, token) {
    const zip = await JSZip.loadAsync(bytes);
    if (token !== fileToken) return;
    const textTargets = Object.keys(zip.files).filter((p) => !zip.files[p].dir && /^ppt\/(slides\/slide\d+\.xml|slides\/_rels\/slide\d+\.xml\.rels|notesSlides\/notesSlide\d+\.xml)$/.test(p));
    const mediaTargets = Object.keys(zip.files).filter((p) => !zip.files[p].dir && /^ppt\/media\/[^/]+\.(png|jpe?g|gif|webp|svg)$/i.test(p));
    checkDeclaredSize([...textTargets, ...mediaTargets].map((p) => zip.files[p]));

    const files = {};
    const encoder = new TextEncoder();
    let actualTotal = 0;
    for (const p of textTargets) {
      if (token !== fileToken) return;
      const content = await zip.files[p].async("string");
      actualTotal += encoder.encode(content).length;
      if (actualTotal > maxUncompressedBytes) {
        throw new Error(`解压后体积过大（超过 ${sizeText(maxUncompressedBytes)} 上限），请点击右上角「打开」使用系统应用查看`);
      }
      files[p] = content;
    }

    const mediaMap = {};
    for (const p of mediaTargets) {
      if (token !== fileToken) return;
      const extMatch = /\.([a-z0-9]+)$/i.exec(p);
      const mime = extMatch && IMAGE_MIMES[extMatch[1].toLowerCase()];
      if (!mime || typeof zip.files[p].async !== "function") continue;
      const b64 = await zip.files[p].async("base64");
      actualTotal += Math.ceil((b64.length * 3) / 4);
      if (actualTotal > maxUncompressedBytes) {
        throw new Error(`解压后体积过大（超过 ${sizeText(maxUncompressedBytes)} 上限），请点击右上角「打开」使用系统应用查看`);
      }
      mediaMap[p] = `data:${mime};base64,${b64}`;
    }

    const slides = parsePptxRich(files, mediaMap);
    if (!slides.length) throw new Error("没有找到幻灯片");
    const grid = $("slides");
    grid.replaceChildren();
    slides.forEach((s, i) => {
      const card = el("div", "slide");
      card.append(el("div", "no", `${i + 1} / ${slides.length}`));
      if (s.title) card.append(el("h3", "", s.title));
      for (const p of s.paras) card.append(el("p", "", p));
      for (const tbl of s.tables) {
        const table = el("table", "slide-tbl");
        tbl.forEach((row, ri) => {
          const tr = el("tr");
          for (const cell of row) tr.append(el(ri === 0 ? "th" : "td", "", cell));
          table.append(tr);
        });
        card.append(table);
      }
      for (const src of s.images) {
        const img = el("img", "slide-img");
        img.src = src;
        img.alt = `第 ${i + 1} 页插图`;
        card.append(img);
      }
      if (!s.title && !s.paras.length && !s.tables.length && !s.images.length) {
        card.append(el("p", "empty", "未提取到可显示的文字"));
      }
      if (s.notes.length) {
        const details = el("details", "slide-notes");
        details.append(el("summary", "", "演讲者备注"));
        for (const n of s.notes) details.append(el("p", "", n));
        card.append(details);
      }
      grid.append(card);
    });
    show("slides");
  }

  async function open({ name, bytes, ext, size: n }) {
    const token = ++fileToken;
    const kind = String(ext ?? "").toLowerCase();
    const actualBytes = Math.max(Number(n) || 0, bytes?.byteLength ?? 0);
    currentSheet = null;
    sheetQuery = "";
    $("name").textContent = name;
    $("info").textContent = sizeText(actualBytes);
    $("icon").dataset.kind = kind;
    $("icon").title = kind.toUpperCase();
    $("tabs").hidden = true;
    $("tabs").replaceChildren();
    if ($("office-search")) {
      $("office-search").hidden = true;
      $("office-search").value = "";
    }
    if ($("m-wrap")) $("m-wrap").hidden = true;
    if ($("bar")) $("bar").hidden = true;
    $("doc").srcdoc = "";
    $("sheet-limit").hidden = true;
    $("sheet-limit").textContent = "";
    $("sheet").replaceChildren();
    $("slides").replaceChildren();
    $("err").textContent = "";
    try {
      const inputLimit = maxInputBytes[kind];
      if (inputLimit && actualBytes > inputLimit) {
        throw new Error(`文件过大（超过 ${sizeText(inputLimit)} 上限），请点击右上角「打开」使用系统应用查看`);
      }
      if (kind === "docx") await showDocx(bytes, token);
      else if (kind === "xlsx") await showXlsx(bytes, token);
      else if (kind === "pptx") await showPptx(bytes, token);
      else if (kind === "csv" || kind === "tsv") {
        const text = new TextDecoder().decode(bytes);
        const parsed = parseDelimited(text, kind === "tsv" ? "\t" : ",", { maxRows, maxCols });
        if (!parsed.rows.length) throw new Error("空表格文件");
        if ($("office-search")) $("office-search").hidden = false;
        if ($("m-wrap")) $("m-wrap").hidden = false;
        if ($("bar")) $("bar").hidden = false;
        setWrap(sheetWrap);
        renderSheet({ name, ...parsed });
      } else throw new Error("不支持的类型：" + ext);
    } catch (e) {
      if (token !== fileToken) return;
      $("err").textContent = `无法预览：${e && e.message ? e.message : e}`;
      show("err");
    }
  }

  return { open, setWrap, searchSheet };
}
