import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTable, sortRows } from "../advanced/ignorance.advanced/format/table-tools.js";

// Numeric and ISO calendar date columns sort by value. Mixed columns sort as
// Chinese text. Empty cells sort last in both directions and ties stay stable.
test("sorts numbers in both directions with blanks last and stable ties", () => {
  const rows = [["10", "a"], ["2", "b"], ["", "c"], ["02", "d"]];
  assert.deepEqual(sortRows(rows, 0), [rows[1], rows[3], rows[0], rows[2]]);
  assert.deepEqual(sortRows(rows, 0, "desc"), [rows[0], rows[1], rows[3], rows[2]]);
});

test("sorts calendar dates and Chinese text", () => {
  assert.deepEqual(sortRows([["2026-12-01"], ["2026-02-28"]], 0), [["2026-02-28"], ["2026-12-01"]]);
  assert.deepEqual(sortRows([["张"], ["李"], ["陈"]], 0), [["陈"], ["李"], ["张"]]);
  assert.deepEqual(sortRows([], 0), []);
});

test("parses escaped pipes, code, CRLF and the original alignment row", () => {
  const align = "| :---: | ---: |";
  const input = ["| 名称 | 值 |", align, "| a\\|b | `x|y` |"].join("\r\n");
  const table = parseTable(input);
  assert.deepEqual(table.header, ["名称", "值"]);
  assert.deepEqual(table.rows, [["a\\|b", "`x|y`"]]);
  assert.equal(table.alignment, align);
  assert.equal(table.ending, "\r\n");
});

test("accepts header-only tables and rejects non-table blocks", () => {
  assert.deepEqual(parseTable("| 名称 | 值 |\n| --- | ---: |").rows, []);
  assert.equal(parseTable("```md\n| 名称 | 值 |\n| --- | ---: |\n```"), null);
});

test("preserves protected Markdown around the target table through a command", async () => {
  const { registerTableCommands } = await import("../advanced/ignorance.advanced/format/table-commands.js");
  const table = "| 名称 | 值 |\n| :--- | ---: |\n| A | 2 |\n| B | 10 |";
  const before = "---\ntitle: 示例\n---\n\n```md\n代码 | 内容\n```\n\n";
  const after = "\n\n<!-- tblfm: $2 = $1 -->\n";
  const original = before + table + after;
  let markdown = original;
  const commands = new Map();
  const api = {
    ui: { toast() {} },
    commands: { register: (id, command) => commands.set(id, command) },
    editor: {
      getSelection: () => ({ anchor: { blockId: "cell" } }),
      getMarkdown: () => markdown,
      replaceDocument: (next) => { markdown = next; },
    },
    document: { getBlocks: () => [
      { id: "table", type: "table", text: table },
      { id: "cell", type: "tableCell", parent: "table", attrs: { columnIndex: 1 } },
    ] },
  };
  registerTableCommands(api, []);
  await commands.get("table-sort-desc")();
  assert.equal(markdown, before + "| 名称 | 值 |\n| :--- | ---: |\n| B | 10 |\n| A | 2 |" + after);
});

test("appends totals and transposes while preserving the original table", async () => {
  const { appendTotal, transposeTable } = await import("../advanced/ignorance.advanced/format/table-tools.js");
  const input = "| 项目 | 金额 | 备注 |\n| :--- | ---: | --- |\n| 甲 | 2 | 预订 |\n| 乙 | 10 | |";
  const table = parseTable(input);
  assert.equal(appendTotal(table), input + "\n| 合计 | 12 |  |");
  assert.equal(transposeTable(table), "| 项目 | 甲 | 乙 |\n| --- | --- | --- |\n| 金额 | 2 | 10 |\n| 备注 | 预订 |  |");
  assert.deepEqual(table.rows, [["甲", "2", "预订"], ["乙", "10", ""]]);
});

