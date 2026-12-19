import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const CSS_PATH = new URL("../theme/src/theme.css", import.meta.url);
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
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function mixRgb(base, accent, ratio) {
  return base.map((v, i) => v * (1 - ratio) + accent[i] * ratio);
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
    if (kv && current) sections[current][kv[1]] = kv[2].toLowerCase();
  }
  return sections;
}

function extractAmberColors(css) {
  const lightRule = /\.ty-document\s+\.ib-badge-amber\s*\{([^}]*)\}/.exec(css);
  assert.ok(lightRule, "missing .ty-document .ib-badge-amber rule");
  const lightBody = lightRule[1];
  assert.ok(!lightBody.includes("--color-alert-warning"), "amber badge must not reuse --color-alert-warning");

  const lightVar = /--ib-badge-amber\s*:\s*(#[0-9a-fA-F]{6})/i.exec(lightBody)?.[1];
  const lightDirect = /(?:^|;)\s*color\s*:\s*(#[0-9a-fA-F]{6})/i.exec(lightBody)?.[1];
  const lightFg = (lightVar || lightDirect)?.toLowerCase();
  assert.ok(lightFg, "light amber badge must define a hex color");

  const darkRule = /:root\[data-appearance="dark"\]\s+\.ty-document\s+\.ib-badge-amber\s*\{([^}]*)\}/.exec(css);
  assert.ok(darkRule, "missing dark appearance override for .ib-badge-amber");
  const darkBody = darkRule[1];
  assert.ok(!darkBody.includes("--color-alert-warning"), "dark amber badge must not reuse --color-alert-warning");

  const darkVar = /--ib-badge-amber\s*:\s*(#[0-9a-fA-F]{6})/i.exec(darkBody)?.[1];
  const darkDirect = /(?:^|;)\s*color\s*:\s*(#[0-9a-fA-F]{6})/i.exec(darkBody)?.[1];
  const darkFg = (darkVar || darkDirect)?.toLowerCase();
  assert.ok(darkFg, "dark amber badge must define a hex color");

  return { light: lightFg, dark: darkFg };
}

test("amber badge has distinct light/dark colors and meets 4.5:1 contrast across all palettes", () => {
  const css = readFileSync(CSS_PATH, "utf8");
  const amber = extractAmberColors(css);

  const base = readFileSync(BASE_TOML_PATH, "utf8");
  const palettes = execFileSync("python3", ["-I", GEN_PALETTES_PATH], { encoding: "utf8" });
  const sections = parseTomlSections(`${base}\n${palettes}`);

  const paletteIds = Object.keys(sections)
    .map((key) => /^variants\.palette\.choices\.(\w+)\.vars\.light$/.exec(key)?.[1])
    .filter(Boolean);
  assert.equal(paletteIds.length, 8);

  for (const mode of ["light", "dark"]) {
    const baseVars = sections[`vars.${mode}`];
    const orange = baseVars["alert-warning"];
    assert.notEqual(amber[mode], orange, `${mode}: amber badge must differ from orange (${orange})`);

    for (const pid of ["base", ...paletteIds]) {
      const vars = pid === "base" ? baseVars : { ...baseVars, ...sections[`variants.palette.choices.${pid}.vars.${mode}`] };
      const fgRgb = parseHex(amber[mode]);
      const bgRgb = parseHex(vars.bg);
      const badgeBg = mixRgb(bgRgb, fgRgb, 0.14);

      const badgeRatio = contrast(fgRgb, badgeBg);
      const plainRatio = contrast(fgRgb, bgRgb);
      assert.ok(
        badgeRatio >= 4.5,
        `${mode}/${pid}: amber ${amber[mode]} on 14% tinted ${vars.bg} has contrast ${badgeRatio.toFixed(2)}:1 (< 4.5:1)`,
      );
      assert.ok(
        plainRatio >= 4.5,
        `${mode}/${pid}: amber ${amber[mode]} on plain ${vars.bg} has contrast ${plainRatio.toFixed(2)}:1 (< 4.5:1)`,
      );
    }
  }
});
