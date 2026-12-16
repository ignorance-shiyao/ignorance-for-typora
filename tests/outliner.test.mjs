import { test } from "node:test";
import assert from "node:assert/strict";
import { changeListItem, listToHeadings, textToList } from "../advanced/ignorance.advanced/format/outliner.js";

test("swaps a complete task branch with its next sibling", () => {
  const input = "- [x] 已完成\n  - 子项\n    - 孙项\n- 下一项\n";
  assert.equal(changeListItem(input, 0, "down"), "- 下一项\n- [x] 已完成\n  - 子项\n    - 孙项\n");
});

test("upper and lower boundaries are no-ops", () => {
  const input = "- 一\n- 二";
  assert.equal(changeListItem(input, 0, "up"), input);
  assert.equal(changeListItem(input, 1, "down"), input);
  assert.equal(changeListItem(input, 0, "promote"), input);
  assert.equal(changeListItem(input, 0, "demote"), input);
});

test("promotes and demotes a subtree while preserving relative indent", () => {
  const input = "- 甲\n- 乙\n  - 子项\n- 丙";
  const nested = "- 甲\n  - 乙\n    - 子项\n- 丙";
  assert.equal(changeListItem(input, 1, "demote"), nested);
  assert.equal(changeListItem(nested, 1, "promote"), input);
});

test("renumbers ordered siblings and protects code and document boundaries", () => {
  const prefix = "---\r\ntitle: 示例\r\n---\r\n\r\n```\r\n9. 代码\r\n```\r\n\r\n";
  const input = prefix + "8. 甲\r\n4. 乙\r\n";
  assert.equal(changeListItem(input, 1, "up"), prefix + "1. 乙\r\n2. 甲\r\n");
});

test("converts indentation to list levels and list levels to headings", () => {
  assert.equal(textToList("甲\n    乙\n        丙"), "- 甲\n  - 乙\n    - 丙");
  assert.equal(listToHeadings("- 甲\n  - [x] 乙\n    - 丙"), "## 甲\n### 乙\n#### 丙");
});

test("list probes cover protected content, boundaries, and deep branches", async () => {
  const { listBranch, listOutline } = await import("../advanced/ignorance.advanced/format/outliner.js");
  const probes = [
    ["empty", changeListItem("", 0, "down"), ""],
    ["whitespace", changeListItem("   \n", 0, "up"), "   \n"],
    ["separate lists", changeListItem("- a\n\n正文\n\n- b", 0, "down"), "- a\n\n正文\n\n- b"],
    ["continuation", changeListItem("- a\n  续行\n- b", 0, "down"), "- b\n- a\n  续行"],
    ["blank separator", changeListItem("- a\n\n- b", 0, "down"), "- b\n\n- a"],
    ["preserve checked state", changeListItem("- [x] a\n- [ ] b", 1, "up"), "- [ ] b\n- [x] a"],
    ["nested branch", listBranch("- a\n  - b\n    - c", 1), "- b\n  - c"],
    ["depth limit", listOutline("- a\n  - b\n    - c\n- d", 1, 2), "- a\n  - b\n- d"],
    ["depth limit 1", listOutline("- a\n  - b", 0, 1), "- a"],
    ["tab indentation", textToList("甲\n\t乙"), "- 甲\n  - 乙"],
    ["unknown action", changeListItem("- a\r\n- b", 0, "unknown"), "- a\r\n- b"],
  ];
  for (const [name, actual, expected] of probes) assert.equal(actual, expected, name);
});

test("uses the host list range even when copied Markdown loses all or some markers", async () => {
  const { registerOutlinerCommands } = await import("../advanced/ignorance.advanced/format/outliner-commands.js");
  const source = "# 前言\n\n- 甲\n  - 乙\n    - 丙\n- 丁\n\n保留正文\n";
  const commands = new Map();
  const replacements = [];
  let selectedMarkdown;
  const api = {
    commands: { register: (id, run) => { commands.set(id, run); } },
    editor: {
      getSelection: () => ({ anchor: { blockId: "leaf-d", offset: 1 }, focus: { blockId: "leaf-a", offset: 0 }, markdown: selectedMarkdown }),
      getMarkdown: () => source,
      replaceDocument: (text) => replacements.push(text),
    },
    document: { getBlocks: () => [
      { id: "list", type: "list" },
      { id: "a", type: "list_item", parent: "list" },
      { id: "leaf-a", type: "paragraph", parent: "a" },
      { id: "b", type: "list_item", parent: "a" },
      { id: "c", type: "list_item", parent: "b" },
      { id: "d", type: "list_item", parent: "list" },
      { id: "leaf-d", type: "paragraph", parent: "d" },
    ] },
  };
  registerOutlinerCommands(api, []);
  for (const markdown of ["甲\n乙\n丙\n丁", "- 甲\n  - 乙", ""]) {
    selectedMarkdown = markdown;
    await commands.get("outline-to-headings")();
    assert.equal(replacements.pop(), "# 前言\n\n## 甲\n### 乙\n#### 丙\n## 丁\n\n保留正文\n");
    assert.equal(replacements.length, 0);
  }
});

