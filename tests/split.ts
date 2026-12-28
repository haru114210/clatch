// スプライトごとに分けた C++ (src/split.ts) が、本物の C++ と同じ形で、そのまま g++ *.cpp でビルドできるかを確かめる。codes で直したときのビルド (runner.cjs) も。
// 実行: node tests/split.ts (g++ が必要)。SHOW=1 で、分けたファイルを表示する。ほかのテストの作品も、CLATCH_SPLIT=1 を付けて動かすと、ばらばらに分けてビルドする
import "./tmp.ts";
import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toCpp } from "../src/pipeline.ts";
import { placesOf, splitCpp } from "../src/split.ts";
import type { CodeFile } from "../src/split.ts";
import { convertWorkspace } from "../editor/core/convert.ts";
import { DEFS } from "../editor/core/defs.ts";
import { createBlock, joinSprites, newWorkspace } from "../editor/core/edit.ts";

let good = 0, n = 0;
const ok = (name: string, cond: boolean, detail = "") => { n++; if (cond) good++; else console.log(`NG  ${name} ${detail.slice(0, 1500)}`); };
const runtime = join(import.meta.dirname, "..", "runtime"), exe = process.platform === "win32" ? ".exe" : "";
type Make = (b: (def: string, args?: Record<string, string>, body?: any[]) => any, put: (...x: any[]) => void) => void;
function build(sprites: Record<string, Make>): { cpp: string; files: CodeFile[]; at: (name: string) => string } {
  const list = Object.entries(sprites).map(([name, make], i) => {
    const ws = newWorkspace(), b = (def: string, args: Record<string, string> = {}, body?: any[]) => { const x: any = createBlock(ws, DEFS, def); for (const [k, v] of Object.entries(args)) x.args[k] = { lit: v }; if (body) x.bodies.body0 = body; return x; };
    make(b, (...blocks) => void ws.scripts.push({ id: `s${ws.scripts.length}`, x: 0, y: 0, blocks }));
    return { id: i ? `sp${i}` : "stage", name, ws };
  });
  const j = joinSprites(list), c = convertWorkspace(j.ws, DEFS), r = toCpp(c.text);
  if (c.diags.length || !r.ok) throw new Error(`${c.diags.map((d) => d.msg).join(" | ")} ${r.ok ? "" : r.errors.join(" | ")}`);
  const files = splitCpp(r.cpp, (row) => list.find((s) => s.id === j.orig.get(c.lineMap[row - 1])?.spriteId)?.name);
  if (process.env.SHOW) for (const f of files) console.log(`==== ${f.name}\n${f.text}`);
  return { cpp: r.cpp, files, at: (name) => files.find((f) => f.name === name)?.text ?? "" };
}
// 本物と同じように、部品の仕掛けなしで、全部の .cpp をビルドする
const go = (cmd: string, args: string[], cwd: string) => new Promise<{ status: number; stdout: string; stderr: string }>((res) => execFile(cmd, args, { cwd, encoding: "utf8" }, (e, stdout, stderr) => res({ status: e ? 1 : 0, stdout, stderr })));
async function run(name: string, files: CodeFile[]): Promise<string> {
  const dir = join(tmpdir(), "clatch-split", name);
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  for (const f of files) writeFileSync(join(dir, f.name), f.text, "utf8");
  const r = await go("g++", ["-std=c++20", "-Wall", "-I", runtime, "-o", `a${exe}`, ...files.map((f) => f.name).filter((x) => x.endsWith(".cpp")), ...(exe ? ["-static"] : ["-pthread"])], dir);
  if (r.status !== 0 || r.stderr.trim()) return `g++: ${r.stderr}`;
  const x = await go(join(dir, `a${exe}`), [], dir);
  return x.stdout.replace(/\r\n/g, "\n").trim() + (x.stderr ? ` [${x.stderr.trim()}]` : "");
}

