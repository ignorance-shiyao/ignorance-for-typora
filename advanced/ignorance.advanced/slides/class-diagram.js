// Built-in class diagram renderer for slides: parses a practical subset of
// Mermaid `classDiagram` (classes, stereotypes, fields/methods, UML relations
// and labels) and emits an SVG string using the slide theme palette.
import { palette, esc, textWidth, mix } from "./colors.js";

const ID = "[A-Za-z0-9_\\u4e00-\\u9fff-]+";
const HEAD = /^classDiagram$/i;
const DIR = /^direction\s+(LR|TB|TD)$/i;
const CLASS_BLOCK = new RegExp(`^class\\s+(${ID})\\s*\\{$`);
const CLASS_EMPTY = new RegExp(`^class\\s+(${ID})\\s*\\{\\s*\\}$`);
const CLASS_BARE = new RegExp(`^class\\s+(${ID})$`);
const STEREO_INLINE = new RegExp(`^<<([^>]+)>>\\s+(${ID})$`);
const STEREO_ONLY = /^<<([^>]+)>>$/;
const MEMBER_LINE = new RegExp(`^(${ID})\\s*:\\s*(.+)$`);
const RELATION = new RegExp(
  `^(${ID})\\s*(?:(?:"[^"]*")\\s*)?(<\\|--|--\\|>|<\\|\\.\\.|\\.\\.\\|>|\\*--|--\\*|o--|--o|-->|<--|\\.\\.>|<\\.\\.|--|\\.\\.)\\s*(?:(?:"[^"]*")\\s*)?(${ID})(?:\\s*:\\s*(.+))?$`,
);

function classifyRelation(op) {
  const dashed = op.includes("..");
  if (op === "<|--" || op === "<|..") return { dashed, start: "inherit", end: "none" };
  if (op === "--|>" || op === "..|>") return { dashed, start: "none", end: "inherit" };
  if (op === "*--") return { dashed, start: "compose", end: "none" };
  if (op === "--*") return { dashed, start: "none", end: "compose" };
  if (op === "o--") return { dashed, start: "aggregate", end: "none" };
  if (op === "--o") return { dashed, start: "none", end: "aggregate" };
  if (op === "<--" || op === "<..") return { dashed, start: "arrow", end: "none" };
  if (op === "-->" || op === "..>") return { dashed, start: "none", end: "arrow" };
  return { dashed, start: "none", end: "none" };
}

export function parseClassDiagram(source) {
  const lines = String(source).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("%%"));
  if (!HEAD.test(lines.shift() || "")) throw new Error("这不是类图。");

  let dir = "TD";
  const byName = new Map();
  const classes = [];
  const relations = [];
  let current = null;

  function ensure(name) {
    if (byName.has(name)) return byName.get(name);
    const cls = { name, stereotype: "", fields: [], methods: [] };
    byName.set(name, cls);
    classes.push(cls);
    return cls;
  }

  function addMember(cls, text) {
    const m = STEREO_ONLY.exec(text);
    if (m) {
      cls.stereotype = m[1].trim();
      return;
    }
    if (text.includes("(")) cls.methods.push(text);
    else cls.fields.push(text);
  }

  for (const line of lines) {
    if (current) {
      if (line === "}") {
        current = null;
        continue;
      }
      if (line.includes("{")) throw new Error(`类图不支持嵌套块：${line}`);
      addMember(current, line);
      continue;
    }
    if (line === "}") throw new Error("类图里多出一个 }。");
    if (/^(?:namespace|note)\b/i.test(line)) throw new Error("类图暂不支持 namespace 或 note 块。");
    let m;
    if ((m = DIR.exec(line))) {
      dir = m[1].toUpperCase() === "LR" ? "LR" : "TD";
    } else if ((m = CLASS_EMPTY.exec(line))) {
      ensure(m[1]);
    } else if ((m = CLASS_BLOCK.exec(line))) {
      current = ensure(m[1]);
    } else if ((m = CLASS_BARE.exec(line))) {
      ensure(m[1]);
    } else if ((m = STEREO_INLINE.exec(line))) {
      ensure(m[2]).stereotype = m[1].trim();
    } else if ((m = RELATION.exec(line))) {
      ensure(m[1]);
      ensure(m[3]);
      relations.push({ from: m[1], to: m[3], op: m[2], ...classifyRelation(m[2]), label: (m[4] || "").trim() });
    } else if ((m = MEMBER_LINE.exec(line))) {
      addMember(ensure(m[1]), m[2].trim());
    } else {
      throw new Error(`无法解析类图：${line}`);
    }
  }

  if (current) throw new Error(`类「${current.name}」的 { 未闭合。`);
  if (!classes.length) throw new Error("类图里没有类或关系。");
  return { dir, classes, relations };
}