test("converts quoted CSV and reports malformed input", async () => {
  const { csvToTable } = await import("../advanced/ignorance.advanced/format/table-tools.js");
  assert.equal(csvToTable('名称,备注\r\n甲,"蓝,大"\r\n乙,"甲|乙\n丙"'), "| 名称 | 备注 |\n| --- | --- |\n| 甲 | 蓝,大 |\n| 乙 | 甲\\|乙\u2028丙 |");
  assert.throws(() => csvToTable('名称,备注\r\n甲,"蓝'), /引号未闭合/);
});

test("locates a table without block text and uses the selected cell's sibling index", async () => {
  const { registerTableCommands } = await import("../advanced/ignorance.advanced/format/table-commands.js");
  const table = "| 名称 | 数量 |\n| --- | ---: |\n| 甲 | 10 |\n| 乙 | 2 |";
  const code = "```md\n" + table + "\n```\n\n";
  let markdown = code + table;
  const commands = new Map();
  const blocks = [
    { id: "table", type: "table" },
    ...[["名称", "数量"], ["甲", "10"], ["乙", "2"]].flatMap((cells, row) => [
      { id: `row${row}`, type: "table_row", parent: "table" },
      ...cells.map((text, column) => ({ id: `cell${row}-${column}`, type: "table_cell", parent: `row${row}`, text })),
    ]),
  ];
  const api = {
    commands: { register: (id, command) => commands.set(id, command) },
    editor: {
      getSelection: () => ({ anchor: { blockId: "cell1-1" } }),
      getMarkdown: () => markdown,
      replaceDocument: (next) => { markdown = next; },
    },
    document: { getBlocks: () => blocks },
    ui: { input: () => assert.fail("column is known from the cell"), toast() {} },
  };
  registerTableCommands(api, []);
  await commands.get("table-sort-asc")();
  assert.equal(markdown, code + "| 名称 | 数量 |\n| --- | ---: |\n| 乙 | 2 |\n| 甲 | 10 |");
});

test("table commands leave the document untouched when the caret is outside a table", async () => {
  const { registerTableCommands } = await import("../advanced/ignorance.advanced/format/table-commands.js");
  const commands = new Map();
  const messages = [];
  const original = "说明\n\n| 名称 | 值 |\n| --- | --- |\n| 甲 | 2 |";
  let markdown = original;
  registerTableCommands({
    commands: { register: (id, command) => commands.set(id, command) },
    document: { getBlocks: () => [
      { id: "paragraph", type: "paragraph", text: "说明" },
      { id: "table", type: "table" },
    ] },
    editor: {
      getSelection: () => ({ anchor: { blockId: "paragraph" } }),
      getMarkdown: () => markdown,
      replaceDocument: (next) => { markdown = next; },
    },
    ui: { toast: (message) => messages.push(message) },
  }, []);
  for (const id of ["table-sort-asc", "table-sort-desc", "table-recalculate", "table-total", "table-transpose", "table-to-chart"]) {
    await commands.get(id)();
    assert.equal(markdown, original);
    assert.equal(messages.at(-1), "请将光标放在表格内");
  }
});

// Typora opens the "/" palette from an empty paragraph, never from inside a
// cell, so a blockType condition would hide every table command from it.
// Titles also start with "表格：" so typing "/表格" lists every table command.
test("the inline palette lists table commands without a block type condition and with unified prefix", async () => {
  const { readFile } = await import("node:fs/promises");
  const manifest = JSON.parse(await readFile(new URL("../advanced/ignorance.advanced/typora-extension.json", import.meta.url), "utf8"));
  const entries = manifest.contributes.menus.inlinePalette.filter((e) => e.command.startsWith("table-"));
  assert.ok(entries.length >= 5);
  for (const entry of entries) assert.equal(entry.when, undefined, entry.command);
  const tableCommands = manifest.contributes.commands.filter((c) => c.id.startsWith("table-"));
  assert.equal(tableCommands.length, 7);
  for (const cmd of tableCommands) {
    assert.match(cmd.title, /^表格：/, `${cmd.id} title should start with 表格：`);
  }
});

