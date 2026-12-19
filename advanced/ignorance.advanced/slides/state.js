// Built-in state diagram renderer for slides: parses a practical subset of
// Mermaid `stateDiagram` / `stateDiagram-v2` (direction, [*], state aliases,
// state descriptions, labeled transitions, cycles/self-loops) and emits SVG.
import { palette, esc, textWidth, mix } from "./colors.js";

const ID = "[A-Za-z0-9_\\u4e00-\\u9fff-]+";
const HEAD = /^stateDiagram(?:-v2)?$/i;
const DIR = /^direction\s+(LR|TB|TD)$/i;
const ALIAS = new RegExp(`^state\\s+"([^"]+)"\\s+as\\s+(${ID})$`);
const TRANSITION = new RegExp(`^(\\[\\*\\]|${ID})\\s*-->\\s*(\\[\\*\\]|${ID})(?:\\s*:\\s*(.+))?$`);
const DESC = new RegExp(`^(${ID})\\s*:\\s*(.+)$`);
const BARE = new RegExp(`^state\\s+(${ID})$`);

export function parseState(source) {
  const lines = String(source).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("%%"));
  if (!HEAD.test(lines.shift() || "")) throw new Error("这不是状态图。");

  let dir = "TD";
  const byId = new Map();
  const nodes = [];
  const edges = [];

  function ensure(id, kind = "state") {
    if (byId.has(id)) return byId.get(id);
    const node = { id, label: kind === "state" ? id : "", kind, notes: [] };
    byId.set(id, node);
    nodes.push(node);
    return node;
  }

  for (const line of lines) {
    if (line.includes("{") || line.includes("}")) throw new Error("状态图暂不支持复合状态块。");
    if (line === "--") throw new Error("状态图暂不支持并发区域。");
    if (/^note\b/i.test(line)) throw new Error("状态图暂不支持 note 注释块。");
    if (/<<\s*(?:choice|fork|join)\s*>>/i.test(line)) throw new Error("状态图暂不支持分支或汇合伪状态。");
    let m;
    if ((m = DIR.exec(line))) {
      dir = m[1].toUpperCase() === "LR" ? "LR" : "TD";
    } else if ((m = ALIAS.exec(line))) {
      const node = ensure(m[2]);
      node.label = m[1].trim();
    } else if ((m = TRANSITION.exec(line))) {
      const fromId = m[1] === "[*]" ? "__start__" : m[1];
      const toId = m[2] === "[*]" ? "__end__" : m[2];
      ensure(fromId, fromId === "__start__" ? "start" : "state");
      ensure(toId, toId === "__end__" ? "end" : "state");
      edges.push({ from: fromId, to: toId, label: (m[3] || "").trim() });
    } else if ((m = DESC.exec(line))) {
      const node = ensure(m[1]);
      node.notes.push(m[2].trim());
    } else if ((m = BARE.exec(line))) {
      ensure(m[1]);
    } else {
      throw new Error(`无法解析状态图：${line}`);
    }
  }

  if (!nodes.length) throw new Error("状态图里没有状态或转移。");
  return { dir, nodes, edges };
}

