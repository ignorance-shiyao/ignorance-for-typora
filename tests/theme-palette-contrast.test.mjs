import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const BASE_TOML_PATH = new URL("../theme/src/base.toml", import.meta.url);
const GEN_PALETTES_PATH = fileURLToPath(new URL("../scripts/gen-palettes.py", import.meta.url));

function parseHex(hex) {
  const clean = hex.replace(/^#/, "");
  return [0, 2, 4].map((i) => Number.parseInt(clean.slice(i, i + 2), 16));
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(parseHex(a)), luminance(parseHex(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function parseTomlSections(text) {
  const sections = {};
  let current = "";
  for (const line of text.split(/\r?\n/)) {
    const header = /^\[([^\]]+)\]$/.exec(line.trim());
    if (header) {
      current = header[1];
      sections[current] ??= {};
      continue;
    }
    const kv = /^([\w-]+)\s*=\s*"(#[0-9a-fA-F]{6})"/.exec(line.trim());
    if (kv && current) sections[current][kv[1]] = kv[2].toUpperCase();
  }
  return sections;
}

test("all palettes meet 4.5:1 contrast for text, heading, link, muted, and inline code in light and dark", () => {
  const base = readFileSync(BASE_TOML_PATH, "utf8");
  const palettes = execFileSync("python3", ["-I", GEN_PALETTES_PATH], { encoding: "utf8" });
  const sections = parseTomlSections(`${base}\n${palettes}`);

  const paletteIds = Object.keys(sections)
    .map((key) => /^variants\.palette\.choices\.(\w+)\.vars\.light$/.exec(key)?.[1])
    .filter(Boolean);
  assert.equal(paletteIds.length, 8);

  const failures = [];
  for (const mode of ["light", "dark"]) {
    const baseVars = sections[`vars.${mode}`];
    for (const pid of ["base", ...paletteIds]) {
      const vars = pid === "base" ? baseVars : { ...baseVars, ...sections[`variants.palette.choices.${pid}.vars.${mode}`] };
      const checks = [
        ["text/bg", vars.text, vars.bg],
        ["heading/bg", vars.heading, vars.bg],
        ["link/bg", vars.link, vars.bg],
        ["muted/bg", vars.muted, vars.bg],
        ["accent/inline-code-bg", vars.accent, vars["inline-code-bg"]],
      ];
      for (const [label, fg, bg] of checks) {
        const ratio = contrast(fg, bg);
        if (ratio < 4.5) {
          failures.push(`${mode}/${pid} ${label}: ${fg} on ${bg} = ${ratio.toFixed(2)}:1 (< 4.5:1)`);
        }
      }
    }
  }

  assert.deepEqual(failures, []);
});

test("palettes whose inline-code accent already meets 4.5:1 remain unchanged", () => {
  const palettes = execFileSync("python3", ["-I", GEN_PALETTES_PATH], { encoding: "utf8" });
  const sections = parseTomlSections(palettes);
  assert.equal(sections["variants.palette.choices.book.vars.light"].accent, "#8B5E34");
  assert.equal(sections["variants.palette.choices.graphite.vars.light"].accent, "#4A5568");
  assert.equal(sections["variants.palette.choices.wisteria.vars.light"].accent, "#6A55B5");
});
