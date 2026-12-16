import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { scanSlides } from "../advanced/ignorance.advanced/slides/checks.js";
import { resolveFence } from "../advanced/ignorance.advanced/slides/fence.js";

const block = (type, id, text = "", attrs = {}, children = []) => ({ type, id, text, attrs, children });
const slide = (nodes, title = "演示样例") => ({ title, nodes });
const row = block("table_row", "row", "", {}, Array.from({ length: 9 }, (_, i) => block("table_cell", `c${i}`)));

test("reports table dimensions, long code, unsupported diagrams, invalid charts and blocked images", () => {
  const checks = scanSlides([slide([
    block("table", "table", "", {}, Array(16).fill(row)),
    block("fences", "code", "line\n".repeat(21), { lang: "js" }),
    block("fences", "diagram", "%% comment\nclassDiagram", { lang: "mermaid" }),
    block("fences", "chart", "甲, 非数字", { lang: "chart" }),
    block("paragraph", "image", "**![本地](./example.png)**"),
    block("fences", "plain", "![代码中的链接](local.png)", { lang: "text" }),
  ])]);
  assert.deepEqual(checks.map(({ kind, blockId, page, title }) => [kind, blockId, page, title]), [
    ["table", "table", 1, "演示样例"],
    ["code", "code", 1, "演示样例"],
    ["mermaid", "diagram", 1, "演示样例"],
    ["chart", "chart", 1, "演示样例"],
    ["image-path", "image", 1, "演示样例"],
  ]);
});

test("reports the sandbox restriction before visiting an external image slide", () => {
  const src = "https://example.com/img.png";
  const embedded = "data:image/png;base64,eA==";
  const slides = [slide([
    block("paragraph", "remote", `![图像](${src})`),
    block("paragraph", "embedded", `![内嵌](${embedded})`),
  ])];
  const [remote] = scanSlides(slides);
  assert.equal(remote.severity, "warning");
  assert.equal(remote.message, "演示无法加载外链图片（example.com）");
  assert.equal(scanSlides(slides).length, 1);
  assert.match(scanSlides(slides, new Map([[embedded, "failed"]]))[1].message, /内嵌图片加载失败/);
});

test("flags a tall narrow table without flagging one at the size threshold", () => {
  const narrow = block("table_row", "row", "", {}, [block("table_cell", "cell")]);
  const checks = scanSlides([slide([
    block("table", "at-limit", "", {}, Array(14).fill(narrow)),
    block("table", "tall", "", {}, Array(15).fill(narrow)),
  ])]);
  assert.deepEqual(checks.map(({ blockId, severity }) => [blockId, severity]), [["tall", "warning"]]);
});

test("paired samples render five graphics and preserve unsupported Mermaid source", () => {
  const sample = readFileSync(new URL("./fixtures/slides-editor-preview.md", import.meta.url), "utf8");
  const blocks = [...sample.matchAll(/^```(chart|mermaid)\n([\s\S]*?)\n^```$/gm)];
  assert.equal(blocks.length, 6);
  const theme = { dark: false, accent: "#123456", foreground: "#111111", background: "#ffffff", border: "#dddddd" };
  const labels = [/样例交付量/, /提交/, /发送内容/, /75%/, /对照验收/];
  for (const [i, [, lang, source]] of blocks.slice(0, -1).entries()) {
    const graphic = resolveFence(lang, source, theme);
    assert.match(graphic.svg, /^<svg/);
    assert.match(graphic.svg, labels[i]);
  }
  const [, lang, source] = blocks.at(-1);
  const fallback = resolveFence(lang, source, theme);
  assert.equal(fallback.source, source);
  assert.match(fallback.message, /显示为源码/);
  assert.equal(fallback.svg, undefined);
});

