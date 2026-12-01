import { test } from "node:test";
import assert from "node:assert/strict";
import { parseNaturalDate, formatNaturalDate } from "../advanced/ignorance.advanced/format/natural-date.js";

const baseline = "2026-11-22";
const cases = [
  ["明天", "2026-11-23"],
  ["后天", "2026-11-24"],
  ["下周一", "2026-11-23"],
  ["本周五", "2026-11-20", 1],
  ["本周五", "2026-11-27", 0],
  ["三天后", "2026-11-25"],
  ["两周后", "2026-12-06"],
  ["下个月 5 号", "2026-12-05"],
  ["12 月 1 日", "2026-12-01"],
  ["下个月 31 号", "2026-12-31"],
  ["tomorrow", "2026-11-23"],
];
for (const [input, expected, weekStart] of cases) {
  test(`parses ${input} with the requested week start`, () => {
    assert.equal(parseNaturalDate(input, baseline, { weekStart }), expected);
  });
}

test("unknown and invalid dates have an error position", () => {
  assert.throws(() => parseNaturalDate("随便写的字", baseline), /第 1 字符：无法识别/);
  assert.throws(() => parseNaturalDate("2 月 30 日", baseline), /第 \d+ 字符：日期超出/);
});

test("clamps relative month arithmetic and crosses a year boundary", () => {
  assert.equal(parseNaturalDate("一个月后", "2024-01-31"), "2024-02-29");
  assert.equal(parseNaturalDate("下个月 31 号", "2027-01-31"), "2027-02-28");
  assert.equal(parseNaturalDate("next monday", "2026-12-27"), "2026-12-28");
  assert.equal(parseNaturalDate("三天后", "2026-12-31"), "2027-01-03");
});

test("formats ISO, weekday and wiki dates", () => {
  assert.equal(formatNaturalDate("2026-11-23", "iso"), "2026-11-23");
  assert.equal(formatNaturalDate("2026-11-23", "weekday"), "2026-11-23（周一）");
  assert.equal(formatNaturalDate("2026-11-23", "wiki"), "[[2026-11-23]]");
});

test("“周末”取不早于今天的最近一个周六，不受一周起点影响", () => {
  const weekendCases = [["2026-11-23", "2026-11-28"], ["2026-11-27", "2026-11-28"], ["2026-11-28", "2026-11-28"], ["2026-11-22", "2026-11-28"]];
  for (const [base, expected] of weekendCases) {
    for (const weekStart of [1, 0]) {
      assert.equal(parseNaturalDate("周末", base, { weekStart }), expected, `${base} weekStart=${weekStart}`);
    }
  }
});

test("“周末”跨月跨年，本周末和下周末保持原有含义", () => {
  assert.equal(parseNaturalDate("周末", "2026-12-27"), "2027-01-02");
  assert.equal(parseNaturalDate("周末", "2026-02-22"), "2026-02-28");
  assert.equal(parseNaturalDate("下周末", "2026-11-22"), "2026-11-28");
});

