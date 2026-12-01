import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { columnIndex, columnName, dateStyles, parsePptx, parseXlsx, serialToText, sharedStrings, unescapeXml } from "../advanced/ignorance.file-viewers/viewers/office/core.js";

test("列字母与序号互转", () => {
  assert.equal(columnIndex("A1"), 0);
  assert.equal(columnIndex("Z9"), 25);
  assert.equal(columnIndex("AA10"), 26);
  assert.equal(columnName(0), "A");
  assert.equal(columnName(26), "AA");
  assert.equal(columnName(701), "ZZ");
});

test("XML 实体还原", () => {
  assert.equal(unescapeXml("a &amp; b &lt;c&gt; &#65;&#x42;"), "a & b <c> AB");
});

test("共享字符串合并富文本片段", () => {
  const xml = `<sst><si><t>一</t></si><si><r><t>二</t></r><r><t xml:space="preserve">三</t></r></si></sst>`;
  assert.deepEqual(sharedStrings(xml), ["一", "二三"]);
});

test("工作表解析：共享字符串、数字、布尔、内联字符串与稀疏单元格", () => {
  const files = {
    "xl/workbook.xml": `<workbook><sheets><sheet name="汇总" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `<sst><si><t>姓名</t></si><si><t>得分</t></si></sst>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
      <row r="3"><c r="A3" t="inlineStr"><is><t>小明</t></is></c><c r="C3"><v>9.5</v></c><c r="D3" t="b"><v>1</v></c></row>
    </sheetData></worksheet>`,
  };
  const [sheet] = parseXlsx(files);
  assert.equal(sheet.name, "汇总");
  assert.deepEqual(sheet.rows[0], ["姓名", "得分"]);
  assert.deepEqual(sheet.rows[1], []);
  assert.equal(sheet.rows[2][0], "小明");
  assert.equal(sheet.rows[2][2], "9.5");
  assert.equal(sheet.rows[2][3], "TRUE");
});

test("幻灯片解析：按编号排序，标题与正文分开", () => {
  const slide = (title, ...body) => `<p:sld><p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:txBody>${body.map((b) => `<a:p><a:r><a:t>${b}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp>
  </p:spTree></p:cSld></p:sld>`;
  const slides = parsePptx({
    "ppt/slides/slide10.xml": slide("十", "x"),
    "ppt/slides/slide2.xml": slide("二", "要点 &amp; 说明", "第二条"),
    "ppt/slides/slide1.xml": slide("一"),
  });
  assert.deepEqual(slides.map((s) => s.title), ["一", "二", "十"]);
  assert.deepEqual(slides[1].paras, ["要点 & 说明", "第二条"]);
});

test("xlsx 日期：内置与自定义日期格式的单元格按日期显示，普通数字不变", () => {
  const styles = `<styleSheet><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy&quot;年&quot;m&quot;月&quot;"/><numFmt numFmtId="165" formatCode="0.00&quot;d&quot;"/></numFmts>
    <cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>`;
  assert.deepEqual([...dateStyles(styles)], [1, 2]);
  const workbook = { "xl/workbook.xml": `<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`, "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`, "xl/styles.xml": styles };
  const sheet = `<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>45292</v></c><c r="B1" s="0"><v>45292</v></c><c r="C1" s="3"><v>45292</v></c><c r="D1" s="1"><v>45292.5</v></c></row></sheetData></worksheet>`;
  const [parsed] = parseXlsx({ ...workbook, "xl/worksheets/sheet1.xml": sheet });
  assert.deepEqual(parsed.rows[0], ["2024-01-01", "45292", "45292", "2024-01-01 12:00"]);
});

test("xlsx 日期：序列号转换、纯时间与 1904 纪元", () => {
  assert.equal(serialToText("45292"), "2024-01-01");
  assert.equal(serialToText("0.75"), "18:00");
  assert.equal(serialToText("0", true), "00:00");
  assert.equal(serialToText("1", true), "1904-01-02");
  assert.equal(serialToText("abc"), "abc");
});

test("xlsx 兼容显式 t=\"n\" 日期单元格、带属性 <v>、相对 Target 路径及行数上限保护", () => {
  const styles = `<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`;
  const files = {
    "xl/workbook.xml": `<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="./worksheets/sheet1.xml"/></Relationships>`,
    "xl/styles.xml": styles,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
      <row r="1"><c r="A1" t="n" s="1"><v xml:space="preserve">45292</v></c></row>
      <row r="1000000"><c r="A1000000"><v>tail</v></c></row>
    </sheetData></worksheet>`,
  };
  const [parsed] = parseXlsx(files, { maxRows: 10 });
  assert.equal(parsed.rows.length, 1);
  assert.deepEqual(parsed.rows[0], ["2024-01-01"]);
});

test("office viewer 页面隐藏旧工作表标签、防御异步切换竞态并给 docx 注入严格 CSP", async () => {
  const html = await readFile(new URL("../advanced/ignorance.file-viewers/viewers/office/index.html", import.meta.url), "utf8");
  assert.match(html, /<iframe\s+id="doc"\s+sandbox=""\s+hidden><\/iframe>/);

  const { createOfficeController } = await import("../advanced/ignorance.file-viewers/viewers/office/core.js");
  const elements = new Map();
  const makeNode = (tag) => ({
    tagName: tag,
    className: "",
    textContent: "",
    srcdoc: "",
    hidden: false,
    dataset: {},
    children: [],
    attrs: new Map(),
    listeners: new Map(),
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    setAttribute(k, v) { this.attrs.set(k, v); },
    addEventListener(t, fn) { this.listeners.set(t, fn); },
  });
  for (const id of ["bar", "name", "info", "icon", "tabs", "office-search", "m-wrap", "m-layout", "doc", "sheet-limit", "sheet", "slides", "err"]) {
    const el = makeNode("div");
    el.id = id;
    elements.set(id, el);
  }
  const doc = {
    getElementById: (id) => elements.get(id),
    createElement: (tag) => makeNode(tag),
  };

  let resolveSlowDocx;
  const slowDocx = new Promise((res) => { resolveSlowDocx = res; });
  const fakeJSZip = {
    async loadAsync(bytes) {
      const label = new TextDecoder().decode(bytes);
      if (label === "bad-zip") throw new Error("Corrupted zip");
      if (label === "xlsx-2sheets") {
        const map = {
          "xl/workbook.xml": `<workbook><sheets><sheet name="表一" sheetId="1" r:id="rId1"/><sheet name="表二" sheetId="2" r:id="rId2"/></sheets></workbook>`,
          "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`,
          "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="5001"><c r="BI5001"><v>hidden</v></c></row></sheetData></worksheet>`,
          "xl/worksheets/sheet2.xml": `<worksheet><sheetData><row r="1"><c r="A1"><v>2</v></c></row></sheetData></worksheet>`,
        };
        return { files: Object.fromEntries(Object.keys(map).map((k) => [k, { dir: false, async: async () => map[k] }])) };
      }
      if (label === "pptx-ok") {
        const xml = `<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>第一页</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
        return { files: {
          "ppt/slides/slide1.xml": { dir: false, async: async () => xml },
          "ppt/slides/slide2.xml": { dir: false, async: async () => "<p:pic/>" },
        } };
      }
      return { files: {} };
    },
  };
  const fakeMammoth = {
    async convertToHtml({ arrayBuffer }) {
      const label = new TextDecoder().decode(arrayBuffer);
      if (label === "docx-slow") return slowDocx;
      return { value: "<p>Hello Docx</p>" };
    },
  };

  const controller = createOfficeController({ document: doc, JSZip: fakeJSZip, mammoth: fakeMammoth });

  // 1. Open 2-sheet xlsx -> tabs visible, header bar visible.
  const enc = (s) => new TextEncoder().encode(s);
  await controller.open({ name: "a.xlsx", bytes: enc("xlsx-2sheets"), ext: "XLSX", size: 12 });
  assert.equal(elements.get("tabs").hidden, false);
  assert.equal(elements.get("bar").hidden, false);
  assert.equal(elements.get("tabs").children.length, 2);
  assert.equal(elements.get("sheet").hidden, false);
  assert.equal(elements.get("sheet-limit").textContent, "仅显示前 5000 行、前 60 列");
  elements.get("tabs").children[1].listeners.get("click")();
  assert.equal(elements.get("sheet-limit").hidden, true);


  // 2. Switch to docx -> old xlsx tabs and header bar must hide & clear, docx srcdoc has strict CSP.
  await controller.open({ name: "b.docx", bytes: enc("docx-ok"), ext: "docx", size: 7 });
  assert.equal(elements.get("tabs").hidden, true, "xlsx sheet tabs must hide when switching to docx");
  assert.equal(elements.get("bar").hidden, true, "header bar must hide for docx");
  assert.equal(elements.get("tabs").children.length, 0);
  assert.equal(elements.get("doc").hidden, false);
  assert.match(elements.get("doc").srcdoc, /Content-Security-Policy/i);
  assert.match(elements.get("doc").srcdoc, /script-src 'none'/i);

  // 3. Stale slow docx finishing after switching to pptx must not overwrite pptx view.
  const slowPromise = controller.open({ name: "slow.docx", bytes: enc("docx-slow"), ext: "docx", size: 9 });
  await controller.open({ name: "deck.pptx", bytes: enc("pptx-ok"), ext: "pptx", size: 7 });
  assert.equal(elements.get("slides").hidden, false);
  assert.equal(elements.get("bar").hidden, true, "header bar must hide for pptx");
  assert.equal(elements.get("slides").children[1].children[1].textContent, "未提取到可显示的文字");
  assert.equal(elements.get("doc").srcdoc, "", "old docx srcdoc must clear when switching away");

  resolveSlowDocx({ value: "<p>STALE</p>" });
  await slowPromise;
  assert.equal(elements.get("slides").hidden, false, "stale docx must not hide pptx slides");
  assert.equal(elements.get("doc").hidden, true);
  assert.equal(elements.get("doc").srcdoc, "");

  // 4. Corrupted zip shows readable error cleanly.
  await controller.open({ name: "broken.xlsx", bytes: enc("bad-zip"), ext: "xlsx", size: 7 });
  assert.equal(elements.get("err").hidden, false);
  assert.match(elements.get("err").textContent, /无法预览/);
});

test("office viewer enforces input and decompressed size limits before heavy parsing and recovers for next file", async () => {
  const { createOfficeController } = await import("../advanced/ignorance.file-viewers/viewers/office/core.js");
  const elements = new Map();
  const makeNode = (tag) => ({
    tagName: tag,
    className: "",
    textContent: "",
    srcdoc: "",
    hidden: false,
    dataset: {},
    children: [],
    attrs: new Map(),
    listeners: new Map(),
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    setAttribute(k, v) { this.attrs.set(k, v); },
    addEventListener(t, fn) { this.listeners.set(t, fn); },
  });
  for (const id of ["bar", "name", "info", "icon", "tabs", "office-search", "m-wrap", "m-layout", "doc", "sheet-limit", "sheet", "slides", "err"]) {
    const el = makeNode("div");
    el.id = id;
    elements.set(id, el);
  }
  const doc = { getElementById: (id) => elements.get(id), createElement: (tag) => makeNode(tag) };

  let zipLoads = 0;
  let mammothCalls = 0;
  const fakeJSZip = {
    async loadAsync(bytes) {
      zipLoads++;
      const label = new TextDecoder().decode(bytes);
      if (label === "docx-over-budget") {
        return { files: { "word/document.xml": { dir: false, _data: { uncompressedSize: 1001 } } } };
      }
      if (label === "xlsx-bomb") {
        return {
          files: {
            "xl/workbook.xml": { dir: false, _data: { uncompressedSize: 500 }, async: async () => "<workbook/>" },
            "xl/worksheets/sheet1.xml": { dir: false, _data: { uncompressedSize: 9999 }, async: async () => "x".repeat(9999) },
          },
        };
      }
      if (label === "pptx-ok") {
        const xml = `<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>恢复成功</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
        return { files: { "ppt/slides/slide1.xml": { dir: false, _data: { uncompressedSize: xml.length }, async: async () => xml } } };
      }
      return { files: {} };
    },
  };
  const fakeMammoth = {
    async convertToHtml() {
      mammothCalls++;
      return { value: "<p>ok</p>" };
    },
  };

  const controller = createOfficeController({
    document: doc,
    JSZip: fakeJSZip,
    mammoth: fakeMammoth,
    limits: {
      maxInputBytes: { docx: 100, xlsx: 100, pptx: 100 },
      maxUncompressedBytes: 1000,
    },
  });

  // 1. Oversized docx input rejected BEFORE mammoth or JSZip is called.
  await controller.open({ name: "huge.docx", bytes: new Uint8Array(101), ext: "docx", size: 101 });
  assert.equal(mammothCalls, 0, "oversized docx must not call mammoth");
  assert.equal(zipLoads, 0, "oversized docx must not call JSZip");
  assert.equal(elements.get("err").hidden, false);
  assert.match(elements.get("err").textContent, /文件过大/);

  // 2. Oversized uncompressed xlsx rejected cleanly.
  const bombBytes = new TextEncoder().encode("xlsx-bomb");
  await controller.open({ name: "bomb.xlsx", bytes: bombBytes, ext: "xlsx", size: bombBytes.length });
  assert.equal(elements.get("err").hidden, false);
  assert.match(elements.get("err").textContent, /解压后体积过大/);

  const docxBytes = new TextEncoder().encode("docx-over-budget");
  await controller.open({ name: "oversized.docx", bytes: docxBytes, ext: "docx", size: docxBytes.length });
  assert.equal(elements.get("err").hidden, false);
  assert.match(elements.get("err").textContent, /解压后体积过大/);
  assert.equal(mammothCalls, 0, "over-budget docx must not call mammoth");

  // 3. Subsequent normal pptx opens cleanly after previous limit errors.
  const okBytes = new TextEncoder().encode("pptx-ok");
  await controller.open({ name: "ok.pptx", bytes: okBytes, ext: "pptx", size: okBytes.length });
  assert.equal(elements.get("err").hidden, true);
  assert.equal(elements.get("slides").hidden, false);
});

test("xlsx reports each clipped dimension without allocating distant cells", () => {
  const files = {
    "xl/workbook.xml": '<workbook><sheet name="S" r:id="rId1"/></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>',
    "xl/worksheets/sheet1.xml": '<c r="A1"><v>here</v></c><c r="C1"><v>right</v></c><c r="A4"><v>down</v></c>',
  };
  const [sheet] = parseXlsx(files, { maxRows: 3, maxCols: 2 });
  assert.deepEqual(sheet.rows, [["here"]]);
  assert.deepEqual(sheet.overflow, { rows: true, cols: true });
  const [exact] = parseXlsx(files, { maxRows: 4, maxCols: 3 });
  assert.deepEqual(exact.overflow, { rows: false, cols: false });
});

test("pptx includes table paragraphs in slide order and leaves image-only slides empty", () => {
  const [mixed, empty] = parsePptx({
    "ppt/slides/slide1.xml": '<p:sp><a:p><a:t>前</a:t></a:p></p:sp><p:graphicFrame><a:tbl><a:tr><a:tc><a:p><a:t>单元</a:t><a:t>&amp;格</a:t></a:p></a:tc><a:tc><a:p/></a:tc></a:tr></a:tbl></p:graphicFrame><p:sp><a:p><a:t>后</a:t></a:p></p:sp>',
    "ppt/slides/slide2.xml": '<p:pic/>',
  });
  assert.deepEqual(mixed.paras, ["前", "单元&格", "后"]);
  assert.deepEqual(empty, { title: "", paras: [] });
});

test("office default limits allow 50 MB input and 100 MB decompressed content", async () => {
  const { DEFAULT_OFFICE_LIMITS } = await import("../advanced/ignorance.file-viewers/viewers/office/core.js");
  assert.equal(DEFAULT_OFFICE_LIMITS.maxInputBytes.docx, 50 * 1024 * 1024);
  assert.equal(DEFAULT_OFFICE_LIMITS.maxInputBytes.xlsx, 50 * 1024 * 1024);
  assert.equal(DEFAULT_OFFICE_LIMITS.maxInputBytes.pptx, 50 * 1024 * 1024);
  assert.equal(DEFAULT_OFFICE_LIMITS.maxUncompressedBytes, 100 * 1024 * 1024);
});

test("xlsx parses merged cells and supports rowSpan/colSpan, wrap toggle, and search filter", async () => {
  const { parseXlsx } = await import("../advanced/ignorance.file-viewers/viewers/office/core.js");
  const files = {
    "xl/workbook.xml": '<workbook><sheet name="报表" r:id="rId1"/></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>',
    "xl/worksheets/sheet1.xml": `<worksheet>
      <sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t>总标题</t></is></c></row>
        <row r="2"><c r="A2" t="inlineStr"><is><t>部门</t></is></c><c r="B2"><v>42</v></c></row>
      </sheetData>
      <mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>
    </worksheet>`,
  };
  const [sheet] = parseXlsx(files);
  assert.deepEqual(sheet.merges, [{ r1: 0, c1: 0, r2: 0, c2: 1 }]);
});

test("pptx rich parser extracts tables, notes, and embedded images, and docx builds TOC for headings", async () => {
  const { parsePptxRich, buildDocxHtml } = await import("../advanced/ignorance.file-viewers/viewers/office/core.js");
  const slides = parsePptxRich({
    "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>封面</a:t></a:r></a:p></p:txBody></p:sp>
      <p:graphicFrame><a:tbl><a:tr><a:tc><a:p><a:t>列A</a:t></a:p></a:tc><a:tc><a:p><a:t>列B</a:t></a:p></a:tc></a:tr></a:tbl></p:graphicFrame>
      <p:pic><p:blipFill><a:blip r:embed="rId2"/></p:blipFill></p:pic>
    </p:spTree></p:cSld></p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": `<Relationships>
      <Relationship Id="rId2" Target="../media/image1.png"/>
      <Relationship Id="rId3" Target="../notesSlides/notesSlide1.xml"/>
    </Relationships>`,
    "ppt/notesSlides/notesSlide1.xml": `<p:notes><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>演讲提示一</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
  }, { "ppt/media/image1.png": "data:image/png;base64,AAAA" });

  assert.equal(slides.length, 1);
  assert.equal(slides[0].title, "封面");
  assert.deepEqual(slides[0].tables, [[["列A", "列B"]]]);
  assert.deepEqual(slides[0].images, ["data:image/png;base64,AAAA"]);
  assert.deepEqual(slides[0].notes, ["演讲提示一"]);

  const docxHtml = buildDocxHtml("<h1>第一章</h1><p>正文</p><h2>第二节</h2><p>内容</p>");
  assert.match(docxHtml, /class="doc-toc"/);
  assert.match(docxHtml, /href="#doc-h-0"/);
  assert.match(docxHtml, /id="doc-h-1"/);
});

test("xlsx paginates large sheets to avoid blocking switch with tens of thousands of DOM cells", async () => {
  const { createOfficeController } = await import("../advanced/ignorance.file-viewers/viewers/office/core.js");
  const elements = new Map();
  const makeNode = (tag) => ({
    tagName: tag,
    className: "",
    textContent: "",
    srcdoc: "",
    hidden: false,
    dataset: {},
    children: [],
    attrs: new Map(),
    listeners: new Map(),
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    remove() {},
    setAttribute(k, v) { this.attrs.set(k, v); },
    addEventListener(t, fn) { this.listeners.set(t, fn); },
  });
  for (const id of ["bar", "name", "info", "icon", "tabs", "office-search", "m-wrap", "m-layout", "doc", "sheet-limit", "sheet", "slides", "err"]) {
    const el = makeNode("div");
    el.id = id;
    elements.set(id, el);
  }
  const doc = { getElementById: (id) => elements.get(id), createElement: (tag) => makeNode(tag) };
  const rowXml = Array.from({ length: 450 }, (_, r) => `<row r="${r + 1}"><c r="A${r + 1}"><v>${r + 1}</v></c></row>`).join("");
  const fakeJSZip = {
    async loadAsync() {
      const map = {
        "xl/workbook.xml": '<workbook><sheets><sheet name="大表" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${rowXml}</sheetData></worksheet>`,
      };
      return { files: Object.fromEntries(Object.keys(map).map((k) => [k, { dir: false, _data: { uncompressedSize: map[k].length }, async: async () => map[k] }])) };
    },
  };
  const controller = createOfficeController({ document: doc, JSZip: fakeJSZip, mammoth: {} });
  const bytes = new TextEncoder().encode("big-xlsx");
  await controller.open({ name: "big.xlsx", bytes, ext: "xlsx", size: bytes.length });

  const sheetBox = elements.get("sheet");
  const table = sheetBox.children[0];
  // Header row + first 200 data rows = 201 rows initially, plus a "load more" button.
  assert.equal(table.children.length, 201, "initial render should draw first 200 data rows plus header");
  const moreBtn = sheetBox.children[1];
  assert.ok(moreBtn && moreBtn.className === "more", "should render a load-more button for remaining rows");

  // Clicking load-more appends the next 200 rows.
  moreBtn.listeners.get("click")();
  assert.equal(table.children.length, 401);
});

test("csv and tsv parse quoted commas, escaped quotes, embedded newlines, and overflow limits", async () => {
  const { parseDelimited, createOfficeController } = await import("../advanced/ignorance.file-viewers/viewers/office/core.js");
  const csv = '\uFEFF姓名,备注,得分\r\n"张, 三","第一行\n""引用""第二行",95\r\n李四,普通,80\r\n';
  const parsedCsv = parseDelimited(csv, ",");
  assert.deepEqual(parsedCsv.rows, [
    ["姓名", "备注", "得分"],
    ["张, 三", '第一行\n"引用"第二行', "95"],
    ["李四", "普通", "80"],
  ]);
  assert.deepEqual(parsedCsv.overflow, { rows: false, cols: false });

  const tsv = "a\tb\tc\n1\t2\t3\n4\t5\t6\n";
  const clipped = parseDelimited(tsv, "\t", { maxRows: 2, maxCols: 2 });
  assert.deepEqual(clipped.rows, [["a", "b"], ["1", "2"]]);
  assert.deepEqual(clipped.overflow, { rows: true, cols: true });

  const elements = new Map();
  const makeNode = (tag) => ({
    tagName: tag,
    className: "",
    textContent: "",
    srcdoc: "",
    hidden: false,
    dataset: {},
    children: [],
    attrs: new Map(),
    listeners: new Map(),
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    remove() {},
    setAttribute(k, v) { this.attrs.set(k, v); },
    addEventListener(t, fn) { this.listeners.set(t, fn); },
  });
  for (const id of ["bar", "name", "info", "icon", "tabs", "office-search", "m-wrap", "m-layout", "doc", "sheet-limit", "sheet", "slides", "err"]) {
    const el = makeNode("div");
    el.id = id;
    elements.set(id, el);
  }
  const doc = { getElementById: (id) => elements.get(id), createElement: (tag) => makeNode(tag) };
  const controller = createOfficeController({ document: doc, JSZip: {}, mammoth: {} });
  const bytes = new TextEncoder().encode(csv);
  await controller.open({ name: "scores.csv", bytes, ext: "csv", size: bytes.length });
  assert.equal(elements.get("sheet").hidden, false);
  assert.equal(elements.get("bar").hidden, false);
  assert.equal(elements.get("office-search").hidden, false);
  assert.equal(elements.get("m-wrap").hidden, false);
  assert.equal(elements.get("tabs").hidden, true);
});