test("table commands cover name ascending sort, formula errors, total, transpose and single-step replace", async () => {
  const { registerTableCommands } = await import("../advanced/ignorance.advanced/format/table-commands.js");
  const makeHost = (initialMarkdown, cellIndex = 0) => {
    let markdown = initialMarkdown;
    const writes = [];
    const notices = [];
    const commands = new Map();
    const lines = initialMarkdown.split("\n");
    const firstTableIdx = lines.findIndex((l) => l.startsWith("|"));
    const tableLines = [];
    for (let i = firstTableIdx; i >= 0 && i < lines.length && lines[i].startsWith("|"); i++) tableLines.push(lines[i]);
    const tableText = tableLines.join("\n");
    registerTableCommands({
      commands: { register: (id, command) => commands.set(id, command) },
      editor: {
        getSelection: () => ({ anchor: { blockId: "cell" } }),
        getMarkdown: () => markdown,
        replaceDocument: (next) => { writes.push(next); markdown = next; },
      },
      document: {
        getBlocks: () => [
          { id: "table", type: "table", text: tableText },
          { id: "cell", type: "tableCell", parent: "table", attrs: { columnIndex: cellIndex } },
        ],
      },
      ui: { toast: (msg) => notices.push(msg) },
    }, []);
    return { commands, writes, notices, read: () => markdown };
  };

  // Name column ascending (Chinese pinyin) in one replaceDocument call.
  const sortDoc = [
    "| 名称 | 数量 | 日期 |",
    "| :--- | ---: | --- |",
    "| 张 | 10 | 2026-12-08 |",
    "| 陈 | 2 | 2026-01-20 |",
    "| 李 | | 2026-06-15 |",
  ].join("\n");
  const sortHost = makeHost(sortDoc, 0);
  await sortHost.commands.get("table-sort-asc")();
  assert.equal(sortHost.writes.length, 1);
  assert.equal(sortHost.read(), [
    "| 名称 | 数量 | 日期 |",
    "| :--- | ---: | --- |",
    "| 陈 | 2 | 2026-01-20 |",
    "| 李 |  | 2026-06-15 |",
    "| 张 | 10 | 2026-12-08 |",
  ].join("\n"));

  // Formula recalculate keeps alignment row and tblfm comment, writes #ERR on empty/out-of-range.
  const formulaDoc = [
    "| 名称 | 数量 | 单价 | 金额 |",
    "| :--- | ---: | ---: | :---: |",
    "| 张 | 10 | 3 | |",
    "| 陈 | 2 | 4 | |",
    "| 李 | | 5 | |",
    "",
    "<!-- tblfm: $4 = $2 * $3 -->",
  ].join("\n");
  const formulaHost = makeHost(formulaDoc, 3);
  await formulaHost.commands.get("table-recalculate")();
  assert.equal(formulaHost.writes.length, 1);
  assert.match(formulaHost.read(), /\| 张 \| 10 \| 3 \| 30 \|/);
  assert.match(formulaHost.read(), /\| 陈 \| 2 \| 4 \| 8 \|/);
  assert.match(formulaHost.read(), /\| 李 \|  \| 5 \| #ERR \|/);
  assert.match(formulaHost.read(), /\| :--- \| ---: \| ---: \| :---: \|/);
  assert.match(formulaHost.read(), /<!-- tblfm: \$4 = \$2 \* \$3 -->/);
  assert.ok(formulaHost.notices.some((m) => /\$4 = \$2 \* \$3/.test(m)));

  // Out-of-bounds formula marks #ERR and reports formula text.
  const badFormulaDoc = "| 名称 | 数量 | 金额 |\n| --- | ---: | ---: |\n| 星河 | 2 | |\n\n<!-- tblfm: $3 = $9 -->";
  const badHost = makeHost(badFormulaDoc, 2);
  await badHost.commands.get("table-recalculate")();
  assert.equal(badHost.writes.length, 1);
  assert.match(badHost.read(), /\| 星河 \| 2 \| #ERR \|/);
  assert.ok(badHost.notices.some((m) => /\$3 = \$9.*列/.test(m)));

  // Append total & transpose each commit once.
  const basic = "前言\n\n| 项目 | 金额 |\n| :--- | ---: |\n| 甲 | 2 |\n| 乙 | 10 |\n\n后记";
  const totalHost = makeHost(basic, 1);
  await totalHost.commands.get("table-total")();
  assert.equal(totalHost.writes.length, 1);
  assert.match(totalHost.read(), /\| 合计 \| 12 \|\n\n<!-- ignorance-advanced-total: [^\n]+ -->\n\n后记$/);

  const transposeHost = makeHost(basic, 1);
  await transposeHost.commands.get("table-transpose")();
  assert.equal(transposeHost.writes.length, 1);
  assert.equal(transposeHost.read(), "前言\n\n| 项目 | 甲 | 乙 |\n| --- | --- | --- |\n| 金额 | 2 | 10 |\n\n后记");
});

test("table-csv-convert handles selection, empty selection and malformed CSV", async () => {
  const { registerTableCommands } = await import("../advanced/ignorance.advanced/format/table-commands.js");
  const commands = new Map();
  const notices = [];
  const replaced = [];
  let selection = { anchor: { blockId: "p1", offset: 0 }, focus: { blockId: "p1", offset: 10 }, markdown: '名称,备注\n星河,"蓝色,大号"' };
  registerTableCommands({
    commands: { register: (id, fn) => commands.set(id, fn) },
    editor: {
      getSelection: () => selection,
      replaceRange: (range, text) => replaced.push({ range, text }),
    },
    ui: { toast: (m) => notices.push(m) },
  }, []);

  await commands.get("table-csv-convert")();
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].text, "| 名称 | 备注 |\n| --- | --- |\n| 星河 | 蓝色,大号 |");

  selection = { anchor: { blockId: "p1", offset: 0 }, focus: { blockId: "p1", offset: 0 }, markdown: "   " };
  await commands.get("table-csv-convert")();
  assert.equal(notices.at(-1), "请先选中 CSV 文本");

  selection = { anchor: { blockId: "p1", offset: 0 }, focus: { blockId: "p1", offset: 5 }, markdown: '名称,备注\n星河,"未闭合' };
  await commands.get("table-csv-convert")();
  assert.match(notices.at(-1), /引号未闭合/);
  assert.equal(replaced.length, 1);
});