test("fetches only HTTPS images on the declared CDN and validates the response", async () => {
  const { fetchPresentationImage, presentationImageUrl } = await import("../advanced/ignorance.advanced/slides/remote-images.js");
  const origin = "https://pbs.twimg.com";
  const allowed = origin + "/media/example.png";
  for (const source of ["http://pbs.twimg.com/a.png", "https://pbs.twimg.com.example.com/a", origin + ":444/a", "https://name@pbs.twimg.com/a"]) {
    assert.equal(presentationImageUrl(source), null);
    await assert.rejects(fetchPresentationImage(source, () => assert.fail("unexpected request")));
  }
  const bytes = new Uint8Array([1, 2, 3]);
  const response = { ok: true, url: allowed, headers: { "content-type": "image/png" }, arrayBuffer: async () => bytes.buffer };
  const image = await fetchPresentationImage(allowed, async (url, options) => {
    assert.equal(url, allowed);
    assert.equal(options.redirect, "error");
    return response;
  });
  assert.equal(image.type, "image/png");
  assert.equal(image.size, 3);
  for (const invalid of [
    { ...response, url: "https://example.com/a" },
    { ...response, headers: { "content-type": "text/html" } },
    { ...response, headers: { "content-type": "image/png", "content-length": "99999999" }, arrayBuffer: () => assert.fail("oversized body read") },
  ]) await assert.rejects(fetchPresentationImage(allowed, async () => invalid));
});

test("reports allowed CDN images only after they fail", () => {
  const src = "https://pbs.twimg.com/media/test.png";
  const slides = [slide([block("paragraph", "remote", `![图像](${src})`)])];
  assert.deepEqual(scanSlides(slides), []);
  assert.match(scanSlides(slides, new Map([[src, "failed"]]))[0].message, /外链图片加载失败/);
});

test("custom image origin allows only an exact HTTPS origin", async () => {
  const { fetchPresentationImage, presentationImageUrl } = await import("../advanced/ignorance.advanced/slides/remote-images.js");
  const origin = "https://img.example.com";
  const url = origin + "/test.png";
  assert.equal(presentationImageUrl(url, origin), url);
  for (const invalid of [origin + "/path", origin + "?query", "https://*.example.com", "http://img.example.com"]) {
    assert.equal(presentationImageUrl(url, invalid), null);
  }
  assert.equal(presentationImageUrl("https://other.img.example.com/test.png", origin), null);
  assert.equal(scanSlides([{ nodes: [block("paragraph", "p", "![样例](" + url + ")")] }], new Map([[url, "failed"]]), origin)[0]?.message,
    "外链图片加载失败（img.example.com）");
  await assert.rejects(fetchPresentationImage(url, async () => ({ ok: true, url: "https://pbs.twimg.com/test.png" }), origin));
});

test("custom image origin normalizes setting edge cases", async () => {
  const { customImageOrigin, presentationImageUrl } = await import("../advanced/ignorance.advanced/slides/remote-images.js");
  for (const empty of [undefined, null, "", "   ", 42]) assert.equal(customImageOrigin(empty), null);
  assert.equal(customImageOrigin("  https://IMG.Example.com/  "), "https://img.example.com");
  assert.equal(customImageOrigin("https://img.example.com:8443"), "https://img.example.com:8443");
  for (const invalid of ["img.example.com", "https://", "https://a@img.example.com", "https://img.example.com#x", "ftp://img.example.com", "https://img.example.com\\x"]) {
    assert.equal(customImageOrigin(invalid), null, invalid);
  }
  // 清空自定义来源后，之前允许的域名立即被拒绝，内置来源不受影响
  assert.equal(presentationImageUrl("https://img.example.com/a.png", ""), null);
  assert.equal(presentationImageUrl("https://pbs.twimg.com/a.png", ""), "https://pbs.twimg.com/a.png");
  // 非法设置不能放行任何非内置域名
  assert.equal(presentationImageUrl("https://img.example.com/a.png", "img.example.com"), null);
});

test("warns about unsupported chart types but keeps case-insensitive known types silent", () => {
  const fence = (id, type) => block("fences", id, `type: ${type}\n甲, 1`, { lang: "chart" });
  const checks = scanSlides([slide([fence("funnel", "funnel"), fence("line", "Line"), fence("pie", "PIE"), fence("bar", "bar")])]);
  assert.deepEqual(checks.map(({ kind, blockId, severity, message }) => [kind, blockId, severity, message]), [
    ["chart", "funnel", "warning", "不支持的图表类型「funnel」，已按柱状图显示"],
  ]);
});
