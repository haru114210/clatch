// ブロック -> IR の変換のテスト。後半は「ブロック -> IR -> C++ -> 実行」まで通す (g++ が必要)。
// 実行: node tests/editor_convert.ts
import { spawnSync } from "node:child_process";
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile, runExe } from "../src/build.ts";
import { toCpp } from "../src/build.ts";
import { convertWorkspace } from "../editor/core/convert.ts";
import { DEFS } from "../editor/core/defs.ts";
import { collectDecls, collectStructs, createBlock, newWorkspace, syncCalls } from "../editor/core/edit.ts";
import type { Workspace } from "../editor/core/edit.ts";
import type { Blk } from "../editor/core/model.ts";
import { isValidType, parseParams } from "../editor/core/typesyntax.ts";

let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); } };

const mk = (ws: Workspace, def: string, args: Record<string, string | Blk> = {}, bodies?: Record<string, Blk[]>, extra?: Record<string, unknown>): Blk => {
  const b = createBlock(ws, DEFS, def, extra);
  for (const [k, v] of Object.entries(args)) b.args[k] = typeof v === "string" ? { lit: v } : { blk: v };
  if (bodies) b.bodies = { ...b.bodies, ...bodies };
  return b;
};
const script = (ws: Workspace, blocks: Blk[]) => ws.scripts.push({ id: `s${ws.scripts.length + 1}`, x: 0, y: 0, blocks });
const conv = (ws: Workspace) => convertWorkspace(ws, DEFS);
const errs = (c: ReturnType<typeof conv>) => c.diags.filter((d) => d.sev === "error");

// ---- 型・引数の書き方 ----
ok("型: 基本の型", ["int", "unsigned", "unsigned int", "double", "bool", "char", "string", "bytes"].every((t) => isValidType(t)));
ok("型: list と dict (入れ子・空白)", isValidType("list<int>") && isValidType("list< list<double> >") && isValidType("dict<string, list<int>>"));
ok("型: 不正なもの", !isValidType("") && !isValidType("integer") && !isValidType("list<>") && !isValidType("list<int") && !isValidType("dict<int>") && !isValidType("弾"));
ok("引数: 解析", JSON.stringify(parseParams("list<int> xs, int 目標").params) === JSON.stringify([{ type: "list<int>", name: "xs" }, { type: "int", name: "目標" }]));
ok("引数: 空は引数なし", parseParams("  ").params.length === 0);
ok("引数: dict の型の中のカンマで分けない", parseParams("dict<string, int> d, int n").params.length === 2);
ok("引数: 型だけ・不正な型・不正な名前はエラー", !!parseParams("int").error && !!parseParams("foo x").error && !!parseParams("int 1x").error);

ok("型: * と & の書き方", isValidType("int*") && isValidType("int**") && isValidType("list<int*>&") && !isValidType("int&*") && isValidType("int&&") && isValidType("const list<int>&&") && !isValidType("int&&&") && !isValidType("int& &&") && !isValidType("list<int&&"));
ok("引数: int &x", parseParams("int &x, int* y").params.map((p) => p.type).join() === "ref<int>,ptr<int>");

