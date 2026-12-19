import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVaultNote } from "../advanced/ignorance.workspace/core/parse.js";
import {
  buildCards,
  deleteOrphanRecord,
  linkOrphanRecord,
  noteCards,
  reconcileReviewRecords,
  recordRating,
  reviewQueue,
  scheduleCard,
} from "../advanced/ignorance.workspace/index/review.js";

test("recognizes three card formats and distinguishes matching questions by path", async () => {
  const source = "要点 :: 答案\n\n为何？\n?\n因为甲\n还有乙\n\n核对 ==答案== #flashcard\n\n```md\n伪造 :: 忽略\n```";
  const first = parseVaultNote("学习/甲.md", source);
  const second = parseVaultNote("学习/乙.md", "要点 :: 答案\n\n普通 ==高亮==");
  const cards = await buildCards([first, second]);
  assert.equal(cards.length, 4);
  assert.deepEqual(noteCards(first).map(({ answer }) => answer), ["答案", "因为甲\n还有乙", "答案"]);
  assert.notEqual(cards[0].id, cards[3].id);
  assert.equal(noteCards(second).length, 1);
});

test("SM-2 intervals follow 1, 6 and ease multiplication, then reset on failure", () => {
  let record;
  const scores = [4, 4, 5, 2, 4];
  const dates = ["2026-11-22", "2026-11-23", "2026-11-29", "2026-12-15", "2026-12-16"];
  const intervals = scores.map((quality, index) => {
    record = scheduleCard(record, quality, dates[index]);
    return record.interval;
  });
  assert.deepEqual(intervals, [1, 6, 16, 1, 1]);
  assert.equal(record.due, "2026-12-17");
});

test("rejects duplicate or stale scores while pruning deleted cards", async () => {
  const [card] = await buildCards([parseVaultNote("甲.md", "问题 :: 答案")]);
  const day = "2026-11-22";
  const first = recordRating({}, card.id, 0, 4, day);
  assert.equal(first.updated, true);
  const duplicate = recordRating(first.records, card.id, 0, 4, day);
  assert.equal(duplicate.updated, false);
  assert.deepEqual(duplicate.records, first.records);
  assert.equal(reviewQueue([card], first.records, day).reviewedToday, 1);
  assert.equal(reviewQueue([card], first.records, day).due, 0);
});

test("同题不同答案提示冲突，保留原卡片 ID", async () => {
  const first = parseVaultNote("甲.md", "问题 :: 甲");
  const conflicting = parseVaultNote("甲.md", "问题 :: 甲\n问题 :: 甲\n问题 :: 乙");
  const [original] = await buildCards([first]);
  const [card, ...others] = await buildCards([conflicting]);
  assert.equal(card.answerConflict, true);
  assert.equal(card.id, original.id);
  assert.equal(card.answer, "甲");
  assert.equal(others.length, 0);
  assert.equal(original.answerConflict, undefined);
});

test("0.3.0：笔记移动与改名后按内容指纹自动找回复习进度", async () => {
  const day = "2026-12-01";
  const [orig] = await buildCards([parseVaultNote("旧目录/原名.md", "什么是 SM-2？ :: 间隔重复算法")]);
  assert.ok(orig.fingerprint, "卡片应生成内容指纹");
  const rated = recordRating({}, orig.id, 0, 4, day, {
    path: orig.path,
    fingerprint: orig.fingerprint,
    prompt: orig.question,
  });
  assert.equal(rated.records[orig.id].path, "旧目录/原名.md");
  assert.equal(rated.records[orig.id].fingerprint, orig.fingerprint);

  // 1. 移动到新目录
  const [moved] = await buildCards([parseVaultNote("新目录/原名.md", "什么是 SM-2？ :: 间隔重复算法")]);
  assert.notEqual(moved.id, orig.id);
  const afterMove = reconcileReviewRecords([moved], rated.records);
  assert.equal(afterMove.changed, true);
  assert.equal(afterMove.recovered.length, 1);
  assert.equal(afterMove.orphans.length, 0);
  assert.equal(afterMove.records[moved.id].interval, 1);
  assert.equal(afterMove.records[moved.id].path, "新目录/原名.md");
  assert.equal(afterMove.records[orig.id], undefined);

  // 2. 改名
  const [renamed] = await buildCards([parseVaultNote("新目录/改名后.md", "什么是 SM-2？ :: 间隔重复算法")]);
  const afterRename = reconcileReviewRecords([renamed], afterMove.records);
  assert.equal(afterRename.recovered.length, 1);
  assert.equal(afterRename.records[renamed.id].interval, 1);
  assert.equal(afterRename.records[renamed.id].path, "新目录/改名后.md");
});