test("outliner commands apply single-step document replacement and publish branch/depth previews", async () => {
  const { registerOutlinerCommands } = await import("../advanced/ignorance.advanced/format/outliner-commands.js");
  let source = "- [x] 星河\n  - 蓝色\n    - 深蓝\n- [ ] 云岭\n";
  const commands = new Map();
  const writes = [];
  const notices = [];
  const store = new Map();
  const blocks = [
    { id: "list", type: "list" },
    { id: "i0", type: "list_item", parent: "list" },
    { id: "p0", type: "paragraph", parent: "i0", text: "星河" },
    { id: "i1", type: "list_item", parent: "i0" },
    { id: "i2", type: "list_item", parent: "i1" },
    { id: "p2", type: "paragraph", parent: "i2", text: "深蓝" },
    { id: "i3", type: "list_item", parent: "list" },
    { id: "p3", type: "paragraph", parent: "i3", text: "云岭" },
  ];
  registerOutlinerCommands({
    commands: { register: (id, fn) => commands.set(id, fn) },
    editor: {
      getSelection: () => ({ anchor: { blockId: "p0", offset: 0 }, focus: { blockId: "p0", offset: 0 } }),
      getMarkdown: () => source,
      replaceDocument: (next) => { writes.push(next); source = next; },
    },
    document: { getBlocks: () => blocks },
    storage: {
      update: async (key, fn) => { store.set(key, fn(store.get(key))); },
    },
    ui: {
      input: async () => "2",
      toast: (m) => notices.push(m),
    },
  }, []);

  await commands.get("outline-branch")();
  assert.equal(store.get("outline-preview").list.markdown, "- [x] 星河\n  - 蓝色\n    - 深蓝");
  assert.equal(store.get("outline-preview").list.mode, "branch");
  const { targets } = store.get("outline-preview").list;
  assert.deepEqual(targets.branch.map(({ blockId, depth }) => [blockId, depth]), [["p0", 0], ["p2", 2]]);
  assert.deepEqual(targets.depth.map(({ blockId, depth }) => [blockId, depth]), [["p0", 0], ["p3", 0]]);
  assert.equal(store.get("outline-preview").list.alternate, "- [x] 星河\n  - 蓝色\n- [ ] 云岭");
  assert.equal(notices.at(-1), "在「列表大纲」侧栏查看");

  await commands.get("outline-depth")();
  assert.equal(store.get("outline-preview").list.markdown, "- [x] 星河\n  - 蓝色\n- [ ] 云岭");

  assert.equal(store.get("outline-preview").list.mode, "depth");
  assert.equal(store.get("outline-preview").list.alternate, "- [x] 星河\n  - 蓝色\n    - 深蓝");

  await commands.get("outline-down")();
  assert.equal(writes.length, 1);
  assert.equal(source, "- [ ] 云岭\n- [x] 星河\n  - 蓝色\n    - 深蓝\n");
});

test("outline jump uses the live list item or refuses stale targets", async () => {
  const { revealOutlineTarget } = await import("../advanced/ignorance.advanced/outline/navigation.js");
  const target = { blockId: "p2", itemId: "i2", text: "深蓝", depth: 2 };
  const paragraph = { id: "p2", type: "paragraph", parent: "i2", text: "深蓝" };
  const item = { id: "i2", type: "list_item" };
  const calls = [];
  const reveal = async (range) => { calls.push(range); };
  assert.equal(await revealOutlineTarget(target, new Map([["p2", paragraph], ["i2", item]]), reveal), true);
  assert.deepEqual(calls, [{ blockId: "i2" }]);
  for (const block of [undefined, { ...paragraph, text: "改写" }, { ...paragraph, parent: "i3" }]) {
    assert.equal(await revealOutlineTarget(target, new Map([["p2", block], ["i2", item]]), reveal), false);
  }
  assert.equal(calls.length, 1);
});

test("list to headings drops leading task boxes but keeps brackets inside the text", () => {
  const md = "- [x] 完成项\n- [ ] 待办项\n  - [X] 大写完成\n- 普通 [x] 中间\n";
  assert.equal(listToHeadings(md), "## 完成项\n## 待办项\n### 大写完成\n## 普通 [x] 中间\n");
});