// ---- 変換 ----
for (const [cond, bad] of [["t == '='", false], ["t == '=' && s == \"a=b\"", false], ["t = 'a'", true], ["t == '=' || t = 'b'", true]] as [string, boolean][]) {
  const ws = newWorkspace();
  script(ws, [mk(ws, "main"), mk(ws, "decl", { type: "char", name: "t", value: "'='" }), mk(ws, "decl", { type: "string", name: "s", value: '""' }), mk(ws, "if", { cond })]);
  ok(`条件: = と == のまちがい (文字の中の = は数えない): ${cond}`, errs(conv(ws)).some((d) => d.msg.includes("== を使います")) === bad);
}
{
  const ws = newWorkspace();
  script(ws, [mk(ws, "main"), mk(ws, "print", { value: '"hello"' })]);
  const c = conv(ws);
  ok("変換: main() + 表示", c.text === 'main {\n  print("hello")\n}\n' && errs(c).length === 0, JSON.stringify(c.text));
  ok("変換: 行とブロックの対応表の長さが行数と一致", c.lineMap.length === c.text.trim().split("\n").length);
}
{
  const ws = newWorkspace();
  const d = mk(ws, "decl", { name: "x", type: "int", value: "1" });
  const a = mk(ws, "add_to", { target: "x", value: "2" });
  script(ws, [mk(ws, "main"), d, a, mk(ws, "print", { value: "x * 3" })]);
  const c = conv(ws);
  ok("変換: 名前が ID に結びつく", c.text.includes(`var x#${d.id}: int = 1`) && c.text.includes(`x#${d.id} += 2`) && c.text.includes(`print((x#${d.id}) * 3)`.replace("(x#", "x#").replace(`${d.id}) *`, `${d.id} *`)), c.text);
  ok("変換: 行 -> ブロックの対応", c.lineMap[1] === d.id && c.lineMap[2] === a.id);
}
{
  const ws = newWorkspace();
  const set = mk(ws, "set", { target: "hp", value: "1" });
  script(ws, [mk(ws, "main"), set]);
  const c = conv(ws);
  ok("エラー: 未宣言の変数はそのブロックに出る", errs(c).length === 1 && errs(c)[0].blockId === set.id && errs(c)[0].msg.includes("「hp」は未宣言"));
}
{
  const ws = newWorkspace();
  const use = mk(ws, "print", { value: "y" });
  script(ws, [mk(ws, "main"), use, mk(ws, "decl", { name: "y", type: "int", value: "0" })]);
  ok("エラー: 宣言より前の使用", errs(conv(ws)).some((d) => d.blockId === use.id));
}
{
  const ws = newWorkspace();
  const inner = mk(ws, "decl", { name: "z", type: "int", value: "0" });
  const use = mk(ws, "print", { value: "z" });
  script(ws, [mk(ws, "main"), mk(ws, "forever", {}, { body0: [inner] }), use]);
  ok("スコープ: C形の中の宣言は、外から見えない", errs(conv(ws)).some((d) => d.blockId === use.id));
}
{
  const ws = newWorkspace();
  const d = mk(ws, "decl", { name: "n", type: "int", value: "" });
  script(ws, [mk(ws, "main"), d]);
  ok("宣言: 初期値なしは既定値", conv(ws).text.includes(`var n#${d.id}: int\n`));
}
{
  const ws = newWorkspace();
  const d = mk(ws, "decl_uninit", { name: "n", type: "int" });
  script(ws, [mk(ws, "main"), d, mk(ws, "set", { target: "n", value: "9" }), mk(ws, "print", { value: "n" })]);
  const c = conv(ws);
  const cpp = toCpp(c.text);
  ok("宣言: 未初期化ブロックはIRで明示される", c.text.includes(`var n#${d.id}: int uninit`) && errs(c).length === 0, c.text);
  ok("宣言: 未初期化ブロックは初期化式を生成せず、代入後に使える",
    cpp.ok && /\bint n(?:_[A-Za-z0-9]+)?;/.test(cpp.cpp) && !/\bint n(?:_[A-Za-z0-9]+)?\{\}/.test(cpp.cpp), cpp.ok ? cpp.cpp : JSON.stringify(cpp.errors));
}
{
  const ws = newWorkspace();
  const n = mk(ws, "decl", { name: "n", type: "int", value: "100" });
  const ops = [["sub_to", "2"], ["mul_to", "3"], ["div_to", "2"], ["mod_to", "5"]]
    .map(([def, value]) => mk(ws, def, { target: "n", value }));
  script(ws, [mk(ws, "main"), n, ...ops, mk(ws, "print", { value: "n" })]);
  const c = conv(ws);
  ok("複合代入: -= *= /= %= がIRに出る",
    ["-=", "*=", "/=", "%="].every((op) => c.text.includes(` ${op} `)) && errs(c).length === 0, c.text);
  ok("複合代入: 生成コードまで通る", toCpp(c.text).ok);
}
{
  const ws = newWorkspace();
  const e1 = mk(ws, "set", { target: "x", value: "" });
  const e2 = mk(ws, "if", { cond: "" });
  const bad = mk(ws, "decl", { name: "1abc", type: "int" });
  const bad2 = mk(ws, "decl", { name: "q", type: "integer" });
  script(ws, [mk(ws, "main"), e1, e2, bad, bad2]);
  const ids = new Set(errs(conv(ws)).map((d) => d.blockId));
  ok("エラー: 空の穴・不正な名前・不正な型", ids.has(e1.id) && ids.has(e2.id) && ids.has(bad.id) && ids.has(bad2.id));
}
{
  const ws = newWorkspace();
  const d = mk(ws, "decl", { name: "s", type: "string", value: '"x + y と z"' });
  const p = mk(ws, "print", { value: "sin(0.0) + 1" });
  const u = mk(ws, "print", { value: "nothing(1)" });
  script(ws, [mk(ws, "main"), d, p, u]);
  const c = conv(ws);
  ok("式: 文字列の中の名前は変えない", c.text.includes('"x + y と z"') && errs(c).length === 1);
  ok("式: 組み込み関数はそのまま、未定義の関数はエラー", c.text.includes("print(sin(0.0) + 1)") && errs(c)[0].blockId === u.id && errs(c)[0].msg.includes("「nothing」"));
}
{
  const ws = newWorkspace();
  const sum = mk(ws, "op_add", { a: "1", b: mk(ws, "op_mul", { a: "2", b: "3" }) });
  const cond = mk(ws, "op_and", { a: mk(ws, "op_lt", { a: "1", b: "2" }), b: mk(ws, "op_not", { a: "false" }) });
  script(ws, [mk(ws, "main"), mk(ws, "print", { value: sum }), mk(ws, "if", { cond }, { body0: [mk(ws, "wait_frame")] })]);
  const c = conv(ws);
  ok("値のブロック: 入れ子の式になる", c.text.includes("print((1 + (2 * 3)))") && c.text.includes("if ((1 < 2) && (!false)) {"), c.text);
}
{
  const ws = newWorkspace();
  const n = mk(ws, "decl", { name: "n", type: "int", value: "0" });
  const branch = mk(ws, "if", { cond: "n == 0" }, { body0: [mk(ws, "print", { value: '"zero"' })] });
  const elseIf = mk(ws, "else_if", { cond: "n == 1" }, { body0: [mk(ws, "print", { value: '"one"' })] });
  const otherwise = mk(ws, "else", {}, { body0: [mk(ws, "print", { value: '"other"' })] });
  const arm = mk(ws, "case", { value: "1" }, { body0: [mk(ws, "break")] });
  const fallback = mk(ws, "default", {}, { body0: [mk(ws, "break")] });
  const selection = mk(ws, "switch", { value: "n" }, { body0: [arm, fallback] });
  const loop = mk(ws, "while", { cond: "n < 2" }, {
    body0: [branch, elseIf, otherwise, selection, mk(ws, "add_to", { target: "n", value: "1" })],
  });
  script(ws, [mk(ws, "main"), n, loop]);
  const c = conv(ws);
  const cpp = toCpp(c.text);
  ok("変換: if / else if / else と while / switch", c.text.includes("else if n#") && c.text.includes("while n#") && c.text.includes("case 1 {") && errs(c).length === 0, c.text);
  ok("変換: switch の case / default 内で break を許可", cpp.ok, JSON.stringify(cpp.errors));
}
{
  const ws = newWorkspace();
  const loop = mk(ws, "for", { name: "j", type: "int", start: "1", cond: "j < 8", step: "j *= 2" }, {
    body0: [mk(ws, "print", { value: "j" })],
  });
  script(ws, [mk(ws, "main"), loop]);
  const c = conv(ws);
  const ref = `j#${loop.id}_i`;
  ok("for: 更新式を自由に指定でき、ループ変数を解決する", c.text.includes(`for var ${ref}: int = 1; ${ref} < 8; ${ref} *= 2 {`) && c.text.includes(`print(${ref})`) && errs(c).length === 0, c.text);
  ok("for: C++生成まで通る", toCpp(c.text).ok, c.text);
  const outsideWs = newWorkspace();
  const outsideLoop = mk(outsideWs, "for", { name: "j", type: "int", start: "1", cond: "j < 8", step: "j *= 2" });
  const bad = mk(outsideWs, "print", { value: "j" });
  script(outsideWs, [mk(outsideWs, "main"), outsideLoop, bad]);
  ok("for: ループ変数はループの外で使えない", errs(conv(outsideWs)).some((d) => d.blockId === bad.id), c.text);
}
{
  const ws = newWorkspace();
  const f = mk(ws, "func_def", { name: "twice", params: "int a", ret: "int" });
  const ret = mk(ws, "return", { value: "a * 2" });
  script(ws, [f, ret]);
  const call = mk(ws, "call", { a0: "4" }, undefined, { fid: f.id });
  syncCalls(ws);
  script(ws, [mk(ws, "main"), call, mk(ws, "print", { value: "twice(5)" })]);
  const c = conv(ws);
  ok("関数: 定義・引数・戻り値の型", c.text.includes(`func twice#${f.id}(a#${f.id}_p0: int) -> int {`) && c.text.includes(`return a#${f.id}_p0 * 2`), c.text);
  ok("関数: 呼び出しブロックと、式の中の呼び出し", c.text.includes(`twice#${f.id}(4)`) && c.text.includes(`print(twice#${f.id}(5))`) && errs(c).length === 0, c.text);
  ok("関数: 呼び出しブロックの見出しが同期される", call.extra?.title === "twice" && call.extra?.argc === 1);
  (f.args.name as { lit: string }).lit = "dbl";
  (f.args.params as { lit: string }).lit = "int a, int b";
  syncCalls(ws);
  ok("関数: 名前・引数を変えると呼び出しブロックも変わる", call.extra?.title === "dbl" && call.extra?.argc === 2 && JSON.stringify(call.extra?.labels) === '["a","b"]');
  ws.scripts = ws.scripts.filter((s) => s.blocks[0] !== f);
  syncCalls(ws);
  ok("関数: 定義が消えると呼び出しは「削除された関数」", call.extra?.title === "(削除された関数)" && errs(conv(ws)).some((d) => d.blockId === call.id));
}
{
  const ws = newWorkspace();
  script(ws, [mk(ws, "decl", { name: "g", type: "int", value: "7" })]); // ハットなしの宣言だけ = グローバル変数
  script(ws, [mk(ws, "main"), mk(ws, "print", { value: "g" })]);
  script(ws, [mk(ws, "print", { value: "1" })]); // つながっていない
  const c = conv(ws);
  ok("グローバル: ハットなしの宣言だけのスクリプトはグローバル変数", c.text.startsWith("global g#") && errs(c).length === 0, c.text);
  ok("警告: つながっていないスクリプトは実行されない", c.diags.some((d) => d.sev === "warning"));
}
{
  const ws = newWorkspace();
  const point = mk(ws, "struct_def", { name: "Point", fields: "int x, int y" });
  const p = mk(ws, "decl", { name: "p", type: "Point", value: "Point{3, 4}" });
  script(ws, [point]);
  script(ws, [mk(ws, "main"), p, mk(ws, "print", { value: "p.x" }), mk(ws, "print", { value: "p.y" })]);
  const c = conv(ws);
  ok("struct: 型変換・定義出力は一度だけで、未接続警告なし",
    c.text.split(`struct Point#${point.id} {`).length === 2 && errs(c).length === 0 && !c.diags.some((d) => d.sev === "warning"), c.text);
  const cpp = toCpp(c.text);
  ok("struct: 変数・集成体初期化・項目参照をC++へ変換", cpp.ok, JSON.stringify(cpp.errors));
}
{
  const ws = newWorkspace();
  const point = mk(ws, "struct_def", { name: "Point" });
  const x = mk(ws, "decl", { name: "x", type: "int", value: "7" });
  const y = mk(ws, "decl_uninit", { name: "y", type: "int" });
  point.bodies!.body0 = [x, y];
  script(ws, [point]);
  script(ws, [mk(ws, "main"), mk(ws, "decl", { name: "p", type: "Point", value: "Point{}" }), mk(ws, "print", { value: "p.x + p.y" })]);
  const c = conv(ws);
  const cpp = toCpp(c.text);
  ok("struct: 宣言ブロックから初期値あり／なしの項目を変換する",
    c.text.includes(`x#${point.id}_f0: int = 7`) && c.text.includes(`y#${point.id}_f1: int`) && errs(c).length === 0, c.text);
  ok("struct: ブロック定義をC++へ変換する", cpp.ok, JSON.stringify(cpp.errors));
}

