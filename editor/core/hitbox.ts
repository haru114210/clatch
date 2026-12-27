// 画像のヒットボックス (当たり判定の形) のデータ。座標は画像の左上からのピクセル
export interface HitRect { k: "rect"; x: number; y: number; w: number; h: number; } // x y は左上
export interface HitCircle { k: "circle"; x: number; y: number; r: number; } // x y は中心
export type HitShapeItem = HitRect | HitCircle;
export interface HitGroup { name: string; shapes: HitShapeItem[]; }

export const MIN_SIZE = 0.5;
const num = (v: unknown, d = 0) => { const n = Math.round(Number(v) * 100) / 100; return Number.isFinite(n) && Math.abs(n) < 1e6 ? n : d; };
const size = (v: unknown) => Math.max(MIN_SIZE, num(v, MIN_SIZE));

export function normShape(s: HitShapeItem): HitShapeItem {
  return s.k === "circle" ? { k: "circle", x: num(s.x), y: num(s.y), r: size(s.r) } : { k: "rect", x: num(s.x), y: num(s.y), w: size(s.w), h: size(s.h) };
}
// 保存ファイルから読むとき: おかしな形は捨てる
export function readHits(raw: unknown): HitGroup[] {
  if (!Array.isArray(raw)) return [];
  const out: HitGroup[] = [];
  for (const g of raw) {
    const name = typeof g?.name === "string" ? g.name.trim() : "";
    if (!name || out.some((x) => x.name === name)) continue;
    out.push({ name, shapes: (Array.isArray(g.shapes) ? g.shapes : []).filter((s: any) => s?.k === "rect" || s?.k === "circle").map(normShape) });
  }
  return out;
}
export const hitsToIr = (groups: HitGroup[] = []) => groups.flatMap((g) => g.shapes.map((s) =>
  ` hit ${JSON.stringify(g.name)} ${s.k === "circle" ? `circle ${s.x} ${s.y} ${s.r}` : `rect ${s.x} ${s.y} ${s.w} ${s.h}`}`)).join("");

// ドラッグでかく形。四角は角から角へ、円は中心から外へ
export function shapeFromDrag(k: "rect" | "circle", x0: number, y0: number, x1: number, y1: number): HitShapeItem | null {
  if (k === "circle") {
    const x = Math.round(x0 * 2) / 2, y = Math.round(y0 * 2) / 2, r = Math.round(Math.hypot(x1 - x, y1 - y) * 2) / 2;
    return r >= 0.5 ? { k, x, y, r } : null;
  }
  const [a, b, c, d] = [x0, y0, x1, y1].map(Math.round);
  return a !== c && b !== d ? { k, x: Math.min(a, c), y: Math.min(b, d), w: Math.abs(c - a), h: Math.abs(d - b) } : null;
}
export const moveShape = (s: HitShapeItem, dx: number, dy: number): HitShapeItem => {
  const st = s.k === "circle" ? 2 : 1;
  return normShape({ ...s, x: s.x + Math.round(dx * st) / st, y: s.y + Math.round(dy * st) / st });
};
// つまみ。四角は 0 左上 1 右上 2 右下 3 左下、円は右端だけ
export const handlesOf = (s: HitShapeItem): [number, number][] =>
  s.k === "circle" ? [[s.x + s.r, s.y]] : [[s.x, s.y], [s.x + s.w, s.y], [s.x + s.w, s.y + s.h], [s.x, s.y + s.h]];
export function resizeShape(s: HitShapeItem, handle: number, x: number, y: number): HitShapeItem {
  if (s.k === "circle") return shapeFromDrag("circle", s.x, s.y, x, y) ?? s;
  const [ox, oy] = handlesOf(s)[(handle + 2) % 4]; // 向かいの角は動かさない
  const px = Math.round(x), py = Math.round(y);
  if (px === ox || py === oy) return s;
  return normShape({ k: "rect", x: Math.min(ox, px), y: Math.min(oy, py), w: Math.abs(px - ox), h: Math.abs(py - oy) });
}
export function contains(s: HitShapeItem, x: number, y: number): boolean {
  return s.k === "circle" ? Math.hypot(x - s.x, y - s.y) <= s.r : x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h;
}
