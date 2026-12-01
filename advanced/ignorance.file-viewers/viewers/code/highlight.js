// Syntax highlighting for the code viewer. One pass of a combined regular expression per language,
// no dependencies. The output keeps every character of the source (text is only wrapped in spans),
// so it can sit under the transparent textarea without shifting the caret.
(function () {
  const words = (list) => `\\b(?:${list.trim().split(/\s+/).join("|")})\\b`;
  const DQ = String.raw`"(?:\\[\s\S]|[^"\\\n])*"`;
  const SQ = String.raw`'(?:\\[\s\S]|[^'\\\n])*'`;
  const TPL = String.raw`\`(?:\\[\s\S]|[^\`\\])*\``;
  const NUM = String.raw`\b(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)[a-zA-Z]*\b`;
  const CALL = String.raw`\b[A-Za-z_$][\w$]*(?=\s*\()`;
  const TYPE = String.raw`\b[A-Z][A-Za-z0-9_]*\b`;
  const BLOCK_COMMENT = String.raw`\/\*[\s\S]*?\*\/`;
  const LINE_COMMENT = String.raw`\/\/[^\n]*`;

  const KEYWORDS = {
    js: "async await break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while with yield as get set",
    ts: "abstract declare enum implements interface keyof namespace private protected public readonly type is satisfies infer unknown never any string number boolean object symbol bigint",
    python: "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self cls",
    java: "abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record sealed permits",
    go: "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 float32 float64 bool byte rune error any",
    rust: "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str",
    c: "auto break case char class const constexpr continue default delete do double else enum explicit extern float for friend goto if inline int long namespace new noexcept operator private protected public register return short signed sizeof static struct switch template this throw try catch typedef typename union unsigned using virtual void volatile while bool nullptr override final",
    shell: "if then elif else fi for while until do done in case esac function select return exit break continue local export readonly declare unset shift source alias echo cd test",
    sql: "select from where group by order having insert into values update set delete create alter drop table index view database join inner outer left right full cross on as and or not in is like between exists distinct union all limit offset case when then else end primary key foreign references default unique check constraint with begin commit rollback asc desc count sum avg min max",
    kotlin: "abstract actual annotation as break by catch class companion const constructor continue crossinline data do dynamic else enum expect external final finally for fun get if import in infix init inline inner interface internal is lateinit noinline object open operator out override package private protected public reified return sealed set super suspend tailrec this throw try typealias val var vararg when where while",
    swift: "actor any as associatedtype async await break case catch class continue default defer deinit do else enum extension fallthrough fileprivate final for func get guard if import in indirect infix init inout internal is lazy let mutating nonmutating open operator optional override private protocol public repeat rethrows return self Self set some static struct subscript super switch throw throws try typealias unowned var weak where while",
    csharp: "abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw try typeof uint ulong unchecked unsafe ushort using virtual void volatile while async await var record init required",
    dart: "abstract as assert async await base break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory final finally for Function get hide if implements import in interface is late library mixin new on operator part required rethrow return sealed set show static super switch sync this throw try typedef var void when while with yield",
    php: "abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum eval exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield",
    ruby: "alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require require_relative include extend attr_reader attr_writer attr_accessor",
    lua: "and break do else elseif end for function goto if in local not or repeat return then until while",
    graphql: "query mutation subscription fragment on type interface union enum input extend scalar schema directive repeatable implements",
    proto: "syntax edition package import public weak option message enum service rpc returns stream repeated optional required map oneof reserved extensions extend to max group",
  };
  const LITERALS = "true false null undefined NaN Infinity None True False nil NULL iota";

  // Each language is a list of [class, pattern] pairs, tried in order at every position.
  const RULES = {};
  const clike = (extra, strings = `${DQ}|${SQ}|${TPL}`) => [
    ["c-cm", BLOCK_COMMENT],
    ["c-cm", LINE_COMMENT],
    ["c-str", strings],
    ...extra,
    ["c-attr", String.raw`@[A-Za-z_][\w.]*`],
    ["c-num", NUM],
    ["c-num", words(LITERALS)],
    ["c-fn", CALL],
    ["c-type", TYPE],
  ];
  RULES.js = clike([["c-kw", words(KEYWORDS.js)]]);
  RULES.ts = clike([["c-kw", words(`${KEYWORDS.js} ${KEYWORDS.ts}`)]]);
  RULES.java = clike([["c-kw", words(KEYWORDS.java)]]);
  RULES.kotlin = clike([["c-kw", words(KEYWORDS.kotlin)]]);
  RULES.swift = clike([["c-kw", words(KEYWORDS.swift)]]);
  RULES.csharp = clike([["c-attr", String.raw`^[ \t]*#[ \t]*\w+`], ["c-kw", words(KEYWORDS.csharp)]]);
  RULES.dart = clike([["c-kw", words(KEYWORDS.dart)]]);
  RULES.go = clike([["c-kw", words(KEYWORDS.go)]]);
  RULES.rust = clike([["c-attr", String.raw`#!?\[[^\]\n]*\]`], ["c-kw", words(KEYWORDS.rust)]], String.raw`${DQ}|'(?:\\.|[^'\\\n])'`);
  RULES.c = clike([["c-attr", String.raw`^[ \t]*#[ \t]*\w+`], ["c-str", String.raw`<[\w./]+\.h>`], ["c-kw", words(KEYWORDS.c)]]);
  RULES.php = [
    ["c-cm", `${BLOCK_COMMENT}|${LINE_COMMENT}|#[^\\n]*`],
    ["c-str", `${DQ}|${SQ}`],
    ["c-tag", String.raw`<\?(?:php|=)?|\?>`],
    ["c-var", String.raw`\$[A-Za-z_]\w*`],
    ["c-kw", words(KEYWORDS.php)],
    ["c-num", NUM],
    ["c-num", words(LITERALS)],
    ["c-fn", CALL],
    ["c-type", TYPE],
  ];
  RULES.ruby = [
    ["c-cm", String.raw`#[^\n]*`],
    ["c-str", `${DQ}|${SQ}`],
    ["c-var", String.raw`@{1,2}[A-Za-z_]\w*|\$[A-Za-z_]\w*|:[A-Za-z_]\w*`],
    ["c-kw", words(KEYWORDS.ruby)],
    ["c-num", NUM],
    ["c-num", words(LITERALS)],
    ["c-fn", CALL],
    ["c-type", TYPE],
  ];
  RULES.lua = [
    ["c-cm", String.raw`--\[\[[\s\S]*?\]\]|--[^\n]*`],
    ["c-str", `${DQ}|${SQ}`],
    ["c-kw", words(KEYWORDS.lua)],
    ["c-num", NUM],
    ["c-num", words(LITERALS)],
    ["c-fn", CALL],
  ];
  RULES.graphql = [
    ["c-cm", String.raw`#[^\n]*`],
    ["c-str", String.raw`"""[\s\S]*?"""|${DQ}`],
    ["c-attr", String.raw`@[A-Za-z_]\w*`],
    ["c-var", String.raw`\$[A-Za-z_]\w*`],
    ["c-kw", words(KEYWORDS.graphql)],
    ["c-num", NUM],
    ["c-num", words("true false null")],
    ["c-type", TYPE],
  ];
  RULES.proto = clike([["c-kw", words(KEYWORDS.proto)]], `${DQ}|${SQ}`);
  RULES.makefile = [
    ["c-cm", String.raw`#[^\n]*`],
    ["c-var", String.raw`\$\([^)\n]+\)|\$\{[^}\n]+\}|\$[@<^?*]`],
    ["c-tag", String.raw`^[A-Za-z0-9_./-]+(?=[ \t]*:)`],
    ["c-attr", String.raw`^[ \t]*[A-Za-z_][\w.-]*(?=[ \t]*[:+?]?=)`],
    ["c-str", `${DQ}|${SQ}`],
  ];
  RULES.diff = [
    ["c-tag", String.raw`^(?:diff --git|index [0-9a-f]+|---|\+\+\+)[^\n]*`],
    ["c-kw", String.raw`^@@[^\n]*@@[^\n]*`],
    ["c-str", String.raw`^\+[^\n]*`],
    ["c-var", String.raw`^-[^\n]*`],
  ];
  RULES.log = [
    ["c-cm", String.raw`\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b`],
    ["c-var", String.raw`\b(?:FATAL|ERROR|ERR|CRITICAL|PANIC|FAIL|FAILED)\b`],
    ["c-num", String.raw`\b(?:WARN|WARNING)\b`],
    ["c-fn", String.raw`\b(?:INFO|NOTICE|OK|SUCCESS)\b`],
    ["c-cm", String.raw`\b(?:DEBUG|TRACE|VERBOSE)\b`],
    ["c-str", `${DQ}|${SQ}`],
  ];
  RULES.python = [
    ["c-cm", String.raw`#[^\n]*`],
    ["c-str", String.raw`"""[\s\S]*?"""|'''[\s\S]*?'''|${DQ}|${SQ}`],
    ["c-attr", String.raw`^[ \t]*@[A-Za-z_][\w.]*`],
    ["c-kw", words(KEYWORDS.python)],
    ["c-num", NUM],
    ["c-num", words(LITERALS)],
    ["c-fn", CALL],
    ["c-type", TYPE],
  ];
  RULES.shell = [
    ["c-cm", String.raw`#[^\n]*`],
    ["c-str", `${DQ}|${SQ}`],
    ["c-var", String.raw`\$(?:\{[^}\n]*\}|[\w@#?*$!-]+)`],
    ["c-kw", words(KEYWORDS.shell)],
    ["c-num", NUM],
    ["c-fn", String.raw`\b[A-Za-z_][\w-]*(?=\s*\(\))`],
  ];
  RULES.sql = [
    ["c-cm", String.raw`--[^\n]*|${BLOCK_COMMENT}`],
    ["c-str", SQ],
    ["c-kw", words(KEYWORDS.sql)],
    ["c-num", NUM],
    ["c-num", words(LITERALS)],
    ["c-fn", CALL],
  ];
  RULES.ini = [
    ["c-cm", String.raw`^[ \t]*[;#][^\n]*`],
    ["c-tag", String.raw`^[ \t]*\[[^\]\n]+\]`],
    ["c-attr", String.raw`^[ \t]*[\w.-]+(?=[ \t]*[=:])`],
    ["c-str", `${DQ}|${SQ}`],
    ["c-num", NUM],
    ["c-num", words("true false yes no on off null")],
  ];
  RULES.env = [
    ["c-kw", String.raw`^[ \t]*export(?=[ \t]+[A-Za-z_][\w.-]*[ \t]*=)`],
    ["c-attr", String.raw`(?<=^[ \t]*(?:export[ \t]+)?)[A-Za-z_][\w.-]*(?=[ \t]*=)`],
    ["c-str", `${DQ}|${SQ}`],
    ["c-cm", String.raw`#[^\n]*`],
  ];
  RULES.dockerfile = [
    ["c-cm", String.raw`^[ \t]*#[^\n]*`],
    ["c-kw", String.raw`^[ \t]*${words("ADD ARG CMD COPY ENTRYPOINT ENV EXPOSE FROM HEALTHCHECK LABEL MAINTAINER ONBUILD RUN SHELL STOPSIGNAL USER VOLUME WORKDIR")}(?=[ \t])`],
    ["c-str", `${DQ}|${SQ}`],
  ];
  RULES.css = [
    ["c-cm", `${BLOCK_COMMENT}|${LINE_COMMENT}`],
    ["c-str", `${DQ}|${SQ}`],
    ["c-kw", String.raw`@[\w-]+`],
    ["c-num", String.raw`#[0-9a-fA-F]{3,8}\b`],
    ["c-num", String.raw`-?\b\d[\d.]*(?:px|em|rem|%|vh|vw|vmin|vmax|ch|s|ms|deg|fr)?`],
    ["c-var", String.raw`(?:--|\$)[\w-]+`],
    ["c-attr", String.raw`[\w-]+(?=\s*:(?!:)(?=[^{}]*[;}]))`],
    ["c-fn", String.raw`[\w-]+(?=\()`],
    ["c-tag", String.raw`[.#][A-Za-z_][\w-]*|::?[A-Za-z-]+(?=[\s,{:)>+~]|$)`],
  ];
  RULES.html = [
    ["c-cm", String.raw`<!--[\s\S]*?-->`],
    ["c-attr", String.raw`<![A-Za-z][^>]*>`],
    ["c-str", String.raw`"[^"]*"|'[^']*'`],
    ["c-tag", String.raw`<\/?[A-Za-z][\w:-]*|\/?>`],
    ["c-attr", String.raw`[\w:@.-]+(?==)`],
    ["c-var", String.raw`&[#\w]+;`],
  ];

  const EXTENSIONS = {
    js: "js", mjs: "js", cjs: "js", jsx: "js", ts: "ts", tsx: "ts",
    py: "python", java: "java", kt: "kotlin", kts: "kotlin",
    swift: "swift", cs: "csharp", dart: "dart", go: "go", rs: "rust",
    c: "c", cpp: "c", cc: "c", cxx: "c", h: "c", hpp: "c",
    php: "php", rb: "ruby", lua: "lua",
    sh: "shell", bash: "shell", zsh: "shell", fish: "shell", ps1: "shell",
    sql: "sql", graphql: "graphql", gql: "graphql", proto: "proto",
    ini: "ini", env: "env", conf: "ini", cfg: "ini", properties: "ini", editorconfig: "ini",
    dockerfile: "dockerfile", mk: "makefile", diff: "diff", patch: "diff", log: "log",
    css: "css", scss: "css", less: "css",
    html: "html", htm: "html", xml: "html", vue: "html", svelte: "html",
  };

  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const compiled = new Map();

  function scanner(lang) {
    if (!compiled.has(lang)) {
      const rules = RULES[lang];
      const flags = lang === "sql" || lang === "dockerfile" ? "gmi" : "gm";
      compiled.set(lang, { classes: rules.map(([name]) => name), re: new RegExp(rules.map(([, p]) => `(${p})`).join("|"), flags) });
    }
    return compiled.get(lang);
  }

  function tokenizeLang(lang, src) {
    const { classes, re } = scanner(lang);
    const out = [];
    let last = 0;
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(src))) {
      if (match[0] === "") {
        re.lastIndex++;
        continue;
      }
      if (match.index > last) out.push({ cls: null, text: src.slice(last, match.index) });
      const group = match.findIndex((value, index) => index > 0 && value !== undefined) - 1;
      out.push({ cls: classes[group], text: match[0] });
      last = match.index + match[0].length;
    }
    if (last < src.length) out.push({ cls: null, text: src.slice(last) });
    return out;
  }

  // <style> and <script> bodies inside HTML use the CSS and JavaScript rules.
  function tokenizeHtml(src) {
    const embedded = /(<(style|script)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi;
    const out = [];
    let last = 0;
    let match;
    while ((match = embedded.exec(src))) {
      const [, open, tag, body, close] = match;
      out.push(
        ...tokenizeLang("html", src.slice(last, match.index)),
        ...tokenizeLang("html", open),
        ...tokenizeLang(tag.toLowerCase() === "style" ? "css" : "js", body),
        ...tokenizeLang("html", close),
      );
      last = match.index + match[0].length;
    }
    out.push(...tokenizeLang("html", src.slice(last)));
    return out;
  }

  function tokenize(ext, src) {
    const text = String(src ?? "");
    const lang = EXTENSIONS[String(ext).toLowerCase()];
    if (!lang) return text ? [{ cls: null, text }] : [];
    return lang === "html" ? tokenizeHtml(text) : tokenizeLang(lang, text);
  }

  function highlight(ext, src) {
    return tokenize(ext, src)
      .map((t) => (t.cls ? `<span class="${t.cls}">${esc(t.text)}</span>` : esc(t.text)))
      .join("");
  }

  globalThis.codeHighlight = { highlight, tokenize, EXTENSIONS };
})();
