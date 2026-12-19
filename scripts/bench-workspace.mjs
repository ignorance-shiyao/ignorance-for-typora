// 5,000 篇合成库性能基准（Node 端 3 轮取中位数，不含 Typora 宿主 IPC 与渲染耗时）。
// 用法：node scripts/bench-workspace.mjs [轮数，默认 3]
import { execFileSync } from "node:child_process";
import { readdir, readFile, rm } from "node:fs/promises";
import { cpus, platform, arch } from "node:os";
import { dirname, join } from "node:path";
import { createIndex } from "../packages/vault-core/controller.js";
import { createSearchIndex, parseSearch, searchNotes } from "../advanced/ignorance.workspace/index/search.js";

const rounds = Math.max(1, Number(process.argv[2] ?? 3) || 3);
const QUERIES = [
  "示例", "测试笔记", "任务", "目标", "合成正文", "topic", "100", "2500", "4999", "验证",
  "示例 任务", "测试笔记 42", "path:group-0100 示例", "示例 -不存在", "合成", "笔记 3000", "跳转", "工作区", "score", "示例 999",
];

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else out.push(full);
  }
  return out;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function runOnce(root) {
  const meta = new Map();
  const files = new Map();
  const api = {
    settings: { get: () => "" },
    ui: { toast: async () => {} },
    runtime: { lock: async (_k, fn) => fn(), windows: async () => [{ id: "w1" }] },
    storage: {
      get: async (k) => meta.get(k),
      set: async (k, v) => { meta.set(k, v); },
      files: {
        readText: async (k) => files.get(k),
        write: async (k, v) => { files.set(k, v); },
      },
    },
    workspace: {
      folders: async () => [root],
      listFiles: async (dir) => walk(dir),
      readFile: async (file) => readFile(file, "utf8"),
    },
    document: { info: async () => ({ path: join(root, "00-验证.md") }) },
    editor: { getMarkdown: async () => "" },
  };

  const coldCtrl = createIndex(api, undefined, { reconcileInterval: 0 });
  const t0 = performance.now();
  await coldCtrl.rebuild();
  const coldIndexMs = performance.now() - t0;

  const warmCtrl = createIndex(api, undefined, { reconcileInterval: 0 });
  const t1 = performance.now();
  const state = await warmCtrl.state();
  const warmOpenMs = performance.now() - t1;

  const t2 = performance.now();
  await warmCtrl.state();
  const reconcileMs = performance.now() - t2;

  const searchIndex = createSearchIndex(state.records);
  const searchTimes = QUERIES.map((q) => {
    const s = performance.now();
    searchNotes(searchIndex, parseSearch(q));
    return performance.now() - s;
  }).sort((a, b) => a - b);
  const searchP95Ms = searchTimes[18];

  let cacheBytes = 0;
  for (const v of files.values()) cacheBytes += Buffer.byteLength(v, "utf8");
  return {
    notes: state.records.length,
    coldIndexMs,
    warmOpenMs,
    reconcileMs,
    searchP95Ms,
    cacheMB: cacheBytes / (1024 * 1024),
  };
}

const root = execFileSync("node", ["scripts/generate-vault-probe.mjs", "5000"], { encoding: "utf8" }).trim();
const sandbox = dirname(root);
const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
try {
  const samples = [];
  for (let i = 0; i < rounds; i++) samples.push(await runOnce(root));
  const summary = {
    mode: "node-simulation",
    commit,
    node: process.version,
    platform: `${platform()}-${arch()}`,
    cpu: cpus()[0]?.model ?? "unknown",
    rounds,
    notes: samples[0].notes,
    median: {
      coldIndexMs: Math.round(median(samples.map((s) => s.coldIndexMs))),
      warmOpenMs: Math.round(median(samples.map((s) => s.warmOpenMs))),
      reconcileMs: Math.round(median(samples.map((s) => s.reconcileMs))),
      searchP95Ms: Number(median(samples.map((s) => s.searchP95Ms)).toFixed(2)),
      cacheMB: Number(median(samples.map((s) => s.cacheMB)).toFixed(2)),
    },
    thresholds: {
      coldIndexMs: 5000,
      warmOpenMs: 2000,
      reconcileMs: 200,
      searchP95Ms: 300,
      cacheMB: 100,
    },
  };
  process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
} finally {
  await rm(sandbox, { recursive: true, force: true });
}
