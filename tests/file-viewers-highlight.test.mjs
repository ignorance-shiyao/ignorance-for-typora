import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "../advanced/ignorance.file-viewers/viewers/code/highlight.js";

const { highlight, EXTENSIONS } = globalThis.codeHighlight;
const plain = (html) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const spans = (ext, src, cls) => [...highlight(ext, src).matchAll(/<span class="([^"]+)">([^<]*)<\/span>/g)].filter(([, c]) => c === cls).map(([, , text]) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));

const SAMPLES = {
  js: 'import { a } from "./x.js";\n// note\nconst re = `t ${a}`; async function Load(url) { return fetch(url).then((r) => r.json()); }\n/* open',
  ts: 'interface User { id: number }\nexport class Store<T> { private items: T[] = []; get(): User | null { return null; } }',
  py: '@dataclass\nclass P:\n    """doc\n    string"""\n    def run(self, n=0x1f): return f"{n}" # tail',
  java: '@Override public static void main(String[] args) { System.out.println("hi"); } // c',
  go: 'package main\nfunc main() { fmt.Println("hi", 3.5) }\n/* x */',
  rs: "fn main<'a>(x: &'a str) { let c = 'x'; println!(\"{}\", x); }\n#[derive(Debug)]\nstruct S;",
  c: '#include <stdio.h>\nint main(void) { printf("%d\\n", 0x10); return 0; } /* done */',
  sh: '#!/bin/sh\nfor f in *.md; do echo "$f" ${HOME}; done\nbuild() { make; }',
  sql: "SELECT id, count(*) FROM t WHERE name = 'a' -- tail\nORDER BY id DESC;",
  ini: '; comment\n[core]\nname = "x"\nflag = true',
  css: '@media (min-width: 600px) { .card > a:hover, #id { color: #3b6fe8; margin: -2px 1.5rem; background: var(--bg); } }',
  html: '<!doctype html>\n<html lang="zh"><head><style>.a { color: red; }</style></head><body><script>const x = 1;</script><p class="t">a &amp; b</p><!-- c --></body></html>',
};

test("every supported extension maps to a language with rules", () => {
  for (const ext of Object.keys(EXTENSIONS)) assert.equal(typeof highlight(ext, "x"), "string", ext);
});

test("highlighting never changes the text, so it can sit under the textarea", () => {
  for (const [ext, src] of Object.entries(SAMPLES)) assert.equal(plain(highlight(ext, src)), src, ext);
});

test("unknown extensions come back escaped and unstyled", () => {
  assert.equal(highlight("txt", "a < b & c"), "a &lt; b &amp; c");
});

test("javascript colours keywords, calls, strings, comments, numbers and types", () => {
  const src = 'const total = add(1, 2.5); // sum\nconst s = "a"; class Box {}';
  assert.deepEqual(spans("js", src, "c-kw"), ["const", "const", "class"]);
  assert.deepEqual(spans("js", src, "c-fn"), ["add"]);
  assert.deepEqual(spans("js", src, "c-num"), ["1", "2.5"]);
  assert.deepEqual(spans("js", src, "c-str"), ['"a"']);
  assert.deepEqual(spans("js", src, "c-cm"), ["// sum"]);
  assert.deepEqual(spans("js", src, "c-type"), ["Box"]);
});

test("a keyword followed by a parenthesis is a keyword, not a call", () => {
  assert.deepEqual(spans("js", "if (a) { run(); }", "c-kw"), ["if"]);
  assert.deepEqual(spans("js", "if (a) { run(); }", "c-fn"), ["run"]);
});

test("typescript adds type keywords that plain javascript leaves alone", () => {
  assert.deepEqual(spans("ts", "interface A { n: number }", "c-kw"), ["interface", "number"]);
  assert.deepEqual(spans("js", "interface A { n: number }", "c-kw"), []);
});

test("python docstrings are strings and decorators are attributes", () => {
  const src = '@dataclass\ndef f():\n    """doc"""\n    return None';
  assert.deepEqual(spans("py", src, "c-str"), ['"""doc"""']);
  assert.deepEqual(spans("py", src, "c-attr"), ["@dataclass"]);
  assert.deepEqual(spans("py", src, "c-kw"), ["def", "return"]);
});

test("rust lifetimes are not mistaken for character literals", () => {
  const src = "fn f<'a>(x: &'a str) { let c = 'z'; }";
  assert.deepEqual(spans("rs", src, "c-str"), ["'z'"]);
});

test("shell variables and sql keywords in any case", () => {
  assert.deepEqual(spans("sh", 'echo "$HOME" ${PATH}', "c-var"), ["${PATH}"]);
  assert.deepEqual(spans("sql", "select a from t Where b = 1", "c-kw"), ["select", "from", "Where"]);
});

test("ini sections, keys and comments", () => {
  const src = "; c\n[core]\nname = x";
  assert.deepEqual(spans("ini", src, "c-cm"), ["; c"]);
  assert.deepEqual(spans("ini", src, "c-tag"), ["[core]"]);
  assert.deepEqual(spans("ini", src, "c-attr"), ["name"]);
});

test("configuration extensions open in the code viewer", () => {
  const manifest = JSON.parse(readFileSync(new URL("../advanced/ignorance.file-viewers/typora-extension.json", import.meta.url), "utf8"));
  for (const ext of ["env", "conf", "dockerfile"]) {
    const viewers = manifest.contributes.fileViewers.filter((viewer) => viewer.extensions.includes(ext));
    assert.deepEqual(viewers.map(({ id, editable }) => [id, editable]), [["code", true]], ext);
  }
});

