// 作業場に置くコメント (付せん)。見た目だけのもので、C++ には出ない。
// 何もない所に置いたものは ws.notes に、ブロックに付けたものは、そのブロックの extra.note に入る
// (だから、ブロックを動かす・複製する・消す・元に戻すと、コメントも一緒についてくる)。
import { eachBlock } from "./edit.ts";
import type { Workspace } from "./edit.ts";
import type { Blk, Note } from "./model.ts";
import type { Hit } from "./scene.ts";

export const NOTE_BAR = 26; // 上の帯の高さ。折りたたむと、これだけになる
export const NOTE_MIN = { w: 110, h: 70 };
export const noteOf = (b: Blk): Note | undefined => b.extra?.note as Note | undefined;
export function setNoteOf(b: Blk, n: Note | undefined): void {
  // 複製したブロックと同じものを指していることがあるので、中身は書きかえずに、作り直して入れる
  const { note: _, ...rest } = b.extra ?? {};
  b.extra = n ? { ...rest, note: n } : rest;
  if (!Object.keys(b.extra).length) delete b.extra;
}

export interface NoteBox {
  key: string; // 置いたものは自分のID、ブロックに付けたものはブロックのID
  note: Note;
  block?: string;
  script?: string;
  from?: { x: number; y: number }; // ブロックとつなぐ線の始まり
  x: number; y: number; w: number; h: number;
}
// 画面での位置。ブロックに付けたものは、ブロックの右上からの位置で覚えている。折りたたみで隠れたブロックのものは出さない
export function noteBoxes(ws: Pick<Workspace, "scripts" | "notes">, hits: Hit[]): NoteBox[] {
  const out: NoteBox[] = (ws.notes ?? []).map((n) => ({ key: n.id, note: n, x: n.x, y: n.y, w: n.w, h: n.folded ? NOTE_BAR : n.h }));
  let at: Map<string, Hit> | undefined;
  for (const s of ws.scripts) eachBlock(s.blocks, (b) => {
    const n = noteOf(b);
    if (!n) return;
    at ??= new Map(hits.filter((h) => h.kind === "block").map((h) => [h.id, h]));
    const h = at.get(b.id);
    if (h) out.push({ key: b.id, note: n, block: b.id, script: s.id, from: { x: h.x + h.w, y: h.y + 18 }, x: h.x + h.w + n.x, y: h.y + n.y, w: n.w, h: n.folded ? NOTE_BAR : n.h });
  });
  return out;
}

// ファイルから読んだコメント。形がおかしければ undefined
export function readNote(v: any): Note | undefined {
  if (!v || typeof v !== "object" || typeof v.text !== "string" || ![v.x, v.y, v.w, v.h].every(Number.isFinite)) return undefined;
  return { x: v.x, y: v.y, w: Math.max(NOTE_MIN.w, v.w), h: Math.max(NOTE_MIN.h, v.h), text: v.text, ...(v.folded === true ? { folded: true } : {}) };
}
