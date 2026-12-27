// 画像と音の名前を、ブロックの欄で使っている所 (画面に依存しない)
import { eachBlock, type Workspace } from "./edit.ts";
import type { Arg, Blk } from "./model.ts";

export type AssetKind = "costume" | "sound";
// その種類の名前を入れる欄
export function assetArgs(def: string, kind: AssetKind): string[] {
  if (kind === "sound") return def.startsWith("sound_") && def !== "sound_stop_all" && def !== "sound_volume" ? ["name"] : [];
  if (def === "stamp" || def === "stamp_rad") return ["name"];
  if (def === "costume_hit_point" || def === "costume_hit_point_rad") return ["a"];
  return def.startsWith("costume_hit") ? ["a", "b"] : [];
}
// 名前をそのまま書いてある欄だけを数える (式の中や、変数に入れたものは分からない)
function places(ws: Workspace, kind: AssetKind, name: string): { b: Blk; k: string }[] {
  const out: { b: Blk; k: string }[] = [], want = JSON.stringify(name);
  const walk = (b: Blk) => {
    for (const k of assetArgs(b.def, kind)) { const a = b.args[k]; if (a && "lit" in a && a.lit.trim() === want) out.push({ b, k }); }
    for (const a of Object.values(b.args) as Arg[]) if (a && "blk" in a) walk(a.blk);
    for (const l of Object.values(b.bodies ?? {})) l.forEach(walk);
  };
  for (const s of ws.scripts) s.blocks.forEach(walk);
  return out;
}
export const countAsset = (ws: Workspace, kind: AssetKind, name: string) => places(ws, kind, name).length;
export function renameAsset(ws: Workspace, kind: AssetKind, from: string, to: string): number {
  const l = places(ws, kind, from);
  for (const { b, k } of l) b.args[k] = { lit: JSON.stringify(to) };
  return l.length;
}
// ヒットボックスのグループの名前を変えたとき
export function renameHitGroup(ws: Workspace, costume: string, from: string, to: string): number {
  let n = 0;
  const is = (b: Blk, k: string, v: string) => { const a = b.args[k]; return !!a && "lit" in a && a.lit.trim() === JSON.stringify(v); };
  for (const s of ws.scripts) eachBlock(s.blocks, (b) => {
    if (b.def.startsWith("costume_hit")) for (const [c, g] of [["a", "ga"], ["b", "gb"]]) if (is(b, c, costume) && is(b, g, from)) { b.args[g] = { lit: JSON.stringify(to) }; n++; }
  });
  return n;
}
// パレットのブロックに、はじめから入れておく名前。例の名前 ("ship" など) がなければ、今ある画像や音にする
export function assetDefaults(def: string, defaults: Record<string, string>, names: Record<AssetKind, string[]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kind of ["costume", "sound"] as const) {
    const have = names[kind];
    if (have.length) assetArgs(def, kind).forEach((k, i) => { if (!have.some((n) => JSON.stringify(n) === defaults[k])) out[k] = JSON.stringify(have[Math.min(i, have.length - 1)]); });
  }
  return out;
}

// 実行のときに読める PNG か。名前が .png でも、中身が JPEG だったり、インターレース (Adam7) だったりすることがある。そういうものは、かき直してから使う
export function isPlainPng(dataUrl: string): boolean {
  const m = /^data:image\/png[^,]*;base64,/.exec(dataUrl);
  if (!m) return false;
  let head: string;
  try { head = atob(dataUrl.slice(m[0].length, m[0].length + 40)); } catch { return false; }
  return head.startsWith("\x89PNG\r\n\x1a\n") && head.slice(12, 16) === "IHDR" && head.charCodeAt(28) === 0;
}
