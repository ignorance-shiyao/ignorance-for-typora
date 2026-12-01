import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { activate } from "../advanced/ignorance.advanced/main.js";

test("heading adjustment previews changes, requires confirmation and writes only heading markers", async (t) => {
  const original = [
    "---", "#### 元数据", "---", "# 第一篇", "", "##### 深标题 ###  ",
    "", "```md", "# 示例", "###### 示例标题", "```", "", "> #### 引用",
    "", "    #### 代码", "", "# 第二篇", "", "#标签", "", "正文  ", "",
  ].join("\r\n");
  let markdown = original;
  const writes = [];
  const notices = [];
  const commands = new Map();
  let choose = () => null;
  const register = (id, run) => commands.set(id, run);
  const api = {
    commands: { register },
    formatters: { register },
    settings: { get: () => ({}) },
    editor: {
      getMarkdown: () => markdown,
      replaceDocument: (value) => { writes.push(value); markdown = value; },
    },
    ui: {
      quickPick: (items) => choose(items),
      toast: (message) => notices.push(message),
    },
  };
  globalThis.typora = api;
  t.after(() => { delete globalThis.typora; });
  await activate({ subscriptions: [] });

  const manifest = JSON.parse(await readFile(new URL("../advanced/ignorance.advanced/typora-extension.json", import.meta.url), "utf8"));
  assert.ok(manifest.contributes.commands.some(({ id }) => id === "heading-adjust-levels"));
  assert.ok(manifest.activationEvents.includes("onCommand:heading-adjust-levels"));
  const command = commands.get("heading-adjust-levels");
  assert.equal(typeof command, "function");
  assert.match(commands.get("markdown-lint")(original), /##### 深标题/);

  choose = (items) => {
    assert.equal(markdown, original);
    assert.ok(items.some((item) => /第 6 行.*H5.*H2.*深标题/.test(item)));
    assert.ok(items.some((item) => /第 17 行.*H1.*H2.*第二篇/.test(item)));
    assert.equal(items.length, 3);
    return null;
  };
  await command();
  assert.deepEqual(writes, []);

  choose = (items) => items[1];
  await command();
  assert.deepEqual(writes, []);

  choose = (items) => {
    markdown += "新编辑";
    return items[0];
  };
  await command();
  assert.deepEqual(writes, []);
  assert.match(notices.at(-1), /文档已变化/);

  markdown = original;
  choose = (items) => items[0];
  await command();
  const expected = original.replace("##### 深标题", "## 深标题").replace("# 第二篇", "## 第二篇");
  assert.deepEqual(writes, [expected]);
  choose = () => assert.fail("already normalized headings should not open a preview");
  await command();
  assert.equal(writes.length, 1);
  assert.match(notices.at(-1), /无需调整/);
});
