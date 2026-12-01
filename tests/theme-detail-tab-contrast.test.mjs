import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

test("dark theme chrome supplies a readable foreground for the active detail tab", () => {
  const base = readFileSync(new URL("../theme/src/base.toml", import.meta.url), "utf8");
  const palettes = execFileSync("python3", ["-I", fileURLToPath(new URL("../scripts/gen-palettes.py", import.meta.url))], { encoding: "utf8" });
  const sections = [...(base + "\n" + palettes).matchAll(/^\[([^\]]*chrome\.dark)\]\n([^\[]*)/gm)];
  assert.ok(sections.length > 1);
  function luminance(hex) {
    const channels = hex.match(/../g).map((pair) => {
      const channel = Number.parseInt(pair, 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  }
  for (const [, section, values] of sections) {
    const foreground = /^text = "#([0-9a-f]{6})"$/im.exec(values)?.[1];
    assert.ok(foreground, section);
    for (const [, background] of values.matchAll(/^(?:panel-bg|hover-bg|tree-selected-bg) = "#([0-9a-f]{6})"$/gim)) {
      assert.ok((luminance(foreground) + 0.05) / (luminance(background) + 0.05) >= 4.5, section);
    }
  }
});
