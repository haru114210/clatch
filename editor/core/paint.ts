// costumes のお絵描きのデータと計算 (画面に依存しない)。座標は画像の左上からのピクセル
// 1枚の絵 = レイヤーの重なり (0 番がいちばん下)。レイヤーは「点」「図形」「CSS」の3種類
import type { HitGroup, HitShapeItem } from "./hitbox.ts";
import { normShape } from "./hitbox.ts";

export type Pt = [number, number];
export type Mat = [number, number, number, number, number, number]; // canvas の setTransform と同じ並び (a b c d e f)

// 色は "#rrggbbaa"。"" は「なし」
interface Look { fill: string; stroke: string; sw: number; }
export interface BoxShape extends Look { k: "rect" | "ellipse"; cx: number; cy: number; w: number; h: number; rot: number; } // cx cy は中心、rot はラジアン
export interface PathShape extends Look { k: "path"; pts: Pt[]; closed: boolean; smooth: boolean; }
export type VShape = BoxShape | PathShape;

interface LayerBase { name: string; visible: boolean; opacity: number; }
export interface BitLayer extends LayerBase { kind: "bit"; data: string; } // data は PNG の data URL
export interface VecLayer extends LayerBase { kind: "vec"; shapes: VShape[]; }
export interface CssLayer extends LayerBase { kind: "css"; css: string; w: number; h: number; m: Mat; } // w h は CSS を書いたときの大きさ
export type Layer = BitLayer | VecLayer | CssLayer;
export interface Picture { w: number; h: number; layers: Layer[]; }

export const MAX_SIZE = 4096;
export const MAX_LAYERS = 50;
const n2 = (v: number) => Math.round(v * 100) / 100;
const fin = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
export const clampSize = (v: unknown, d = 1) => Math.min(MAX_SIZE, Math.max(1, Math.round(fin(Number(v), d)) || d));

