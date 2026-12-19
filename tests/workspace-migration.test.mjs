import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  applyReviewMerge,
  exportReviewBackup,
  parseReviewImport,
  planReviewMerge,
} from "../advanced/ignorance.workspace/index/review-migration.js";
import { createReview } from "../advanced/ignorance.workspace/index/review-controller.js";
import { buildCards } from "../advanced/ignorance.workspace/index/review.js";
import { cacheFile } from "../advanced/ignorance.workspace/core/store.js";
import { parseVaultNote } from "../advanced/ignorance.workspace/core/parse.js";

const SCOPE = "index-abcdef0123456789.json";
const OTHER_SCOPE = "index-9999999999999999.json";

const SAMPLE_RECORD_A = {
  ease: 2.5,
  repetitions: 2,
  interval: 6,
  due: "2026-12-04",
  reviewed: "2026-11-28",
  version: 2,
};

const SAMPLE_RECORD_B = {
  ease: 2.36,
  repetitions: 1,
  interval: 1,
  due: "2026-11-29",
  reviewed: "2026-11-28",
  version: 1,
};

test("导出标准备份并可按原样解析校验", () => {
  const backup = exportReviewBackup(
    SCOPE,
    { records: { "card-a": SAMPLE_RECORD_A }, history: { "2026-11-28": 3 }, reminded: "2026-11-28" },
    new Date("2026-11-28T10:00:00Z"),
  );
  assert.equal(backup.format, BACKUP_FORMAT);
  assert.equal(backup.version, BACKUP_VERSION);
  assert.equal(backup.scope, SCOPE);
  assert.equal(backup.recordCount, 1);
  assert.equal(backup.exportedAt, "2026-11-28T10:00:00.000Z");

  const parsed = parseReviewImport(JSON.stringify(backup), SCOPE);
  assert.equal(parsed.kind, "backup");
  assert.deepEqual(parsed.data.records["card-a"], SAMPLE_RECORD_A);
  assert.deepEqual(parsed.data.history, { "2026-11-28": 3 });
});

test("可直接从旧扩展 storage.json 提取当前工作区排期并拒绝跨工作区错配", () => {
  const legacyStorage = {
    "detail-contexts": { block1: { updated: 1 } },
    [SCOPE + "-review"]: {
      records: { "card-a": SAMPLE_RECORD_A, "card-b": SAMPLE_RECORD_B },
      history: { "2026-11-27": 2, "2026-11-28": 1 },
    },
    [OTHER_SCOPE + "-review"]: {
      records: { "card-other": SAMPLE_RECORD_A },
      history: {},
    },
  };
  const parsed = parseReviewImport(JSON.stringify(legacyStorage), SCOPE);
  assert.equal(parsed.kind, "legacy-storage");
  assert.equal(Object.keys(parsed.data.records).length, 2);

  // 仅有其他工作区排期的 storage.json 必须拒绝
  const otherOnly = { [OTHER_SCOPE + "-review"]: { records: { "card-other": SAMPLE_RECORD_A }, history: {} } };
  assert.throws(() => parseReviewImport(JSON.stringify(otherOnly), SCOPE), /没有当前工作区的复习排期/);

  // 标准备份跨工作区必须拒绝
  const otherBackup = exportReviewBackup(OTHER_SCOPE, { records: { "card-a": SAMPLE_RECORD_A }, history: {} });
  assert.throws(() => parseReviewImport(JSON.stringify(otherBackup), SCOPE), /属于其他工作区/);
});

