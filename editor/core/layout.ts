// ブロックの配置計算 (大きさ・位置・形) -> Scene。画面にも ImageMagick にも依存しない。
import type { Arg, Blk, BlockDef, Cat, Part, Script, Shape } from "./model.ts";
import { canFold, foldsBelow, isFolded, isGlobalScript, noBelow } from "./model.ts";
import type { Hit, Scene } from "./scene.ts";
import { newScene } from "./scene.ts";
import { DEFAULT_THEME, onBlack, textOn, typeColor } from "./theme.ts";
import type { Theme } from "./theme.ts";

export type Measurer = (s: string, size: number, bold?: boolean) => number;

// 文字幅の見積もり (テスト用)。エディタ本体では、実際の描画から測った幅を渡す。
export const estimateWidth: Measurer = (s, size, bold) => {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x2e80 || (c >= 0xff00 && c <= 0xffef)) w += size;
    else if (ch === " ") w += size * 0.3;
    else if (/[0-9]/.test(ch)) w += size * 0.56;
    else if (/[il.,:;'|!]/.test(ch)) w += size * 0.3;
    else if (/[mwMW]/.test(ch)) w += size * 0.85;
    else w += size * 0.58;
  }
  return w * (bold ? 1.05 : 1);
};

export function shade(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * f))).toString(16).padStart(2, "0");
  return `#${c((n >> 16) & 255)}${c((n >> 8) & 255)}${c(n & 255)}`;
}

const K = {
  font: 14, small: 11, padX: 12, gap: 6, rowMin: 36, slotH: 24, slotPad: 8, slotMinW: 26,
  arm: 16, mouthMin: 28, botH: 22, labelRow: 30, hatTop: 14, swatch: 18, r: 5, plateR: 8, slotR: 6, valueR: 8, point: 9, nx: 16, nw: 24, nd: 4,
};

export interface LayoutCtx {
  defs: Record<string, BlockDef>;
  measure: Measurer;
  errors?: Map<string, string>; // ブロックID -> エラーメッセージ (その場で表示する)
  theme?: Theme; // 色の設定 (なければ標準)
  dark?: boolean; // 暗い画面。ブロックの中は黒に近い色で、種類の色は枠線だけに使う
  zoom?: number; // 表示の倍率。小さくしたときも、枠線の色が見える太さにする (dark のときだけ)
  lineVar?: string; // 枠線の太さを、CSS の変数にまかせる。倍率が変わっても、絵を作り直さずにすむ (dark のときだけ)
  foldMarks?: boolean; // 折りたたみの印 (▾) を、いちばん外側のブロックの左に出す
  globalTitle?: boolean; // 直に置いた変数の塊の上に「グローバル変数」と出す
}

interface PartM { part: Part; w: number; h: number; sub?: BM; text?: string; color?: string }
interface MouthM { note?: string; blocks: BM[]; h: number; w: number; label?: { parts: PartM[]; w: number } }
interface BM {
  b: Blk; def: BlockDef; w: number; h: number;
  top: number; rowH: number; padL: number; parts: PartM[]; mouths: MouthM[];
}

const headOf = (d: BlockDef, b: Blk): Part[] => (typeof d.head === "function" ? d.head(b) : d.head);
const isReporter = (s: Shape) => s === "reporter" || s === "bool";
const litOf = (b: Blk, name: string) => {
  const a = b.args[name] as Arg | undefined;
  return a && "lit" in a ? a.lit : "";
};

