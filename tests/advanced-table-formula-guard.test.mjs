import test from "node:test";
import assert from "node:assert/strict";
import { registerTableCommands } from "../advanced/ignorance.advanced/format/table-commands.js";

const table = "| 价格 | 数量 | 金额 |\n| --- | --- | --- |\n| 3 | 2 | 6 |\n| 1 | 2 | 2 |";

async function runCommand(command, formula) {
  const original = table + "\n\n<!-- tblfm: " + formula + " -->\n";
  let markdown = original;
  const notices = [];
  const commands = new Map();
  registerTableCommands({
    commands: { register: (id, handler) => commands.set(id, handler) },
    editor: {
      getSelection: () => ({ anchor: { blockId: "price" } }),
      getMarkdown: () => markdown,
      replaceDocument: (next) => { markdown = next; },
    },
    document: { getBlocks: () => [
      { id: "table", type: "table", text: table },
      { id: "price", parent: "table", attrs: { columnIndex: 0 } },
    ] },
    ui: { toast: (message) => notices.push(message) },
  }, []);
  await commands.get(command)();
  return { original, markdown, notices };
}

for (const formula of [
  "@2$3 = $1 * $2",
  "@>$3 = avg(@2$1..@-1$1)",
  "$3 = sum(@2$1..@-1$1)",
  "$3 = $1 * $2; $2 = unknown($1)",
  "$3 = $1 *",
  "",
]) {
  test("sort preserves the document when the formula is unsafe: " + JSON.stringify(formula), async () => {
    const result = await runCommand("table-sort-asc", formula);
    assert.ok(result.notices.length);
    assert.equal(result.markdown, result.original);
  });
}

test("transpose preserves the document even with a same-row formula", async () => {
  const result = await runCommand("table-transpose", "$3 = $1 * $2");
  assert.ok(result.notices.length);
  assert.equal(result.markdown, result.original);
});

test("sort allows same-row calculations and preserves their comment", async () => {
  const result = await runCommand("table-sort-asc", "$3 = $1 * $2");
  assert.deepEqual(result.notices, ["已按「价格」升序排序"]);
  assert.equal(result.markdown, result.original.replace("| 3 | 2 | 6 |\n| 1 | 2 | 2 |", "| 1 | 2 | 2 |\n| 3 | 2 | 6 |"));
});