test("畸形 JSON 与非法字段直接拒绝，不产生部分数据", () => {
  assert.throws(() => parseReviewImport("", SCOPE), /为空/);
  assert.throws(() => parseReviewImport("{bad", SCOPE), /有效的 JSON/);
  assert.throws(() => parseReviewImport("[]", SCOPE), /JSON 对象/);
  assert.throws(() => parseReviewImport(JSON.stringify({ foo: 1 }), SCOPE), /无法识别/);

  const badEase = exportReviewBackup(SCOPE, { records: { c1: { ...SAMPLE_RECORD_A, ease: 1.0 } } });
  assert.throws(() => parseReviewImport(JSON.stringify(badEase), SCOPE), /易度系数无效/);

  const badDate = exportReviewBackup(SCOPE, { records: { c1: { ...SAMPLE_RECORD_A, due: "2026-02-30" } } });
  assert.throws(() => parseReviewImport(JSON.stringify(badDate), SCOPE), /到期日期无效/);

  const badHistory = exportReviewBackup(SCOPE, { records: {}, history: { "2026-11-28": -1 } });
  assert.throws(() => parseReviewImport(JSON.stringify(badHistory), SCOPE), /复习历史计数无效/);
});

test("合并导入具备幂等性，且冲突时支持保留当前或显式覆盖并保留本地独有排期", () => {
  const local = {
    records: {
      "card-a": SAMPLE_RECORD_A,
      "card-local-only": SAMPLE_RECORD_B,
    },
    history: { "2026-11-28": 4 },
  };
  const incomingSame = {
    records: { "card-a": { ...SAMPLE_RECORD_A } },
    history: { "2026-11-28": 4 },
  };

  // 重复导入同一数据完全幂等
  const samePlan = planReviewMerge(local, incomingSame);
  assert.equal(samePlan.added, 0);
  assert.equal(samePlan.unchanged, 1);
  assert.equal(samePlan.conflictCount, 0);
  const sameApplied = applyReviewMerge(local, incomingSame, { strategy: "keep-existing" });
  assert.deepEqual(sameApplied.next.records, local.records);
  assert.deepEqual(sameApplied.next.history, { "2026-11-28": 4 });

  // 含新增 + 冲突数据
  const incomingConflict = {
    records: {
      "card-a": { ...SAMPLE_RECORD_A, interval: 15, due: "2026-12-13", version: 3 },
      "card-new": SAMPLE_RECORD_B,
    },
    history: { "2026-11-28": 2, "2026-11-27": 5 },
  };
  const conflictPlan = planReviewMerge(local, incomingConflict);
  assert.equal(conflictPlan.added, 1);
  assert.equal(conflictPlan.unchanged, 0);
  assert.equal(conflictPlan.conflictCount, 1);

  // 默认策略：保留当前排期，补充缺失卡片
  const keepRes = applyReviewMerge(local, incomingConflict, { strategy: "keep-existing" });
  assert.equal(keepRes.summary.added, 1);
  assert.equal(keepRes.summary.keptExisting, 1);
  assert.equal(keepRes.summary.overwritten, 0);
  assert.equal(keepRes.next.records["card-a"].interval, 6);
  assert.ok(keepRes.next.records["card-new"]);
  assert.ok(keepRes.next.records["card-local-only"], "本地独有排期不可丢失");
  assert.deepEqual(keepRes.next.history, { "2026-11-28": 4, "2026-11-27": 5 });

  // 显式覆盖策略：采用导入排期并递增版本号防止并发回退，仍保留本地独有卡片
  const overwriteRes = applyReviewMerge(local, incomingConflict, { strategy: "prefer-imported" });
  assert.equal(overwriteRes.summary.added, 1);
  assert.equal(overwriteRes.summary.overwritten, 1);
  assert.equal(overwriteRes.next.records["card-a"].interval, 15);
  assert.equal(overwriteRes.next.records["card-a"].version, 4);
  assert.ok(overwriteRes.next.records["card-local-only"], "覆盖冲突也不得删除本地其他卡片");
});