test("table-csv-convert accepts a selection with trailing blank paragraphs", async () => {
  const { registerTableCommands } = await import("../advanced/ignorance.advanced/format/table-commands.js");
  const commands = new Map();
  const notices = [];
  const writes = [];
  const anchor = { blockId: "csv", offset: 0 };
  const focus = { blockId: "empty", offset: 0 };
  registerTableCommands({
    commands: { register: (id, run) => commands.set(id, run) },
    editor: {
      getSelection: () => ({ anchor, focus, markdown: '名称,备注\r\n苹果,"第一行\r\n\r\n第三行"\r\n梨,\r\n,\r\n \t\r\n\r\n' }),
      replaceRange: (range, text) => writes.push({ range, text }),
    },
    ui: { toast: (message) => notices.push(message) },
  }, []);

  await commands.get("table-csv-convert")();
  assert.deepEqual(notices, []);
  assert.deepEqual(writes, [{
    range: { anchor, focus },
    text: "| 名称 | 备注 |\n| --- | --- |\n| 苹果 | 第一行\u2028\u2028第三行 |\n| 梨 |  |\n|  |  |",
  }]);
});

test("csvToTable rejects blank lines between CSV records", async () => {
  const { csvToTable } = await import("../advanced/ignorance.advanced/format/table-tools.js");
  assert.throws(() => csvToTable("名称,数量\n\n梨,3\n\n"), /各行必须有相同的列数/);
});