// ---------- 行列 ----------
export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];
// p のあとに q をする
export const matThen = (p: Mat, q: Mat): Mat => [
  q[0] * p[0] + q[2] * p[1], q[1] * p[0] + q[3] * p[1],
  q[0] * p[2] + q[2] * p[3], q[1] * p[2] + q[3] * p[3],
  q[0] * p[4] + q[2] * p[5] + q[4], q[1] * p[4] + q[3] * p[5] + q[5],
];
export const matInv = (m: Mat): Mat => {
  const d = m[0] * m[3] - m[1] * m[2];
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
};
export const matAt = (m: Mat, [x, y]: Pt): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export const matMove = (dx: number, dy: number): Mat => [1, 0, 0, 1, dx, dy];
export const matRotate = (r: number, cx: number, cy: number): Mat => {
  const c = Math.cos(r), s = Math.sin(r);
  return [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
};

// 画像全体の回転・反転・サイズ変更。戻り値は、点の動かし方と、新しい大きさ
export type GeoOp = { k: "right" } | { k: "left" } | { k: "flipH" } | { k: "flipV" } | { k: "scale"; w: number; h: number } | { k: "canvas"; w: number; h: number; dx: number; dy: number };
export function geoOf(op: GeoOp, w: number, h: number): { m: Mat; w: number; h: number } {
  switch (op.k) {
    case "right": return { m: [0, 1, -1, 0, h, 0], w: h, h: w };
    case "left": return { m: [0, -1, 1, 0, 0, w], w: h, h: w };
    case "flipH": return { m: [-1, 0, 0, 1, w, 0], w, h };
    case "flipV": return { m: [1, 0, 0, -1, 0, h], w, h };
    case "scale": return { m: [op.w / w, 0, 0, op.h / h, 0, 0], w: op.w, h: op.h };
    case "canvas": return { m: matMove(op.dx, op.dy), w: op.w, h: op.h };
  }
}

// ---------- 図形 ----------
export const cornersOf = (s: BoxShape): Pt[] => {
  const c = Math.cos(s.rot), n = Math.sin(s.rot), x = s.w / 2, y = s.h / 2;
  return ([[-x, -y], [x, -y], [x, y], [-x, y]] as Pt[]).map(([a, b]) => [s.cx + a * c - b * n, s.cy + a * n + b * c]);
};
export interface Box { x: number; y: number; w: number; h: number; }
export function boundsOf(pts: Pt[]): Box {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
export const shapeBounds = (s: VShape): Box => boundsOf(s.k === "path" ? s.pts : cornersOf(s));

function ellipsePts(s: BoxShape, n = 64): Pt[] {
  const c = Math.cos(s.rot), q = Math.sin(s.rot);
  return Array.from({ length: n }, (_, i): Pt => {
    const t = (i / n) * Math.PI * 2, a = (s.w / 2) * Math.cos(t), b = (s.h / 2) * Math.sin(t);
    return [s.cx + a * c - b * q, s.cy + a * q + b * c];
  });
}
export function transformShape(s: VShape, m: Mat): VShape {
  const sw = s.sw * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  if (s.k === "path") return { ...s, sw, pts: s.pts.map((p) => matAt(m, p)) };
  const c = Math.cos(s.rot), n = Math.sin(s.rot);
  const u: Pt = [m[0] * c + m[2] * n, m[1] * c + m[3] * n], v: Pt = [-m[0] * n + m[2] * c, -m[1] * n + m[3] * c];
  const lu = Math.hypot(...u), lv = Math.hypot(...v);
  // 斜めの四角を縦だけのばす、などで直角がくずれるときは、点をつないだ形に変える
  if (Math.abs(u[0] * v[0] + u[1] * v[1]) > 1e-6 * lu * lv) {
    const pts = (s.k === "rect" ? cornersOf(s) : ellipsePts(s)).map((p) => matAt(m, p));
    return { k: "path", pts, closed: true, smooth: s.k === "ellipse", fill: s.fill, stroke: s.stroke, sw };
  }
  const [cx, cy] = matAt(m, [s.cx, s.cy]);
  let rot = Math.atan2(u[1], u[0]);
  if (Math.abs(rot) < 1e-9) rot = 0;
  return { ...s, cx, cy, w: s.w * lu, h: s.h * lv, rot, sw };
}
export const moveShapeBy = (s: VShape, dx: number, dy: number) => transformShape(s, matMove(dx, dy));

// ドラッグでかく形。keep は正方形・円・45度ずつの線にする (Shift)
export function dragShape(k: "rect" | "ellipse" | "line", a: Pt, b: Pt, keep: boolean, look: Look): VShape | null {
  let dx = b[0] - a[0], dy = b[1] - a[1];
  if (k === "line") {
    if (keep) { const r = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), l = Math.hypot(dx, dy); dx = Math.cos(r) * l; dy = Math.sin(r) * l; }
    return Math.hypot(dx, dy) < 0.5 ? null : { k: "path", pts: [a, [a[0] + dx, a[1] + dy]], closed: false, smooth: false, ...look, fill: "" };
  }
  if (keep) { const z = Math.max(Math.abs(dx), Math.abs(dy)); dx = dx < 0 ? -z : z; dy = dy < 0 ? -z : z; }
  if (Math.abs(dx) < 0.5 || Math.abs(dy) < 0.5) return null;
  return { k, cx: a[0] + dx / 2, cy: a[1] + dy / 2, w: Math.abs(dx), h: Math.abs(dy), rot: 0, ...look };
}

// つまみ。2点の線は両端、ほかは四すみ (0 左上 1 右上 2 右下 3 左下)
export const isLine = (s: VShape): boolean => s.k === "path" && s.pts.length === 2;
export function handlesOf(s: VShape): Pt[] {
  if (s.k === "path" && isLine(s)) return s.pts;
  if (s.k !== "path") return cornersOf(s);
  const b = shapeBounds(s);
  return [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
}
export function dragHandle(s: VShape, i: number, p: Pt, keep: boolean): VShape {
  if (s.k === "path" && isLine(s)) {
    const other = s.pts[1 - i], l = dragShape("line", other, p, keep, { fill: "", stroke: s.stroke, sw: s.sw });
    if (!l || l.k !== "path") return s;
    const pts = [...s.pts];
    pts[i] = l.pts[1];
    return { ...s, pts };
  }
  const hs = handlesOf(s), anchor = hs[(i + 2) % 4], old = hs[i], r = s.k === "path" ? 0 : s.rot;
  const local = ([x, y]: Pt): Pt => { const a = x - anchor[0], b = y - anchor[1]; return [a * Math.cos(r) + b * Math.sin(r), -a * Math.sin(r) + b * Math.cos(r)]; };
  const o = local(old), q = local(p);
  // 向かいの角をこえたら止める (裏返さない)
  let kx = Math.abs(o[0]) < 1e-6 ? 1 : Math.max(1 / Math.abs(o[0]), q[0] / o[0]), ky = Math.abs(o[1]) < 1e-6 ? 1 : Math.max(1 / Math.abs(o[1]), q[1] / o[1]);
  if (keep) kx = ky = Math.max(kx, ky);
  if (s.k === "path") return { ...s, pts: s.pts.map(([x, y]): Pt => [anchor[0] + (x - anchor[0]) * kx, anchor[1] + (y - anchor[1]) * ky]) };
  const nx = (o[0] * kx) / 2, ny = (o[1] * ky) / 2, c = Math.cos(r), n = Math.sin(r);
  return { ...s, w: Math.abs(o[0] * kx), h: Math.abs(o[1] * ky), cx: anchor[0] + nx * c - ny * n, cy: anchor[1] + nx * n + ny * c };
}

function segDist([x, y]: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / l)) : 0;
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
}
function inPoly([x, y]: Pt, pts: Pt[]): boolean {
  let on = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) on = !on;
  }
  return on;
}
// slack は、細い線でもつかめるようにするための余裕
export function hitShape(s: VShape, p: Pt, slack = 0): boolean {
  const pts = s.k === "path" ? s.pts : s.k === "rect" ? cornersOf(s) : ellipsePts(s), closed = s.k !== "path" || s.closed;
  if (closed && (s.fill || s.k !== "path") && inPoly(p, pts)) return true;
  const reach = (s.stroke ? s.sw / 2 : 0) + slack;
  if (pts.length === 1) return Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) <= reach;
  return pts.some((a, i) => (i + 1 < pts.length || closed) && segDist(p, a, pts[(i + 1) % pts.length]) <= reach);
}

