// ドラッグ・吸着・編集操作のテスト (画面なし)。実行: node tests/editor_edit.ts
import { convertWorkspace } from "../editor/core/convert.ts";
import { convertToSimilar, getSimilarTargets } from "../editor/core/similar.ts";
import { noteBoxes, noteOf, setNoteOf } from "../editor/core/notes.ts";
import { collectSymbols, getSuggestions } from "../editor/core/suggest.ts";
import { DEFS } from "../editor/core/defs.ts";
import { renameHitGroup } from "../editor/core/assets.ts";
import { setFolded, unfoldTo, applySnap, blockById, callExtra, cloneBlockTree, collectDecls, collectFuncs, collectStructs, computeSnap, createBlock, findBlock, newWorkspace, projectFromJson, projectToJson, removeFromWorkspace, renameUses } from "../editor/core/edit.ts";
import type { Workspace } from "../editor/core/edit.ts";
import { estimateWidth, layoutScripts } from "../editor/core/layout.ts";
import { isFolded } from "../editor/core/model.ts";
import type { Blk } from "../editor/core/model.ts";

let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); } };
const ctx = { defs: DEFS, measure: estimateWidth };
const mk = (ws: Workspace, def: string, args: Record<string, string> = {}) => {
  const b = createBlock(ws, DEFS, def);
  for (const [k, v] of Object.entries(args)) b.args[k] = { lit: v };
  return b;
};
const countBlocks = (ws: Workspace) => {
  let n = 0;
  const walk = (b: Blk) => { n++; Object.values(b.args).forEach((a) => a && "blk" in a && walk(a.blk)); Object.values(b.bodies ?? {}).forEach((l) => l.forEach(walk)); };
  ws.scripts.forEach((s) => s.blocks.forEach(walk));
  return n;
};
const add = (ws: Workspace, blocks: Blk[], x = 100, y = 100) => ws.scripts.push({ id: `s_${ws.scripts.length}`, x, y, blocks });
const hitsOf = (ws: Workspace) => layoutScripts(ctx, ws.scripts).hits;
const sizeOf = (ws: Workspace, stack: Blk[]) => {
  const tmp = layoutScripts(ctx, [{ id: "g", x: 0, y: 0, blocks: stack }]);
  return { w: Math.max(...stack.map((b) => tmp.hits.find((h) => h.id === b.id)!.w)), h: stack.reduce((s, b) => s + tmp.hits.find((h) => h.id === b.id)!.h, 0) };
};

