import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const path = new URL("../advanced/ignorance.advanced/typora-extension.json", import.meta.url);
const { contributes } = JSON.parse(readFileSync(path, "utf8"));

test("Advanced exposes all seven table commands through the slash menu", () => {
  const tableCommands = contributes.commands.filter(({ id }) => id.startsWith("table-"));
  assert.equal(tableCommands.length, 7);
  const entries = contributes.menus.inlinePalette.map(({ command }) => command);
  for (const { id, title } of tableCommands) {
    assert.ok(title.startsWith("表格："), title);
    assert.equal(entries.filter((entry) => entry === id).length, 1, id);
  }
});
