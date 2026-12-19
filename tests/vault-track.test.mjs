import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTrack, runTrack } from "../advanced/ignorance.workspace/index/track.js";

const notes = [
  { path: "日记/2026-11-16.md", properties: { date: "2026-11-16", 睡眠: 7 }, tags: ["运动"] },
  { path: "日记/2026-11-18.md", properties: { 睡眠: "7.5h" }, tags: [] },
  { path: "日记/2026-11-22.md", properties: {}, tags: ["运动"] },
  { path: "日记/2026-11-23.md", properties: { 睡眠: 6 }, tags: [] },
];

test("plots numeric and unit values and marks missing notes and the goal", () => {
  const result = runTrack(parseTrack("from: 日记/\nfield: 睡眠\nrange: last 30d\ngoal: 7.5"), notes, "2026-11-23");
  assert.deepEqual(result.points.map(({ value }) => value), [7, 7.5, 6]);
  assert.equal(result.skipped, 1);
  assert.equal([...result.chart.matchAll(/<circle\b/g)].length, 3);
  assert.match(result.chart, /data-goal="7.5"/);
});

test("computes weekly average values starting Monday", () => {
  const result = runTrack(parseTrack("field: 睡眠\nagg: avg\nby: week"), notes, "2026-11-23");
  assert.deepEqual(result.points.map(({ date, value }) => [date, value]), [["2026-11-16", 7.25], ["2026-11-23", 6]]);
});

test("renders each day in a range as a heatmap cell", () => {
  const result = runTrack(parseTrack("field: #运动\ntype: heatmap\nrange: last 4d"), notes, "2026-11-23");
  assert.equal([...result.chart.matchAll(/data-day=/g)].length, 4);
  assert.equal(result.points.length, 2);
  assert.match(result.chart, /data-day="2026-11-22"/);
});