test("Worker 通道与命令入口支持预览后确认导入、取消不写入、导出与空工作区保护", async (t) => {
  const root = "/synthetic-vault";
  const scope = await cacheFile(root);
  const storage = new Map([
    [scope + "-review", { records: { "card-a": SAMPLE_RECORD_A }, history: { "2026-11-28": 1 } }],
  ]);
  const locks = new Map();
  const toasts = [];
  let folders = [root];
  let inputReply = null;
  let pickReply = null;
  let lastInputPrompt;
  let lastInputValue;
  const subscriptions = [];
  t.after(() => subscriptions.forEach((s) => s.dispose()));

  const api = {
    settings: { get: () => false },
    workspace: { folders: async () => folders },
    storage: {
      get: async (k) => storage.get(k),
      set: async (k, v) => { storage.set(k, v); },
      remove: async (k) => { storage.delete(k); },
      keys: async () => [...storage.keys()],
      update: async (k, fn) => {
        const next = fn(storage.get(k));
        storage.set(k, next);
        return next;
      },
    },
    runtime: {
      lock: (key, work) => {
        const next = (locks.get(key) ?? Promise.resolve()).then(work);
        locks.set(key, next.catch(() => {}));
        return next;
      },
    },
    ui: {
      toast: async (msg) => { toasts.push(msg); },
      input: async ({ prompt, value }) => {
        lastInputPrompt = prompt;
        lastInputValue = value;
        return inputReply;
      },
      quickPick: async () => pickReply,
    },
  };

  const note = parseVaultNote("学习/甲.md", "问题 :: 答案");
  const review = createReview(
    api,
    { state: async () => ({ status: "ready", scope, revision: "r1", records: [note] }) },
    subscriptions,
  );

  // 1. 通过 storage 通道导出
  storage.set("review-export-request-1", { scope, at: Date.now() });
  for (let i = 0; i < 20; i++) {
    if (storage.get("review-responses")?.["review-export-request-1"]) break;
    await delay(50);
  }
  const exportRes = storage.get("review-responses")?.["review-export-request-1"];
  assert.equal(exportRes.error, "");
  assert.equal(exportRes.backup.recordCount, 1);

  // 2. 通过 storage 通道先预览（不修改存储）
  const legacyPayload = JSON.stringify({
    [scope + "-review"]: {
      records: { "card-a": SAMPLE_RECORD_A, "card-b": SAMPLE_RECORD_B },
      history: { "2026-11-27": 2 },
    },
  });
  storage.set("review-import-request-preview", { mode: "preview", rawText: legacyPayload, scope, at: Date.now() });
  for (let i = 0; i < 20; i++) {
    if (storage.get("review-responses")?.["review-import-request-preview"]) break;
    await delay(50);
  }
  const previewRes = storage.get("review-responses")?.["review-import-request-preview"];
  assert.equal(previewRes.error, "");
  assert.equal(previewRes.preview.added, 1);
  assert.equal(previewRes.preview.unchanged, 1);
  assert.equal(Object.keys(storage.get(scope + "-review").records).length, 1, "预览不得写入存储");

  // 3. 通过命令入口导入：用户取消时不写入
  inputReply = legacyPayload;
  pickReply = null;
  await review.importCommand();
  assert.equal(Object.keys(storage.get(scope + "-review").records).length, 1, "取消确认不得写入存储");

  // 4. 用户确认后写入，且再次导入幂等
  pickReply = "keep-existing";
  await review.importCommand();
  assert.equal(Object.keys(storage.get(scope + "-review").records).length, 2);
  assert.ok(toasts.some((m) => m.includes("新增 1")));

  // 5. 命令导出
  await review.exportCommand();
  assert.match(lastInputPrompt, /2 条/);
  assert.equal(JSON.parse(lastInputValue).recordCount, 2);

  // 6. 空工作区拒绝导出/导入并给可读提示
  folders = [];
  await review.exportCommand();
  assert.ok(toasts.some((m) => m.includes("请先打开工作区文件夹")));
});