const game = build({
  "ステージ": (b, put) => put(b("main"), b("decl", { type: "Player", name: "p", value: "" }), b("cpp_line", { line: "p.hit(3); score += twice(p.hp); foes.push_back(Enemy{});" }), b("print", { value: "score" }), b("print", { value: "foes.size() + MAX" }), b("print", { value: "p.target == nullptr" })),
  "Player": (b, put) => {
    put(b("decl", { name: "score", value: "5" }));
    put(b("global_const", { name: "MAX", value: "100" }));
    put(b("struct_def", { name: "Player" }, [b("decl", { name: "hp", value: "10" }), b("decl", { type: "Enemy*", name: "target", value: "nullptr" }), b("method_def", { ret: "void", name: "hit", params: "int d" }, [b("cpp_line", { line: "hp -= d;" })])]));
  },
  "Enemy 1": (b, put) => {
    put(b("struct_def", { name: "Enemy" }, [b("decl", { type: "Player", name: "owner", value: "" })]));
    put(b("decl", { type: "vector<Enemy>", name: "foes", value: "" }));
    put(b("func_def", { ret: "int", name: "twice", params: "int x" }), b("return", { value: "x * 2" }));
  },
});
ok("ファイルの名前: main.cpp と、スプライトごとの .hpp と .cpp", game.files.map((f) => f.name).join() === "main.cpp,Player.hpp,Player.cpp,Enemy_1.hpp,Enemy_1.cpp", game.files.map((f) => f.name).join());
ok("グローバル変数: .hpp には extern、.cpp に中身", /^extern int score; /m.test(game.at("Player.hpp")) && /^int score = 5; /m.test(game.at("Player.cpp")) && /^extern std::vector<Enemy> foes; /m.test(game.at("Enemy_1.hpp")), game.at("Player.hpp"));
ok("const の数は .hpp に書く", /^const int MAX = 100; /m.test(game.at("Player.hpp")) && !game.at("Player.cpp").includes("MAX"), game.at("Player.hpp"));
ok("ポインタだけなら、「struct Enemy;」で済ませる", /^struct Enemy;$/m.test(game.at("Player.hpp")) && !game.at("Player.hpp").includes("Enemy_1.hpp") && game.at("Enemy_1.hpp").includes('#include "Player.hpp"'), game.at("Player.hpp"));
ok("メソッドと関数の中身は .cpp", game.at("Player.cpp").includes("void Player::hit(int d) {") && !game.at("Player.hpp").includes("hp -= d") && game.at("Enemy_1.cpp").includes("return (x * 2);") && game.at("Enemy_1.hpp").includes("int twice(int x);"));
ok("自分の .hpp をいちばん上で読む", game.at("Player.cpp").startsWith('#include "Player.hpp"') && game.files.filter((f) => f.name.endsWith(".hpp")).every((f) => f.text.startsWith("#pragma once\n")));
ok("main は main.cpp", game.at("main.cpp").includes("int main(int argc") && game.at("main.cpp").includes("p.hit(3)") && !game.at("main.cpp").includes("struct Player {"));
{
  const lines = game.cpp.split("\n"), places = placesOf(game.files), row = lines.findIndex((l) => l.includes("hp -= d")) + 1, p = places.get(row);
  ok("行の対応: まとまった C++ の行から、分けたファイルの行が分かる", p?.file === "Player.cpp" && game.at("Player.cpp").split("\n")[p.line - 1] === lines[row - 1], JSON.stringify(p));
  const g = places.get(lines.findIndex((l) => l.startsWith("int score")) + 1);
  ok("行の対応: 宣言と中身の両方にあるときは、中身", g?.file === "Player.cpp", JSON.stringify(g));
  ok("// L の付いた行は、全部どこかのファイルにある", lines.every((l, i) => !/\/\/ L\d+/.test(l) || places.has(i + 1)), lines.find((l, i) => /\/\/ L\d+/.test(l) && !places.has(i + 1)));
}