// ---- ブロック -> IR -> C++ -> 実行 ----
if (spawnSync("g++", ["--version"]).error) {
  console.log("g++ が見つからないので、実行の確認はスキップします");
} else {
  const dir = join(tmpdir(), "clatch-convert");
  let n = 0;
  const run = (ws: Workspace) => {
    const c = conv(ws);
    if (errs(c).length) return { err: `変換: ${errs(c).map((d) => d.msg).join(" / ")}`, out: "" };
    const r = toCpp(c.text);
    if (!r.ok) return { err: `IR: ${r.errors.join(" / ")}`, out: "", diags: r.diags, c };
    console.log(`[editor_convert compile #${n + 1}]`);
    const b = compile(r.cpp, { outDir: dir, name: `b${n++}` });
    if (!b.ok) return { err: `C++: ${b.log.slice(0, 300)}`, out: "" };
    const x = runExe(b.exe);
    return { err: "", out: x.stdout, stderr: x.stderr, code: x.code };
  };
  {
    const ws = newWorkspace();
    script(ws, [mk(ws, "enum_def", { name: "State", members: "Idle, Walk" })]);
    script(ws, [mk(ws, "main"),
      mk(ws, "decl", { name: "s", type: "State", value: mk(ws, "enum_value", { name: "State", member: "Walk" }) }),
      mk(ws, "print", { value: "s == State.Walk ? 1 : 0" })]);
    const r = run(ws);
    ok("通し: enum と三項演算子", r.err === "" && r.out === "1\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    script(ws, [mk(ws, "main"),
      mk(ws, "decl", { name: "a", type: "list<int>", value: "" }),
      mk(ws, "list_append", { list: "a", value: "4" }),
      mk(ws, "list_append", { list: "a", value: "5" }),
      mk(ws, "list_erase", { list: "a", index: "0" }),
      mk(ws, "print", { value: "a[0]" }),
      mk(ws, "list_clear", { list: "a" })]);
    const g = newWorkspace();
    script(g, [mk(g, "main"),
      mk(g, "decl", { name: "a", type: "list<int>", value: "" }),
      mk(g, "list_resize", { list: "a", size: "2" }),
      mk(g, "decl", { name: "b", type: "array<int, 3>", value: "" }),
      mk(g, "print", { value: "len(a)" })]);
    const rg = run(g);
    ok("通し: resize と array 型の宣言", rg.err === "" && rg.out === "2\n", JSON.stringify(rg));
    const gw = newWorkspace();
    script(gw, [mk(gw, "main"),
      mk(gw, "decl", { name: "a", type: "array<int, 3>", value: "" }),
      mk(gw, "gpu_for", { name: "i", type: "int", start: "0", cond: "i < 3", step: "i += 1" }, undefined, undefined),
      mk(gw, "print", { value: "a[0]" })]);
    const gr = conv(gw);
    ok("GPU 版の for は「gpu for」として出る (普通の for と同じ形)", gr.text.includes("gpu for var"), gr.text);
    ok("通常の for に戻すと、GPU の印が消える", !conv((() => { const w2 = JSON.parse(JSON.stringify(gw)); w2.scripts[0].blocks[2].def = "for"; return w2; })()).text.includes("gpu "));
    const cw = newWorkspace();
    script(cw, [mk(cw, "main"), mk(cw, "fill_rect", { x: "0", y: "0", w: "1", h: "1", color: "0x102030" })]);
    const cc = conv(cw);
    ok("色: 6桁の 0xRRGGBB は右端に FF が付く", cc.text.includes("0x102030FF"), cc.text);
    const r = run(ws);
    ok("通し: list の erase と clear ブロック", r.err === "" && r.out === "5\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    script(ws, [mk(ws, "struct_def", { name: "P", fields: "int x" })]);
    script(ws, [mk(ws, "func_def", { name: "P.show", params: "int n", ret: "" }), mk(ws, "print", { value: "this.x + n" })]);
    script(ws, [mk(ws, "main"),
      mk(ws, "decl", { name: "p", type: "P", value: "" }),
      mk(ws, "method_call", { obj: "p", name: "show", args: "3" })]);
    const r = run(ws);
    ok("通し: メソッドの定義と呼び出し", r.err === "" && r.out === "3\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    const c = (def: string, args: any, ...kids: any[]) => { const b = mk(ws, def, args); b.bodies = { body0: kids }; return b; };
    script(ws, [c("class_def", { name: "Player" },
      c("class_private", {}, mk(ws, "decl", { name: "x", type: "int", value: "" })),
      c("class_public", {},
        c("method_def", { ret: "void", name: "move", params: "int dx" }, mk(ws, "set", { target: "this.x", value: "this.x + dx" })),
        c("method_def", { ret: "void", name: "show", params: "" }, mk(ws, "print", { value: "this.x" }))))]);
    const main = mk(ws, "main");
    script(ws, [main,
      mk(ws, "class_new", { cls: "Player", name: "p" }),
      mk(ws, "method_call", { obj: "p", name: "move", args: "13" }),
      mk(ws, "method_call", { obj: "p", name: "show", args: "" })]);
    const r = run(ws);
    ok("通し: class ブロックと public/private", r.err === "" && r.out === "13\n", JSON.stringify(r));
    script(ws, []); ws.scripts.pop();
    ws.scripts[1].blocks.push(mk(ws, "print", { value: "p.x" }));
    const r2 = run(ws);
    ok("private は外から使えない", r2.err.includes("private"), JSON.stringify(r2));
  }
  {
    const ws = newWorkspace();
    const c = (def: string, args: any, ...kids: any[]) => { const b = mk(ws, def, args); b.bodies = { body0: kids }; return b; };
    script(ws, [c("class_def", { name: "P" },
      c("class_private", {}, mk(ws, "decl", { name: "hp", type: "int", value: "100" })),
      c("class_public", {},
        c("method_def", { ret: "void", name: "damage", params: "int n = 10" }, mk(ws, "sub_to", { target: "hp", value: "n" })),
        c("method_def", { ret: "int", name: "get", params: "" }, mk(ws, "return", { value: "hp" }))))]);
    script(ws, [mk(ws, "main"),
      mk(ws, "class_new", { cls: "P", name: "p" }),
      mk(ws, "method_call", { obj: "p", name: "damage", args: "" }),
      mk(ws, "method_call", { obj: "p", name: "damage", args: "30" }),
      mk(ws, "print", { value: "p.get()" })]);
    const r = run(ws);
    const st = collectStructs(ws), vs = collectDecls(ws);
    ok("パネル: class は struct と同じ一覧に出る", st.length === 1 && st[0].kind === "class" && st[0].members.map((m) => m.name).join("|") === "- hp|+ damage(int n = 10)|+ get()", JSON.stringify(st));
    ok("パネル: 変数は宣言された場所ごとに分かれる", vs.every((v) => v.owner === "main()"), JSON.stringify(vs));
    ok("パネル: クラスの中の変数は出ない", vs.map((v) => v.name).join() === "p", JSON.stringify(vs));
    ok("通し: this 省略とデフォルト引数", r.err === "" && r.out === "60\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    const c = (def: string, args: any, ...kids: any[]) => { const b = mk(ws, def, args); b.bodies = { body0: kids }; return b; };
    script(ws, [c("class_def", { name: "P" },
      c("class_private", {}, mk(ws, "decl", { name: "hp", type: "int", value: "" })),
      c("class_public", {},
        c("ctor_def", { name: "P", params: "int h, int bonus = 5" }, mk(ws, "set", { target: "hp", value: "h + bonus" })),
        c("method_def", { ret: "int", name: "get", params: "" }, mk(ws, "return", { value: "hp" }))))]);
    script(ws, [mk(ws, "main"),
      mk(ws, "class_new", { cls: "P", name: "a", args: "100, 1" }),
      mk(ws, "class_new", { cls: "P", name: "b", args: "50" }),
      mk(ws, "print", { value: "a.get() + b.get()" })]);
    const r = run(ws);
    ok("通し: コンストラクタ", r.err === "" && r.out === "156\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    script(ws, [mk(ws, "decl", { name: "x", type: "int", value: "1" })]);
    const fd = mk(ws, "func_def", { name: "f", params: "", ret: "" });
    script(ws, [fd, mk(ws, "decl", { name: "x", type: "int", value: "5" }), mk(ws, "print", { value: "x" })]);
    script(ws, [mk(ws, "main"), mk(ws, "call", {}, undefined, { fid: fd.id }), mk(ws, "print", { value: "x" })]);
    syncCalls(ws);
    const r = run(ws);
    ok("通し: 関数の中の変数が、同名のグローバル変数を隠す", r.err === "" && r.out === "5\n1\n", JSON.stringify(r));
    const owners = collectDecls(ws).map((d) => `${d.owner}:${d.name}`).join();
    ok("パネル: グローバルと関数の x が別々に出る", owners === "グローバル:x,f():x", owners);
  }
  {
    const ws = newWorkspace();
    const c = (def: string, args: any, ...kids: any[]) => { const b = mk(ws, def, args); b.bodies = { body0: kids }; return b; };
    script(ws, [c("class_def", { name: "Q" },
      c("class_private", {}, mk(ws, "decl", { name: "hp", type: "int", value: "40" })),
      c("class_public", {},
        c("method_def", { ret: "int", name: "getHp", params: "" }, mk(ws, "return", { value: "hp" }))))]);
    script(ws, [mk(ws, "main"),
      mk(ws, "class_new", { cls: "Q", name: "q", args: "" }),
      mk(ws, "decl", { name: "v", type: "int", value: mk(ws, "method_value", { obj: "q", name: "getHp", args: "" }) }),
      mk(ws, "print", { value: "v + 2" })]);
    const r = run(ws);
    ok("通し: 戻り値のあるメソッド呼び出しブロック", r.err === "" && r.out === "42\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    const r_ = (def: string, x: string) => mk(ws, def, { x });
    script(ws, [mk(ws, "main"),
      mk(ws, "decl", { name: "a", type: "int", value: "5" }),
      mk(ws, "decl", { name: "p", type: "int*", value: r_("address_of", "a") }),
      mk(ws, "decl", { name: "r", type: "int&", value: "a" }),
      mk(ws, "set", { target: r_("deref", "p"), value: "8" }),
      mk(ws, "decl_const", { name: "c", type: "int", value: "r" }),
      mk(ws, "decl", { name: "q", type: "ptr<int>", value: mk(ws, "nullptr") }),
      mk(ws, "print", { value: "c * 2" })]);
    const r = run(ws);
    ok("通し: ポインタ・参照・const ブロック", r.err === "" && r.out === "16\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    script(ws, [mk(ws, "main"), mk(ws, "decl", { name: "i", type: "int", value: "0" }),
      mk(ws, "repeat", { count: "3" }, { body0: [mk(ws, "print", { value: "i" }), mk(ws, "add_to", { target: "i", value: "1" })] })]);
    const r = run(ws);
    ok("通し: 変数と繰り返し", r.err === "" && r.out === "0\n1\n2\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    const loop = mk(ws, "for", { name: "i", type: "int", start: "1", cond: "i < 8", step: "i *= 2" }, {
      body0: [mk(ws, "print", { value: "i" })],
    });
    script(ws, [mk(ws, "main"), loop]);
    const r = run(ws);
    ok("通し: C++ for の更新式を変更して実行", r.err === "" && r.out === "1\n2\n4\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    const i = mk(ws, "decl", { name: "i", type: "int", value: "0" });
    const first = mk(ws, "if", { cond: "i == 0" }, { body0: [mk(ws, "print", { value: '"zero"' })] });
    const second = mk(ws, "else_if", { cond: "i == 1" }, { body0: [mk(ws, "print", { value: '"one"' })] });
    const other = mk(ws, "else", {}, { body0: [mk(ws, "print", { value: '"other"' })] });
    const arm = mk(ws, "case", { value: "1" }, { body0: [mk(ws, "print", { value: '"case"' }), mk(ws, "break")] });
    const fallback = mk(ws, "default", {}, { body0: [mk(ws, "print", { value: '"default"' })] });
    const selection = mk(ws, "switch", { value: "i" }, { body0: [arm, fallback] });
    const loop = mk(ws, "while", { cond: "i < 3" }, {
      body0: [first, second, other, selection, mk(ws, "add_to", { target: "i", value: "1" })],
    });
    script(ws, [mk(ws, "main"), i, loop]);
    const r = run(ws);
    ok("通し: else if / switch / while を実行", r.err === "" && r.out === "zero\ndefault\none\ncase\nother\ndefault\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    const f = mk(ws, "func_def", { name: "探す", params: "list<int> xs, int 目標", ret: "int" });
    const loop = mk(ws, "repeat", { count: mk(ws, "op_len", { x: "xs" }) }, {
      body0: [mk(ws, "if", { cond: "xs[i] == 目標" }, { body0: [mk(ws, "return", { value: "i" })] }), mk(ws, "add_to", { target: "i", value: "1" })],
    });
    script(ws, [f, mk(ws, "decl", { name: "i", type: "int", value: "0" }), loop, mk(ws, "return", { value: "-1" })]);
    script(ws, [mk(ws, "main"), mk(ws, "print", { value: "探す(list<int>[3, 5, 8], 5)" }), mk(ws, "print", { value: "探す(list<int>[3, 5, 8], 9)" })]);
    const r = run(ws);
    ok("通し: 関数 (モックの「探す」)", r.err === "" && r.out === "1\n-1\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    const bad = mk(ws, "decl", { name: "px", type: "int", value: "1.5" });
    script(ws, [mk(ws, "main"), mk(ws, "print", { value: '"before"' }), bad]);
    const r = run(ws) as { err: string; diags?: { line: number | null }[]; c?: ReturnType<typeof conv> };
    ok("通し: double から int への変換をC++同様に許可", r.err === "" && r.code === 0, JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    script(ws, [mk(ws, "decl", { name: "total", type: "int", value: "100" })]);
    script(ws, [mk(ws, "main"), mk(ws, "add_to", { target: "total", value: "5" }), mk(ws, "print", { value: "total" }),
      mk(ws, "print", { value: mk(ws, "sqrt", { x: "16.0" }) }), mk(ws, "random_seed", { seed: "1" }),
      mk(ws, "decl", { name: "xs", type: "list<int>", value: "" }), mk(ws, "list_append", { list: "xs", value: "42" }), mk(ws, "print", { value: "xs[0]" })]);
    const r = run(ws);
    ok("通し: グローバル変数・値のブロック・乱数・リストに追加", r.err === "" && r.out === "105\n4\n42\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    script(ws, [mk(ws, "main"), mk(ws, "decl", { name: "xs", type: "list<int>", value: "list<int>[1]" }), mk(ws, "print", { value: "xs[5]" })]);
    const r = run(ws) as { err: string; stderr?: string; code?: number };
    ok("通し: 範囲外アクセスは、番号と長さと C++ の行を知らせる", r.err === "" && r.code !== 0 && (r.stderr ?? "").includes("番号 5 / 長さ 1 (C++ "), JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    const point = mk(ws, "struct_def", { name: "Point", fields: "int x, int y" });
    const p = mk(ws, "decl", { name: "p", type: "Point", value: "Point{3, 4}" });
    script(ws, [point]);
    script(ws, [mk(ws, "main"), p, mk(ws, "print", { value: "p.x" }), mk(ws, "print", { value: "p.y" })]);
    const r = run(ws);
    ok("通し: struct を定義して初期化・項目を読む", r.err === "" && r.out === "3\n4\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    const n = mk(ws, "decl_uninit", { name: "n", type: "int" });
    script(ws, [mk(ws, "main"), n, mk(ws, "set", { target: "n", value: "11" }), mk(ws, "print", { value: "n" })]);
    const r = run(ws);
    ok("通し: 未初期化変数に代入してから読む", r.err === "" && r.out === "11\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    const n = mk(ws, "decl", { name: "n", type: "int", value: "100" });
    const ops = [["sub_to", "2"], ["mul_to", "3"], ["div_to", "2"], ["mod_to", "5"]]
      .map(([def, value]) => mk(ws, def, { target: "n", value }));
    script(ws, [mk(ws, "main"), n, ...ops, mk(ws, "print", { value: "n" })]);
    const r = run(ws);
    ok("通し: -= *= /= %= を実行する", r.err === "" && r.out === "2\n", JSON.stringify(r));
  }
  {
    const ws = newWorkspace();
    const point = mk(ws, "struct_def", { name: "Point" });
    point.bodies!.body0 = [mk(ws, "decl", { name: "x", type: "int", value: "7" }), mk(ws, "decl_uninit", { name: "y", type: "int" })];
    script(ws, [point]);
    script(ws, [mk(ws, "main"), mk(ws, "decl", { name: "p", type: "Point", value: "Point{}" }), mk(ws, "print", { value: "p.x + p.y" })]);
    const r = run(ws);
    ok("通し: struct 項目の初期値を使う", r.err === "" && r.out === "7\n", JSON.stringify(r));
  }
}
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
