// 知识图谱宿主验收用的合成笔记库生成器。内容全部合成，按固定种子生成，同一参数输出逐字节一致。
// 用法：node tests/knowledge-graph-fixtures.mjs <输出目录> [数据集名...]
// 输出目录必须不存在或为空；不传数据集名时生成全部数据集，每个数据集一个子目录，用 Typora 打开该子目录作为工作区。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TOPICS = ["检索", "索引", "布局", "缓存", "解析", "同步", "标签", "任务", "目录", "快照"];
const pad = (n) => String(n).padStart(4, "0");

function note({ title, tags = [], parent, props = {}, links = [], body = "" }) {
  const fm = [];
  if (tags.length) fm.push(`tags: [${tags.join(", ")}]`);
  if (parent) fm.push(`parent: "[[${parent}]]"`);
  for (const [k, v] of Object.entries(props)) fm.push(`${k}: ${JSON.stringify(v)}`);
  const head = fm.length ? `---\n${fm.join("\n")}\n---\n\n` : "";
  const linkLines = links.map((l) => `- 参见 [[${l}]]`).join("\n");
  return `${head}# ${title}\n\n${body}${body ? "\n\n" : ""}${linkLines}${linkLines ? "\n" : ""}`;
}

// 生成 count 篇笔记；linked 篇按链状互链，其余为孤立笔记。
function series(prefix, count, linked, seed, extra = () => ({})) {
  const r = rng(seed);
  const files = {};
  for (let i = 0; i < count; i += 1) {
    const dir = TOPICS[i % TOPICS.length];
    const name = `${prefix}-${pad(i)}`;
    const links = i < linked && i > 0 ? [`${prefix}-${pad(Math.floor(r() * i))}`] : [];
    files[`${dir}/${name}.md`] = note({ title: name, tags: [dir], links, ...extra(i, r) });
  }
  return files;
}

const DATASETS = {
  "notes-60": () => series("笔记", 60, 30, 60),
  "notes-61": () => series("笔记", 61, 30, 61),
  "all-isolated-61": () => series("孤立", 61, 0, 62),
  empty: () => ({}),
  "same-name": () => ({
    "项目A/索引.md": note({ title: "项目A 索引", links: ["说明"] }),
    "项目B/索引.md": note({ title: "项目B 索引", links: ["说明"] }),
    "项目A/说明.md": note({ title: "项目A 说明", links: ["索引"] }),
    "项目B/说明.md": note({ title: "项目B 说明", links: ["索引"] }),
    "首页.md": note({ title: "首页", links: ["项目A/索引", "项目B/索引"] }),
    "带 空格/中文 路径.md": note({ title: "中文 路径", links: ["首页"] }),
  }),
  "broken-links": () => ({
    "甲.md": note({ title: "甲", links: ["不存在的笔记", "乙"] }),
    "乙.md": note({ title: "乙", links: ["不存在的笔记", "另一个缺失"] }),
    "丙.md": note({ title: "丙", body: "[外链](../outside.md) 与 [相对缺失](./missing.md)" }),
  }),
  "empty-dir": () => ({
    "空目录/": null,
    "空目录/子目录/": null,
    "根.md": note({ title: "根", links: ["叶"] }),
    "叶.md": note({ title: "叶", parent: "根" }),
  }),
  // 4,000 个非 Markdown 文件 + 排除目录里的笔记 + 2,000 篇有效笔记：验证非有效文件不占 5,000 名额。
  "mixed-5000": () => {
    const files = series("有效", 2000, 1200, 5000);
    for (let i = 0; i < 4000; i += 1) files[`附件/图片-${pad(i)}.png`] = "synthetic";
    for (let i = 0; i < 300; i += 1) files[`archive/归档-${pad(i)}.md`] = note({ title: `归档-${pad(i)}` });
    return files;
  },
  "exact-5000": () => series("容量", 5000, 3000, 5001),
  "over-5001": () => series("容量", 5001, 3000, 5001),
  // 属性丰富：用于测 2 MB 快照预算在多大规模下触发降级。
  "rich-1000": () => series("属性", 1000, 700, 1000, richProps),
  "rich-2000": () => series("属性", 2000, 1400, 2000, richProps),
};

function richProps(i, r) {
  const props = {};
  for (let k = 0; k < 12; k += 1) props[`字段${k}`] = `合成属性值-${i}-${k}-${Math.floor(r() * 1e6)}`;
  const tags = Array.from({ length: 6 }, (_, k) => `标签${(i + k) % 40}`);
  const body = Array.from({ length: 6 }, (_, k) => `## 小节 ${k}\n\n${"合成正文。".repeat(40)}`).join("\n\n");
  return { props, tags, body };
}

export const DATASET_NAMES = Object.keys(DATASETS);

export function generate(outDir, names = DATASET_NAMES) {
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) throw new Error(`输出目录不为空：${outDir}`);
  const summary = {};
  for (const name of names) {
    if (!DATASETS[name]) throw new Error(`未知数据集：${name}`);
    const root = path.join(outDir, name);
    fs.mkdirSync(root, { recursive: true });
    const files = DATASETS[name]();
    let markdown = 0;
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(root, rel);
      if (content === null) { fs.mkdirSync(full, { recursive: true }); continue; }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
      if (rel.endsWith(".md")) markdown += 1;
    }
    summary[name] = { files: Object.values(files).filter((c) => c !== null).length, markdown };
  }
  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [outDir, ...names] = process.argv.slice(2);
  if (!outDir) {
    console.error(`用法：node tests/knowledge-graph-fixtures.mjs <输出目录> [${DATASET_NAMES.join("|")} ...]`);
    process.exit(1);
  }
  console.log(JSON.stringify(generate(path.resolve(outDir), names.length ? names : DATASET_NAMES), null, 2));
}