// 手でかいた線の点を減らす (Ramer–Douglas–Peucker)
export function simplify(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const todo: [number, number][] = [[0, pts.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop()!;
    let far = 0, at = -1;
    for (let i = a + 1; i < b; i++) { const d = segDist(pts[i], pts[a], pts[b]); if (d > far) { far = d; at = i; } }
    if (far > eps) { keep[at] = 1; todo.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// ---------- ドット用 (にじまない線と形) ----------
export function lineCells(x0: number, y0: number, x1: number, y1: number): Pt[] {
  const out: Pt[] = [], dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  for (let e = dx + dy; ; ) {
    out.push([x0, y0]);
    if (x0 === x1 && y0 === y1) return out;
    const e2 = 2 * e;
    if (e2 >= dy) { e += dy; x0 += sx; }
    if (e2 <= dx) { e += dx; y0 += sy; }
  }
}
// だ円を横の帯に分ける: [x, y, 長さ]
export function ellipseRows(x: number, y: number, w: number, h: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let j = 0; j < h; j++) {
    const t = (j + 0.5 - h / 2) / (h / 2), half = (w / 2) * Math.sqrt(Math.max(0, 1 - t * t));
    const a = Math.ceil(w / 2 - half - 0.5), b = Math.floor(w / 2 + half - 0.5);
    if (b >= a) out.push([x + a, y + j, b - a + 1]);
  }
  return out;
}

// となり合う似た色を塗りつぶす。px は RGBA の並び。変わったら true
export function floodFill(px: Uint8ClampedArray, w: number, h: number, x: number, y: number, color: [number, number, number, number], tolerance = 0): boolean {
  if (x < 0 || y < 0 || x >= w || y >= h) return false;
  const s = (y * w + x) * 4, [r, g, b, a] = [px[s], px[s + 1], px[s + 2], px[s + 3]];
  if (r === color[0] && g === color[1] && b === color[2] && a === color[3]) return false;
  const seen = new Uint8Array(w * h);
  // 大きい絵でも待たせないように、1 点 (4 バイト) をまとめて読み書きする。whole は、色の 4 つの数を 1 つにしたもの
  const all = px.byteOffset % 4 ? null : new Uint32Array(px.buffer, px.byteOffset, w * h), whole = (c: ArrayLike<number>) => new Uint32Array(Uint8Array.from(c).buffer)[0];
  const from = whole([r, g, b, a]), to = whole(color);
  const put = (l: number, e: number) => { if (all) all.fill(to, l, e + 1); else for (let i = l; i <= e; i++) px.set(color, i * 4); };
  // 透明な点どうしは、見えない色の違いを気にしない
  let other = to; // 最後に見た「ちがう色」。同じ色が続くことが多いので、覚えておく
  const same = (i: number) => {
    if (seen[i]) return false;
    if (all) { const v = all[i]; if (v === from) return true; if (v === other && v !== to) return false; if (near(i * 4)) return true; other = v; return false; }
    return near(i * 4);
  };
  const near = (k: number) => {
    if (a === 0 && px[k + 3] === 0) return true;
    return Math.abs(px[k] - r) <= tolerance && Math.abs(px[k + 1] - g) <= tolerance && Math.abs(px[k + 2] - b) <= tolerance && Math.abs(px[k + 3] - a) <= tolerance;
  };
  const todo = [y * w + x];
  while (todo.length) {
    const at = todo.pop()!;
    if (!same(at)) continue;
    const row = at - (at % w);
    let l = at, e = at;
    while (l > row && same(l - 1)) l--;
    while (e < row + w - 1 && same(e + 1)) e++;
    seen.fill(1, l, e + 1);
    put(l, e);
    for (const up of [-w, w]) {
      if (l + up < 0 || l + up >= w * h) continue;
      for (let i = l + up, open = false; i <= e + up; i++) { const ok = same(i); if (ok && !open) todo.push(i); open = ok; }
    }
  }
  return true;
}

// 何かがかいてある範囲。全部透明なら null
export function inkBounds(px: Uint8ClampedArray, w: number, h: number): Box | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (px[(y * w + x) * 4 + 3]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = y; }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// ---------- 色 ----------
export function parseColor(c: string): [number, number, number, number] {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(c);
  if (!m) return [0, 0, 0, 0];
  const v = parseInt(m[1], 16);
  return [v >> 16, (v >> 8) & 255, v & 255, m[2] ? parseInt(m[2], 16) : 255];
}
const hex = (v: number) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, "0");
export const toColor = (r: number, g: number, b: number, a = 255) => `#${hex(r)}${hex(g)}${hex(b)}${hex(a)}`;

// ---------- CSS ----------
// CSS のセレクターに出てくるクラスごとに、箱 (div) を1つ作る。「.a .b」と書くと、b は a の中に入る
export interface CssBox { cls: string[]; kids: CssBox[]; }
// 選ぶ部分 ( { の前 ) だけを取り出す。文字列とコメントの中の { } は数えない
export function cssSelectors(css: string): { sel: string[]; error: string } {
  const src = css.replace(/\/\*[\s\S]*?(\*\/|$)/g, " ");
  const sel: string[] = [];
  let head = "", depth = 0, skip = -1; // skip: この深さに戻るまでは、中身 (色などの指定)
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'") {
      const from = i;
      while (++i < src.length && src[i] !== c && src[i] !== "\n") if (src[i] === "\\") i++;
      if (src[i] !== c) return { sel, error: `${c} が閉じていません` };
      if (skip < 0) head += src.slice(from, i + 1);
    } else if (c === "{") {
      if (skip < 0) {
        const h = head.trim();
        if (!/^@(media|supports|layer|container)\b/i.test(h)) { skip = depth; if (!h.startsWith("@")) sel.push(h); }
      }
      depth++;
      head = "";
    } else if (c === "}") {
      if (--depth < 0) return { sel, error: "} が多すぎます" };
      if (depth === skip) skip = -1;
      head = "";
    } else if (c === ";") head = "";
    else head += c;
  }
  return { sel, error: depth > 0 ? "} が足りません" : "" };
}
const CLS = /\.(-?[_a-zA-Z\u0080-\uffff][\w\-\u0080-\uffff]*)/g;
export function cssBoxes(css: string): CssBox[] {
  const paths: string[][][] = []; // 道すじ (外側のクラス, 内側のクラス, …)。クラスは「.目.左」のように、1か所に何個かつくこともある
  for (const s of cssSelectors(css).sel) for (const one of s.replace(/\[[^\]]*\]/g, "").replace(/:(not|is|where|has)\([^)]*\)/g, "").split(",")) {
    if (/[+~]/.test(one)) continue; // となりどうしの指定は、箱を増やさない
    const path = one.split(/[\s>]+/).map((p) => [...new Set([...p.matchAll(CLS)].map((m) => m[1]).filter((c) => c !== "pic"))]).filter((p) => p.length);
    if (path.length) paths.push(path);
  }
  const root: CssBox[] = [], parts = paths.flat();
  const has = (box: CssBox, cls: string[]) => cls.every((c) => box.cls.includes(c));
  // 「.目 {} .目.左 {}」の「.目」のように、もっと細かい指定があるものは、それだけの箱を作らない
  const vague = (cls: string[]) => parts.some((p) => p.length > cls.length && cls.every((c) => p.includes(c)));
  const inner = new Set(paths.flatMap((p) => p.slice(1).map((c) => c.join(".")))); // どこかの箱の中に入るもの
  const place = (list: CssBox[], path: string[][]) => {
    if (!path.length) return;
    const [cls, ...rest] = path;
    if (!list.some((b) => has(b, cls)) && !vague(cls)) list.push({ cls, kids: [] });
    for (const b of list) if (has(b, cls)) place(b.kids, rest);
  };
  const late = (p: string[][]) => p.some(vague);
  for (const p of [...paths.filter((q) => !late(q)), ...paths.filter(late)]) if (p.length > 1 || !inner.has(p[0].join("."))) place(root, p);
  return root;
}
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// CSS のレイヤーを、画像として開ける SVG にする。外のファイルは読まれない
export function cssToSvg(l: Pick<CssLayer, "css" | "w" | "h" | "m">, w: number, h: number): string {
  const css = l.css.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "").replace(/]]>/g, "]] >");
  const body = (b: CssBox[]): string => b.map((x) => `<div class="${xml(x.cls.join(" "))}">${body(x.kids)}</div>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject x="0" y="0" width="${w}" height="${h}">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" style="position:absolute;left:0;top:0;width:${l.w}px;height:${l.h}px;transform-origin:0 0;transform:matrix(${l.m.join(",")})">` +
    `<style><![CDATA[:where(*){box-sizing:border-box;margin:0}:where(.pic){position:relative;width:100%;height:100%;overflow:hidden}:where(.pic div){position:absolute}\n${css}]]></style>` +
    `<div class="pic">${body(cssBoxes(css))}</div></div></foreignObject></svg>`;
}