const loop = build({
  "A": (b, put) => { put(b("struct_def", { name: "A1" }, [b("decl", { name: "v", value: "1" })])); put(b("struct_def", { name: "A2" }, [b("decl", { type: "B1", name: "b", value: "" })])); put(b("main"), b("cpp_line", { line: "A2 a; B2 b; cout << a.b.v + b.a.v << endl;" })); },
  "B": (b, put) => { put(b("struct_def", { name: "B1" }, [b("decl", { name: "v", value: "2" })])); put(b("struct_def", { name: "B2" }, [b("decl", { type: "A1", name: "a", value: "" })])); },
});
const order = build({
  "A": (b, put) => { put(b("decl", { name: "first", value: "make()" })); put(b("main"), b("print", { value: "first" })); },
  "Z": (b, put) => { put(b("decl", { type: "vector<int>", name: "base", value: "{4, 5}" })); put(b("func_def", { ret: "int", name: "make", params: "" }), b("return", { value: "base[1] * 10" })); },
});
// 作るだけなら、メソッドの中で使う変数は関係ない。コンストラクタの中で使うなら、先に作られていないといけない
const plain = build({
  "Game": (b, put) => { put(b("struct_def", { name: "Game" }, [b("decl", { name: "score", value: "3" }), b("method_def", { ret: "int", name: "sum", params: "" }, [b("return", { value: "score + player.hp" })])])); put(b("decl", { type: "Game", name: "game", value: "" })); put(b("main"), b("print", { value: "game.sum() + player.look()" })); },
  "Player": (b, put) => { put(b("struct_def", { name: "Player" }, [b("decl", { name: "hp", value: "4" }), b("method_def", { ret: "int", name: "look", params: "" }, [b("return", { value: "game.score * 10" })])])); put(b("decl", { type: "Player", name: "player", value: "" })); },
});
const ctor = build({
  "A": (b, put) => { put(b("struct_def", { name: "Early" }, [b("decl", { name: "v", value: "0" }), b("ctor_def", { name: "Early", params: "" }, [b("cpp_line", { line: "fill();" })]), b("method_def", { ret: "void", name: "fill", params: "" }, [b("cpp_line", { line: "v = late[1];" })])])); put(b("decl", { type: "Early", name: "early", value: "" })); put(b("main"), b("print", { value: "early.v" })); },
  "Z": (b, put) => { put(b("decl", { type: "vector<int>", name: "late", value: "{6, 8}" })); },
});
const mix = build({
  "main": (b, put) => { put(b("main"), b("raw_cpp", { code: "std::cout << twice(4);" }), b("cpp_line", { line: "cout << biggest(3, 7) << look(Dir::Right) << (V{1} + V{2}).x << endl;" })); put(b("template_func", { tparam: "T", ret: "T", name: "biggest", params: "T a, T b" }, [b("return", { value: "a > b ? a : b" })])); },
  "MAIN": (b, put) => { put(b("raw_cpp_top", { code: "#include <cstring>\n#define TWO 2\nint twice(int x) {\n  return x * TWO;\n}" })); put(b("enum_def", { name: "Dir", members: "Left, Right" })); },
  "a/b": (b, put) => { put(b("func_def", { ret: "int", name: "look", params: "Dir d" }), b("return", { value: "d == Dir::Right ? 1 : 0" })); put(b("struct_def", { name: "V" }, [b("decl", { name: "x", value: "0" })])); put(b("operator_def", { ret: "V", op: "+", params: "V a, V b" }, [b("return", { value: "V{a.x + b.x}" })])); },
});
const one = build({ "ステージ": (b, put) => { put(b("decl", { name: "x", value: "1" })); put(b("main"), b("print", { value: "x" })); }, "空": () => {} });

{ // サンプル「スターシューター」が、見本どおりに分かれる
  const p = JSON.parse(readFileSync(new URL("../examples/star_shooter.clatch.json", import.meta.url), "utf8")), j = joinSprites(p.sprites), c = convertWorkspace(j.ws, DEFS), r = toCpp(c.text);
  const files = r.ok ? splitCpp(r.cpp, (row) => p.sprites.find((s: any) => s.id === j.orig.get(c.lineMap[row - 1])?.spriteId)?.name) : [], enemy = files.find((f) => f.name === "Enemy.hpp")?.text ?? "";
  ok("サンプル「スターシューター」: スプライトごとの .hpp と .cpp になる", files.map((f) => f.name).join() === "main.cpp,Game.hpp,Game.cpp,Player.hpp,Player.cpp,Bullet.hpp,Bullet.cpp,Enemy.hpp,Enemy.cpp,Effect.hpp,Effect.cpp" && enemy.includes("struct Player;") && !enemy.includes('"Player.hpp"') && !c.diags.length, files.map((f) => f.name).join());
}