test("0.3.0：首次升级前自动留备份，升级与退回旧版后复习记录条数与状态一致，并支持手动关联与确认删除", async (t) => {
  const root = "/synthetic-upgrade-vault";
  const scope = await cacheFile(root);
  const noteA = parseVaultNote("学习/甲.md", "问题甲 :: 答案甲");
  const noteB = parseVaultNote("学习/乙.md", "问题乙 :: 答案乙");
  const [cardA, cardB] = await buildCards([noteA, noteB]);

  // 模拟 0.1.0 旧版存储（无 schemaVersion、无 path/fingerprint）
  const legacyStored = {
    records: {
      [cardA.id]: { ...SAMPLE_RECORD_A },
      [cardB.id]: { ...SAMPLE_RECORD_B },
      "legacy-orphan-id": { ...SAMPLE_RECORD_A, due: "2026-12-10" },
    },
    history: { "2026-11-28": 2 },
  };
  const storage = new Map([[scope + "-review", structuredClone(legacyStored)]]);
  const locks = new Map();
  const subscriptions = [];
  t.after(() => subscriptions.forEach((s) => s.dispose()));

  const api = {
    settings: { get: () => false },
    workspace: { folders: async () => [root] },
    storage: {
      get: async (k) => storage.get(k),
      set: async (k, v) => { storage.set(k, v); },
      remove: async (k) => { storage.delete(k); },
      keys: async () => [...storage.keys()],
      update: async (k, fn) => {
        const next = fn(storage.get(k));
        storage.set(k, next);
        return next;
      },
    },
    runtime: {
      lock: (key, work) => {
        const next = (locks.get(key) ?? Promise.resolve()).then(work);
        locks.set(key, next.catch(() => {}));
        return next;
      },
    },
    ui: { toast: async () => {}, input: async () => null, quickPick: async () => null },
  };

  let records = [noteA, noteB];
  let rev = "r1";
  const review = createReview(
    api,
    { state: async () => ({ status: "ready", scope, revision: rev, records, incomplete: false }) },
    subscriptions,
  );

  // 首次运行：自动生成升级前备份，并回填 cardA/cardB 的 path 与 fingerprint
  const model1 = await review.model({ status: "ready", scope, revision: rev, records, incomplete: false });
  const backup = storage.get(scope + "-review-backup-v1");
  assert.ok(backup, "首次升级前必须自动写入备份");
  assert.equal(Object.keys(backup.records).length, 3);
  const upgraded = storage.get(scope + "-review");
  assert.equal(upgraded.schemaVersion, 2);
  assert.equal(Object.keys(upgraded.records).length, 3, "升级后记录条数一致");
  assert.equal(upgraded.records[cardA.id].path, "学习/甲.md");
  assert.ok(upgraded.records[cardA.id].fingerprint);
  assert.equal(model1.orphans.length, 1);
  assert.equal(model1.orphans[0].id, "legacy-orphan-id");

  // 演练退回旧版：旧版仅读取标准 SM-2 字段并导出/解析，记录条数一致
  const exported = exportReviewBackup(scope, upgraded);
  const reparsed = parseReviewImport(JSON.stringify(exported), scope);
  assert.equal(Object.keys(reparsed.data.records).length, 3, "退回旧版解析后复习记录条数一致");
  assert.equal(reparsed.data.records[cardA.id].interval, SAMPLE_RECORD_A.interval);

  // 笔记甲移动目录后，再次计算模型自动找回进度
  const movedA = parseVaultNote("归档/甲.md", "问题甲 :: 答案甲");
  records = [movedA, noteB];
  rev = "r2";
  const model2 = await review.model({ status: "ready", scope, revision: rev, records, incomplete: false });
  const [movedCardA] = await buildCards([movedA]);
  assert.ok(storage.get(scope + "-review").records[movedCardA.id], "移动后应自动接回原排期");
  assert.equal(model2.orphans.length, 1, "只剩原先的无指纹失联记录");

  // 通过通道确认删除失联排期
  storage.set("review-delete-request-1", { scope, orphanId: "legacy-orphan-id", confirmed: true, at: Date.now() });
  for (let i = 0; i < 20; i++) {
    if (storage.get("review-responses")?.["review-delete-request-1"]) break;
    await delay(50);
  }
  const delRes = storage.get("review-responses")?.["review-delete-request-1"];
  assert.equal(delRes?.error, "");
  assert.equal(storage.get(scope + "-review").records["legacy-orphan-id"], undefined);
});