test("sorting keeps generated totals at the bottom and sorts ordinary subtotal labels", async () => {
  const { registerTableCommands } = await import("../advanced/ignorance.advanced/format/table-commands.js");
  const { findTables } = await import("../advanced/ignorance.advanced/format/table-tools.js");
  let markdown = "| 名称 | 数量 |\n| --- | --- |\n| 甲 | 1 |\n| 合计 | 3 |\n| 小计 | 2 |\n| 小计 | 4 |";
  const commands = new Map();
  const notices = [];
  registerTableCommands({
    commands: { register: (id, run) => commands.set(id, run) },
    editor: {
      getSelection: () => ({ anchor: { blockId: "cell" } }),
      getMarkdown: () => markdown,
      replaceDocument: (next) => { markdown = next; },
    },
    document: { getBlocks: () => [
      { id: "table", type: "table", text: findTables(markdown)[0].source },
      { id: "cell", type: "tableCell", parent: "table", attrs: { columnIndex: 1 } },
    ] },
    ui: { toast: (notice) => notices.push(notice) },
  }, []);

  await commands.get("table-total")();
  await commands.get("table-sort-desc")();
  assert.deepEqual(findTables(markdown)[0].table.rows, [
    ["小计", "4"], ["合计", "3"], ["小计", "2"], ["甲", "1"], ["合计", "10"],
  ]);
  await commands.get("table-total")();
  assert.equal(findTables(markdown)[0].table.rows.length, 5);
  await commands.get("table-sort-asc")();
  assert.deepEqual(findTables(markdown)[0].table.rows.map((row) => row[1]), ["1", "2", "3", "4", "10"]);

  const copied = markdown;
  markdown = "复制表格\n\n" + copied;
  await commands.get("table-sort-desc")();
  assert.deepEqual(findTables(markdown)[0].table.rows.map((row) => row[1]), ["4", "3", "2", "1", "10"]);

  markdown = copied.replace(/\n\n<!-- ignorance-advanced-total: [^\n]+ -->/, "");
  await commands.get("table-sort-desc")();
  assert.deepEqual(findTables(markdown)[0].table.rows.map((row) => row[1]), ["10", "4", "3", "2", "1"]);

  markdown = copied;
  markdown = markdown.replace("| 合计 | 10 |", "| 合计 | 11 |");
  const edited = markdown;
  await commands.get("table-sort-desc")();
  assert.equal(markdown, edited);
  assert.match(notices.at(-1), /无法确认合计行/);

  markdown = "| 数量 | 金额 |\n| --- | --- |\n| 2 | 1 |\n| 3 | 0 |\n\n<!-- tblfm: $2 = $1 * 2 -->";
  await commands.get("table-total")();
  await commands.get("table-recalculate")();
  await commands.get("table-sort-desc")();
  assert.deepEqual(findTables(markdown)[0].table.rows, [["3", "6"], ["2", "4"], ["5", "10"]]);
  assert.match(markdown, /<!-- tblfm: \$2 = \$1 \* 2 -->\n\n<!-- ignorance-advanced-total:/);
});

test("CSV preserves 18-digit and zero-prefixed identifiers and escapes markup", async () => {
  const { csvToTable } = await import("../advanced/ignorance.advanced/format/table-tools.js");
  const csv = '编号,备注\r\n123456789012345678,"第一行\r\n第二行 | <标签> &lt;"\r\n0000123,普通\r\n\r\n';
  assert.equal(csvToTable(csv), "| 编号 | 备注 |\n| --- | --- |\n| 123456789012345678 | 第一行\u2028第二行 \\| \\<标签\\> \\&lt; |\n| 0000123 | 普通 |");
});

