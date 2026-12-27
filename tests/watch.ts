// 「止めて、今の値を見る」のテスト。後半は、本物の g++ で作ったプログラムを runner.cjs で動かして、止めながら値を調べる。
// 実行: node tests/watch.ts (g++ と SDL3 が必要)
import { execFile, spawn, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brief, groupsOf, lookup, namesIn, readReport, valuesOf } from "../editor/core/watch.ts";
import type { Report, Value } from "../editor/core/watch.ts";
import { program } from "../bench/kit.ts";
import { compile } from "../src/build.ts";
import { toCpp } from "../src/pipeline.ts";

let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail: unknown = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail)}`); } };

// ---- 届いた値を、画面に出す行にする ----
{
  const mk = (x: string, hp: string): Report => ({ why: "at", frame: 1, at: "L3", msg: "", fns: [{ n: "Player::walk", k: [{ n: "this", t: "Player", k: [{ n: "hp", t: "int", v: hp }] }, { n: "_loop", t: "int", v: "0" }] }, { n: "main", k: [{ n: "x", t: "int", v: x }] }],
    globals: [{ n: "v", t: "vector", v: "250 個", k: [{ n: "[0]", t: "int", v: "1" }, { n: "[1]", t: "int", v: "2" }] }, { n: "p", t: "*", v: "→ x" }] });
  const a = mk("1", "3"), b = mk("2", "3"), g = groupsOf(b, new Set(["/v"]), valuesOf(a)), all = g.flatMap((q) => q.rows);
  ok("行: 今いる関数が先で、グローバル変数が最後", g.map((q) => q.title).join() === "Player::walk( ) の中,main( ) の中,グローバル変数");
  ok("行: this は最初から開いている。変換で作った変数は出さない", g[0].rows.map((r) => r.name).join() === "this,hp");
  ok("行: 変わった値だけに印", all.filter((r) => r.changed).map((r) => r.name).join() === "x", all);
  ok("行: 開いたリストの、出し切れない分", all.some((r) => r.name === "ほか 248 個"));
  const c = groupsOf(mk("2", "4"), new Set(["2:Player::walk/this"]), valuesOf(b));
  ok("行: 閉じていても、中が変われば印", c[0].rows.length === 1 && c[0].rows[0].changed);
  const first = groupsOf(b, new Set(), new Map([["1:main", ""], ["1:main/x", "2"]]));
  ok("行: 入ったばかりの関数には、印を付けない", !first[0].rows.some((r) => r.changed));
  ok("行: 型の名前", all.find((r) => r.name === "p")?.type === "ポインタ" && all.find((r) => r.name === "v")?.type === "list");
  ok("こわれた知らせは捨てる", readReport("{") === null && readReport('{"why":1}') === null);
}
// ---- C++ ----
const SRC = `enum Scene#e1 { Play, Clear }
struct P#s1 { hp#f1: int = 3, nm#f2: string = "敵" }
global score#g1: int = 5
global sc#g2: Scene#e1 = Scene#e1.Clear
func add#f9(a#a1: int, p#a2: ref<P#s1>) -> int {
  p#a2.hp = p#a2.hp - 1
  return a#a1 + p#a2.hp
}
main {
  var p#v1: P#s1
  var xs#v2: list<int> = list<int>[1, 2]
  for var i#v3: int = 0; i#v3 < 2; i#v3 = i#v3 + 1 {
    score#g1 = score#g1 + add#f9(i#v3, p#v1)
  }
  print(score#g1)
  while true {
    score#g1 = score#g1 + 1
    wait_frame
  }
}
`;
const r0 = toCpp(SRC), r = toCpp(SRC, { watch: true }), calm = toCpp(SRC, { watch: true, still: true }); // still: 仕掛けだけ。速い形への書きかえはしない
if (!r0.ok || !r.ok || !calm.ok) { console.log("NG 変換", !r.ok && r.errors); process.exit(1); }
ok("C++: 頼まなければ、仕掛けは作らない", r0.watch === undefined && r0.cpp === r.cpp && !/RT_AT|RT_VAR|rt_w_/.test(r.cpp));
ok("C++: 仕掛けを入れても、行の数は同じ", !!r.watch && r.watch.split("\n").length === r.cpp.split("\n").length);
{ // 待つ関数の終わりにも入れると、呼ぶたびに全部の値を送って、とても遅くなる
  const w = toCpp("func nap#f1() {\n  wait_frame\n}\nmain {\n  nap#f1()\n}\n", { watch: true });
  ok("C++: 最後の値を送るのは、main の終わりだけ", w.ok && w.watch!.split("rt_w_end();").length === 2 && /rt_w_end\(\)/.test(w.watch!.split("main_body_1() {")[1]), w.ok ? w.watch!.slice(-700) : w.errors);
}
{ // 行ごとに仕掛けを取ると、codes に出る C++ と同じになる
  // rt_vat(xs, i, __LINE__) と rt_sat を xs.at(i) に、s[rt_upto(i, s.size())] を s.at(i) にそろえる
  const at = (s: string): string => {
    const i = s.search(/rt_[vs]at\(/); if (i < 0) return s.replace(/([\w.>-]+)\[rt_upto\((.*?), \1\.size\(\)\)\]/g, "$1.at($2)");
    const cut = [i + 6]; let d = 0, k = i + 6;
    for (; k < s.length; k++) { if ("([{".includes(s[k])) d++; else if (")]}".includes(s[k])) { if (!--d) break; } else if (s[k] === "," && d === 1) cut.push(k); }
    return at(`${s.slice(0, i)}${s.slice(cut[0] + 1, cut[1])}.at(${s.slice(cut[1] + 2, cut[2])})${s.slice(k + 1)}`);
  };
  // くり返しの仕掛け (RT_HOT など) は、かっこの終わりまで取る
  const hot = (s: string): string => {
    const m = / ?RT_(?:HOT|COLD|ROOM|SYNC|TURN|WHEN|OPEN|CLOSE|FNS|FIND|TAIL)\(/.exec(s); if (!m) return s;
    let d = 1, k = m.index + m[0].length, q = false;
    for (; d; k++) { if (s[k] === '"' && s[k - 1] !== "\\") q = !q; else if (!q) d += s[k] === "(" ? 1 : s[k] === ")" ? -1 : 0; }
    return hot(s.slice(0, m.index) + s.slice(s[k] === ";" ? k + 1 : k));
  };
  const bare = (s: string) => at(hot(s).replace(/, __LINE__, rt_c\d+\)/g, ", __LINE__)")).replace(/if \(RT_W_WATCH [\w, ]+; true\) /g, "").replace(/ ?(?:RT_(?:AT|VAR|FN|LOOP)|rt_w_start|rt_w_end)\((?:"[^"]*"|\((?:[^()]|\([^()]*\))*\)|[^"()])*\);/g, "").replace(/ inline const char\* rt_w_enum.*$|( public:)? static const char\* rt_tn\(\).*?\} (private:)?(?= \/\/|$)/g, "").replace(/\s+/g, " ").trim();
  const a = r.cpp.split("\n").map(bare), b = calm.watch!.split("\n").map(bare), i = a.findIndex((x, k) => x !== b[k]);
  ok("C++: 仕掛けを取ると、codes に出る C++ と同じ", i < 0, [a[i], b[i]]);
}

{ // 文字列とリストの両方に使う template。codes では 2 つに分かれるので、仕掛けを入れても同じだけ分かれる
  const w = toCpp(`template <T#t1> func pick#f1(v#a: T#t1, i#b: int) -> int {\n  return v#a[i#b] == v#a[0] ? 1 : 0\n}\nmain {\n  var s#s1: string = "aba"\n  var xs#x1: list<int> = list<int>[1, 2]\n  print(pick#f1(s#s1, 2))\n  print(pick#f1(xs#x1, 1))\n}\n`, { watch: true });
  ok("C++: 文字列とリストの両方に使う template でも、行の数は同じ", w.ok && !!w.watch && /rt_vat/.test(w.watch) && /rt_sat/.test(w.watch), w.ok ? w.watch ?? "行の数が違う" : w.errors);
}