test("0.3.0：同题多张候选不自动猜，列出候选供手动关联；移动同时改内容保留为失联排期", async () => {
  const day = "2026-12-01";
  const [orig] = await buildCards([parseVaultNote("学习/甲.md", "核心原则 :: 最小权限")]);
  const rated = recordRating({}, orig.id, 0, 4, day, {
    path: orig.path,
    fingerprint: orig.fingerprint,
    prompt: orig.question,
  });

  // 3. 同题多张：新目录里出现两张完全相同内容的未排期卡片
  const dupCards = await buildCards([
    parseVaultNote("归档/副本1.md", "核心原则 :: 最小权限"),
    parseVaultNote("归档/副本2.md", "核心原则 :: 最小权限"),
  ]);
  const ambiguous = reconcileReviewRecords(dupCards, rated.records);
  assert.equal(ambiguous.recovered.length, 0, "多候选时不得自动迁移");
  assert.equal(ambiguous.orphans.length, 1);
  assert.equal(ambiguous.orphans[0].candidates.length, 2);
  assert.ok(ambiguous.records[orig.id], "原排期必须保留");

  // 手动关联到第 2 张候选
  const linked = linkOrphanRecord(ambiguous.records, orig.id, dupCards[1]);
  assert.equal(linked[orig.id], undefined);
  assert.equal(linked[dupCards[1].id].path, "归档/副本2.md");
  assert.equal(linked[dupCards[1].id].interval, 1);

  // 4. 移动同时改内容：指纹不匹配，继续保留为失联排期，不自动删除
  const [edited] = await buildCards([parseVaultNote("其他/乙.md", "核心原则 :: 最小权限与审计")]);
  const unmatched = reconcileReviewRecords([edited], rated.records);
  assert.equal(unmatched.recovered.length, 0);
  assert.equal(unmatched.orphans.length, 1);
  assert.equal(unmatched.orphans[0].candidates.length, 0);
  assert.ok(unmatched.records[orig.id]);

  // 确认后手动删除失联排期
  const afterDelete = deleteOrphanRecord(unmatched.records, orig.id);
  assert.equal(afterDelete[orig.id], undefined);
});

test("0.3.0：索引不完整时跳过自动找回，避免误判候选唯一性", async () => {
  const [orig] = await buildCards([parseVaultNote("甲.md", "问 :: 答")]);
  const rated = recordRating({}, orig.id, 0, 4, "2026-12-01", {
    path: orig.path,
    fingerprint: orig.fingerprint,
    prompt: orig.question,
  });
  const [moved] = await buildCards([parseVaultNote("乙.md", "问 :: 答")]);
  const res = reconcileReviewRecords([moved], rated.records, { incomplete: true });
  assert.equal(res.recovered.length, 0);
  assert.ok(res.records[orig.id]);
});

test("0.3.0 边界：多条同指纹失联排期面对单张候选卡片时不自动猜测迁移", async () => {
  const [c1, c2] = await buildCards([
    parseVaultNote("甲/1.md", "相同问题 :: 相同答案"),
    parseVaultNote("乙/1.md", "相同问题 :: 相同答案"),
  ]);
  const r1 = recordRating({}, c1.id, 0, 4, "2026-12-01", { path: c1.path, fingerprint: c1.fingerprint, prompt: c1.question });
  const r2 = recordRating(r1.records, c2.id, 0, 5, "2026-12-01", { path: c2.path, fingerprint: c2.fingerprint, prompt: c2.question });
  const [onlyNew] = await buildCards([parseVaultNote("丙/新.md", "相同问题 :: 相同答案")]);
  const res = reconcileReviewRecords([onlyNew], r2.records);
  assert.equal(res.recovered.length, 0, "多条同指纹失联排期对应单张候选时不得自动迁移");
  assert.equal(res.orphans.length, 2);
  assert.ok(res.records[c1.id] && res.records[c2.id]);
});
