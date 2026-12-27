// ほかの作品のスプライトを、今の作品に入れる (画面に依存しない)
// 名前がぶつかったとき: 中身が同じなら 1 つにまとめ、違えば、入れるほうの名前を変える (使っている所も)
import { renameAsset } from "./assets.ts";
import { convertWorkspace } from "./convert.ts";
import { DEFS } from "./defs.ts";
import { createBlock, eachBlock, isDisabled, joinSprites, renameTarget, renameUses, syncCalls, uniqueName } from "./edit.ts";
import type { Workspace } from "./edit.ts";
import { FUNC_DEFS, TEMPLATE_FUNCS, isGlobalScript } from "./model.ts";
import { TYPE_DEFS, renameType } from "./rename.ts";
import type { Blk, Script } from "./model.ts";

export interface MergePart { id: string; name: string; ws: Workspace; costumes: MergeAsset[]; sounds: MergeAsset[] }
interface MergeAsset { name: string; dataUrl?: string; hits?: unknown; edits?: unknown }
export interface MergeNote { renamed: [from: string, to: string][]; shared: string[]; main: string } // main: main() を、何という名前の関数にしたか

// 名前が使われている場所。無効にしたブロックの中も入れる (あとで有効に戻しても、つながるように)
export function usesOf(ws: Workspace): { blockId: string; name: string; id: string }[] {
  let off = false;
  const wake = (b: Blk): Blk => {
    if (isDisabled(b)) off = true;
    return { ...b, args: Object.fromEntries(Object.entries(b.args).map(([k, a]) => [k, a && "blk" in a ? { blk: wake(a.blk) } : a])), ...(b.bodies ? { bodies: Object.fromEntries(Object.entries(b.bodies).map(([k, l]) => [k, l.map(wake)])) } : {}), extra: { ...b.extra, disabled: false } };
  };
  const all = { ...ws, scripts: ws.scripts.map((s) => ({ ...s, blocks: s.blocks.map(wake) })) };
  return [...convertWorkspace(ws, DEFS).uses, ...(off ? convertWorkspace(all, DEFS).uses : [])];
}

interface Top { kind: "var" | "func" | "type"; name: string; b: Blk; part: MergePart; s: Script; text: string }
const lit = (b: Blk, k: string) => { const a = b.args[k]; return a && "lit" in a ? a.lit.trim() : ""; };
// 見た目だけの違い (番号・場所・折りたたみ・コメント・印) を除いた中身
const plain = (x: unknown) => JSON.stringify(x, (k, v) => {
  if (k === "note" || k === "shadow" || (["id", "fid", "folded", "mark", "x", "y"].includes(k) && typeof v !== "object")) return undefined;
  if (k !== "extra" || !v) return v;
  const { fid: _f, folded: _o, note: _n, mark: _m, ...rest } = v; // 呼び出す関数の名前や「無効」は、中身の違い
  return Object.keys(rest).length ? rest : undefined;
});
function topsOf(parts: MergePart[]): Top[] {
  const out: Top[] = [];
  for (const part of parts) for (const s of part.ws.scripts) {
    const b = s.blocks[0];
    if (!b) continue;
    if (isGlobalScript(s.blocks) || b.def === "global_const") { for (const x of s.blocks) { const t = renameTarget(x); if (t) out.push({ kind: "var", name: t.name, b: x, part, s, text: plain(x) }); } continue; }
    if (FUNC_DEFS.includes(b.def) || TEMPLATE_FUNCS.includes(b.def)) { if (renameTarget(b)) out.push({ kind: "func", name: lit(b, "name"), b, part, s, text: plain(s.blocks) }); }
    else if (TYPE_DEFS.test(b.def)) out.push({ kind: "type", name: lit(b, "name").replace(/<.*$/, "").trim(), b, part, s, text: plain(b) });
  }
  return out;
}
const WORD = /[\p{L}_][\p{L}\p{N}_]*/gu;
const words = (x: unknown) => new Set(JSON.stringify(x).match(WORD) ?? []);

// 今の作品と同じスプライトか (元は同じ作品だった目印)
export const sameSprite = (a: MergePart, b: MergePart) => a.ws.scripts.length > 0 && plain(a.ws.scripts.map((s) => s.blocks)) === plain(b.ws.scripts.map((s) => s.blocks));