// ---------- ヒットボックスも一緒に動かす ----------
export function transformHits(groups: HitGroup[], m: Mat): HitGroup[] {
  const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  return groups.map((g) => ({
    name: g.name,
    shapes: g.shapes.map((s): HitShapeItem => {
      if (s.k === "circle") { const [x, y] = matAt(m, [s.x, s.y]); return normShape({ k: "circle", x, y, r: s.r * k }); }
      return normShape({ k: "rect", ...boundsOf([matAt(m, [s.x, s.y]), matAt(m, [s.x + s.w, s.y + s.h])]) });
    }),
  }));
}

// ---------- 保存・読み込み ----------
// 保存する前に、小数を短くする
export function tidyShape(s: VShape): VShape {
  const look = { fill: s.fill, stroke: s.stroke, sw: n2(s.sw) };
  return s.k === "path"
    ? { k: "path", pts: s.pts.map(([x, y]): Pt => [n2(x), n2(y)]), closed: s.closed, smooth: s.smooth, ...look }
    : { k: s.k, cx: n2(s.cx), cy: n2(s.cy), w: n2(s.w), h: n2(s.h), rot: Math.round(s.rot * 1e5) / 1e5, ...look };
}
const num = (v: any): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e6;
function readShape(s: any): VShape | null {
  if (!s || typeof s !== "object") return null;
  const color = (c: unknown) => (typeof c === "string" && /^#[0-9a-f]{8}$/i.test(c) ? c : "");
  const look = { fill: color(s.fill), stroke: color(s.stroke), sw: num(s.sw) ? Math.max(0, s.sw) : 1 };
  if (s.k === "rect" || s.k === "ellipse") return [s.cx, s.cy, s.w, s.h].every(num) ? { k: s.k, cx: s.cx, cy: s.cy, w: Math.abs(s.w), h: Math.abs(s.h), rot: num(s.rot) ? s.rot : 0, ...look } : null;
  if (s.k !== "path" || !Array.isArray(s.pts)) return null;
  const pts = s.pts.filter((p: any) => Array.isArray(p) && num(p[0]) && num(p[1])).map((p: any): Pt => [p[0], p[1]]);
  return pts.length ? { k: "path", pts, closed: !!s.closed, smooth: !!s.smooth, ...look } : null;
}
// 保存ファイルから読むとき: おかしなものは捨てる。絵として使えなければ undefined
export function readPicture(raw: any): Picture | undefined {
  if (!raw || !num(raw.w) || !num(raw.h) || raw.w < 1 || raw.h < 1 || !Array.isArray(raw.layers)) return undefined;
  const w = clampSize(raw.w), h = clampSize(raw.h), layers: Layer[] = [];
  for (const l of raw.layers.slice(0, MAX_LAYERS)) {
    if (!l || typeof l !== "object") continue;
    const base = { name: typeof l.name === "string" && l.name ? l.name : "レイヤー", visible: l.visible !== false, opacity: num(l.opacity) ? Math.min(1, Math.max(0, l.opacity)) : 1 };
    if (l.kind === "bit" && typeof l.data === "string" && l.data.startsWith("data:image/png;base64,")) layers.push({ ...base, kind: "bit", data: l.data });
    else if (l.kind === "vec") layers.push({ ...base, kind: "vec", shapes: (Array.isArray(l.shapes) ? l.shapes : []).map(readShape).filter((s: VShape | null) => s !== null) });
    else if (l.kind === "css" && typeof l.css === "string") layers.push({ ...base, kind: "css", css: l.css, w: clampSize(l.w, w), h: clampSize(l.h, h), m: Array.isArray(l.m) && l.m.length === 6 && l.m.every(num) ? l.m : [...IDENTITY] });
  }
  return layers.length ? { w, h, layers } : undefined;
}

// 1 枚にまとまった絵 (スプライトシート) を、同じ大きさのコマに分ける。左上から右へ、1 段ずつ。端の、大きさが足りない所は使わない
export function sliceGrid(w: number, h: number, cw: number, ch: number): Box[] {
  const out: Box[] = [];
  if (!(cw >= 1 && ch >= 1)) return out;
  for (let y = 0; y + ch <= h; y += ch) for (let x = 0; x + cw <= w; x += cw) out.push({ x, y, w: cw, h: ch });
  return out;
}
