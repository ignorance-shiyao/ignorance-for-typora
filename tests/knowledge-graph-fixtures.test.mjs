import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { generate } from "./knowledge-graph-fixtures.mjs";

function digest(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(d, e.name);
      const rel = path.relative(dir, full);
      if (e.isDirectory()) { out.push(`${rel}/`); walk(full); } else out.push(`${rel}:${crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex")}`);
    }
  };
  walk(dir);
  return out;
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "kg-fixtures-"));
const SMALL = ["notes-60", "notes-61", "all-isolated-61", "empty", "same-name", "broken-links", "empty-dir"];

test("同一数据集两次生成的文件列表与内容哈希一致", () => {
  const a = tmp();
  const b = tmp();
  try {
    generate(a, SMALL);
    generate(b, SMALL);
    assert.deepEqual(digest(a), digest(b));
  } finally {
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
  }
});

test("各数据集规模符合验收场景", () => {
  const dir = tmp();
  try {
    const s = generate(dir, [...SMALL, "mixed-5000", "exact-5000", "over-5001"]);
    assert.equal(s["notes-60"].markdown, 60);
    assert.equal(s["notes-61"].markdown, 61);
    assert.equal(s["all-isolated-61"].markdown, 61);
    assert.equal(s.empty.files, 0);
    assert.equal(s["mixed-5000"].files - s["mixed-5000"].markdown, 4000);
    assert.equal(s["mixed-5000"].markdown, 2300);
    assert.equal(s["exact-5000"].markdown, 5000);
    assert.equal(s["over-5001"].markdown, 5001);
    assert.ok(fs.statSync(path.join(dir, "empty-dir/空目录/子目录")).isDirectory());
    assert.ok(!fs.readFileSync(path.join(dir, "all-isolated-61/检索/孤立-0000.md"), "utf8").includes("[["));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("输出目录不为空时拒绝写入", () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, "keep.md"), "x");
    assert.throws(() => generate(dir, ["empty"]), /不为空/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
