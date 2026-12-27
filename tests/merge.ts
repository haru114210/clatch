// 名前の変更と、ほかの作品のスプライトを入れる (合体) のテスト
// 実行: node tests/merge.ts (g++ が必要)
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { convertWorkspace } from "../editor/core/convert.ts";
import { DEFS } from "../editor/core/defs.ts";
import { collectFuncs, joinSprites, projectFromJson, renameUses } from "../editor/core/edit.ts";
import { mergeParts, sameSprite, usesOf } from "../editor/core/merge.ts";
import type { MergePart } from "../editor/core/merge.ts";
import { toCpp } from "../src/build.ts";

let total = 0, failed = 0;
const ok = (name: string, good: boolean, note: unknown = "") => { total++; if (!good) { failed++; console.log("NG ", name, typeof note === "string" ? note : JSON.stringify(note)); } };
type B = { def: string; args?: Record<string, string>; body?: B[]; extra?: object; id?: string };
let n = 0;
const blk = (b: B): any => ({ id: b.id ?? `b${++n}`, def: b.def, args: Object.fromEntries(Object.entries(b.args ?? {}).map(([k, v]) => [k, { lit: v }])), ...(b.body ? { bodies: { body0: b.body.map(blk) } } : {}), ...(b.extra ? { extra: b.extra } : {}) });
const part = (id: string, scripts: B[][], costumes: MergePart["costumes"] = [], sounds: MergePart["sounds"] = []): MergePart => ({ id, name: id, ws: projectFromJson(JSON.stringify({ version: 1, nextId: 900, scripts: scripts.map((l, i) => ({ id: `s${i}`, x: 0, y: i * 300, blocks: l.map(blk) })) }), DEFS).ws, costumes, sounds });
const dir = mkdtempSync(join(tmpdir(), "clatch-merge-"));
// g++ は時間がかかるので、4 つまで同時に動かす
let k = 0, busy = 0;
const line: (() => void)[] = [], waits: Promise<void>[] = [];
const exec = (file: string, args: string[]) => new Promise<{ ok: boolean; out: string; err: string }>((done) => execFile(file, args, { encoding: "utf8", cwd: dir, timeout: 120000 }, (e, out, err) => done({ ok: !e, out, err })));
async function gpp(cpp: string, more: string[]) {
  if (busy >= 4) await new Promise<void>((go) => line.push(go)); else busy++;
  const f = join(dir, `m${++k}`);
  writeFileSync(`${f}.cpp`, cpp);
  const r = await exec("g++", ["-std=c++20", "-O0", ...(process.env.CLATCH_WATCH ? ["-DRT_WATCH"] : []), process.platform === "win32" ? "-static" : "-pthread", "-I", fileURLToPath(new URL("../runtime", import.meta.url)), `${f}.cpp`, ...(more.length ? more : ["-o", `${f}.exe`])]);
  const next = line.shift(); if (next) next(); else busy--;
  return { ...r, exe: `${f}.exe` };
}
const check = (name: string, parts: MergePart[], want: string) => { const p = run(parts); waits.push(p.then((got) => ok(name, got === want, got))); };
async function run(parts: MergePart[]): Promise<string> {
  const c = convertWorkspace(joinSprites(parts).ws, DEFS), bad = c.diags.filter((d) => (d as { sev?: string }).sev !== "warning");
  if (bad.length) return `変換: ${JSON.stringify(bad)}`;
  const r = toCpp(c.text);
  if (!r.ok) return `型: ${r.errors.join(" / ")}`;
  const e = await gpp(r.cpp, []);
  return e.ok ? (await exec(e.exe, [])).out.replace(/\r/g, "").trim().replace(/\n/g, " ") : `g++: ${e.err.slice(0, 400)}`;
}
const print = (value: string): B => ({ def: "print", args: { value } }), decl = (type: string, name: string, value: string): B => ({ def: "decl", args: { type, name, value } });
const func = (ret: string, name: string, params: string, ...body: B[]): B[] => [{ def: "func_def", args: { ret, name, params } }, ...body], ret = (value: string): B => ({ def: "return", args: { value } });