// 1. 作る: 既定の引数・口・一意なID
{
  const ws = newWorkspace();
  const d = createBlock(ws, DEFS, "decl"), r = createBlock(ws, DEFS, "repeat"), ie = createBlock(ws, DEFS, "if_else");
  ok("作る: 既定の値", (d.args.name as any).lit === "x" && (d.args.type as any).lit === "int" && (r.args.count as any).lit === "10");
  ok("作る: C形は口を持つ (if_else は2つ)", Object.keys(ie.bodies!).join() === "body0,body1" && Object.keys(r.bodies!).join() === "body0");
  ok("作る: IDは重ならない", new Set([d.id, r.id, ie.id]).size === 3);
}
// 2. 探す・取り出す
{
  const ws = newWorkspace();
  const a = mk(ws, "wait_frame"), b = mk(ws, "wait_frame"), c = mk(ws, "wait_frame"), inner = mk(ws, "print", { value: "1" });
  const loop = mk(ws, "forever"); loop.bodies!.body0 = [inner];
  add(ws, [a, b, c, loop]);
  ok("探す: 入れ子の中も見つかる", findBlock(ws, inner.id)?.kind === "stack");
  const taken = removeFromWorkspace(ws, b.id);
  ok("取り出す: そのブロックから下を全部持っていく", taken.length === 3 && taken[0] === b && ws.scripts[0].blocks.length === 1);
  const taken2 = removeFromWorkspace(ws, a.id);
  ok("取り出す: 先頭を取るとスクリプトが消える", taken2.length === 1 && ws.scripts.length === 0);
  const ws2 = newWorkspace();
  const x = mk(ws2, "set"), v = mk(ws2, "op_add");
  x.args.value = { blk: v };
  add(ws2, [x]);
  ok("探す: 穴の中のブロックも見つかる", findBlock(ws2, v.id)?.kind === "slot");
  const tv = removeFromWorkspace(ws2, v.id);
  ok("取り出す: 穴のブロックは1つだけ、穴は空に戻る", tv.length === 1 && !x.args.value);
}
// 3. 吸着: 下に付ける
{
  const ws = newWorkspace();
  const a = mk(ws, "wait_frame"), b = mk(ws, "wait_frame");
  add(ws, [a, b], 100, 100);
  const drag = [mk(ws, "print", { value: "1" })];
  const hits = hitsOf(ws);
  const ha = hits.find((h) => h.id === a.id && h.kind === "block")!;
  const size = sizeOf(ws, drag);
  const s = computeSnap(ws, DEFS, drag, { x: ha.x + 5, y: ha.y + ha.h + 6 }, size, { x: 0, y: 0 }, hits);
  ok("吸着: 近くなら下に付く", s.target.kind === "below" && (s.target as any).id === a.id);
  const far = computeSnap(ws, DEFS, drag, { x: 600, y: 600 }, size, { x: 0, y: 0 }, hits);
  ok("吸着: 遠ければ自由配置", far.target.kind === "free");
  const before = countBlocks(ws);
  applySnap(ws, drag, s, { x: 0, y: 0 }, size);
  ok("置く: 間に挿入される (a, 新, b の順)", ws.scripts[0].blocks.map((x) => x.def).join() === "wait_frame,print,wait_frame" && countBlocks(ws) === before + 1);
}
// 4. 吸着: C形の口・先頭の上・帽子・終端
{
  const ws = newWorkspace();
  const hat = mk(ws, "main"), loop = mk(ws, "forever");
  add(ws, [hat, loop], 100, 100);
  const hits = hitsOf(ws);
  const mouth = hits.find((h) => h.kind === "mouth" && h.id === `${loop.id}:body0`)!;
  const one = [mk(ws, "wait_frame")];
  const s1 = computeSnap(ws, DEFS, one, { x: mouth.x + 4, y: mouth.y + 4 }, sizeOf(ws, one), { x: 0, y: 0 }, hits);
  ok("吸着: C形の口に入る", s1.target.kind === "mouth" && (s1.target as any).id === loop.id);
  applySnap(ws, one, s1, { x: 0, y: 0 }, sizeOf(ws, one));
  ok("置く: 口の中に入った", loop.bodies!.body0.length === 1);

  const ws2 = newWorkspace();
  const w1 = mk(ws2, "wait_frame");
  add(ws2, [w1], 200, 200);
  const hits2 = hitsOf(ws2);
  const h1 = hits2.find((h) => h.id === w1.id && h.kind === "block")!;
  const hatDrag = [mk(ws2, "main")];
  const sh = sizeOf(ws2, hatDrag);
  const sa = computeSnap(ws2, DEFS, hatDrag, { x: h1.x, y: h1.y - sh.h + 5 }, sh, { x: 0, y: 0 }, hits2);
  ok("吸着: 帽子は先頭の上に付く", sa.target.kind === "above");
  applySnap(ws2, hatDrag, sa, { x: 0, y: 0 }, sh);
  ok("置く: 先頭の上に付くと、スクリプトの位置が上がる", ws2.scripts[0].blocks[0].def === "main" && ws2.scripts[0].y === 200 - sh.h);
  const ws3 = newWorkspace();
  const hat3 = mk(ws3, "main");
  add(ws3, [hat3], 100, 100);
  const hits3 = hitsOf(ws3);
  const hh = hits3.find((h) => h.id === hat3.id && h.kind === "block")!;
  const other = [mk(ws3, "wait_frame")];
  const so = sizeOf(ws3, other);
  const sb = computeSnap(ws3, DEFS, other, { x: hh.x, y: hh.y - so.h }, so, { x: 0, y: 0 }, hits3);
  ok("吸着: 帽子の上には付かない", sb.target.kind !== "above");
  const capDrag = [mk(ws3, "break")];
  const ws4 = newWorkspace();
  const c1 = mk(ws4, "break"), c2 = mk(ws4, "wait_frame");
  add(ws4, [c1], 100, 100);
  const hits4 = hitsOf(ws4);
  const hc = hits4.find((h) => h.id === c1.id && h.kind === "block")!;
  const sc = computeSnap(ws4, DEFS, [c2], { x: hc.x, y: hc.y + hc.h }, sizeOf(ws4, [c2]), { x: 0, y: 0 }, hits4);
  ok("吸着: 終端ブロック(break)の下には付かない", sc.target.kind !== "below");
  void capDrag;
}
// 5. 吸着: 値の穴 (bool の穴には bool だけ)
{
  const ws = newWorkspace();
  const iff = mk(ws, "if"), setb = mk(ws, "set", { target: "x", value: "" });
  add(ws, [iff, setb], 100, 100);
  const hits = hitsOf(ws);
  const condSlot = hits.find((h) => h.kind === "slot" && h.id === `${iff.id}:cond`)!;
  const valSlot = hits.find((h) => h.kind === "slot" && h.id === `${setb.id}:value`)!;
  const num = [mk(ws, "op_add")], bool = [mk(ws, "op_lt")];
  const cx = condSlot.x + condSlot.w / 2, cy = condSlot.y + condSlot.h / 2;
  ok("穴: bool の穴に数のブロックははまらない", computeSnap(ws, DEFS, num, { x: 0, y: 0 }, { w: 50, h: 26 }, { x: cx, y: cy }, hits).target.kind !== "slot");
  const sb = computeSnap(ws, DEFS, bool, { x: 0, y: 0 }, { w: 50, h: 26 }, { x: cx, y: cy }, hits);
  ok("穴: bool の穴に bool ブロックがはまる", sb.target.kind === "slot" && (sb.target as any).arg === "cond");
  const vx = valSlot.x + valSlot.w / 2, vy = valSlot.y + valSlot.h / 2;
  const sv = computeSnap(ws, DEFS, num, { x: 0, y: 0 }, { w: 50, h: 26 }, { x: vx, y: vy }, hits);
  ok("穴: 値の穴に数のブロックがはまる", sv.target.kind === "slot" && (sv.target as any).arg === "value");
  applySnap(ws, num, sv, { x: 0, y: 0 }, { w: 50, h: 26 });
  ok("置く: 穴にはまる", (setb.args.value as any).blk === num[0]);
  ok("穴: 遠ければはまらない", computeSnap(ws, DEFS, bool, { x: 0, y: 0 }, { w: 50, h: 26 }, { x: 900, y: 900 }, hits).target.kind === "free");
}
{
  const ws = newWorkspace();
  const structure = mk(ws, "struct_def", { name: "Point" });
  add(ws, [structure]);
  const hits = hitsOf(ws);
  const mouth = hits.find((h) => h.kind === "mouth" && h.id === `${structure.id}:body0`)!;
  const field = [mk(ws, "decl", { name: "x", type: "int" })];
  const snap = computeSnap(ws, DEFS, field, { x: mouth.x, y: mouth.y }, sizeOf(ws, field), { x: mouth.x + 5, y: mouth.y + 5 }, hits);
  ok("struct: 宣言ブロックを項目用の口に吸着できる", snap.target.kind === "mouth" && snap.target.id === structure.id);
  applySnap(ws, field, snap, { x: mouth.x, y: mouth.y }, sizeOf(ws, field));
  ok("struct: 項目ブロックを中に保持する", structure.bodies!.body0[0] === field[0]);
}
{
  const ws = newWorkspace();
  const loop = mk(ws, "forever");
  const inner = mk(ws, "print", { value: "1" });
  loop.bodies!.body0 = [inner];
  const copies = cloneBlockTree(ws, [loop]);
  ok("複製: 入れ子を複製し、全ブロックに新しいIDを付ける",
    copies[0].id !== loop.id && copies[0].bodies!.body0[0].id !== inner.id);
}
// 関数の呼び出しを、別のスプライトに貼る。番号が同じだけの、別の関数につながない
{
  const to = newWorkspace();
  add(to, [mk(to, "func_def", { ret: "void", name: "jump", params: "" })]);
  const id = to.scripts[0].blocks[0].id;
  const call = (title: string, argc: number, a: Record<string, string> = {}): Blk => ({ id: "b900", def: "call", args: Object.fromEntries(Object.entries(a).map(([k, v]) => [k, { lit: v }])), extra: { fid: id, title, argc } });
  const [a] = cloneBlockTree(to, [call("move", 0)], true), [b] = cloneBlockTree(to, [call("jump", 0)], true), [c] = cloneBlockTree(to, [call("add", 2, { a0: "1", a1: "x" })], true);
  ok("貼る: 関数がなければ、名前のまま C++ の行にする", a.def === "cpp_line" && (a.args.line as any).lit === "move()", JSON.stringify(a));
  ok("貼る: 同じ名前の関数があれば、それにつなぐ", b.def === "call" && b.extra?.fid === id, JSON.stringify(b));
  ok("貼る: 引数も残る", (c.args.line as any)?.lit === "add(1, x)", JSON.stringify(c));
}
{
  const ws = newWorkspace(), v = mk(ws, "decl", { type: "char", name: "a", value: "'a'" }), p = mk(ws, "print", { value: "a == 'a' ? \"a\" : a" });
  add(ws, [mk(ws, "main"), v, p]);
  renameUses(ws, [{ blockId: p.id, name: "a", id: v.id }], v.id, "a", "b");
  ok("名前の変更: ' ' と \" \" の中は変えない", (p.args.value as any).lit === "b == 'a' ? \"a\" : b" && (v.args.value as any).lit === "'a'", JSON.stringify(p.args));
  const h = mk(ws, "costume_hit_group", { a: '"cat"', ga: '"体"', b: '"dog"', gb: '"体"' });
  add(ws, [mk(ws, "print", { value: "" })]);
  ws.scripts[1].blocks[0].args.value = { blk: h };
  ok("名前の変更: ヒットボックスのグループは、その画像のものだけ", renameHitGroup(ws, "cat", "体", "足") === 1 && (h.args.ga as any).lit === '"足"' && (h.args.gb as any).lit === '"体"');
}
// 6. 取り出して別の場所に置いても、ブロックの数は変わらない
{
  const ws = newWorkspace();
  const l = mk(ws, "forever");
  l.bodies!.body0 = [mk(ws, "wait_frame"), mk(ws, "print", { value: "1" })];
  add(ws, [mk(ws, "main"), l, mk(ws, "wait_frame")], 50, 50);
  add(ws, [mk(ws, "wait_frame")], 400, 50);
  const n0 = countBlocks(ws);
  const moved = removeFromWorkspace(ws, l.id);
  const size = sizeOf(ws, moved);
  applySnap(ws, moved, { target: { kind: "free" } }, { x: 300, y: 300 }, size);
  ok("保存則: ブロックの総数が変わらない", countBlocks(ws) === n0 && ws.scripts.length === 3);
}
// 7. 変数の一覧
{
  const ws = newWorkspace();
  const l = mk(ws, "forever");
  l.bodies!.body0 = [mk(ws, "decl", { name: "in", type: "double" })];
  add(ws, [mk(ws, "decl", { name: "px", type: "int" }), l]);
  ok("変数一覧: 入れ子の宣言も集める", collectDecls(ws).map((d) => `${d.name}:${d.type}`).join() === "px:int,in:double");
}
{
  const ws = newWorkspace();
  const vector = mk(ws, "struct_def", { name: "Vector" });
  vector.bodies!.body0 = [
    mk(ws, "decl", { name: "x", type: "int", value: "0" }),
    mk(ws, "decl_uninit", { name: "y", type: "int" }),
  ];
  add(ws, [vector, mk(ws, "decl", { name: "position", type: "Vector", value: "0" })]);
  ok("構造体一覧: メンバー宣言を構造体にまとめる", collectStructs(ws)[0]?.name === "Vector" &&
    collectStructs(ws)[0].members.map((m) => `${m.name}:${m.type}`).join() === "x:int,y:int");
  ok("変数一覧: struct のメンバーは独立変数にしない", collectDecls(ws).map((d) => `${d.name}:${d.type}`).join() === "position:Vector");
}
{
  const ws = newWorkspace();
  const legacy = mk(ws, "struct_def", { name: "Vector", fields: "int x, int y" });
  add(ws, [legacy]);
  ok("構造体一覧: 旧 fields 引数もメンバーを返す",
    collectStructs(ws)[0]?.members.map((m) => `${m.name}:${m.type}`).join() === "x:int,y:int");
}
// 8. 保存・読み込み
{
  const ws = newWorkspace();
  const l = mk(ws, "if"); l.bodies!.body0 = [mk(ws, "print", { value: "1" })];
  const set = mk(ws, "set", { target: "x" }); set.args.value = { blk: mk(ws, "op_add", { a: "1", b: "2" }) };
  add(ws, [mk(ws, "main"), l, set], 10, 20);
  const r = projectFromJson(projectToJson(ws), DEFS);
  ok("保存: 読み直すと同じ", r.problems.length === 0 && JSON.stringify(r.ws.scripts) === JSON.stringify(ws.scripts));
  ok("保存: 読み込み後のIDが重ならない", r.ws.nextId > ws.nextId - 1 && r.ws.nextId >= ws.nextId);
  const bad = JSON.parse(projectToJson(ws));
  bad.scripts.push({ id: "sx", x: 0, y: 0, blocks: [{ id: "bz", def: "存在しないブロック", args: {} }] });
  const r2 = projectFromJson(JSON.stringify(bad), DEFS);
  ok("保存: 未知のブロックのスクリプトは読み飛ばして理由を返す", r2.ws.scripts.length === 1 && r2.problems.some((p) => p.includes("未知のブロック")));
  const legacy = projectFromJson('{"version":1,"nextId":2,"scripts":[{"id":"s1","x":0,"y":0,"blocks":[{"id":"b1","def":"event_flag","args":{}}]}]}', DEFS);
  ok("保存: 旧旗ブロックを int main() に移行", legacy.problems.length === 0 && legacy.ws.scripts[0]?.blocks[0]?.def === "main");
  const oldStruct = projectFromJson('{"version":1,"nextId":2,"scripts":[{"id":"s1","x":0,"y":0,"blocks":[{"id":"b1","def":"struct_def","args":{"name":{"lit":"Point"},"fields":{"lit":"int x"}}}]}]}', DEFS);
  ok("保存: 旧structブロックに項目用の口を追加", Array.isArray(oldStruct.ws.scripts[0]?.blocks[0]?.bodies?.body0));
  ok("保存: JSONでなければ空のワークスペース", projectFromJson("壊れた", DEFS).ws.scripts.length === 0);
  ok("保存: 形式が違えば空", projectFromJson('{"a":1}', DEFS).problems.length === 1);
}
// ---------- 前の版のブロックの置きかえ・欄の文字の復元・1つだけ抜く・名前の変更・無効 ----------
{
  const old = { version: 1, nextId: 20, scripts: [{ id: "s1", x: 0, y: 0, blocks: [{ id: "b1", def: "main", args: {} },
    { id: "b2", def: "print", args: { value: { blk: { id: "b3", def: "contains_int", args: { a: { lit: "xs" }, b: { lit: "3" } } } } } },
    { id: "b4", def: "print", args: { value: { blk: { id: "b5", def: "to_uint", args: { a: { lit: "5" } } } } } },
    { id: "b6", def: "assert_true", args: { a: { lit: "true" }, b: { lit: '"m"' } } }] }] };
  const r = projectFromJson(JSON.stringify(old), DEFS);
  const bs = r.ws.scripts[0]?.blocks as any[];
  ok("移行: 型別だったブロックが、共通のブロックになる", !r.problems.length && bs?.[1].args.value.blk.def === "contains" && bs[1].args.value.blk.args.list.lit === "xs" && bs[1].args.value.blk.args.value.lit === "3");
  ok("移行: 「符号なし整数に変換」は static_cast<unsigned> になる", bs?.[2].args.value.blk.def === "cast" && bs[2].args.value.blk.args.type.lit === "unsigned" && bs[2].args.value.blk.args.value.lit === "5");
  ok("移行: 重複していた assert が1つになる", bs?.[3].def === "assert" && bs[3].args.cond.lit === "true" && bs[3].args.msg.lit === '"m"');
}
{
  const ws = newWorkspace();
  const p = createBlock(ws, DEFS, "add_to"), v = createBlock(ws, DEFS, "op_add"), m = createBlock(ws, DEFS, "main"), q = createBlock(ws, DEFS, "break");
  p.args.value = { lit: "7" };
  ws.scripts.push({ id: "s1", x: 0, y: 0, blocks: [m, p, q] });
  applySnap(ws, [v], { target: { kind: "slot", id: p.id, arg: "value" } }, { x: 0, y: 0 }, { w: 1, h: 1 });
  ok("欄: ブロックをはめる", !!p.args.value && "blk" in p.args.value);
  removeFromWorkspace(ws, v.id);
  ok("欄: 外すと、前に書いてあった文字に戻る", JSON.stringify(p.args.value) === '{"lit":"7"}');
  const t = removeFromWorkspace(ws, p.id, true);
  ok("1つだけ抜くと、下のブロックは残ってつながる", t.length === 1 && ws.scripts[0].blocks.map((b) => b.def).join() === "main,break");
}
{
  const ws = newWorkspace();
  const mk = (def: string, args: Record<string, string>) => { const b = createBlock(ws, DEFS, def); for (const [k, v] of Object.entries(args)) b.args[k] = { lit: v }; return b; };
  const d = mk("decl", { name: "x", value: "1" }), g = mk("decl", { name: "x", value: "9" }), u = mk("print", { value: 'x + p.x + max(x, 2) + to_string(xx) + "x"' }), f = mk("func_def", { name: "f", params: "" }), gu = mk("print", { value: "x" });
  ws.scripts.push({ id: "s1", x: 0, y: 0, blocks: [mk("main", {}), d, u] }, { id: "s2", x: 0, y: 0, blocks: [g] }, { id: "s3", x: 0, y: 0, blocks: [f, gu] });
  const n = renameUses(ws, convertWorkspace(ws, DEFS).uses, d.id, "x", "点");
  ok("名前の変更: その変数を使っている所だけが変わる (項目・文字列・別の変数はそのまま)", n === 2 && (u.args.value as any).lit === '点 + p.x + max(点, 2) + to_string(xx) + "x"' && (gu.args.value as any).lit === "x", (u.args.value as any).lit);
  u.extra = { disabled: true };
  ok("無効: 変換されない", !convertWorkspace(ws, DEFS).text.includes("max("));
}
{
  // ファイルの名前の欄: 作品のフォルダのファイルから選べる
  const ws = newWorkspace(), files = ["a.txt", "木.obj", "sub/b.OBJ"], syms = collectSymbols([ws]);
  const got = (def: string, arg: string, text: string, all: boolean) => { const r = getSuggestions(createBlock(ws, DEFS, def), { k: "in", name: arg } as any, arg, text, text.length, syms, [], {}, [], files, all); return `${r.items.map((x) => x.value).join()} ${r.replaceStart}-${r.replaceEnd}`; };
  ok("ファイルの候補: 開いたときは、今の文字でしぼらない", got("model3d", "file", '"木.obj"', true) === '"木.obj","sub/b.OBJ" 0-7', got("model3d", "file", '"木.obj"', true));
  ok("ファイルの候補: 打つと、しぼる", got("model3d_rad", "file", "sub", false) === '"sub/b.OBJ" 0-3', got("model3d_rad", "file", "sub", false));
  ok("ファイルの候補: 読むブロックは、全部のファイル", got("read_text_file", "path", "", true) === '"a.txt","木.obj","sub/b.OBJ" 0-0', got("read_text_file", "path", "", true));
}
{
  // メソッドの ( ) の後ろの候補と、template のメソッドへの変換
  const ws = newWorkspace(), m = createBlock(ws, DEFS, "method_mods_def"), part = { k: "name", name: "mods" } as any;
  ws.scripts.push({ id: "s1", x: 0, y: 0, blocks: [m] });
  const items = (text: string) => getSuggestions(m, part, "mods", text, text.length, collectSymbols([ws]), []).items.map((x) => x.value);
  ok("( ) の後ろ: & と && も候補に出る", ["&", "&&", "const &", "& noexcept", "&& noexcept"].every((v) => items("").includes(v)), items("").join());
  ok("( ) の後ろ: && の途中でも候補に出る", items("&& n").includes("&& noexcept") && !items("&").length, items("&& n").join());
  const to = getSimilarTargets(m, DEFS).map((x) => x.def);
  ok("template のメソッドに変えられる", to.includes("method_tmpl_def"), to.join());
  convertToSimilar(m, "method_tmpl_def");
  ok("template のメソッドに変えても、名前・引数・後ろの言葉が残る", m.def === "method_tmpl_def" && (m.args.params as any).lit === "Player&& o" && (m.args.mods as any).lit === "noexcept" && (m.args.tparam as any).lit === "typename T", JSON.stringify(m.args));
}
{
  // 可変長 template の関数を呼ぶブロックと、concept の候補
  const ws = newWorkspace();
  const f = createBlock(ws, DEFS, "template_pack_func"), c = createBlock(ws, DEFS, "concept_def"), g = createBlock(ws, DEFS, "template_con_func");
  ws.scripts.push({ id: "s1", x: 0, y: 0, blocks: [f] }, { id: "s2", x: 0, y: 0, blocks: [c] }, { id: "s3", x: 0, y: 0, blocks: [g] });
  const e = callExtra(collectFuncs(ws).find((x) => x.id === f.id)!) as { argc: number; optional: number; labels: string[] };
  ok("可変長: 呼び出しブロックの欄は 1 つで、空でもよい", e.argc === 1 && e.optional === 1 && e.labels[0] === "args...", JSON.stringify(e));
  const part = { k: "name", name: "con" } as any, got = getSuggestions(g, part, "con", "", 0, collectSymbols([ws]), []).items.map((x) => x.value);
  ok("concept: 自分で作った条件と標準の条件が候補に出る", got[0] === "Number" && got.includes("integral"), got.join());
  const n = convertToSimilar(c, "concept_req_def"), back = (c.bodies!.body0.push(createBlock(ws, DEFS, "req_ret")), convertToSimilar(c, "concept_def"));
  ok("concept: 中に並べる形と行き来できる", n !== undefined && !c.bodies?.body0 && !!back?.includes("削除"), String(back));
}
{
  // std::array のブロック: 変数パネル・候補・型を書いた変数との行き来
  const ws = newWorkspace(), a = createBlock(ws, DEFS, "decl_std_array"), v = (k: string) => (a.args[k] as any)?.lit;
  ws.scripts.push({ id: "s1", x: 0, y: 0, blocks: [a] });
  const d = collectDecls(ws)[0], syms = JSON.stringify(collectSymbols([ws]));
  ok("std::array: 変数パネルと候補に、大きさまで出る", d.name === "a" && d.type === "array<int, 3>" && syms.includes("array<int, 3>"), JSON.stringify(d));
  convertToSimilar(a, "decl");
  ok("std::array → ふつうの変数: 型の欄に大きさが入る", v("type") === "array<int, 3>" && v("value") === "{1, 2, 3}" && !a.args.size, JSON.stringify(a.args));
  convertToSimilar(a, "decl_std_array");
  ok("ふつうの変数 → std::array: 型と大きさに分かれる", v("type") === "int" && v("size") === "3" && v("name") === "a", JSON.stringify(a.args));
}
{
  // 類似ブロックへの変換は、全部の組み合わせで、欄がそろったブロックになる
  const bad: string[] = [];
  for (const id of Object.keys(DEFS)) {
    const ws = newWorkspace();
    for (const t of getSimilarTargets(createBlock(ws, DEFS, id), DEFS)) {
      const b = createBlock(ws, DEFS, id);
      convertToSimilar(b, t.def);
      const want = createBlock(ws, DEFS, t.def);
      if (Object.keys(want.args).some((k) => k !== "fields" && !b.args[k]) || Object.keys(want.bodies ?? {}).some((k) => !b.bodies?.[k])) bad.push(`${id}→${t.def}`);
    }
  }
  ok("類似変換: どの組み合わせでも欄が欠けない", !bad.length, bad.slice(0, 8).join(" "));
}
// 折りたたみ
{
  const ws = newWorkspace(), inner = mk(ws, "wait_frame"), loop = mk(ws, "while", { cond: "true" }), m = mk(ws, "main"), v = mk(ws, "op_add");
  inner.args = { ...inner.args }; loop.bodies!.body0 = [inner]; loop.args.cond = { blk: v };
  add(ws, [m, loop]);
  const plain = convertWorkspace(ws, DEFS).text;
  setFolded(m, true); setFolded(loop, true);
  ok("折りたたみ: 変換の結果は変わらない", convertWorkspace(ws, DEFS).text === plain);
  ok("折りたたみ: 保存して開いても残る", projectFromJson(projectToJson(ws), DEFS).ws.scripts[0].blocks[0].extra?.folded === true);
  const h = hitsOf(ws).find((q) => q.id === m.id)!, w = mk(ws, "wait_frame"), pos = { x: h.x, y: h.y + h.h };
  ok("折りたたみ: 閉じた main の下には、つながらない", computeSnap(ws, DEFS, [w], pos, { w: 60, h: 36 }, pos, hitsOf(ws)).target.kind === "free");
  ok("折りたたみ: 見出しの中のブロックを見せるときは、その外側だけ開く", unfoldTo(ws, v.id) && !isFolded(m) && isFolded(loop));
  ok("折りたたみ: 中のブロックを見せるときは、全部開く", unfoldTo(ws, inner.id) && !isFolded(loop) && !unfoldTo(ws, inner.id));
}
{
  // コメント (付せん)
  const ws = newWorkspace(), m = createBlock(ws, DEFS, "main"), v = createBlock(ws, DEFS, "decl"), w = createBlock(ws, DEFS, "while");
  ws.scripts.push({ id: "s1", x: 100, y: 50, blocks: [m, v, w] });
  const before = convertWorkspace(ws, DEFS).text;
  const n = { x: 40, y: 5, w: 200, h: 150, text: "説明\n2行目" };
  setNoteOf(v, n);
  ws.notes = [{ id: "n90", x: 10, y: 300, w: 200, h: 150, text: "メモ", folded: true }];
  ok("コメント: C++ (中間コード) には出ない", convertWorkspace(ws, DEFS).text === before);
  const hits = hitsOf(ws), hv = hits.find((h) => h.id === v.id && h.kind === "block")!, bs = noteBoxes(ws, hits);
  ok("コメント: 置いたものは、その場所に出る。たたむと低くなる", bs[0].x === 10 && bs[0].y === 300 && bs[0].h === 26 && !bs[0].from, JSON.stringify(bs[0]));
  ok("コメント: 付けたものは、ブロックの右に出る", bs[1].key === v.id && bs[1].x === hv.x + hv.w + 40 && bs[1].y === hv.y + 5 && bs[1].script === "s1", JSON.stringify(bs[1]));
  const back = projectFromJson(projectToJson(ws), DEFS);
  ok("コメント: 保存して開くと、元のまま", !back.problems.length && JSON.stringify(back.ws.notes) === JSON.stringify(ws.notes) && JSON.stringify(noteOf(back.ws.scripts[0].blocks[1])) === JSON.stringify(n), back.problems.join());
  ok("コメント: 開いたあとに作るIDと重ならない", back.ws.nextId > 90);
  const [c] = cloneBlockTree(ws, [v]);
  setNoteOf(c, { ...noteOf(c)!, text: "変えた" });
  ok("コメント: 複製すると、別のコメントになる", noteOf(v)!.text === n.text && noteOf(c)!.text === "変えた");
  setFolded(m, true);
  ok("コメント: 折りたたみで隠れたブロックのものは出さない", noteBoxes(ws, hitsOf(ws)).length === 1);
  setNoteOf(v, undefined);
  ok("コメント: 外すと、何も残らない", v.extra === undefined, JSON.stringify(v.extra));
  const bad = projectFromJson(JSON.stringify({ version: 1, nextId: 1, scripts: [{ id: "s1", x: 0, y: 0, blocks: [{ id: "b1", def: "main", args: {}, extra: { note: { text: 3 } } }] }], notes: [{ id: "n1", text: "x" }, 5, { id: "n2", x: 0, y: 0, w: 1, h: 1, text: "小" }] }), DEFS);
  ok("コメント: 壊れたものだけ読み飛ばす", bad.ws.scripts.length === 1 && !noteOf(bad.ws.scripts[0].blocks[0]) && bad.ws.notes?.length === 1 && bad.ws.notes[0].w === 110 && bad.problems.length === 2, bad.problems.join());
  ok("コメント: ないものは、保存の形が前と同じ", !("notes" in JSON.parse(projectToJson(newWorkspace()))));
}
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