test("date-insert and date-convert respect settings, preview confirmation and invalid input", async () => {
  const { registerDateCommands } = await import("../advanced/ignorance.advanced/format/date-commands.js");
  const commands = new Map();
  let settings = { dateFormat: "iso", dateWeekStart: 1 };
  let inputValue = "2026-11-23";
  let pickResult = null;
  let selection = { anchor: { blockId: "p", offset: 0 }, focus: { blockId: "p", offset: 0 }, markdown: "" };
  const inserted = [];
  const replaced = [];
  const notices = [];
  const pickedOptions = [];

  registerDateCommands({
    settings: { get: () => settings },
    commands: { register: (id, fn) => commands.set(id, fn) },
    ui: {
      input: async () => inputValue,
      quickPick: async (items) => { pickedOptions.push(items); return pickResult; },
      toast: (m) => notices.push(m),
    },
    editor: {
      insertMarkdown: async (text) => inserted.push(text),
      getSelection: async () => selection,
      replaceRange: async (range, text) => replaced.push({ range, text }),
    },
  }, []);

  // Insert flow: input -> preview -> confirm with weekday format.
  settings = { dateFormat: "weekday", dateWeekStart: 1 };
  inputValue = "12 月 1 日";
  pickResult = "confirmed";
  await commands.get("date-insert")();
  assert.equal(pickedOptions.at(-1).length, 1);
  assert.match(pickedOptions.at(-1)[0].label, /^\d{4}-12-01（周[日一二三四五六]）$/);
  assert.equal(inserted.at(-1), pickedOptions.at(-1)[0].value);

  // Cancel at preview does not insert.
  pickResult = null;
  await commands.get("date-insert")();
  assert.equal(inserted.length, 1);

  // Invalid date shows toast and skips preview.
  const prevPicks = pickedOptions.length;
  inputValue = "随便写的字";
  await commands.get("date-insert")();
  assert.equal(pickedOptions.length, prevPicks);
  assert.match(notices.at(-1), /无法识别/);

  // Convert selection with wiki format.
  settings = { dateFormat: "wiki", dateWeekStart: 1 };
  selection = { anchor: { blockId: "p", offset: 0 }, focus: { blockId: "p", offset: 5 }, markdown: "12 月 1 日" };
  await commands.get("date-convert")();
  assert.match(replaced.at(-1).text, /^\[\[\d{4}-12-01\]\]$/);

  // Empty selection warns and does not write.
  selection = { anchor: { blockId: "p", offset: 0 }, focus: { blockId: "p", offset: 0 }, markdown: " " };
  await commands.get("date-convert")();
  assert.equal(notices.at(-1), "请先选中日期文字");
  assert.equal(replaced.length, 1);
});

test("date-insert reuses five recent expressions and records only successful inserts", async () => {
  const { registerDateCommands } = await import("../advanced/ignorance.advanced/format/date-commands.js");
  const commands = new Map();
  let recent = ["12月6日", "12月5日", "12月4日", "12月3日", "12月2日"];
  const inserted = [];
  const notices = [];
  let chooseRecent = true;
  let confirm = false;
  let selection = { anchor: { blockId: "p", offset: 0 }, focus: { blockId: "p", offset: 0 }, markdown: "" };
  registerDateCommands({
    settings: { get: () => ({ dateFormat: "wiki", dateWeekStart: 1 }) },
    commands: { register: (id, fn) => commands.set(id, fn) },
    storage: {
      get: async () => recent,
      update: async (_, update) => { recent = update(recent); },
    },
    ui: {
      input: async () => " 12月1日 ",
      toast: (message) => notices.push(message),
      quickPick: async (items, { placeholder }) => {
        if (placeholder === "选择日期表达式") return items[chooseRecent ? 3 : 0].value;
        assert.match(items[0].label, /\d{4}-12-\d{2}（周[日一二三四五六]）/);
        return confirm ? items[0].value : null;
      },
    },
    editor: {
      getSelection: async () => selection,
      insertMarkdown: async (value) => inserted.push(value),
    },
  }, []);

  await commands.get("date-insert")();
  assert.deepEqual(inserted, []);
  assert.equal(recent[0], "12月6日");
  confirm = true;
  await commands.get("date-insert")();
  assert.equal(inserted.length, 1);
  assert.match(inserted[0], /^\[\[\d{4}-12-04\]\]$/);
  assert.deepEqual(recent, ["12月4日", "12月6日", "12月5日", "12月3日", "12月2日"]);
  chooseRecent = false;
  await commands.get("date-insert")();
  assert.match(inserted.at(-1), /^\[\[\d{4}-12-01\]\]$/);
  assert.deepEqual(recent, ["12月1日", "12月4日", "12月6日", "12月5日", "12月3日"]);

  selection = null;
  chooseRecent = true;
  await commands.get("date-insert")();
  assert.equal(inserted.length, 2);
  assert.deepEqual(recent, ["12月1日", "12月4日", "12月6日", "12月5日", "12月3日"]);
  assert.match(notices.at(-1), /正文.*光标/);
});
