import { arch, cpus, platform, release } from "node:os";
import { performance } from "node:perf_hooks";
import { lintMarkdown } from "../advanced/ignorance.advanced/format/lint.js";
import { calculateTable } from "../advanced/ignorance.advanced/format/table-formula.js";
import { parseTable, renderTable, sortRows } from "../advanced/ignorance.advanced/format/table-tools.js";
import { scanSlides } from "../advanced/ignorance.advanced/slides/checks.js";
import { splitSlides, visibleOverviewIndices, slideLayout, parseInline, headingText } from "../advanced/ignorance.advanced/slides/core.js";
import { parseChart } from "../advanced/ignorance.advanced/slides/chart-source.js";
import { renderChartSvg } from "../advanced/ignorance.advanced/slides/charts.js";
import { renderMermaidSvg } from "../advanced/ignorance.advanced/slides/diagrams.js";

const warmups = 5;
const runs = 30;

function mixedMarkdown(bytes) {
  const section = Buffer.from([
    "## 配置说明", "", "中文API与English混排, 含链接 [示例](https://example.com)。",
    "", "1. 第一项", "2. 第二项", "", "> 引用", "", "```js", "const value = 10;",
    "```", "", "| 名称 | 数量 |", "| --- | ---: |", "| 甲 | 2 |", "", "",
  ].join("\n"));
  const tail = bytes % section.length;
  return Buffer.concat([
    ...Array(Math.floor(bytes / section.length)).fill(section),
    Buffer.alloc(tail, 0x78),
  ]).toString("utf8");
}

function measure(name, size, run) {
  for (let i = 0; i < warmups; i++) run();
  const elapsed = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    run();
    elapsed.push(performance.now() - started);
  }
  const sorted = [...elapsed].sort((a, b) => a - b);
  return {
    name, size,
    medianMs: Number(((sorted[runs / 2 - 1] + sorted[runs / 2]) / 2).toFixed(3)),
    p95Ms: Number(sorted[Math.ceil(runs * 0.95) - 1].toFixed(3)),
    samplesMs: elapsed,
  };
}

const table = [
  "| 编号 | 数量 | 单价 | 金额 |", "| --- | ---: | ---: | ---: |",
  ...Array.from({ length: 500 }, (_, i) => `| ${i} | ${(i * 73) % 499 + 1} | 3 | |`),
].join("\n");
const blocks = Array.from({ length: 100 }, (_, i) => [
  { id: `h${i}`, type: "heading", attrs: { level: 2 }, text: `## 第 ${i + 1} 页` },
  { id: `p${i}`, type: "paragraph", text: "样例内容与 **重点**" },
]).flat();
const cases = [50, 200].map((kib) => {
  const markdown = mixedMarkdown(kib * 1024);
  return measure("Markdown 整理", `${kib} KiB`, () => lintMarkdown(markdown));
});
cases.push(
  measure("表格解析、排序、重算和输出", "500 数据行", () => {
    const parsed = parseTable(table);
    const rows = sortRows(parsed.rows, 1);
    return renderTable(parsed, calculateTable(rows, "$4 = $2 * $3").rows);
  }),
  measure("幻灯片拆分", "100 页 / 200 块", () => splitSlides(blocks)),
);

const mixedSlideBlocks = [];
for (let i = 0; i < 100; i++) {
  mixedSlideBlocks.push(
    blocks[i * 2], blocks[i * 2 + 1],
    { id: `chart${i}`, type: "fences", attrs: { lang: "chart" }, text: "type: bar\n甲, 3\n乙, 5" },
    { id: `diagram${i}`, type: "fences", attrs: { lang: "mermaid" }, text: "erDiagram\n A ||--o{ B : has" },
    { id: `image${i}`, type: "paragraph", text: "![样例图片](./sample.png)" },
    { id: `code${i}`, type: "fences", attrs: { lang: "js" }, text: "const value = 1;\n".repeat(24) },
  );
}

const mixedSlides = splitSlides(mixedSlideBlocks);
const warningCount = scanSlides(mixedSlides).length;
if (mixedSlides.length !== 100 || warningCount !== 300) {
  throw new Error(`扫描样本失效：${mixedSlides.length} 页，${warningCount} 条检查结果`);
}
const chartRows = Array.from({ length: 12 }, (_, i) => `维度${i + 1}, ${(i * 37) % 50 + 5}, ${(i * 53) % 40 + 3}, ${(i * 29) % 30 + 1}`).join("\n");
const chartSources = ["bar", "line", "area", "stacked", "pie", "donut", "scatter", "radar"].map((type) => `type: ${type}\nseries: 甲, 乙, 丙\n${chartRows}`);
const chartTheme = { dark: false, accent: "#3b6fd8", foreground: "#222222", background: "#ffffff", border: "#dddddd" };
cases.push(measure("图表解析与 SVG 绘制", "8 种类型 × 12 行 × 3 系列", () => chartSources.map((source) => renderChartSvg(parseChart(source), chartTheme))));
const stateSource = "stateDiagram-v2\n direction LR\n [*] --> Draft\n Draft --> Review : 提交\n Review --> Draft : 退回\n Review --> Done : 通过\n Done --> [*]";
const classSource = "classDiagram\n class Document {\n <<abstract>>\n +string title\n +save()\n }\n class SlideDeck {\n -int index\n +next()\n }\n Document <|-- SlideDeck : 派生\n SlideDeck *-- Slide : 包含";
cases.push(measure("Mermaid 状态图与类图绘制", "各 1 幅典型图", () => [renderMermaidSvg(stateSource, chartTheme), renderMermaidSvg(classSource, chartTheme)]));
cases.push(measure("演示检查扫描", "100 页 / 600 块 / 300 条检查结果", () => scanSlides(mixedSlides)));
for (const count of [10, 100]) {
  const sampleSlides = mixedSlides.slice(0, count);
  cases.push(measure("总览可见页准备（最多 12 页）", `${count} 页文档`, () => {
    const indices = visibleOverviewIndices(sampleSlides.length, 0, 12);
    return indices.map((i) => {
      const slide = sampleSlides[i];
      const layout = slideLayout(slide.nodes);
      const inlineNodes = slide.nodes.map((n) => (n.text ? parseInline(n.type === "heading" ? headingText(n) : n.text) : []));
      return { i, layout, inlineNodes };
    });
  }));
}

console.log(JSON.stringify({
  environment: { cpu: cpus()[0]?.model, os: `${platform()} ${release()}`, arch: arch(), node: process.version },
  warmups, runs, scope: "Node.js 纯算法耗时，不含 Typora 宿主渲染", cases,
}, null, 2));
