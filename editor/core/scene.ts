// 描画の中間表現 (画面に依存しない)。SVG と、確認用の画像の両方へ出せる。
// パスは M L H V A Z (絶対座標) だけを使う。
export type Item =
  | { t: "path"; d: string; fill: string; stroke?: string; sw?: number | string }
  | { t: "text"; x: number; y: number; s: string; size: number; fill: string; bold?: boolean; anchor?: "start" | "middle" };

// 当たり判定用の矩形 (ドラッグ・吸着の判定は、この矩形と数値だけで行う)
export interface Hit {
  id: string; // ブロックID、または "ブロックID:口の名前"
  kind: "block" | "slot" | "mouth" | "field" | "fold"; // field = 名前・型の欄、fold = 折りたたみの印
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Scene {
  w: number;
  h: number;
  items: Item[];
  hits: Hit[];
}
export const newScene = (): Scene => ({ w: 0, h: 0, items: [], hits: [] });

// 点の位置で一番手前にあるものを返す。hits は描いた順なので、後ろほど手前。
// C型ブロックの口の中は透けていて、下にあるものを掴める。
export function pickHit(hits: Hit[], p: { x: number; y: number }, ok: (h: Hit) => boolean): Hit | undefined {
  const inside = (h: Hit) => p.x >= h.x && p.x <= h.x + h.w && p.y >= h.y && p.y <= h.y + h.h;
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i];
    if (!inside(h) || !ok(h)) continue; // 場所で先にしぼる。ok は、ブロックを探すので遅いことがある
    if (h.kind === "block" && hits.some((m) => m.kind === "mouth" && inside(m) && m.id.startsWith(`${h.id}:`))) continue;
    return h;
  }
  return undefined;
}