function assignRanks(classes, relations) {
  const rank = new Map(classes.map((c) => [c.name, 0]));
  const adj = new Map(classes.map((c) => [c.name, []]));
  for (const r of relations) {
    if (r.from !== r.to) adj.get(r.from)?.push(r.to);
  }
  const state = new Map();
  const forward = [];
  function dfs(u) {
    state.set(u, 1);
    for (const v of adj.get(u) || []) {
      const st = state.get(v) || 0;
      if (st !== 1) {
        forward.push([u, v]);
        if (st === 0) dfs(v);
      }
    }
    state.set(u, 2);
  }
  for (const c of classes) if (!state.has(c.name)) dfs(c.name);
  for (let i = 0; i < classes.length; i++) {
    let changed = false;
    for (const [u, v] of forward) {
      if (rank.get(v) < rank.get(u) + 1) {
        rank.set(v, rank.get(u) + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return rank;
}

export function renderClassSvg(source, theme) {
  const c = palette(theme);
  const { dir, classes, relations } = parseClassDiagram(source);
  const lr = dir === "LR";
  const rank = assignRanks(classes, relations);

  const dims = new Map();
  for (const cls of classes) {
    const titleW = textWidth(cls.name, 17);
    const stereoW = cls.stereotype ? textWidth(`<<${cls.stereotype}>>`, 13) : 0;
    const memberW = [...cls.fields, ...cls.methods].reduce((max, line) => Math.max(max, textWidth(line, 14)), 0);
    const w = Math.max(132, Math.ceil(Math.max(titleW, stereoW, memberW) + 32));
    const headH = cls.stereotype ? 54 : 38;
    const fieldsH = cls.fields.length ? cls.fields.length * 20 + 14 : 0;
    const methodsH = cls.methods.length ? cls.methods.length * 20 + 14 : 0;
    dims.set(cls.name, { w, h: headH + fieldsH + methodsH, headH, fieldsH, methodsH });
  }

  const layers = [];
  for (const cls of classes) {
    const r = rank.get(cls.name) || 0;
    (layers[r] ||= []).push(cls);
  }

  const gapMain = lr ? 96 : 74;
  const gapCross = 40;
  const pad = 40;
  const layerMain = layers.map((group) => Math.max(...group.map((cls) => (lr ? dims.get(cls.name).w : dims.get(cls.name).h))));
  const layerCross = layers.map((group) => group.reduce((sum, cls) => sum + (lr ? dims.get(cls.name).h : dims.get(cls.name).w), 0) + (group.length - 1) * gapCross);
  const totalMain = layerMain.reduce((a, b) => a + b, 0) + Math.max(0, layers.length - 1) * gapMain;
  const totalCross = Math.max(...layerCross, 120);

  const pos = new Map();
  let cursor = pad;
  layers.forEach((group, li) => {
    const span = layerMain[li];
    const startCross = pad + (totalCross - layerCross[li]) / 2;
    let cPos = startCross;
    for (const cls of group) {
      const d = dims.get(cls.name);
      if (lr) {
        pos.set(cls.name, { x: cursor + (span - d.w) / 2, y: cPos, ...d });
        cPos += d.h + gapCross;
      } else {
        pos.set(cls.name, { x: cPos, y: cursor + (span - d.h) / 2, ...d });
        cPos += d.w + gapCross;
      }
    }
    cursor += span + gapMain;
  });

  const selfRelations = relations.filter((r) => r.from === r.to);
  const selfRightExtra = selfRelations.length
    ? 52 + Math.ceil(Math.max(0, ...selfRelations.map((r) => (r.label ? textWidth(r.label, 13) / 2 + 12 : 0))))
    : 0;
  const width = Math.ceil((lr ? totalMain + selfRightExtra : totalCross + selfRightExtra) + pad * 2);
  const height = Math.ceil((lr ? totalCross : totalMain) + pad * 2);
  const f = (v) => Math.round(v * 10) / 10;
  const out = [];

  out.push(`<defs>` +
    `<marker id="cd-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1,1.5 L9,5 L1,8.5" fill="none" stroke="${c.line}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></marker>` +
    `<marker id="cd-inherit" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="10" markerHeight="10" orient="auto-start-reverse"><polygon points="1,1.5 11,6 1,10.5" fill="${c.bg}" stroke="${c.line}" stroke-width="1.6"/></marker>` +
    `<marker id="cd-compose" viewBox="0 0 14 10" refX="13" refY="5" markerWidth="11" markerHeight="8" orient="auto-start-reverse"><polygon points="1,5 7,1 13,5 7,9" fill="${c.line}" stroke="${c.line}" stroke-width="1.2"/></marker>` +
    `<marker id="cd-aggregate" viewBox="0 0 14 10" refX="13" refY="5" markerWidth="11" markerHeight="8" orient="auto-start-reverse"><polygon points="1,5 7,1 13,5 7,9" fill="${c.bg}" stroke="${c.line}" stroke-width="1.4"/></marker>` +
    `</defs>`);

  const markerAttr = (kind, attr) => (kind === "none" ? "" : ` ${attr}="url(#cd-${kind})"`);

  // Relations.
  for (const r of relations) {
    const a = pos.get(r.from);
    const b = pos.get(r.to);
    const sameRank = (rank.get(r.from) ?? 0) === (rank.get(r.to) ?? 0);
    let sx;
    let sy;
    let ex;
    let ey;
    let lx;
    let ly;
    let d;
    if (r.from === r.to) {
      sx = a.x + a.w;
      sy = a.y + a.h * 0.32;
      ex = a.x + a.w;
      ey = a.y + a.h * 0.68;
      const ox = sx + 44;
      d = `M${f(sx)},${f(sy)} C${f(ox)},${f(sy - 18)} ${f(ox)},${f(ey + 18)} ${f(ex)},${f(ey)}`;
      lx = ox + 4;
      ly = (sy + ey) / 2;
    } else if (lr && !sameRank) {
      const forward = a.x <= b.x;
      sx = forward ? a.x + a.w : a.x;
      sy = a.y + a.h / 2;
      ex = forward ? b.x : b.x + b.w;
      ey = b.y + b.h / 2;
      const mx = (sx + ex) / 2;
      d = `M${f(sx)},${f(sy)} C${f(mx)},${f(sy)} ${f(mx)},${f(ey)} ${f(ex)},${f(ey)}`;
    } else if (!lr && !sameRank) {
      const forward = a.y <= b.y;
      sx = a.x + a.w / 2;
      sy = forward ? a.y + a.h : a.y;
      ex = b.x + b.w / 2;
      ey = forward ? b.y : b.y + b.h;
      const my = (sy + ey) / 2;
      d = `M${f(sx)},${f(sy)} C${f(sx)},${f(my)} ${f(ex)},${f(my)} ${f(ex)},${f(ey)}`;
    } else {
      const forward = a.x <= b.x;
      sx = forward ? a.x + a.w : a.x;
      sy = a.y + a.h / 2;
      ex = forward ? b.x : b.x + b.w;
      ey = b.y + b.h / 2;
      d = `M${f(sx)},${f(sy)} L${f(ex)},${f(ey)}`;
    }
    const dash = r.dashed ? ` stroke-dasharray="6 5"` : "";
    out.push(`<path d="${d}" fill="none" stroke="${c.line}" stroke-width="1.8"${dash}${markerAttr(r.start, "marker-start")}${markerAttr(r.end, "marker-end")}/>`);
    if (r.label) {
      lx ??= (sx + ex) / 2;
      ly ??= (sy + ey) / 2 - 6;
      const lw = Math.ceil(textWidth(r.label, 13) + 12);
      out.push(`<rect x="${f(lx - lw / 2)}" y="${f(ly - 10)}" width="${lw}" height="18" rx="4" fill="${c.bg}" opacity="0.92"/>`);
      out.push(`<text x="${f(lx)}" y="${f(ly + 3)}" font-size="13" fill="${c.muted}" text-anchor="middle">${esc(r.label)}</text>`);
    }
  }

  // Class boxes.
  const headBg = mix(c.bg, c.accent, c.dark ? 0.18 : 0.08);
  const stroke = mix(c.border, c.accent, 0.45);
  for (const cls of classes) {
    const p = pos.get(cls.name);
    out.push(`<rect x="${f(p.x)}" y="${f(p.y)}" width="${p.w}" height="${p.h}" rx="10" fill="${c.bg}" stroke="${stroke}" stroke-width="1.8"/>`);
    out.push(`<path d="M${f(p.x + 10)},${f(p.y)} H${f(p.x + p.w - 10)} Q${f(p.x + p.w)},${f(p.y)} ${f(p.x + p.w)},${f(p.y + 10)} V${f(p.y + p.headH)} H${f(p.x)} V${f(p.y + 10)} Q${f(p.x)},${f(p.y)} ${f(p.x + 10)},${f(p.y)} Z" fill="${headBg}"/>`);
    if (cls.stereotype) {
      out.push(`<text x="${f(p.x + p.w / 2)}" y="${f(p.y + 19)}" font-size="12" fill="${c.muted}" text-anchor="middle">${esc(`<<${cls.stereotype}>>`)}</text>`);
      out.push(`<text x="${f(p.x + p.w / 2)}" y="${f(p.y + 41)}" font-size="17" font-weight="600" fill="${c.fg}" text-anchor="middle">${esc(cls.name)}</text>`);
    } else {
      out.push(`<text x="${f(p.x + p.w / 2)}" y="${f(p.y + 25)}" font-size="17" font-weight="600" fill="${c.fg}" text-anchor="middle">${esc(cls.name)}</text>`);
    }
    let y = p.y + p.headH;
    if (cls.fields.length) {
      out.push(`<line x1="${f(p.x)}" y1="${f(y)}" x2="${f(p.x + p.w)}" y2="${f(y)}" stroke="${c.border}" stroke-width="1"/>`);
      cls.fields.forEach((line, idx) => {
        out.push(`<text x="${f(p.x + 14)}" y="${f(y + 20 + idx * 20)}" font-size="14" fill="${c.fg}">${esc(line)}</text>`);
      });
      y += p.fieldsH;
    }
    if (cls.methods.length) {
      out.push(`<line x1="${f(p.x)}" y1="${f(y)}" x2="${f(p.x + p.w)}" y2="${f(y)}" stroke="${c.border}" stroke-width="1"/>`);
      cls.methods.forEach((line, idx) => {
        out.push(`<text x="${f(p.x + 14)}" y="${f(y + 20 + idx * 20)}" font-size="14" fill="${c.muted}">${esc(line)}</text>`);
      });
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" font-family="${esc(c.font)}">${out.join("")}</svg>`;
}