test("static chart snapshots resolve theme colors when SDK variables are empty", async () => {
  const { readFile } = await import("node:fs/promises");
  const { runInNewContext } = await import("node:vm");
  const attributes = new Map([["fill", "var(--typora-foreground)"]]);
  const summary = { setAttribute(name, value) { this[name] = value; } };
  const svg = {
    localName: "svg", namespaceURI: "http://www.w3.org/2000/svg",
    querySelectorAll: () => [svg],
    getAttribute: (key) => attributes.get(key) ?? "100",
    setAttribute: (key, value) => attributes.set(key, value),
    append() {},
  };
  let receive;
  let snapshot;
  const sdk = {
    theme: { vars: {}, dark: true },
    onMessage: (fn) => { receive = fn; }, onSnapshot: (fn) => { snapshot = fn; },
    autoHeight() {}, onOpen() {}, onTheme() {},
  };
  const output = { replaceChildren() {}, append() {} };
  const context = {
    window: { typora: { view: sdk }, addEventListener() {} },
    document: { querySelector: () => output, createElement: () => ({}), createElementNS: () => summary, importNode: () => svg, addEventListener() {} },
    DOMParser: class { parseFromString() { return { documentElement: svg }; } },
    XMLSerializer: class { serializeToString() { return "<svg/>"; } },
    getComputedStyle: () => ({ getPropertyValue: () => "" }), setInterval() {},
  };
  runInNewContext(await readFile(new URL("../advanced/ignorance.workspace/views/track.js", import.meta.url), "utf8"), context);
  receive({ chart: "<svg/>", summary: "平均 7.25" });
  await snapshot();
  assert.match(attributes.get("fill"), /^#[0-9a-f]{6}$/i);
  assert.equal(summary.fill, attributes.get("fill"));
});

test("positions xy chart points proportionally by calendar date distance", () => {
  const sparse = [
    { path: "日记/2026-11-01.md", properties: { date: "2026-11-01", 步数: 10 }, tags: [] },
    { path: "日记/2026-11-02.md", properties: { date: "2026-11-02", 步数: 20 }, tags: [] },
    { path: "日记/2026-11-11.md", properties: { date: "2026-11-11", 步数: 30 }, tags: [] },
  ];
  const result = runTrack(parseTrack("field: 步数"), sparse, "2026-11-11");
  const xs = [...result.chart.matchAll(/<circle cx="([^"]+)"/g)].map((m) => Number(m[1]));
  assert.equal(xs.length, 3);
  const gap1 = xs[1] - xs[0];
  const gap2 = xs[2] - xs[1];
  assert.ok(gap2 > gap1 * 5, `expected 9-day gap (${gap2}) to be much wider than 1-day gap (${gap1})`);
});

test("rejects mixing incompatible explicit units in the same field", () => {
  const mixed = [
    { path: "日记/2026-11-20.md", properties: { date: "2026-11-20", 专注: "1h" }, tags: [] },
    { path: "日记/2026-11-21.md", properties: { date: "2026-11-21", 专注: "30min" }, tags: [] },
  ];
  const result = runTrack(parseTrack("field: 专注"), mixed, "2026-11-21");
  assert.equal(result.points.length, 0);
  assert.match(result.message ?? "", /单位不一致/);
});

test("handles zero, negative values, Chinese mixed units, same-day average and cross-year weeks", () => {
  const edgeNotes = [
    { path: "日记/2025-12-30.md", properties: { date: "2025-12-30", 温差: 0 }, tags: [] },
    { path: "日记/2025-12-31.md", properties: { date: "2025-12-31", 温差: -2.5 }, tags: [] },
    { path: "日记/2026-01-01-a.md", properties: { date: "2026-01-01", 温差: 2 }, tags: [] },
    { path: "日记/2026-01-01-b.md", properties: { date: "2026-01-01", 温差: 4 }, tags: [] },
  ];
  const daily = runTrack(parseTrack("field: 温差"), edgeNotes, "2026-01-01");
  assert.deepEqual(daily.points, [
    { date: "2025-12-30", value: 0 },
    { date: "2025-12-31", value: -2.5 },
    { date: "2026-01-01", value: 3 },
  ]);
  // 2025-12-30、2025-12-31、2026-01-01 均属于 2025-12-29 开始的自然周
  const weekly = runTrack(parseTrack("field: 温差\nagg: avg\nby: week"), edgeNotes, "2026-01-01");
  assert.equal(weekly.points.length, 1);
  assert.equal(weekly.points[0].date, "2025-12-29");
  assert.equal(weekly.points[0].value, 0.875);

  const zhMixed = [
    { path: "日记/2026-01-01.md", properties: { date: "2026-01-01", 时长: "1 小时" }, tags: [] },
    { path: "日记/2026-01-02.md", properties: { date: "2026-01-02", 时长: "30 分钟" }, tags: [] },
  ];
  const zhResult = runTrack(parseTrack("field: 时长"), zhMixed, "2026-01-02");
  assert.equal(zhResult.points.length, 0);
  assert.match(zhResult.message ?? "", /单位不一致/);
});

test("0.2.0：折线图缺数据日期断开，填 0 不断开，跳过按三类拆分且连续天数写明截止日期", () => {
  const gapNotes = [
    { path: "日记/2026-11-01.md", properties: { date: "2026-11-01", 步数: 10 }, tags: [] },
    { path: "日记/2026-11-02.md", properties: { date: "2026-11-02", 步数: 0 }, tags: [] },
    // 2026-11-03 缺失 → 折线在此断开
    { path: "日记/2026-11-04.md", properties: { date: "2026-11-04", 步数: 30 }, tags: [] },
    { path: "日记/2026-11-05.md", properties: { date: "2026-11-05", 步数: 40 }, tags: [] },
    // 跳过三类样本
    { path: "日记/无日期.md", properties: { 步数: 20 }, tags: [] },
    { path: "日记/2026-11-06.md", properties: {}, tags: [] },
    { path: "日记/2026-11-07.md", properties: { 步数: "很多" }, tags: [] },
  ];
  const result = runTrack(parseTrack("field: 步数"), gapNotes, "2026-11-10");
  const polylines = [...result.chart.matchAll(/<polyline\b[^>]*points="([^"]+)"/g)];
  assert.equal(polylines.length, 2, "缺日期处应断开成两段折线，且填 0 的 11-02 与 11-01 保持连接");
  assert.equal(polylines[0][1].trim().split(/\s+/).length, 2);
  assert.equal(polylines[1][1].trim().split(/\s+/).length, 2);
  assert.deepEqual(result.skippedDetail, { noDate: 1, noField: 1, invalidNumber: 1 });
  assert.equal(result.skipped, 3);
  assert.match(result.summary, /跳过 3 个文件（缺日期 1、缺字段 1、非数字 1）/);
  assert.match(result.summary, /连续 2 天（截至 2026-11-05）/);
});

test("0.2.0：窄编辑区渲染图表时按容器宽度放大坐标文字字号以保持可读", async () => {
  const { readFile } = await import("node:fs/promises");
  const { runInNewContext } = await import("node:vm");
  const textAttrs = new Map([["font-size", "12"]]);
  const textNode = {
    getAttribute: (k) => textAttrs.get(k),
    setAttribute: (k, v) => textAttrs.set(k, String(v)),
  };
  const svgAttrs = new Map([["width", "640"], ["height", "245"], ["viewBox", "0 0 640 245"]]);
  const svg = {
    localName: "svg",
    namespaceURI: "http://www.w3.org/2000/svg",
    querySelectorAll: (sel) => (sel === "text" ? [textNode] : []),
    getAttribute: (k) => svgAttrs.get(k),
    setAttribute: (k, v) => svgAttrs.set(k, String(v)),
    append() {},
  };
  let receive;
  const sdk = {
    theme: { vars: {}, dark: false },
    onMessage: (fn) => { receive = fn; },
    onSnapshot() {},
    autoHeight() {},
    onOpen() {},
    onTheme() {},
  };
  const output = { clientWidth: 320, replaceChildren() {}, append() {} };
  const context = {
    window: { typora: { view: sdk }, addEventListener() {} },
    document: {
      querySelector: () => output,
      createElement: () => ({}),
      createElementNS: () => ({ setAttribute() {} }),
      importNode: () => svg,
      addEventListener() {},
    },
    DOMParser: class { parseFromString() { return { documentElement: svg }; } },
    XMLSerializer: class { serializeToString() { return "<svg/>"; } },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    setInterval() {},
  };
  runInNewContext(await readFile(new URL("../advanced/ignorance.workspace/views/track.js", import.meta.url), "utf8"), context);
  receive({ chart: "<svg/>", summary: "最小 10" });
  assert.ok(Number(textAttrs.get("font-size")) >= 18, `窄容器 320px 下 SVG 字号应放大补偿，实际 ${textAttrs.get("font-size")}`);
});

test("0.2.0 边界：右端日期右对齐避免窄宽裁切，按周与按月聚合在缺口处断开且跨年连续", () => {
  const monthlyNotes = [
    { path: "月报/2025-12-10.md", properties: { date: "2025-12-10", 阅读: 5 }, tags: [] },
    { path: "月报/2026-01-10.md", properties: { date: "2026-01-10", 阅读: 8 }, tags: [] },
    // 2026-02 缺失 → 断开
    { path: "月报/2026-03-10.md", properties: { date: "2026-03-10", 阅读: 6 }, tags: [] },
    { path: "月报/2026-04-10.md", properties: { date: "2026-04-10", 阅读: 9 }, tags: [] },
  ];
  const monthly = runTrack(parseTrack("field: 阅读\nagg: sum\nby: month"), monthlyNotes, "2026-04-30");
  const polylines = [...monthly.chart.matchAll(/<polyline\b[^>]*points="([^"]+)"/g)];
  assert.equal(polylines.length, 2, "跨年 12月→1月 应保持连接，缺 2月 应断开为两段");
  assert.match(monthly.chart, /x="624"[^>]*text-anchor="end"[^>]*>2026-04-01<\/text>/, "右端日期应右对齐坐标轴末端防止窄宽放大字号时裁切");

  const weeklyNotes = [
    { path: "周报/2026-11-02.md", properties: { date: "2026-11-02", 跑步: 10 }, tags: [] },
    { path: "周报/2026-11-09.md", properties: { date: "2026-11-09", 跑步: 12 }, tags: [] },
    // 2026-11-16 所在周缺失 → 断开
    { path: "周报/2026-11-23.md", properties: { date: "2026-11-23", 跑步: 15 }, tags: [] },
  ];
  const weekly = runTrack(parseTrack("field: 跑步\nagg: sum\nby: week"), weeklyNotes, "2026-11-30");
  assert.equal([...weekly.chart.matchAll(/<polyline\b/g)].length, 1, "前两周相连为 1 段，缺一周后第三周孤立点不连线");
  assert.equal([...weekly.chart.matchAll(/<circle\b/g)].length, 3);
});