test("tableToChart generates a chart fence parseable by parseChart and rejects non-numeric cells", async () => {
  const { tableToChart } = await import("../advanced/ignorance.advanced/format/table-tools.js");
  const { parseChart } = await import("../advanced/ignorance.advanced/slides/chart-source.js");
  const table = parseTable("| 月份 | 收入 | 成本 |\n| --- | ---: | ---: |\n| 1月 | 1,200 | 800 |\n| 2月 | 1,500 | 950 |");
  const fence = tableToChart(table);
  assert.match(fence, /^```chart\ntype: bar\nseries: 收入, 成本\n1月, 1200, 800\n2月, 1500, 950\n```$/);
  const body = fence.replace(/^```chart\n|\n```$/g, "");
  const parsed = parseChart(body);
  assert.deepEqual(parsed.xAxis.data, ["1月", "2月"]);
  assert.deepEqual(parsed.series.map((s) => ({ name: s.name, data: s.data })), [
    { name: "收入", data: [1200, 1500] },
    { name: "成本", data: [800, 950] },
  ]);

  assert.throws(() => tableToChart(parseTable("| 名称 | 值 |\n| --- | --- |\n| 甲 | 非数字 |")), /第 1 行第 2 列/);
  assert.throws(() => tableToChart(parseTable("| 名称 | 值 |\n| --- | --- |\n| 甲 |  |")), /第 1 行第 2 列/);
  assert.throws(() => tableToChart(parseTable("| 名称 | 值 |\n| --- | --- |\n|  | 10 |")), /第 1 行第 1 列/);
  assert.throws(() => tableToChart(parseTable("| 名称 | 值 |\n| --- | --- |\n| 甲,乙 | 10 |")), /分隔符/);
  assert.throws(() => tableToChart(parseTable("| 名称 |\n| --- |\n| 甲 |")), /至少需要两列/);
  assert.throws(() => tableToChart(parseTable("| 名称 | 值 |\n| --- | --- |")), /至少需要一行数据/);
});

test("table-to-chart inserts chart below table and comments, excludes marked total row, and aborts on invalid cells", async () => {
  const { registerTableCommands } = await import("../advanced/ignorance.advanced/format/table-commands.js");
  const { findTables } = await import("../advanced/ignorance.advanced/format/table-tools.js");
  const makeHost = (initial) => {
    let markdown = initial;
    const writes = [];
    const notices = [];
    const commands = new Map();
    registerTableCommands({
      commands: { register: (id, run) => commands.set(id, run) },
      editor: {
        getSelection: () => ({ anchor: { blockId: "cell" } }),
        getMarkdown: () => markdown,
        replaceDocument: (next) => { writes.push(next); markdown = next; },
      },
      document: {
        getBlocks: () => [
          { id: "table", type: "table", text: findTables(markdown)[0].source },
          { id: "cell", type: "tableCell", parent: "table", attrs: { columnIndex: 1 } },
        ],
      },
      ui: { toast: (msg) => notices.push(msg) },
    }, []);
    return { commands, writes, notices, read: () => markdown };
  };

  const doc = "前言\n\n| 项目 | 数值 |\n| --- | ---: |\n| 甲 | 10 |\n| 乙 | 20 |\n\n后记";
  const host = makeHost(doc);
  await host.commands.get("table-total")();
  host.writes.length = 0;
  await host.commands.get("table-to-chart")();
  assert.equal(host.writes.length, 1);
  assert.match(host.read(), /<!-- ignorance-advanced-total: [^\n]+ -->\n\n```chart\ntype: bar\nseries: 数值\n甲, 10\n乙, 20\n```\n\n后记$/);
  assert.doesNotMatch(host.read().split("```chart")[1], /合计/);

  const badDoc = "| 项目 | 数值 |\n| --- | ---: |\n| 甲 | 10 |\n| 乙 | 备注 |";
  const badHost = makeHost(badDoc);
  await badHost.commands.get("table-to-chart")();
  assert.equal(badHost.writes.length, 0);
  assert.equal(badHost.read(), badDoc);
  assert.match(badHost.notices.at(-1), /第 2 行第 2 列/);
});