// 時間がかかるので、ビルドする確認は、3 つに分けて同時に進める
const at = game.at("Enemy_1.cpp").split("\n").findIndex((l) => l.includes("x * 2")) + 1, no = game.files.findIndex((f) => f.name === "Enemy_1.cpp") + 1;
const { createRunner } = createRequire(import.meta.url)("../runner.cjs");
await Promise.all([(async () => {
  const ran = { game: await run("game", game.files), loop: await run("loop", loop.files), order: await run("order", order.files), mix: await run("mix", mix.files), plain: await run("plain", plain.files), ctor: await run("ctor", ctor.files) };
  ok("本物の g++ で、警告なしでビルドできて、答えが合う", ran.game === "19\n101\n1", ran.game);
  ok("たがいに中身を持つスプライトは、types.hpp にまとめる", loop.at("types.hpp").includes("struct A1 {") && loop.at("types.hpp").includes("struct B1 {") && loop.at("A.hpp").includes('#include "types.hpp"') && ran.loop === "3", `${loop.files.map((f) => f.name)} ${ran.loop}`);
  ok("ほかのファイルの変数から作る変数は、作られる順番が変わらない", /^inline int first = make\(\);/m.test(order.at("A.hpp")) && ran.order === "50", `${order.at("A.hpp")} ${ran.order}`);
  ok("たがいのメソッドで使い合うだけなら、まとめずに、スプライトごとに分ける", plain.files.map((f) => f.name).join() === "main.cpp,Game.hpp,Game.cpp,Player.hpp,Player.cpp" && /^extern Game game;/m.test(plain.at("Game.hpp")) && ran.plain === "37", `${plain.files.map((f) => f.name)} ${ran.plain}`);
  ok("コンストラクタの中で、ほかのファイルの変数を使うときも、作られる順番が合う", /inline std::vector<int> late/.test(ctor.at("Z.hpp") + ctor.at("types.hpp")) && ran.ctor === "8", `${ctor.files.map((f) => f.name)} ${ran.ctor} ${ctor.cpp.slice(ctor.cpp.indexOf("namespace u"))}`);
  ok("名前の重なり・使えない文字・template・自分で書いた C++", new Set(mix.files.map((f) => f.name.toLowerCase())).size === mix.files.length && mix.files.some((f) => f.name === "a_b.cpp") && /^inline int twice/m.test(mix.at("common.hpp")) && ran.mix === "8713", `${mix.files.map((f) => f.name)} ${ran.mix}`);
  ok("ブロックのあるスプライトが 1 つなら、今までどおり main.cpp だけ", one.files.length === 1 && one.files[0].text === one.cpp);
  // ---- フォルダへの書き出し ----
  const { exportCode } = createRequire(import.meta.url)("../exporter.cjs"), parent = join(tmpdir(), "clatch-split", "out");
  rmSync(parent, { recursive: true, force: true });
  const d1: string = await exportCode(runtime, parent, "g-cpp", game.files, [{ path: "c0.png", dataUrl: "data:image/png;base64,AAEC" }]), d2: string = await exportCode(runtime, parent, "g-cpp", game.files);
  const g = await go("g++", ["-std=c++20", "-I", "runtime", "-o", `a${exe}`, ...game.files.map((f) => f.name).filter((f) => f.endsWith(".cpp")), ...(exe ? ["-static"] : ["-pthread"])], d1);
  ok("書き出し: 出したフォルダだけでビルドできる。画像も入る。前のフォルダには書かない", g.status === 0 && readFileSync(join(d1, "c0.png")).length === 3 && d2.endsWith("g-cpp (2)") && readFileSync(join(d2, "Player.cpp"), "utf8") === game.at("Player.cpp"), g.stderr);
})(), (async () => {
  // ---- codes で直したファイルを、エディタの「実行」で動かす ----
  const runner = createRunner({ execFile, spawn, tmpDir: join(tmpdir(), "clatch-split-run"), runtimeDir: runtime });
  const edited = async (change: (name: string, text: string) => string, stopAt = 0) => {
    const files = game.files.map((f) => ({ name: f.name, text: change(f.name, f.text) })); let out = "", end: (v: string) => void = () => {};
    const done = new Promise<string>((r) => { end = r; });
    if (stopAt) setTimeout(() => runner.stop(), stopAt);
    const r = await runner.build({ cpp: files.map((f) => f.text).join("\n"), files, head: game.cpp, opt: "O0" }, (t: string, d: unknown) => { if (t === "exit") end(out); else out += d; });
    return r.ok ? { ...r, out: (await done).replace(/\r\n/g, "\n") } : r;
  };
  const a = await edited((f, t) => (f === "Enemy_1.cpp" ? t.replace("x * 2", "x * 3") : t));
  ok("実行: 直したファイルが使われる", a.out === "26\n101\n1\n", JSON.stringify(a));
  const e = await edited((f, t) => (f === "Player.cpp" ? t.replace("hp -= d", "hp -= dd") : t));
  ok("実行: エラーに、分けたファイルの名前と行が出る", !e.ok && new RegExp(`Player\\.cpp:${game.at("Player.cpp").split("\n").findIndex((l) => l.includes("hp -= d")) + 1}:\\d+: error`).test(e.log), JSON.stringify(e));
  const u = await edited((f, t) => (f === "Player.hpp" ? t.replace("extern int score;", "int score = 5;") : t));
  ok("実行: .hpp に中身を書くと、本物と同じように「重なっている」というエラーになる", !u.ok && /multiple definition|redefinition/.test(u.log), JSON.stringify(u));
  const x = await edited((f, t) => (f === "Enemy_1.cpp" ? t.replace("x * 2", "std::vector<int>(2).at(9)") : t));
  ok("実行: 動かしている間のエラーから、何番目のファイルの何行目かが分かる", String(x.out).includes(`(C++ ${no * 100000 + at}行目)`), JSON.stringify(x));
  const s = await edited((_f, t) => `${t}\n`, 700);
  ok("実行: 分かれたファイルのビルド中でも「停止」できる", s.cancelled === true, JSON.stringify(s));
})(), (async () => {
  // ---- 先に作った部品 (pch.cjs) を使うとき。「とても速い」のとき ----
  const { createPch } = createRequire(import.meta.url)("../pch.cjs"), quick = createPch({ execFile, dir: join(tmpdir(), "clatch-split-pch"), runtimeDir: runtime });
  let used: unknown = null;
  const fast = createRunner({ execFile, spawn, tmpDir: join(tmpdir(), "clatch-split-fast"), runtimeDir: runtime, pch: { ...quick, use: async (...a: any[]) => (used = await quick.use(...a)) } });
  const files2 = game.files.map((f) => ({ name: f.name, text: f.name === "Enemy_1.cpp" ? f.text.replace("(x * 2)", "std::vector<int>(2).at(9)") : f.text })), whole = { cpp: files2.map((f) => f.text).join("\n"), files: files2, head: game.cpp };
  const runWith = async (r: any, req: any) => { let out = "", end: (v: string) => void = () => {}; const done = new Promise<string>((x) => { end = x; }); const b = await r.build(req, (t: string, d: unknown) => { if (t === "exit") end(out); else out += d; }); return b.ok ? (await done).replace(/\r\n/g, "\n") : `NG ${b.log}`; };
  await fast.warm({ cpp: game.cpp, watch: false, opt: "O0" }); await fast.warm({ cpp: game.cpp, watch: false, opt: "O0" });
  while (quick.busy()) await new Promise((r) => setTimeout(r, 50));
  const q1: string = await runWith(fast, { ...whole, opt: "O0" });
  ok("実行: 先に作った部品を使っても、同じエラーの場所になる", !!used && q1.includes(`(C++ ${no * 100000 + at}行目)`), q1);
  const same = { ...whole, files: game.files.map((f) => ({ name: f.name, text: f.text })), cpp: game.cpp };
  for (const opt of ["O2", "O3"]) { const v: string = await runWith(createRunner({ execFile, spawn, tmpDir: join(tmpdir(), `clatch-split-${opt}`), runtimeDir: runtime }), { ...same, opt }); ok(`実行: ${opt} でも動く`, v === "19\n101\n1\n", v); }
  quick.dispose((p: any) => p.kill());
})()]);

console.log(`${good}/${n} 件が期待どおり`);
process.exit(good === n ? 0 : 1);