// add は書きかえる (写しを渡すこと)。shareVars: 中身の同じグローバル変数も 1 つにまとめる
export function mergeParts(have: MergePart[], add: MergePart[], shareVars: boolean): MergeNote {
  const note: MergeNote = { renamed: [], shared: [], main: "" };
  const mine = topsOf(have), theirs = topsOf(add), byName = new Map<string, Top[]>();
  for (const t of mine) byName.set(t.name, [...(byName.get(t.name) ?? []), t]);
  const clash = theirs.filter((t) => byName.has(t.name));
  // 中身が同じものは、まとめる。ただし、名前を変えるものを使っていれば、同じではなくなる
  const mains = (l: MergePart[]) => l.flatMap((p) => p.ws.scripts.filter((s) => s.blocks[0]?.def === "main" && !isDisabled(s.blocks[0])).map((s) => ({ s, p })));
  const first = mains(have)[0]?.s, twin = mains(add).find((m) => first && plain(m.s.blocks) === plain(first.blocks));
  const calls = new Map<Script, Set<string>>(); // 塊 → ブロックで呼び出している関数
  for (const p of add) for (const s of p.ws.scripts) { const ids = new Set<string>(); eachBlock(s.blocks, (b) => { if (typeof b.extra?.fid === "string") ids.add(b.extra.fid); }); calls.set(s, ids); }
  let same = clash.filter((t) => (t.kind !== "var" || shareVars || t.b.def === "global_const" || t.b.def === "decl_const") && byName.get(t.name)!.some((m) => m.kind === t.kind && m.text === t.text));
  let sameMain = !!twin;
  for (;;) {
    const off = new Set(clash.filter((t) => !same.includes(t)).map((t) => t.name)), moved = (x: unknown) => [...words(x)].some((w) => off.has(w));
    const gone = new Set(same.filter((t) => t.kind !== "var").map((t) => t.s));
    if (sameMain) gone.add(twin!.s);
    // ブロックで呼び出している所が残るなら、その関数も残す (なくすと、つながりが切れる)
    const needed = (t: Top) => t.kind === "func" && t.part.ws.scripts.some((s) => !gone.has(s) && calls.get(s)!.has(t.b.id));
    const next = same.filter((t) => !off.has(t.name) && !moved(t.text) && !needed(t)), m = sameMain && !moved(plain(twin!.s.blocks));
    if (next.length === same.length && m === sameMain) break;
    same = next;
    sameMain = m;
  }
  // 名前を変える。使っている所は、変える前の名前で調べておく
  const joined = joinSprites(add), uses = usesOf(joined.ws).map((u) => ({ ...u, at: joined.orig.get(u.blockId) }));
  const used = words([have.map((p) => p.ws.scripts), add.map((p) => p.ws.scripts)]), names = new Map<string, string>();
  const keep = clash.filter((t) => !same.includes(t));
  for (const t of keep) if (!names.has(t.name)) { const to = uniqueName(t.name, used); used.add(to); names.set(t.name, to); note.renamed.push([t.name, to]); }
  for (const t of keep) {
    const to = names.get(t.name)!, key = t.part.id === "stage" ? t.b.id : `${t.part.id}__${t.b.id}`;
    if (t.kind === "type") { for (const p of add) renameType(p.ws, t.name, to); continue; }
    for (const p of add) renameUses(p.ws, uses.flatMap((u) => (u.id === key && u.at?.spriteId === p.id ? [{ blockId: u.at.blockId, name: u.name, id: "*" }] : [])), "*", t.name, to, () => true);
    const a = t.b.args.name;
    if (a && "lit" in a) t.b.args.name = { lit: a.lit.replace(t.name, to) };
  }
  for (const t of same) {
    if (!note.shared.includes(t.name)) note.shared.push(t.name);
    t.s.blocks = t.kind === "var" ? t.s.blocks.filter((b) => b !== t.b) : [];
  }
  // main() は 1 つだけ
  if (first) for (const { s } of mains(add)) {
    if (sameMain && s === twin!.s) { s.blocks = []; note.shared.push("main"); continue; }
    note.main = uniqueName("main2", used);
    used.add(note.main);
    // 途中に「return 0」があれば、int を返す関数にする
    let value = false;
    eachBlock(s.blocks, (b) => { if (b.def === "return" && b.args.value && !("lit" in b.args.value && !b.args.value.lit.trim())) value = true; });
    s.blocks[0] = { ...s.blocks[0], def: "func_def", args: { ret: { lit: value ? "int" : "void" }, name: { lit: note.main }, params: { lit: "" } } };
    if (value && s.blocks.at(-1)!.def !== "return") s.blocks.push({ ...createBlock(add.find((q) => q.ws.scripts.includes(s))!.ws, DEFS, "return"), args: { value: { lit: "0" } } });
  }
  // 画像と音。名前も中身も同じなら、まとめる
  for (const kind of ["costume", "sound"] as const) {
    const list = (p: MergePart) => (kind === "costume" ? p.costumes : p.sounds), look = (x: MergeAsset) => JSON.stringify([x.name, x.dataUrl, x.hits ?? [], x.edits ?? []]), old = new Set(have.flatMap((p) => list(p).filter((x) => x.dataUrl).map(look)));
    for (const p of add) for (const x of [...list(p)]) if (old.has(look(x))) { list(p).splice(list(p).indexOf(x), 1); note.shared.push(x.name); }
    const taken = new Set(have.flatMap((p) => list(p).map((x) => x.name)));
    const all = new Set([...taken, ...add.flatMap((p) => list(p).map((x) => x.name))]);
    for (const p of add) for (const x of list(p)) {
      if (!taken.has(x.name)) continue;
      const to = uniqueName(x.name, all);
      all.add(to);
      for (const q of add) {
        renameAsset(q.ws, kind, x.name, to);
        // 式の中や、変数に入れてある名前 (表示するための文字は変えない)
        for (const s of q.ws.scripts) eachBlock(s.blocks, (b) => { if (!/^(print|draw_text|text_width|cpp_comment)/.test(b.def)) for (const [k, a] of Object.entries(b.args)) if (a && "lit" in a) b.args[k] = { lit: a.lit.replaceAll(JSON.stringify(x.name), JSON.stringify(to)) }; });
      }
      note.renamed.push([x.name, to]);
      x.name = to;
    }
  }
  for (const p of add) { p.ws.scripts = p.ws.scripts.filter((s) => s.blocks.length); syncCalls(p.ws); }
  return note;
}
