import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const CSS_PATH = new URL("../theme/src/theme.css", import.meta.url);

test("strikethrough color rule does not override CriticMarkup deletion marks (.md-critic)", () => {
  const css = readFileSync(CSS_PATH, "utf8");
  assert.doesNotMatch(
    css,
    /:is\(\.ty-document,\s*\.typora-export\)\s+del\s*\{/,
    "bare del rule overrides Typora beta4 del.md-critic alert-caution color",
  );
  assert.match(
    css,
    /:is\(\.ty-document,\s*\.typora-export\)\s+del:not\(\.md-critic\)\s*\{[^}]*color:\s*var\(--color-del\)/,
    "del:not(.md-critic) should keep muted strikethrough color",
  );
});

test("print media rules prevent headings, cards, alerts, images, and table rows from splitting awkwardly", () => {
  const css = readFileSync(CSS_PATH, "utf8");
  const printBlock = /@media\s+print\s*\{([\s\S]*?)\n\}/.exec(css)?.[1];
  assert.ok(printBlock, "missing @media print block in theme.css");
  assert.match(printBlock, /break-after:\s*avoid/, "headings should avoid page break immediately after");
  assert.match(printBlock, /break-inside:\s*avoid/, "cards, alerts, images, and table rows should avoid splitting");
  assert.match(printBlock, /thead\s*\{[^}]*display:\s*table-header-group/, "table headers should repeat across pages");
});