// 0xRRGGBB か 0xRRGGBBAA と書いてあれば、その色
export const colorOf = (t: string): string | undefined => /^\s*0x([0-9a-f]{6}(?:[0-9a-f]{2})?)\s*$/i.exec(t.replace(/'/g, ""))?.[1].replace(/^/, "#");
// ブロックとその中身の数 (値のブロックは数えない)
const countBlocks = (list: Blk[]): number => list.reduce((n, b) => n + 1 + Object.values(b.bodies ?? {}).reduce((m, l) => m + countBlocks(l), 0), 0);
const foldNote = (list: Blk[]) => `… ${countBlocks(list)} 個`;

function measureParts(ctx: LayoutCtx, b: Blk, parts: Part[], cache: Map<string, BM>): { pms: PartM[]; w: number; h: number } {
  const pms: PartM[] = parts.map((p): PartM => {
    switch (p.k) {
      case "label": return { part: p, w: ctx.measure(p.s, K.font), h: 18, text: p.s };
      case "name": {
        const t = litOf(b, p.name); // 空欄は仮の文字を出さず、空の丸にする
        return { part: p, w: Math.max(K.slotMinW, ctx.measure(t, K.font, true) + 16), h: K.slotH, text: t };
      }
      case "type": {
        const t = litOf(b, p.name);
        return { part: p, w: Math.max(K.slotMinW, ctx.measure(t, K.small, true) + 14), h: 20, text: t };
      }
      case "in": {
        const a = b.args[p.name];
        if (a && "blk" in a) {
          const sub = measureBlock(ctx, a.blk, cache);
          return { part: p, w: sub.w, h: sub.h, sub };
        }
        const t = a && "lit" in a ? a.lit : "";
        const color = /color/i.test(p.name) ? colorOf(t) : undefined;
        const extra = p.exp === "bool" ? 12 : color ? K.swatch : 0;
        return { part: p, w: Math.max(K.slotMinW + extra, ctx.measure(t, K.font) + K.slotPad * 2 + extra), h: K.slotH, text: t, color };
      }
    }
  });
  const w = pms.reduce((s, p) => s + p.w, 0) + K.gap * Math.max(0, pms.length - 1);
  const h = pms.reduce((m, p) => Math.max(m, p.h), 0);
  return { pms, w, h };
}

function measureBlock(ctx: LayoutCtx, b: Blk, cache: Map<string, BM>): BM {
  const hit = cache.get(b.id);
  if (hit) return hit;
  const def = ctx.defs[b.def];
  if (!def) throw new Error(`未定義のブロック: ${b.def}`);
  const { pms, w: pw, h: ph } = measureParts(ctx, b, headOf(def, b), cache);
  let bm: BM;
  if (isReporter(def.shape)) {
    const rowH = Math.max(26, ph + 8);
    const padL = def.shape === "bool" ? K.point + 5 : 9;
    bm = { b, def, w: padL * 2 + pw, h: rowH, top: 0, rowH, padL, parts: pms, mouths: [] };
  } else {
    const rowH = Math.max(K.rowMin, ph + 12);
    const top = def.shape === "hat" && !def.plate ? K.hatTop : 0;
    const minW = def.plate ? 90 : def.shape === "hat" ? 150 : def.shape === "c" ? 90 : 56;
    let w = Math.max(minW, K.padX * 2 + pw);
    const mouths: MouthM[] = [];
    let h = top + rowH;
    if (def.shape === "c" || (def.shape === "hat" && def.mouths)) {
      const all = Object.values(b.bodies ?? {}).flat();
      if (isFolded(b) && all.length) { // 口を 1 つだけ残して、中身の数を書く
        const note = foldNote(all), mw = ctx.measure(note, K.small) + 16;
        mouths.push({ note, blocks: [], h: K.mouthMin, w: mw });
        h += K.mouthMin;
        w = Math.max(w, K.arm + mw + 12);
      } else (def.mouths ?? [{}]).forEach((md, i) => {
        const blocks = (b.bodies?.[`body${i}`] ?? []).map((c) => measureBlock(ctx, c, cache));
        const mh = blocks.length ? blocks.reduce((s, c) => s + c.h, 0) : K.mouthMin;
        const mw = blocks.reduce((m, c) => Math.max(m, c.w), 0);
        let label: MouthM["label"];
        if (md.label) {
          const lm = measureParts(ctx, b, md.label, cache);
          label = { parts: lm.pms, w: lm.w };
          h += K.labelRow;
          w = Math.max(w, K.padX * 2 + lm.w);
        }
        mouths.push({ blocks, h: mh, w: mw, label });
        h += mh;
        w = Math.max(w, K.arm + mw + 12);
      });
      h += K.botH;
    }
    bm = { b, def, w, h, top, rowH, padL: K.padX, parts: pms, mouths };
  }
  cache.set(b.id, bm);
  return bm;
}

// ---- 形 ----
function stackPath(bm: BM, ox: number, oy: number): string {
  const { w, h, top, rowH, def } = bm;
  const r = def.plate ? K.plateR : K.r, { nx, nw, nd } = K;
  const X = (x: number) => ox + x, Y = (y: number) => oy + y;
  const P = (x: number, y: number) => `${X(x)} ${Y(y)}`;
  const arc = (x: number, y: number) => `A ${r} ${r} 0 0 1 ${P(x, y)}`;
  const p: string[] = [];
  if (def.plate) p.push(`M ${P(0, r)}`, arc(r, 0), `H ${X(w - r)}`, arc(w, r)); // 上にも下にもつながらない板
  else if (def.shape === "hat") {
    p.push(`M ${P(0, top)}`);
    p.push(`C ${P(10, 4)} ${P(30, 0)} ${P(56, 0)} C ${P(82, 0)} ${P(102, 4)} ${P(112, top)}`); // 低い山
    p.push(`H ${X(w - r)}`, arc(w, top + r));
  } else {
    p.push(`M ${P(0, r)}`, arc(r, 0));
    p.push(`H ${X(nx)} L ${P(nx + 4, nd)} H ${X(nx + nw - 4)} L ${P(nx + nw, 0)} H ${X(w - r)}`, arc(w, r));
  }
  const tabLeft = (y: number, x0: number, end = x0) => // 右から左へ進む辺に、下へ出っ張る「つめ」をつける
    `H ${X(x0 + nx + nw)} L ${P(x0 + nx + nw - 4, y + nd)} H ${X(x0 + nx + 4)} L ${P(x0 + nx, y)} H ${X(end)}`;
  if (def.shape === "c" || (def.shape === "hat" && def.mouths)) {
    let y = top + rowH;
    p.push(`V ${Y(y)}`);
    bm.mouths.forEach((m, i) => {
      if (i > 0 && m.label) {
        y += K.labelRow;
        p.push(`V ${Y(y)}`);
      }
      p.push(tabLeft(y, K.arm), `V ${Y(y + m.h)}`, `H ${X(w)}`);
      y += m.h;
    });
  }
  p.push(`V ${Y(h - r)}`, arc(w - r, h));
  p.push(noBelow(def) ? `H ${X(r)}` : tabLeft(h, 0, r));
  p.push(arc(0, h - r), "Z");
  return p.join(" ");
}
function boxPath(w: number, h: number, ox: number, oy: number, r: number): string { // 角の丸い四角
  const a = (x: number, y: number) => `A ${r} ${r} 0 0 1 ${x} ${y}`;
  return `M ${ox + r} ${oy} H ${ox + w - r} ${a(ox + w, oy + r)} V ${oy + h - r} ${a(ox + w - r, oy + h)} H ${ox + r} ${a(ox, oy + h - r)} V ${oy + r} ${a(ox + r, oy)} Z`;
}
function hexPath(w: number, h: number, ox: number, oy: number): string {
  const r = K.point, m = oy + h / 2; // 左右のとがり。高いブロックでも、横に広がりすぎない
  return `M ${ox + r} ${oy} H ${ox + w - r} L ${ox + w} ${m} L ${ox + w - r} ${oy + h} H ${ox + r} L ${ox} ${m} Z`;
}

// ---- 描画 ----
export const darkLine = (zoom = 1): number => Math.min(8, Math.max(1.5, 1.1 / zoom)); // 暗い画面の、ブロックの枠線の太さ
// 入力欄や説明の色
const LIGHT = { slot: "#ffffff", line: "#0000001f", name: "#1f2937", text: "#111827", note: "#64748b", noteLine: "#94a3b8", fold: "#2563eb" };
// 暗い画面では、ブロックは背景より明るく、入力欄はへこんで見えるように暗くする
const DARK_BLOCK = "#22262e";
const DARK: typeof LIGHT = { slot: "#0d0f12", line: "#4a5260", name: "#f3f4f6", text: "#e6e9ee", note: "#a3abb9", noteLine: "#5b6472", fold: "#8ab4ff" };
function drawBlock(ctx: LayoutCtx, bm: BM, x: number, y: number, sc: Scene, cache: Map<string, BM>, off = false): void {
  const { def, b } = bm;
  off ||= b.extra?.disabled === true; // 無効にしたブロックは、中身も灰色
  const theme = ctx.theme ?? DEFAULT_THEME;
  const color = off ? "#94a3b8" : theme.cats[def.cat];
  const fill = ctx.dark ? DARK_BLOCK : color;
  const fg = ctx.dark ? (off ? "#8f98a7" : "#ffffff") : textOn(color);
  const stroke = ctx.dark ? (off ? "#5b6472" : onBlack(color)) : shade(color, 0.84);
  const sw = !ctx.dark ? 1 : ctx.lineVar ? `var(${ctx.lineVar})` : darkLine(ctx.zoom);
  if (isReporter(def.shape)) {
    sc.items.push({ t: "path", d: def.shape === "bool" ? hexPath(bm.w, bm.h, x, y) : boxPath(bm.w, bm.h, x, y, K.valueR), fill, stroke, sw });
  } else {
    sc.items.push({ t: "path", d: stackPath(bm, x, y), fill, stroke, sw });
  }
  sc.hits.push({ id: b.id, kind: "block", x, y, w: bm.w, h: bm.h });

  const cy = y + bm.top + bm.rowH / 2;
  drawParts(ctx, bm.parts, x + bm.padL, cy, b, sc, cache, fg, off);

  let yy = y + bm.top + bm.rowH;
  bm.mouths.forEach((m, i) => {
    if (i > 0 && m.label) {
      drawParts(ctx, m.label.parts, x + K.padX, yy + K.labelRow / 2, b, sc, cache, fg, off);
      yy += K.labelRow;
    }
    if (m.note) { // 折りたたんである。中には何も入れられない
      sc.items.push({ t: "text", x: x + K.arm + 10, y: yy + m.h / 2 + 4, s: m.note, size: K.small, fill: (ctx.dark ? DARK : LIGHT).note });
      sc.hits.push({ id: `${b.id}:fold`, kind: "fold", x: x + K.arm, y: yy, w: bm.w - K.arm, h: m.h });
    } else sc.hits.push({ id: `${b.id}:body${i}`, kind: "mouth", x: x + K.arm, y: yy, w: bm.w - K.arm, h: m.h });
    let cyy = yy;
    for (const c of m.blocks) {
      drawBlock(ctx, c, x + K.arm, cyy, sc, cache, off);
      cyy += c.h;
    }
    yy += m.h;
  });
}

function drawParts(ctx: LayoutCtx, pms: PartM[], x0: number, cy: number, b: Blk, sc: Scene, cache: Map<string, BM>, fg: string, off = false): void {
  const theme = ctx.theme ?? DEFAULT_THEME, c = ctx.dark ? DARK : LIGHT;
  let x = x0;
  for (const pm of pms) {
    const p = pm.part;
    const top = cy - pm.h / 2;
    if (p.k === "label") {
      sc.items.push({ t: "text", x, y: cy + 5, s: p.s, size: K.font, fill: fg });
    } else if (p.k === "name") {
      sc.items.push({ t: "path", d: boxPath(pm.w, pm.h, x, top, K.slotR), fill: c.slot, stroke: c.line, sw: 1 });
      sc.items.push({ t: "text", x: x + 8, y: cy + 5, s: pm.text ?? "", size: K.font, fill: c.name, bold: true });
      sc.hits.push({ id: `${b.id}:${p.name}`, kind: "field", x, y: top, w: pm.w, h: pm.h });
    } else if (p.k === "type") {
      const tc = off ? "#64748b" : typeColor(theme, pm.text ?? "");
      const pale = !ctx.dark && textOn(tc) !== "#ffffff"; // 明るい型の色は、白の上では読めないので、地の色に使う
      sc.items.push({ t: "path", d: boxPath(pm.w, pm.h, x, top, 5), fill: pale ? tc : c.slot, stroke: c.line, sw: 1 });
      sc.items.push({ t: "text", x: x + 7, y: cy + 4, s: pm.text ?? "", size: K.small, fill: ctx.dark ? onBlack(tc, 0.36) : pale ? textOn(tc) : tc, bold: true });
      sc.hits.push({ id: `${b.id}:${p.name}`, kind: "field", x, y: top, w: pm.w, h: pm.h });
    } else if (pm.sub) {
      drawBlock(ctx, pm.sub, x, top, sc, cache, off);
    } else {
      const bool = p.exp === "bool";
      sc.items.push({ t: "path", d: bool ? hexPath(pm.w, pm.h, x, top) : boxPath(pm.w, pm.h, x, top, K.slotR), fill: c.slot, stroke: c.line, sw: 1 });
      if (pm.color) sc.items.push({ t: "path", d: boxPath(14, 14, x + 6, cy - 7, 4), fill: pm.color, stroke: ctx.dark ? "#ffffff55" : "#00000055", sw: 1 }); // 色の見本
      if (pm.text) sc.items.push({ t: "text", x: x + K.slotPad + (bool ? 6 : pm.color ? K.swatch - 1 : 0), y: cy + 5, s: pm.text, size: K.font, fill: c.text });
      sc.hits.push({ id: `${b.id}:${p.name}`, kind: "slot", x, y: top, w: pm.w, h: pm.h });
    }
    x += pm.w + K.gap;
  }
}

export function drawStack(ctx: LayoutCtx, blocks: Blk[], x: number, y: number, sc: Scene, cache = new Map<string, BM>()): number {
  let yy = y;
  for (const b of blocks) {
    const bm = measureBlock(ctx, b, cache);
    drawBlock(ctx, bm, x, yy, sc, cache);
    yy += bm.h;
  }
  return yy - y;
}

// 折りたたみで隠れているブロックなら、それを隠しているブロックの ID
function hiddenIn(scripts: Script[], id: string): string | undefined {
  const has = (b: Blk): boolean => b.id === id || Object.values(b.args).some((a) => !!a && "blk" in a && has(a.blk)) || Object.values(b.bodies ?? {}).some((l) => l.some(has));
  const inside = (list: Blk[]): string | undefined => {
    const b = list.find(has);
    return !b || b.id === id ? undefined : isFolded(b) ? b.id : Object.values(b.bodies ?? {}).map(inside).find(Boolean);
  };
  const s = scripts.find((x) => x.blocks.some(has));
  return s && (isFolded(s.blocks[0]) ? s.blocks[0].id : inside(s.blocks));
}

// 「グローバル変数」の見出しを出す塊か。無効にしたブロックは、変換と同じで、ないものとして見る
export const GLOBAL_TITLE_H = 26;
export function isGlobalVars(s: Script): boolean {
  const off = (b: Blk) => b.extra?.disabled === true;
  if (!s.blocks[0] || off(s.blocks[0])) return false;
  const on = s.blocks.filter((b) => !off(b));
  return isGlobalScript(on) && on.some((b) => b.def !== "cpp_comment");
}

// 置き場全体 (複数のスクリプト) を配置する
export function layoutScripts(ctx: LayoutCtx, scripts: Script[]): Scene {
  const sc = newScene();
  const cache = new Map<string, BM>(), c = ctx.dark ? DARK : LIGHT;
  for (const s of scripts) {
    const first = s.blocks[0], fd = first && ctx.defs[first.def];
    const shut = !!fd && foldsBelow(fd) && isFolded(first) && s.blocks.length > 1; // 帽子の下を隠す
    const shown = shut ? [first] : s.blocks;
    let h = drawStack(ctx, shown, s.x, s.y, sc, cache);
    const w = shown.reduce((m, b) => Math.max(m, measureBlock(ctx, b, cache).w), 0);
    if (shut) {
      const note = foldNote(s.blocks.slice(1)), nw = ctx.measure(note, K.small) + 20;
      sc.items.push({ t: "path", d: boxPath(nw, 20, s.x + 8, s.y + h + 4, 6), fill: c.slot, stroke: c.noteLine, sw: 1 }, { t: "text", x: s.x + 18, y: s.y + h + 18, s: note, size: K.small, fill: c.note });
      sc.hits.push({ id: `${first.id}:fold`, kind: "fold", x: s.x + 8, y: s.y + h + 4, w: nw, h: 20 });
      h += 26;
    }
    if (ctx.globalTitle && isGlobalVars(s)) sc.items.push({ t: "text", x: s.x + 2, y: s.y - 9, s: "グローバル変数", size: 16, fill: textOn((ctx.theme ?? DEFAULT_THEME).background) });
    if (ctx.foldMarks && canFold(fd) && (foldsBelow(fd!) ? s.blocks.length > 1 : countBlocks([first]) > 1)) {
      const y = s.y + (foldsBelow(fd!) ? K.hatTop : 0) + K.rowMin / 2;
      const tx = s.x - 13; // 三角の真ん中。閉じていれば右向き、開いていれば下向き
      sc.items.push({ t: "path", d: isFolded(first) ? `M ${tx - 4} ${y - 6} L ${tx + 5} ${y} L ${tx - 4} ${y + 6} Z` : `M ${tx - 6} ${y - 4} L ${tx + 6} ${y - 4} L ${tx} ${y + 5} Z`, fill: isFolded(first) ? c.fold : "#94a3b8" });
      sc.hits.push({ id: `${first.id}:fold`, kind: "fold", x: s.x - 22, y: y - 12, w: 20, h: 24 });
    }
    sc.hits.push({ id: s.id, kind: "block", x: s.x, y: s.y, w, h });
  }
  drawErrors(ctx, sc, scripts);
  for (const q of sc.hits) {
    sc.w = Math.max(sc.w, q.x + q.w + 40);
    sc.h = Math.max(sc.h, q.y + q.h + 60);
  }
  return sc;
}

// ブロックの時点で分かるエラーは、その場に赤い枠とメッセージで出す
export function drawErrors(ctx: LayoutCtx, sc: Scene, scripts: Script[]): void {
  for (const [id, msg] of ctx.errors ?? []) {
    const h = sc.hits.find((q) => q.id === id && q.kind === "block") ?? sc.hits.find((q) => q.id === hiddenIn(scripts, id) && q.kind === "block"); // 折りたたんだ中なら、外側に出す
    if (!h) continue;
    drawError(h, msg);
  }
  function drawError(h: Hit, msg: string) {
    sc.items.push({ t: "path", d: `M ${h.x - 2} ${h.y - 2} H ${h.x + h.w + 2} V ${h.y + h.h + 2} H ${h.x - 2} Z`, fill: "none", stroke: "#dc2626", sw: 3 });
    // 長いメッセージは折り返す
    const lines: string[] = [];
    let cur = "";
    for (const ch of msg) { if (cur && ctx.measure(cur + ch, 12) > 420) { lines.push(cur); cur = ch; } else cur += ch; }
    if (cur) lines.push(cur);
    const tw = Math.max(...lines.map((l) => ctx.measure(l, 12))) + 16, th = lines.length * 17 + 8;
    // C 型のブロックでは、中身の上に重ならないように、見出しの右に出す
    const big = h.h > 60;
    const tx = big ? h.x + h.w + 10 : h.x, ty = big ? h.y : h.y + h.h + 8;
    sc.items.push({ t: "path", d: `M ${tx} ${ty} H ${tx + tw} V ${ty + th} H ${tx} Z`, fill: "#fef2f2", stroke: "#dc2626", sw: 1 });
    lines.forEach((l, i) => sc.items.push({ t: "text", x: tx + 8, y: ty + 16 + i * 17, s: l, size: 12, fill: "#991b1b" }));
  }
}