try {
  {
    // 名前の変更: 「C++ { }」の中・「文字をかく」の欄・無効にしたブロック・関数の中の同じ名前
    const p = part("stage", [[{ def: "main" }, { def: "raw_cpp", args: { code: 'hp = hp + o.hp; puts("hp");' } }, { def: "draw_text", args: { text: "to_string(hp)" } }, { ...print("hp"), extra: { disabled: true } }], [decl("int", "hp", "3")], func("void", "f", "int hp", print("hp"))]);
    const g = p.ws.scripts[1].blocks[0], lits = () => p.ws.scripts.flatMap((s) => s.blocks.flatMap((b) => Object.entries(b.args).filter(([x]) => ["code", "text", "value"].includes(x)).map(([, a]) => (a as { lit: string }).lit))).join("|");
    renameUses(p.ws, usesOf(p.ws), g.id, "hp", "体力", (s) => s !== p.ws.scripts[2]);
    ok("名前の変更: C++ { }・文字の欄・無効のブロックも変わる。引数の同じ名前は、そのまま", lits() === '体力 = 体力 + o.hp; puts("hp");|to_string(体力)|体力|3|hp', lits());
  }
  {
    // 「無効」や、呼び出す関数だけが違うものは、同じとみなさない
    const f = (disabled: boolean) => func("void", "f", "", print("1"), { ...print("2"), ...(disabled ? { extra: { disabled: true } } : {}) });
    const a = part("stage", [[{ def: "main" }, { def: "cpp_line", args: { line: "f()" } }], f(true)]), b = part("x1", [[{ def: "main" }, print('"B"'), { def: "cpp_line", args: { line: "f()" } }], f(false)]);
    const note = mergeParts([a], [b], false);
    ok("合体: 「無効」だけが違う関数は、別に残す", JSON.stringify(note.renamed) === '[["f","f2"]]' && !note.shared.length, note);
    ok("合体: 「無効」だけが違う作品は、同じスプライトではない", !sameSprite(part("p", [f(true)]), part("q", [f(false)])) && sameSprite(part("p", [f(true)]), part("q", [f(true)])));
    const draw = (to: string): B[] => [{ id: `d_${to}`, def: "func_def", args: { ret: "void", name: "draw", params: "" } }, { def: "call", extra: { fid: `f_${to}`, title: to, argc: 0 } }];
    const one = (n: string): B[] => [{ id: `f_${n}`, def: "func_def", args: { ret: "void", name: n, params: "" } }, print(`"${n}"`)];
    const c = part("stage", [[{ def: "main" }], draw("one"), one("one")]), d = part("x1", [draw("two"), one("two")]), n2 = mergeParts([c], [d], false);
    ok("合体: 呼び出す関数だけが違う関数も、別に残す", JSON.stringify(n2.renamed) === '[["draw","draw2"]]' && !n2.shared.length, n2);
  }
  const base = () => [[{ def: "main" }, print("score"), print("twice(score)")], [decl("int", "score", "1")], func("int", "twice", "int n", ret("n * 2"))] as B[][];
  {
    // 別々に作った作品。同じ名前の変数は、別のもの
    const a = part("stage", base()), b = part("x1", [[{ def: "main" }, print("score + 100"), print("twice(5)")], [decl("int", "score", "1")], func("int", "twice", "int n", ret("n + n"))]);
    const note = mergeParts([a], [b], false);
    ok("合体: ぶつかった名前を変える", JSON.stringify(note.renamed) === '[["score","score2"],["twice","twice2"]]' && note.main === "main2" && !note.shared.length, note);
    const text = JSON.stringify(b.ws.scripts);
    ok("合体: 使っている所も変わる", text.includes("score2 + 100") && text.includes("twice2(5)"), text);
    check("合体: 元のほうは、そのまま動く", [a, b], "1 2");
  }
  {
    // 同じ作品から分かれたもの。足した分だけが増える
    const a = part("stage", base()), b = part("x1", [...base(), func("int", "thrice", "int n", ret("twice(n) + n + score"))]);
    ok("同じスプライトかどうか", sameSprite(a, part("x2", base())) && !sameSprite(a, b));
    const note = mergeParts([a], [b], true);
    ok("合体: 同じものは 1 つにまとめて、足した関数だけが残る", !note.renamed.length && note.shared.sort().join() === "main,score,twice" && b.ws.scripts.length === 1, [note, b.ws.scripts.length]);
    a.ws.scripts[0].blocks.push(blk(print("thrice(score)")));
    check("合体: まとめたあとも動く", [a, b], "1 2 4");
  }
  {
    // 中身は同じでも、使っているものが違えば、別の関数にする
    const f = () => func("int", "next", "", ret("speed + 1"));
    const a = part("stage", [[{ def: "main" }, print("next()")], [decl("int", "speed", "1")], f()]), b = part("x1", [[decl("int", "speed", "50")], f(), func("int", "far", "", ret("next()"))]);
    const note = mergeParts([a], [b], true);
    ok("合体: 違う変数を使う関数は、まとめない", !note.shared.length && note.renamed.map((x) => x[1]).join() === "speed2,next2", note);
    a.ws.scripts[0].blocks.push(blk(print("far()")));
    check("合体: それぞれの変数を使う", [a, b], "2 51");
  }
  {
    // 型・画像・音
    const st = (f: string): B[] => [{ def: "struct_def", args: { name: "P" }, body: [decl("int", f, "4")] }];
    const a = part("stage", [[{ def: "main" }, decl("P", "p", "P{}"), print("p.x")], st("x")], [{ name: "猫", dataUrl: "data:1" }, { name: "犬", dataUrl: "data:2" }], [{ name: "ピッ", dataUrl: "data:3" }]);
    const b = part("x1", [st("y"), func("int", "g", "P q, list<P> l", decl("P", "P1", "P{}"), ret("q.y + l[0].y + P1.y")), func("string", "pic", "", ret('"猫"')), func("void", "d", "", { def: "stamp", args: { name: '"猫"', x: "0", y: "0" } }, print('"猫"'))], [{ name: "猫", dataUrl: "data:9" }, { name: "犬", dataUrl: "data:2" }], [{ name: "ピッ", dataUrl: "data:3" }]);
    const note = mergeParts([a], [b], false), text = JSON.stringify(b.ws.scripts);
    ok("合体: 型の名前を、使っている所ごと変える", text.includes("P2 q, list<P2> l") && text.includes('"P1"') && text.includes('"P2{}"'), text);
    ok("合体: 画像の名前は、欄も式の中も変える。表示する文字は変えない", b.costumes.map((c) => c.name).join() === "猫2" && (text.match(/猫2/g) ?? []).length === 2 && text.includes('"value":{"lit":"\\"猫\\""}'), [b.costumes, text]);
    ok("合体: 同じ画像と音は、1 つにまとめる", note.shared.includes("犬") && note.shared.includes("ピッ") && !b.sounds.length, note);
    b.ws.scripts = b.ws.scripts.slice(0, 2);
    a.ws.scripts[0].blocks.push(blk(print("g(P2{}, {P2{}})")));
    check("合体: 型を変えたあとも動く", [a, b], "4 12");
  }
  {
    // 呼び出すブロックが残っている関数は、中身が同じでも残す
    const a = part("stage", base()), b = part("x1", [...base().slice(1)]);
    const id = b.ws.scripts[1].blocks[0].id;
    b.ws.scripts.push({ id: "s9", x: 0, y: 0, blocks: [blk({ def: "func_def", args: { ret: "void", name: "h", params: "" } }), blk({ def: "call", extra: { fid: id, title: "twice", labels: ["n"], argc: 1 } })] });
    const note = mergeParts([a], [b], false);
    ok("合体: ブロックで呼んでいる関数は残り、名前も合う", note.renamed.some((x) => x[1] === "twice2") && collectFuncs(b.ws).some((f) => f.name === "twice2") && b.ws.scripts.at(-1)!.blocks[1].extra?.title === "twice2", [note, b.ws.scripts.at(-1)]);
  }
  {
    // main() の中に return 0 がある
    const a = part("stage", [[{ def: "main" }, print("1")]]), b = part("x1", [[{ def: "main" }, { def: "if", args: { cond: "1 > 2" }, body: [ret("0")] }, print("7")]]);
    const note = mergeParts([a], [b], false);
    a.ws.scripts[0].blocks.push(blk({ def: "cpp_line", args: { line: `${note.main}()` } }));
    check("合体: return 0 のある main() も、関数にして呼べる", [a, b], "1 7");
  }
  // サンプルどうしを合体して、C++ にできるか
  const sample = (name: string, id: string): MergePart[] => { const p = JSON.parse(readFileSync(new URL(`../examples/${name}.clatch.json`, import.meta.url), "utf8")); return (p.sprites ?? [{ name: "ステージ", ws: p }]).map((s: any, i: number) => ({ id: id || i ? `${id}${i}` : "stage", name: s.name, ws: projectFromJson(JSON.stringify({ version: 1, nextId: s.ws.nextId, scripts: s.ws.scripts }), DEFS).ws, costumes: s.costumes ?? [], sounds: s.sounds ?? [] })); };
  const assets = (l: MergePart[]) => l.flatMap((p) => p.costumes).map((c, i) => `costume _#c${i} name ${JSON.stringify(c.name)} "c${i}.png"${((c.hits ?? []) as { name: string; shapes: unknown[] }[]).flatMap((g) => g.shapes.map(() => ` hit ${JSON.stringify(g.name)} rect 0 0 20 20`)).join("")}\n`).join("") + l.flatMap((p) => p.sounds).map((s, i) => `sound _#s${i} name ${JSON.stringify(s.name)} "s${i}.wav"\n`).join("");
  for (const [x, y, share] of [["star_catch", "coin_jump", false], ["suzanne", "donut3d", false], ["coin_jump", "coin_jump", true], ["coin_jump", "coin_jump", false], ["wave_grid", "suzanne", false]] as const) {
    const a = sample(x, ""), b = sample(y, "n");
    mergeParts(a, b, share);
    const all = [...a, ...b], c = convertWorkspace(joinSprites(all).ws, DEFS), r = toCpp(c.text + assets(all));
    ok(`サンプル ${x} + ${y}: C++ になる`, !c.diags.length && r.ok && (!share || !b[0].ws.scripts.length), r.ok ? c.diags : r.errors);
    if (r.ok && !share) waits.push(gpp(r.cpp, ["-fsyntax-only", "-DRT_SDL3", ...(process.platform === "linux" ? ["-I", fileURLToPath(new URL("../vendor/sdl3-linux-x64/include", import.meta.url))] : [])]).then((e) => ok(`サンプル ${x} + ${y}: g++ が通る`, e.ok, e.err.slice(0, 500))));
  }
  await Promise.all(waits);
} finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* まだ使っている */ } }
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