function assignLayers(nodes, edges) {
  const rank = new Map(nodes.map((n) => [n.id, 0]));
  const adj = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (e.from !== e.to) adj.get(e.from)?.push(e.to);
  }
  // Break cycles via DFS discovery order, then compute longest-path ranks.
  const state = new Map();
  const forward = [];
  const back = new Set();
  function dfs(u) {
    state.set(u, 1);
    for (const v of adj.get(u) || []) {
      const st = state.get(v) || 0;
      if (st === 1) back.add(`${u}->${v}`);
      else {
        forward.push([u, v]);
        if (st === 0) dfs(v);
      }
    }
    state.set(u, 2);
  }
  for (const n of nodes) if (!state.has(n.id)) dfs(n.id);

  for (let i = 0; i < nodes.length; i++) {
    let changed = false;
    for (const [u, v] of forward) {
      if (rank.get(v) < rank.get(u) + 1) {
        rank.set(v, rank.get(u) + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const maxRank = Math.max(0, ...rank.values());
  if (rank.has("__end__")) rank.set("__end__", Math.max(rank.get("__end__"), maxRank));
  return { rank, back };
}

export function renderStateSvg(source, theme) {
  const c = palette(theme);
  const { dir, nodes, edges } = parseState(source);
  const lr = dir === "LR";
  const { rank, back } = assignLayers(nodes, edges);

  const dims = new Map();
  for (const n of nodes) {
    if (n.kind === "start" || n.kind === "end") {
      dims.set(n.id, { w: 28, h: 28 });
    } else {
      const titleW = textWidth(n.label, 18);
      const noteW = n.notes.length ? Math.max(...n.notes.map((line) => textWidth(line, 14))) : 0;
      const w = Math.max(96, Math.ceil(Math.max(titleW, noteW) + 36));
      const h = n.notes.length ? 42 + n.notes.length * 20 + 10 : 48;
      dims.set(n.id, { w, h });
    }
  }

  const layers = [];
  for (const n of nodes) {
    const r = rank.get(n.id) || 0;
    (layers[r] ||= []).push(n);
  }

  const gapMain = lr ? 88 : 68;
  const gapCross = 36;
  const pad = 42;
  const selfLoops = edges.filter((e) => e.from === e.to);
  const hasBackEdge = edges.some((e) => e.from !== e.to && (back.has(`${e.from}->${e.to}`) || (rank.get(e.to) <= rank.get(e.from))));
  const extraCross = hasBackEdge ? 56 : 0;
  const selfLoopRightExtra = selfLoops.length
    ? 52 + Math.ceil(Math.max(0, ...selfLoops.map((e) => (e.label ? textWidth(e.label, 14) / 2 + 12 : 0))))
    : 0;

  const layerMain = layers.map((group) => Math.max(...group.map((n) => (lr ? dims.get(n.id).w : dims.get(n.id).h))));
  const layerCross = layers.map((group) => group.reduce((sum, n) => sum + (lr ? dims.get(n.id).h : dims.get(n.id).w), 0) + (group.length - 1) * gapCross);
  const totalMain = layerMain.reduce((a, b) => a + b, 0) + Math.max(0, layers.length - 1) * gapMain;
  const totalCross = Math.max(...layerCross, 80);

  const pos = new Map();
  let cursor = pad;
  layers.forEach((group, li) => {
    const span = layerMain[li];
    const startCross = pad + (totalCross - layerCross[li]) / 2;
    let cPos = startCross;
    for (const n of group) {
      const { w, h } = dims.get(n.id);
      if (lr) {
        pos.set(n.id, { x: cursor + (span - w) / 2, y: cPos, w, h });
        cPos += h + gapCross;
      } else {
        pos.set(n.id, { x: cPos, y: cursor + (span - h) / 2, w, h });
        cPos += w + gapCross;
      }
    }
    cursor += span + gapMain;
  });

  const width = Math.ceil((lr ? totalMain + selfLoopRightExtra : totalCross + Math.max(extraCross, selfLoopRightExtra)) + pad * 2);
  const height = Math.ceil((lr ? totalCross + extraCross : totalMain) + pad * 2);
  const f = (v) => Math.round(v * 10) / 10;
  const out = [];

  out.push(`<defs><marker id="st-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,1.5 L9,5 L0,8.5 z" fill="${c.line}"/></marker></defs>`);

  // Draw transitions.
  let backIndex = 0;
  for (const e of edges) {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    let d;
    let lx;
    let ly;
    if (e.from === e.to) {
      const sx = a.x + a.w;
      const sy = a.y + a.h * 0.35;
      const ex = a.x + a.w;
      const ey = a.y + a.h * 0.68;
      const ox = sx + 44;
      d = `M${f(sx)},${f(sy)} C${f(ox)},${f(sy - 18)} ${f(ox)},${f(ey + 18)} ${f(ex)},${f(ey)}`;
      lx = ox + 4;
      ly = (sy + ey) / 2;
    } else {
      const backward = (rank.get(e.to) ?? 0) <= (rank.get(e.from) ?? 0);
      if (lr) {
        if (!backward) {
          const sx = a.x + a.w;
          const sy = a.y + a.h / 2;
          const ex = b.x;
          const ey = b.y + b.h / 2;
          const mx = (sx + ex) / 2;
          d = `M${f(sx)},${f(sy)} C${f(mx)},${f(sy)} ${f(mx)},${f(ey)} ${f(ex)},${f(ey)}`;
          lx = mx;
          ly = (sy + ey) / 2 - 8;
        } else {
          const sx = a.x + a.w / 2;
          const sy = a.y + a.h;
          const ex = b.x + b.w / 2;
          const ey = b.y + b.h;
          const arcY = Math.max(sy, ey) + 28 + (backIndex++ % 3) * 18;
          d = `M${f(sx)},${f(sy)} C${f(sx)},${f(arcY)} ${f(ex)},${f(arcY)} ${f(ex)},${f(ey)}`;
          lx = (sx + ex) / 2;
          ly = arcY - 6;
        }
      } else if (!backward) {
        const sx = a.x + a.w / 2;
        const sy = a.y + a.h;
        const ex = b.x + b.w / 2;
        const ey = b.y;
        const my = (sy + ey) / 2;
        d = `M${f(sx)},${f(sy)} C${f(sx)},${f(my)} ${f(ex)},${f(my)} ${f(ex)},${f(ey)}`;
        lx = (sx + ex) / 2;
        ly = my - 6;
      } else {
        const sx = a.x + a.w;
        const sy = a.y + a.h / 2;
        const ex = b.x + b.w;
        const ey = b.y + b.h / 2;
        const arcX = Math.max(sx, ex) + 32 + (backIndex++ % 3) * 20;
        d = `M${f(sx)},${f(sy)} C${f(arcX)},${f(sy)} ${f(arcX)},${f(ey)} ${f(ex)},${f(ey)}`;
        lx = arcX - 4;
        ly = (sy + ey) / 2;
      }
    }
    out.push(`<path d="${d}" fill="none" stroke="${c.line}" stroke-width="2" marker-end="url(#st-arrow)"/>`);
    if (e.label) {
      const lw = Math.ceil(textWidth(e.label, 14) + 12);
      out.push(`<rect x="${f(lx - lw / 2)}" y="${f(ly - 11)}" width="${lw}" height="20" rx="5" fill="${c.bg}" opacity="0.92"/>`);
      out.push(`<text x="${f(lx)}" y="${f(ly + 4)}" font-size="14" fill="${c.muted}" text-anchor="middle">${esc(e.label)}</text>`);
    }
  }

  // Draw states.
  const fill = mix(c.bg, c.accent, c.dark ? 0.14 : 0.06);
  const stroke = mix(c.border, c.accent, 0.45);
  for (const n of nodes) {
    const p = pos.get(n.id);
    if (n.kind === "start") {
      out.push(`<circle cx="${f(p.x + p.w / 2)}" cy="${f(p.y + p.h / 2)}" r="10" fill="${c.accent}"/>`);
    } else if (n.kind === "end") {
      const cx = f(p.x + p.w / 2);
      const cy = f(p.y + p.h / 2);
      out.push(`<circle cx="${cx}" cy="${cy}" r="12" fill="${c.bg}" stroke="${c.accent}" stroke-width="2.5"/>`);
      out.push(`<circle cx="${cx}" cy="${cy}" r="6.5" fill="${c.accent}"/>`);
    } else {
      out.push(`<rect x="${f(p.x)}" y="${f(p.y)}" width="${p.w}" height="${p.h}" rx="12" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/>`);
      if (n.notes.length) {
        out.push(`<text x="${f(p.x + p.w / 2)}" y="${f(p.y + 25)}" font-size="17" font-weight="600" fill="${c.fg}" text-anchor="middle">${esc(n.label)}</text>`);
        out.push(`<line x1="${f(p.x + 12)}" y1="${f(p.y + 36)}" x2="${f(p.x + p.w - 12)}" y2="${f(p.y + 36)}" stroke="${c.border}" stroke-width="1"/>`);
        n.notes.forEach((line, idx) => {
          out.push(`<text x="${f(p.x + p.w / 2)}" y="${f(p.y + 56 + idx * 20)}" font-size="14" fill="${c.muted}" text-anchor="middle">${esc(line)}</text>`);
        });
      } else {
        out.push(`<text x="${f(p.x + p.w / 2)}" y="${f(p.y + p.h / 2 + 6)}" font-size="17" font-weight="500" fill="${c.fg}" text-anchor="middle">${esc(n.label)}</text>`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" font-family="${esc(c.font)}">${out.join("")}</svg>`;
}
