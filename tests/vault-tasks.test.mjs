import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVaultNote } from "../advanced/ignorance.workspace/core/parse.js";
import { parseTaskQuery, runTasks, weekTasks } from "../advanced/ignorance.workspace/index/tasks.js";

const notes = [
  parseVaultNote("工作/甲.md", "# 交付\n- [ ] 明天 📅 2026-11-23 #重要\n- [ ] 逾期 due:2026-11-20 #重要\n- [x] 已完成 due:2026-11-23 #重要\n```\n- [ ] 忽略 due:2026-11-23\n```"),
  parseVaultNote("其他/乙.md", "- [ ] 本周 📅 2026-11-27\n- [ ] 远期 due:2026-12-02\n- [ ] 无日期"),
];
const today = "2026-11-22";

test("filters open tagged tasks and places overdue deadlines first", () => {
  const result = runTasks(parseTaskQuery("from: 工作/\nstatus: open\ndue: before today + 7d\ntag: #重要\ngroup: file\nsort: due"), notes, today);
  assert.deepEqual(result.groups[0].rows.map(({ cells }) => cells[2]), ["2026-11-20", "2026-11-23"]);
  assert.equal(result.count, 2);
});

test("the weekly side panel shows seven calendar days of open tasks", () => {
  const result = weekTasks(notes, today);
  assert.deepEqual(result.groups.flatMap(({ rows }) => rows.map(({ cells }) => cells[2])), ["2026-11-23", "2026-11-27"]);
  const next7 = runTasks(parseTaskQuery("status: open\ndue: next-7d\nsort: due"), notes, today);
  assert.deepEqual(next7, result);
});

test("handles missing dates with a distinct filter and reports invalid syntax", () => {
  assert.equal(runTasks(parseTaskQuery("due: none"), notes, today).count, 1);
  assert.throws(() => parseTaskQuery("status: maybe"), /第 1 行.*status/);
  assert.throws(() => parseTaskQuery("due: before now"), /第 1 行.*due/);
});

test("cross-year and cross-day boundaries for next-7d and overdue", () => {
  const crossYear = [
    parseVaultNote("跨年.md", [
      "- [ ] 去年逾期 📅 2026-12-29",
      "- [ ] 当天 📅 2026-12-30",
      "- [ ] 第七天边界 📅 2027-01-05",
      "- [ ] 第八天超界 📅 2027-01-06",
    ].join("\n")),
  ];
  const onDec30 = weekTasks(crossYear, "2026-12-30");
  assert.deepEqual(
    onDec30.groups[0].rows.map(({ cells }) => cells[2]),
    ["2026-12-30", "2027-01-05"],
  );
  // 跨到次日 2026-12-31 后，12-30 变为逾期，01-06 进入未来七天
  const onDec31 = weekTasks(crossYear, "2026-12-31");
  assert.deepEqual(
    onDec31.groups[0].rows.map(({ cells }) => cells[2]),
    ["2027-01-05", "2027-01-06"],
  );
  const overdueOnDec31 = runTasks(parseTaskQuery("status: open\ndue: overdue"), crossYear, "2026-12-31");
  assert.deepEqual(
    overdueOnDec31.groups[0].rows.map(({ cells }) => cells[2]),
    ["2026-12-29", "2026-12-30"],
  );
});

test("weekly snapshots do not request an index before the sidebar announces demand", async () => {
  const { registerDetailSnapshots } = await import("../packages/vault-core/details.js");
  const subscriptions = [];
  let scans = 0;
  let requested = false;
  let invalidate;
  const api = {
    document: { info: async () => ({ path: "/vault/task.md" }), getBlocks: async () => [{ id: "task-block" }] },
    storage: { update: async () => {} },
    ui: { toast: (value) => assert.fail(value) },
  };
  const index = {
    state: async () => { scans++; return { status: "ready", records: [] }; },
    onChange: (listener) => { invalidate = listener; return { dispose() {} }; },
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  registerDetailSnapshots(api, index, subscriptions, () => ({}), async () => requested);
  try {
    await settle();
    assert.equal(scans, 0);
    requested = true;
    invalidate();
    await settle();
    assert.equal(scans, 1);
  } finally {
    for (const subscription of subscriptions) subscription.dispose();
  }
});

test("侧栏详情：计算进行中停用后不再写入存储", async () => {
  const { registerDetailSnapshots } = await import("../packages/vault-core/details.js");
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let writes = 0;
  const api = {
    document: { info: async () => ({ path: "/示例/a.md" }), getBlocks: async () => [{ id: "b1" }] },
    storage: { update: async () => { writes += 1; } },
    ui: { toast() {} },
  };
  const index = { state: async () => ({ status: "ready", records: [] }), onChange: () => ({ dispose() {} }) };
  const subscriptions = [];
  registerDetailSnapshots(api, index, subscriptions, async () => { await gate; return {}; });
  await new Promise((resolve) => setTimeout(resolve, 10));
  for (const item of subscriptions) item.dispose();
  release();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(writes, 0);
});
