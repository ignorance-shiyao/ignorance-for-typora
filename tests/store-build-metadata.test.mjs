import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("store build excludes Finder metadata at the root and in nested directories", (t) => {
  const root = mkdtempSync(join(tmpdir(), "typora-store-metadata-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "scripts"));
  cpSync(new URL("../scripts/build-store.sh", import.meta.url), join(root, "scripts/build-store.sh"));
  writeFileSync(join(root, "scripts/build-theme.sh"), "#!/bin/zsh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(root, "LICENSE"), "");
  mkdirSync(join(root, "theme/store"), { recursive: true });
  mkdirSync(join(root, "theme/ignorance"));
  writeFileSync(join(root, "theme/store/typora-extension.json"), '{"id":"ignorance"}');
  writeFileSync(join(root, "theme/store/README.md"), "");
  writeFileSync(join(root, "theme/ignorance/theme.toml"), "");
  writeFileSync(join(root, "theme/ignorance/theme.css"), "");

  const ids = ["ignorance.advanced", "ignorance.file-viewers", "ignorance.workspace", "ignorance.knowledge-graphs"];
  for (const id of ids) {
    const dir = join(root, "advanced", id);
    mkdirSync(join(dir, "nested"), { recursive: true });
    writeFileSync(join(dir, "typora-extension.json"), JSON.stringify({ id }));
    writeFileSync(join(dir, ".DS_Store"), "root metadata");
    writeFileSync(join(dir, "nested/.DS_Store"), "nested metadata");
    writeFileSync(join(dir, "nested/keep.txt"), id);
  }

  const build = spawnSync("zsh", [join(root, "scripts/build-store.sh")], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr || String(build.error));
  for (const id of ids) {
    const output = join(root, "store/extensions", id);
    assert.ok(!existsSync(join(output, ".DS_Store")), id);
    assert.ok(!existsSync(join(output, "nested/.DS_Store")), id);
    assert.equal(readFileSync(join(output, "nested/keep.txt"), "utf8"), id);
    assert.equal(readFileSync(join(root, "advanced", id, "nested/.DS_Store"), "utf8"), "nested metadata");
  }
});