test("dotenv highlights assignments without treating quoted hashes as comments", () => {
  const src = 'export APP_NAME="demo # one" # sample\nAPP_PORT=8080\n# config';
  assert.deepEqual(spans("env", src, "c-kw"), ["export"]);
  assert.deepEqual(spans("env", src, "c-attr"), ["APP_NAME", "APP_PORT"]);
  assert.deepEqual(spans("env", src, "c-str"), ['"demo # one"']);
  assert.deepEqual(spans("env", src, "c-cm"), ["# sample", "# config"]);
  assert.equal(plain(highlight("env", src)), src);
});

test("conf highlights common sections, assignments and comments", () => {
  const src = '# sample\n[server]\nlisten.port = 8080';
  assert.deepEqual(spans("conf", src, "c-tag"), ["[server]"]);
  assert.deepEqual(spans("conf", src, "c-attr"), ["listen.port"]);
  assert.deepEqual(spans("conf", src, "c-cm"), ["# sample"]);
  assert.equal(plain(highlight("conf", src)), src);
});

test("dockerfile highlights instructions regardless of case and preserves arguments", () => {
  const src = '# sample\nFrOm scratch\nRUN echo "FROM > &"';
  assert.deepEqual(spans("dockerfile", src, "c-kw"), ["FrOm", "RUN"]);
  assert.deepEqual(spans("dockerfile", src, "c-cm"), ["# sample"]);
  assert.deepEqual(spans("dockerfile", src, "c-str"), ['"FROM > &"']);
  assert.equal(plain(highlight("dockerfile", src)), src);
});

test("css colours properties, values, selectors and at-rules", () => {
  const src = ".card { color: #3b6fe8; margin: -2px; }\n@media (min-width: 600px) {}";
  assert.deepEqual(spans("css", src, "c-tag"), [".card"]);
  assert.deepEqual(spans("css", src, "c-attr"), ["color", "margin"]);
  assert.deepEqual(spans("css", src, "c-num"), ["#3b6fe8", "-2px", "600px"]);
  assert.deepEqual(spans("css", src, "c-kw"), ["@media"]);
});

test("html highlights style and script bodies with their own rules", () => {
  const src = "<style>.a { color: red; }</style><script>const x = 1;</script><p id=\"t\">hi</p>";
  assert.deepEqual(spans("html", src, "c-attr"), ["color", "id"]);
  assert.deepEqual(spans("html", src, "c-kw"), ["const"]);
  assert.ok(["<style", "</style", "<script", "</script", "<p", "</p"].every((t) => spans("html", src, "c-tag").includes(t)));
});

test("unterminated strings and comments do not hang or lose text", () => {
  const src = 'const a = "open\nconst b = `x${\n/* never closed';
  assert.equal(plain(highlight("js", src)), src);
});

test("tokenize preserves exact source text and escapes dangerous HTML in highlight output", () => {
  const { tokenize } = globalThis.codeHighlight;
  assert.equal(typeof tokenize, "function");
  for (const [ext, src] of Object.entries(SAMPLES)) {
    const tokens = tokenize(ext, src);
    assert.equal(tokens.map((t) => t.text).join(""), src, ext);
  }
  const xss = '<img src="x" onerror="alert(1)"><script>evil()</script>';
  const out = highlight("html", xss);
  assert.doesNotMatch(out, /<img\b|<script\b|onerror=/i);
  assert.equal(plain(out), xss);
});

test("supports extended languages: kotlin, swift, php, ruby, lua, graphql, proto, diff, log, vue, scss", () => {
  const extra = {
    kt: 'data class User(val id: Int) // note\nfun main() { println("hi") }',
    swift: 'struct Box { let count: Int = 1 }\nfunc run() -> Bool { return true }',
    php: '<?php\n$name = "hi";\nfunction greet($x) { return $x; }',
    rb: 'class App\n  def run(mode = :fast)\n    puts "ok"\n  end\nend',
    lua: '-- note\nlocal function add(a, b) return a + b end',
    graphql: 'query GetUser { user(id: 1) { name } } # ok',
    proto: 'syntax = "proto3";\nmessage Item { repeated string tags = 1; }',
    diff: 'diff --git a/a.js b/a.js\n@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;',
    log: '2026-11-30 00:10:00 ERROR failed to connect\n2026-11-30 00:10:01 INFO retrying',
    vue: '<template><div class="a">hi</div></template><script>const x = 1;</script><style>.a { color: red; }</style>',
    scss: '$primary: #356fd8;\n.card { color: $primary; }',
  };
  for (const [ext, src] of Object.entries(extra)) {
    assert.ok(EXTENSIONS[ext], `${ext} should be registered in EXTENSIONS`);
    assert.equal(plain(highlight(ext, src)), src, `${ext} must preserve exact text`);
  }
  assert.ok(spans("diff", extra.diff, "c-str").includes("+const a = 2;"));
  assert.ok(spans("diff", extra.diff, "c-var").includes("-const a = 1;"));
  assert.ok(spans("log", extra.log, "c-var").includes("ERROR"));
  assert.ok(spans("log", extra.log, "c-fn").includes("INFO"));
  assert.ok(spans("kt", extra.kt, "c-kw").includes("fun"));
  assert.ok(spans("swift", extra.swift, "c-kw").includes("struct"));
  assert.ok(spans("php", extra.php, "c-var").includes("$name"));
  assert.ok(spans("graphql", extra.graphql, "c-kw").includes("query"));
  assert.ok(spans("proto", extra.proto, "c-kw").includes("message"));
});