{ // 1 行で書くラムダ。仕掛けや速い形で長さが変わっても、codes に出す C++ と同じ行に分ける
  const bad = [1, 2, 3, 4, 5, 6, 8].filter((k) => { const p = program((b, top) => top(b("main"), b("cpp_line", { line: `auto g = [](int a) { return [a](int b) { return a + b; }; }; auto f = [](int x) { return ${Array(k).fill("(x * 73 + 41) % 100").join(" + ")}; }; auto h = [](double a) { return ${Array(k).fill("(a * 3 + 1) / 2").join(" + ")}; }; cout << g(1)(5) << f(3) << h(2);` }))); return !p.watch?.includes("RT_FNS") || !p.fast; });
  ok("C++: 1 行のラムダがあっても、行の数は同じ", !bad.length, bad);
}

{ // 書き戻す所 (変数の数 × 文の数) が多すぎると、ビルドがとても長くなる
  const many = (vars: number, rows: number) => program((b, top) => top(b("main"), b("cpp_line", { line: `double s = 0; for (int i = 0; i < 9; i++) { ${Array.from({ length: vars }, (_, k) => `double v${k} = i;`).join(" ")} ${Array.from({ length: rows }, (_, k) => `v${k % vars} += s;`).join(" ")} s += v1; } cout << s;` }))).watch ?? "";
  const few = many(5, 20), lots = many(40, 200);
  ok("C++: 大きすぎるくり返しでは、写しを使わない", /RT_OPEN\(/.test(few) && !!lots && !/RT_OPEN\(/.test(lots) && lots.length < 40000, [few.length, lots.length]);
}

const root = mkdtempSync(join(tmpdir(), "clatch-watch-"));
const { createRunner } = createRequire(import.meta.url)("../runner.cjs");
const runtimeDir = fileURLToPath(new URL("../runtime", import.meta.url));
// CLATCH_WATCH=1: エディタと同じように、先に作った部品と軽い最適化を使う
const pch = process.env.CLATCH_WATCH === "1" ? createRequire(import.meta.url)("../pch.cjs").createPch({ execFile, dir: join(root, "pch"), runtimeDir }) : undefined;
let quick = 0;
const runner = createRunner({ execFile: (cmd: string, args: string[], ...x: [any]) => { if (args.includes("-O1")) quick++; return execFile(cmd, args, ...x); }, spawn, tmpDir: root, runtimeDir, pch });
{
  const names = (s: string) => namesIn(s).join(" ");
  ok("式の中の変数を取り出す", names("p.x + v[i].y") === "p.x v[i].y i" && names("f(a, b->c)") === "a b->c" && names("v.size() > 0") === "v" && names('"a b" + 名前') === "名前" && names("std::max(a, 3.5e2)") === "a", [names("p.x + v[i].y"), names("f(a, b->c)"), names("v.size() > 0"), names('"a b" + 名前'), names("std::max(a, 3.5e2)")]);
  const n = (v: string, nm = ""): Value => ({ n: nm, t: "int", v });
  const r: Report = { why: "at", frame: 0, at: "", msg: "", fns: [{ n: "m", k: [{ n: "this", t: "P", k: [n("3", "hp")] }, n("1", "i"), n("9", "i"), { n: "v", t: "vector", v: "9 個", k: [...Array(9)].map((_, i) => n(String(i * 2), `[${i}]`)) }, { n: "d", t: "map", v: "1 個", k: [n("7", '"a"')] }] }], globals: [n("5", "g"), n("6", "i")] };
  const at = (s: string, fn = 0) => { const v = lookup(r, fn, s); return v ? brief(v) : ""; };
  ok("書いてある変数の値を探す", at("hp") === "3" && at("this->hp") === "3" && at("i") === "9" && at("i", -1) === "6" && at("g") === "5" && at("v[3]") === "6" && at("v[g]") === "10" && at("v[99]") === "" && at('d["a"]') === "7" && at("zz") === "", ["hp", "this->hp", "i", "g", "v[3]", "v[g]", "v[99]", 'd["a"]', "zz"].map((s) => at(s)));
  ok("1 行にまとめた値", at("v") === "[0, 2, 4, 6, 8, 10, …] (9 個)" && at("this") === "{hp=3}" && at("d") === '{"a"=7}', [at("v"), at("this"), at("d")]);
}
const row = (text: string) => SRC.split("\n").findIndex((l) => l.includes(text)) + 1;
interface Ran { next(cmd?: string): Promise<Report | "終わり">; out(): string; err(): string; stop(): void; watch: boolean; live: Report[] }
async function start(cpp: string, watch: string | undefined, step: boolean, opt = "O0", marks = ""): Promise<Ran> {
  const live: Report[] = [];
  const got: (Report | "終わり")[] = [], wait: ((r: Report | "終わり") => void)[] = [];
  let out = "", err = "";
  const put = (x: Report | "終わり") => { const w = wait.shift(); if (w) w(x); else got.push(x); };
  if (pch) { await runner.warm({ cpp, watch, opt }); while (pch.busy()) await new Promise((done) => setTimeout(done, 50)); }
  const b = await runner.build({ cpp, watch, step, opt, marks }, (type: string, data: any) => {
    if (type === "watch") { const r = readReport(data)!; if (r.why === "live") live.push(r); else put(r); } else if (type === "exit") put("終わり"); else if (type === "stdout") out += data; else err += data;
  });
  if (!b.ok) { console.log(b.log.slice(0, 1500)); process.exit(1); }
  return { live, watch: b.watch, out: () => out, err: () => err, stop: () => runner.stop(), next: (cmd) => { if (cmd) runner.command(cmd); const x = got.shift(); return x ? Promise.resolve(x) : new Promise((done) => { wait.push(done); setTimeout(() => done("終わり"), 15000); }); } };
}
const find = (l: Value[], n: string) => l.find((v) => v.n === n);
try {
  {
    const p = await start(r.cpp, r.watch, true);
    let x = await p.next() as Report;
    ok("1 つずつ: 最初のブロックの前で止まる", x.why === "at" && x.at === `L${row("var p#v1")}` && x.fns[0].n === "main" && !x.fns[0].k.length, x);
    ok("グローバル変数と、enum の名前", find(x.globals, "score")?.v === "5" && find(x.globals, "sc")?.v === "Clear" && find(x.globals, "sc")?.t === "Scene", x.globals);
    const seen: string[] = [];
    for (let i = 0; i < 40 && x.fns[0].n !== "add"; i++) { x = await p.next("s") as Report; seen.push(x.at); }
    ok("関数の中に入る。引数と、呼び出した側の変数も見える", x.fns.map((f) => f.n).join() === "add,main" && find(x.fns[0].k, "a")?.v === "0" && find(find(x.fns[0].k, "p")!.k!, "nm")?.v === '"敵"' && find(x.fns[1].k, "xs")?.k?.length === 2, x);
    ok("止まる順番は、ブロックの順番", seen.join() === [row("var xs"), row("for var"), row("score#g1 + add"), row("p#a2.hp - 1")].map((n) => `L${n}`).join(), seen);
    x = await p.next("s") as Report;
    ok("1 ブロック進めると、値が変わる", x.at === `L${row("return a#a1")}` && find(find(x.fns[0].k, "p")!.k!, "hp")?.v === "2", x);
    const f1 = await p.next("f") as Report, f2 = await p.next("f") as Report;
    ok("1 フレーム進める", f1.why === "frame" && f2.frame === f1.frame + 1 && Number(find(f2.globals, "score")!.v) === Number(find(f1.globals, "score")!.v) + 1, [f1, f2]);
    ok("止めるまでに表示したものは、届いている", p.out().includes("9"), p.out());
    const go = await p.next("c") as Report;
    await new Promise((d) => setTimeout(d, 150));
    const a = await p.next("p") as Report, b = await p.next("s") as Report;
    ok("続けてから、また止められる", go.why === "go" && a.frame > f2.frame && b.frame >= a.frame, [a.frame, f2.frame]);
    p.stop();
  }
  {
    const p = await start(r.cpp, undefined, false);
    ok("仕掛けなしなら、命令は送れない", !p.watch && !runner.command("p"));
    p.stop();
    const q = await start(r.cpp, r.watch!.replace("namespace u {", "namespace u { こわれた"), false);
    ok("仕掛けのせいでビルドできなければ、ふつうに動かす", !q.watch);
    q.stop();
  }
  {
    const bad = toCpp('func f#f1(i#a1: int) -> int {\n  var xs#v1: list<int> = list<int>[1, 2]\n  assert i#a1 < 2, "大きすぎ"\n  return xs#v1[i#a1]\n}\nmain {\n  var n#v2: int = 7\n  print(f#f1(1))\n  print(f#f1(5))\n}\n', { watch: true });
    if (!bad.ok) ok("エラーの例: 変換", false, bad.errors);
    else {
      const p = await start(bad.cpp, bad.watch, false), x = await p.next() as Report;
      ok("エラー: 止まった瞬間の値が届く", x.why === "error" && x.msg.includes("大きすぎ") && x.at === "L3" && x.fns[0].n === "f" && find(x.fns[0].k, "i")?.v === "5" && find(x.fns[1].k, "n")?.v === "7", x);
      ok("エラー: ふつうのエラー文も出て、終わる", (await p.next()) === "終わり" && p.err().includes("大きすぎ"));
    }
  }
  {
    // 例外 (範囲外アクセスなど) は、変数が片付けられる前の値を見せる。catch されたものは、出さない
    const c = toCpp('func g#f1(i#a1: int) -> int {\n  var xs#v1: list<int> = list<int>[1, 2]\n  return xs#v1[i#a1]\n}\nmain {\n  var n#v2: int = 4\n  try {\n    n#v2 = g#f1(9)\n  } catch (...) {\n    n#v2 = 6\n  }\n  print(n#v2)\n  n#v2 = g#f1(n#v2)\n}\n', { watch: true });
    if (!c.ok) ok("例外: 変換", false, c.errors);
    else {
      const p = await start(c.cpp, c.watch, false), x = await p.next() as Report;
      ok("例外: 片付けられる前の値が見える", x.why === "error" && x.msg.includes("範囲外") && x.fns.map((f) => f.n).join() === "g,main" && find(x.fns[0].k, "i")?.v === "6" && find(x.fns[0].k, "xs")?.v === "2 個" && find(x.fns[1].k, "n")?.v === "6", x);
      ok("例外: catch したほうは、ふつうに進む", (await p.next()) === "終わり" && p.out().trim() === "6");
    }
  }
  {
    // 手分けする for・長いリスト・重い計算でも、こわれない
    const src = 'global xs#g1: list<int> = list<int>[]\nfunc sq#f1(x#a1: int) -> int {\n  var y#v9: int = x#a1 * x#a1\n  return y#v9\n}\nmain {\n  list_resize(xs#g1, 5000)\n  cpu for var i#v1: int = 0; i#v1 < 5000; i#v1 += 1 {\n    xs#g1[i#v1] = sq#f1(i#v1)\n  }\n  print(xs#g1[70])\n}\n';
    const c = toCpp(src, { watch: true });
    if (!c.ok) ok("手分けする for: 変換", false, c.errors);
    else {
      const p = await start(c.cpp, c.watch, true);
      let x: Report | "終わり" = await p.next(), last = x, n = 0;
      while (x !== "終わり" && n < 60) { last = x; n++; x = await p.next("s"); }
      ok("手分けする for は、中では止まらずに通りすぎる", x === "終わり" && n <= 4 && p.out().trim() === "4900", [n, p.out()]);
      const v = find((last as Report).globals, "xs")!;
      ok("長いリストは、100 個までと、全部の数", v.v === "5000 個" && v.k!.length === 100 && v.k![9].v === "81", v.v);
    }
  }
  const ms = (n: number) => new Promise((d) => setTimeout(d, n));
  {
    // 動かしたままでも、0.1 秒ごとに値が届く。画面を使うプログラムでは、フレームの切れ目の値
    const c = toCpp('global n#g1: int = 0\nmain {\n  while true {\n    n#g1 += 1\n    wait_frame\n    n#g1 += 1\n  }\n}\n', { watch: true });
    if (!c.ok) ok("動かしたまま: 変換", false, c.errors);
    else {
      const line = 'global n#g1: int = 0\nmain {\n  while true {\n    n#g1 += 1\n    wait_frame\n    n#g1 += 1'.split("\n").length;
      const p = await start(c.cpp, c.watch, false);
      await ms(1200);
      const v = p.live.map((x) => Number(find(x.globals, "n")!.v));
      ok("動かしたまま: 0.1 秒ごとに、フレームの切れ目の値が届く", v.length >= 7 && v.length <= 14 && v.every((x) => x % 2 === 1) && v.at(-1)! > v[0], v);
      runner.command(`b${line}\n`); // 動いている間に、印を付ける
      const a = await p.next() as Report, n = p.live.length;
      await ms(300);
      ok("印: 止まっている間は、値は届かない", p.live.length === n);
      const b = await p.next("c") as Report, d = await p.next() as Report;
      ok("印: 動いている間に付けても、その行の前で止まる", a.why === "mark" && a.at === `L${line}` && b.why === "go" && d.why === "mark" && Number(find(d.globals, "n")!.v) === Number(find(a.globals, "n")!.v) + 2, [a, b, d]);
      runner.command("b\n");
      await p.next("c");
      await ms(300);
      ok("印: 外すと、止まらない", p.live.length > n);
      p.stop();
    }
  }
  {
    // 入力や時間を待っている間も、最後の値が見える。すぐ終わっても、終わりの値が届く
    const c = toCpp('main {\n  var a#v1: int = 7\n  var s#v2: string = read_line()\n  a#v1 = 8\n  raw_cpp("std::this_thread::sleep_for(std::chrono::milliseconds(700));")\n  a#v1 = 9\n}\n', { watch: true });
    if (!c.ok) ok("待っている間: 変換", false, c.errors);
    else {
      const p = await start(c.cpp, c.watch, false, "O0", "6"), now = () => find(p.live.at(-1)?.fns[0]?.k ?? [], "a")?.v;
      await ms(500);
      ok("待っている間: 入力を待っていても、値が見える", now() === "7", p.live);
      runner.write("こんにちは\n");
      await ms(400);
      ok("待っている間: 時間を待っていても、新しい値が見える", now() === "8" && find(p.live.at(-1)!.fns[0].k, "s")?.v === '"こんにちは"', p.live);
      const m = await p.next() as Report;
      ok("印: 最初から付けておける", m.why === "mark" && m.at === "L6", m);
      ok("動かしたまま: 終わりの値が届く", (await p.next("c") as Report).why === "go" && await p.next() === "終わり" && now() === "9", p.live);
    }
  }
  {
    // 値を見る C++ のくり返しは、数を手元の写しで計算して、止まるときだけ書き戻す。書き戻しのない版と、1 ブロックずつ同じ値になるはず
    const src = `struct Dot#s1 { x#f1: int = 1, y#f2: double = 0.5 }
global total#g1: int = 0
global big#g2: list<double> = list<double>[1.5, 2.5, 3.5]
func add#f1(a#a1: int, b#a2: ref<int>) -> int {
  b#a2 += 1
  return a#a1 + b#a2
}
func many#f2(n#a3: int) -> int {
  var s#v1: int = 0
  for var i#v2: int = 0; i#v2 < 4; i#v2 += 1 {
    var k#v3: double = i#v2 * 1.5
    if i#v2 % 2 == 0 {
      var only#v4: int = i#v2 + 10
      s#v1 += only#v4
    } else {
      s#v1 = s#v1 + 1
    }
    s#v1 = (s#v1 * 73 + 41) % 1000
    total#g1 += s#v1
  }
  return s#v1 / n#a3
}
main {
  var t#v5: int = 0
  var xs#v6: list<int> = list<int>[3, 1, 2]
  var word#v7: string = ""
  var d#v8: Dot#s1
  var u#v9: double = many#f2(3)
  repeat 3 {
    append(xs#v6, t#v5)
    word#v7 = word#v7 + "ab"
    t#v5 += 1
  }
  for var i#v10: int = 0; i#v10 < 3; i#v10 += 1 {
    for var j#v11: int = 0; j#v11 < 2; j#v11 += 1 {
      if xs#v6[j#v11] > xs#v6[j#v11 + 1] {
        var keep#v12: int = xs#v6[j#v11]
        xs#v6[j#v11] = xs#v6[j#v11 + 1]
        xs#v6[j#v11 + 1] = keep#v12
      }
    }
    big#g2[i#v10] = big#g2[i#v10] * 2 + 1
  }
  while t#v5 < 6 {
    d#v8.x += add#f1(t#v5, t#v5)
    d#v8.y = d#v8.y * 0.5
    if t#v5 == 5 { break }
  }
  for e#v13 in xs#v6 {
    if e#v13 == 1 { continue }
    t#v5 += e#v13
  }
  var m#v14: int = 1
  while m#v14 < 40 {
    m#v14 = m#v14 * 3 % 50 + 100 / m#v14
  }
  if t#v5 > 0 {
    var t#v15: double = u#v9
    repeat 2 { t#v15 = t#v15 + 0.5 }
  }
  print(t#v5 + m#v14)
}
`;
    const trace = async (still: boolean) => {
      const c = toCpp(src, { watch: true, still: still && "each" });
      if (!c.ok) return [JSON.stringify(c.errors)];
      if (still !== !/RT_HOT/.test(c.watch!)) return ["速い形になっていない"];
      const p = await start(c.cpp, c.watch, true), seen: string[] = [];
      for (let x = await p.next(), n = 0; x !== "終わり" && n < 900; x = await p.next("s"), n++) seen.push(JSON.stringify([x.at, x.fns, x.globals]));
      return [...seen, p.out()];
    };
    const a = await trace(true), b = await trace(false), i = a.findIndex((x, k) => x !== b[k]);
    ok("くり返し: 1 ブロックずつ進めたときの値が、書き戻しのない版と全部同じ", i < 0 && a.length === b.length && a.length > 80, [a.length, b.length, i, a[i], b[i]]);
  }
  {
    // 「ここで止まる」印を、計算だけのくり返しの中に付けたとき。短いくり返し (止まる用事を毎回は見ない) でも、毎回止まる
    const c = toCpp("main {\n  var s#v1: int = 0\n  for var i#v2: int = 0; i#v2 < 5; i#v2 += 1 {\n    s#v1 += 2\n    s#v1 = s#v1 * 3\n  }\n  print(s#v1)\n}\n", { watch: true });
    if (!c.ok) ok("印: くり返しの中: 変換", false, c.errors);
    else {
      const p = await start(c.cpp, c.watch, false, "O0", "5"), seen: string[] = [];
      for (let x = await p.next(), n = 0; x !== "終わり" && n < 20; x = await p.next("c"), n++) if (x.why === "mark") seen.push(`${x.at} ${find(x.fns[0].k, "i")?.v} ${find(x.fns[0].k, "s")?.v}`);
      ok("印: くり返しの中でも、回るたびに止まって、値が合っている", seen.join() === "L5 0 2,L5 1 8,L5 2 26,L5 3 80,L5 4 242", seen);
    }
  }
  {
    // エラーで止まったときの値。何回目で止まったかまで合っていること
    const cases: [string, string, string, Record<string, string>][] = [
      ["範囲外", "var s#v1: int = 0\n  for var i#v2: int = 0; i#v2 < 10; i#v2 += 1 {\n    s#v1 += 2\n    s#v1 += xs#g1[i#v2]\n  }\n  print(s#v1)", "範囲外", { s: "14", i: "3" }],
      ["範囲外への書きこみ", "var s#v1: int = 9\n  while true {\n    xs#g1[s#v1 - 7] = s#v1\n    s#v1 += 1\n  }", "範囲外", { s: "10" }],
      ["確かめる", "var s#v1: int = 0\n  repeat 100000 {\n    s#v1 += 3\n    assert s#v1 < 50000, \"大きい\"\n  }\n  print(s#v1)", "大きい", { s: "50001" }],
      ["2 重のくり返し", "var s#v1: double = 0.5\n  for var i#v2: int = 0; i#v2 < 9; i#v2 += 1 {\n    for var j#v3: int = 0; j#v3 < 2; j#v3 += 1 {\n      s#v1 = s#v1 + xs#g1[i#v2 + j#v3]\n    }\n  }\n  print(s#v1)", "範囲外", { s: "11.5", i: "2", j: "1" }],
      ["関数の中", "var s#v1: int = 0\n  for var i#v2: int = 0; i#v2 < 9; i#v2 += 1 {\n    s#v1 += 1\n    s#v1 += pick#f1(i#v2)\n  }\n  print(s#v1)", "範囲外", { s: "10", i: "3" }],
    ];
    for (const [name, body, msg, want] of cases) {
      const c = toCpp(`global xs#g1: list<int> = list<int>[1, 2, 3]\nfunc pick#f1(n#a1: int) -> int {\n  return xs#g1[n#a1]\n}\nmain {\n  ${body}\n}\n`, { watch: true });
      if (!c.ok) { ok(`くり返しの中のエラー: ${name}: 変換`, false, c.errors); continue; }
      const p = await start(c.cpp, c.watch, false), x = await p.next() as Report, k = x.fns?.find((f) => f.n === "main")?.k ?? [];
      ok(`くり返しの中のエラー: ${name}`, x.why === "error" && x.msg.includes(msg) && k.length === Object.keys(want).length && Object.entries(want).every(([n, v]) => find(k, n)?.v === v), x);
    }
  }
  {
    // 終わらないくり返しと、長いくり返しの途中でも止められて、その時の値が見える
    const c = toCpp('main {\n  var n#v1: int = 0\n  var s#v2: double = 0\n  while true {\n    n#v1 = (n#v1 + 1) % 1000\n    s#v2 = n#v1 * 2\n    for var i#v3: int = 0; i#v3 < 50; i#v3 += 1 {\n      s#v2 += 0.5\n    }\n  }\n}\n', { watch: true });
    if (!c.ok) ok("途中で止める: 変換", false, c.errors);
    else {
      const p = await start(c.cpp, c.watch, false);
      await ms(400);
      const x = await p.next("p") as Report, k = x.fns[0].k, num = (n: string) => Number(find(k, n)?.v);
      const sum = num("n") * 2 + (x.at === "L8" ? num("i") * 0.5 : 0);
      ok("途中で止める: 終わらないくり返しも、止めたときの値が合っている", ["L5", "L6", "L7", "L8"].includes(x.at) && (x.at !== "L8" || num("s") === sum) && (x.at === "L8") === !!find(k, "i"), x);
      ok("動かしたまま: 計算ばかりのくり返しでも、値が届く", p.live.length >= 2 && p.live.every((l) => l.fns[0].k.length >= 2), p.live.length);
      p.stop();
    }
  }
  {
    // エディタを通さずに exe だけ動かしたとき。3 番と 4 番は、プログラムが開いたファイルかもしれないので、読んだり書いたりしない
    const c = toCpp('main {\n  var xs#v1: list<int> = list<int>[1, 2]\n  raw_cpp("std::this_thread::sleep_for(std::chrono::milliseconds(200));")\n  print(xs#v1[5])\n}\n', { watch: true });
    if (!c.ok) ok("つながっていないとき: 変換", false, c.errors);
    else {
      const e = compile("#define RT_WATCH\n" + c.watch!, { outDir: root, name: "alone" }), f3 = join(root, "f3.txt"), f4 = join(root, "f4.txt");
      writeFileSync(f3, "abc");
      const a = openSync(f3, "r"), b = openSync(f4, "w");
      const x = spawnSync(e.exe, [], { cwd: root, encoding: "utf8", timeout: 20000, stdio: ["pipe", "pipe", "pipe", a, b], env: { ...process.env, CLATCH_STEP: "1" } });
      const left = readSync(a, Buffer.alloc(9), 0, 9, null);
      closeSync(a); closeSync(b);
      ok("つながっていないとき: 3 番と 4 番にさわらず、ふつうに動く", e.ok && x.status === 1 && x.stderr.includes("範囲外") && left === 3 && readFileSync(f4, "utf8") === "", [e.log.slice(0, 600), x.status, x.stderr, left, readFileSync(f4, "utf8")]);
    }
  }
} finally {
  runner.stop();
  await new Promise((d) => setTimeout(d, 300));
  try { rmSync(root, { recursive: true, force: true }); } catch { /* まだ使っている */ }
}
if (pch) ok("先に作った部品と、軽い最適化を使った", quick > 0);
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
