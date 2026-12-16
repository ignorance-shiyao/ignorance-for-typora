import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";

const DIR = path.resolve("advanced/ignorance.workspace");
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

test("Workspace vendor 登记的 js-yaml 与 npm 原文字节一致", () => {
  const vendor = JSON.parse(fs.readFileSync(path.join(DIR, ".typora/vendor.json"), "utf8"));
  const entry = vendor["core/vendor/js-yaml.js"];
  assert.equal(entry.from, "npm:js-yaml@4.3.2/dist/js-yaml.js");
  assert.equal(sha(path.join(DIR, "core/vendor/js-yaml.js")), entry.sha256);
  const published = JSON.parse(fs.readFileSync("advanced/ignorance.knowledge-graphs/.typora/vendor.json", "utf8"))["vendor/js-yaml.js"];
  assert.equal(entry.sha256, published.sha256);
});
