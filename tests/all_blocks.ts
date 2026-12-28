// 全部のブロックを、組む -> 変換 -> 型検査 -> C++ -> コンパイル -> 実行 まで通して、出力を確かめる。
// パレットに出るブロックで、ここに出てこないものがあると失敗する。実行: node tests/all_blocks.ts (g++ が必要)
import { spawnSync } from "node:child_process";
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "../src/build.ts";
import { toCpp } from "../src/build.ts";
import { convertWorkspace } from "../editor/core/convert.ts";
import { DEFS, HIDDEN_DEFS } from "../editor/core/defs.ts";
import { callExtra, collectFuncs, createBlock, newWorkspace } from "../editor/core/edit.ts";
import type { Blk } from "../editor/core/model.ts";

let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); } };
const used = new Set<string>();
const only = process.argv[2];

type A = string | Blk;
function program(name: string, build: (h: ReturnType<typeof helpers>) => void, want: string, o: { stdin?: string; err?: string } = {}) {
  if (only && !name.includes(only)) return;
  const h = helpers();
  build(h);
  const c = convertWorkspace(h.ws, DEFS);
  const errs = c.diags.map((d) => d.msg);
  if (errs.length) return ok(name, false, `変換: ${errs.slice(0, 5).join(" | ")}`);
  const r = toCpp(c.text);
  if (!r.ok) return ok(name, false, `型検査: ${r.errors.slice(0, 5).join(" | ")}`);
  const id = name.replace(/\W/g, "_") + total;
  const b = compile(r.cpp, { outDir: join(tmpdir(), "clatch-all"), name: id });
  if (!b.ok) return ok(name, false, `g++: ${b.log.split("\n").filter((l) => /error/.test(l)).slice(0, 4).join(" | ")}`);
  const warns = b.log.split("\n").filter((l) => /warning/.test(l));
  ok(`${name}: g++ の警告なし`, !warns.length, warns.slice(0, 2).join(" | "));
  const x = spawnSync(b.exe, ["3"], { encoding: "utf8", input: o.stdin ?? "", timeout: 20000, cwd: join(tmpdir(), "clatch-all") });
  const got = x.stdout.replace(/\r\n/g, "\n").trimEnd();
  if (o.err) ok(`${name}: エラー文`, x.stderr.includes(o.err) && x.status !== 0, x.stderr.slice(0, 200));
  const w = want.trim().split("\n").map((l) => l.trim()).join("\n"), g = got.split("\n").map((l) => l.trim()).join("\n");
  if (g !== w) {
    const gl = g.split("\n"), wl = w.split("\n"), i = wl.findIndex((l, k) => l !== gl[k]);
    ok(name, false, `${i < 0 ? wl.length : i + 1}行目: 期待「${wl[i] ?? "(終わり)"}」 実際「${gl[i < 0 ? wl.length : i] ?? "(終わり)"}」`);
  } else ok(name, true);
}
function helpers() {
  const ws = newWorkspace();
  const b = (def: string, args: Record<string, A> = {}, ...bodies: Blk[][]): Blk => {
    used.add(def);
    const x = createBlock(ws, DEFS, def);
    for (const [k, v] of Object.entries(args)) {
      if (!(k in x.args)) throw new Error(`${def} に欄 ${k} はありません (${Object.keys(x.args).join(", ")})`);
      x.args[k] = typeof v === "string" ? { lit: v } : { blk: v };
    }
    bodies.forEach((l, i) => { if (!x.bodies || !(`body${i}` in x.bodies)) throw new Error(`${def} に口 ${i} はありません`); x.bodies[`body${i}`] = l; });
    return x;
  };
  const top = (...blocks: Blk[]) => { ws.scripts.push({ id: `s${ws.scripts.length}`, x: 0, y: 0, blocks }); };
  const main = (...blocks: Blk[]) => top(b("main"), ...blocks);
  const p = (v: A) => b("print", { value: v });
  const call = (kind: "call" | "call_value", name: string, ...args: A[]) => {
    used.add(kind);
    const f = collectFuncs(ws).find((x) => x.name === name)!;
    const x = createBlock(ws, DEFS, kind, callExtra(f));
    args.forEach((v, i) => { x.args[`a${i}`] = typeof v === "string" ? { lit: v } : { blk: v }; });
    return x;
  };
  return { ws, b, top, main, p, call };
}

program("計算と比較", ({ b, main, p }) => main(
  p(b("op_add", { a: "1", b: "2" })), p(b("op_sub", { a: "1", b: "2" })), p(b("op_mul", { a: "3", b: "2" })), p(b("op_div", { a: "7", b: "2" })), p(b("op_mod", { a: "7", b: "4" })),
  ...["op_eq", "op_ne", "op_lt", "op_le", "op_gt", "op_ge"].map((d) => p(b(d, { a: "1", b: "2" }))),
  ...["op_and", "op_or", "op_xor", "op_xand", "op_nand", "op_nor"].map((d) => p(b(d, { a: "1", b: "2" }))),
  p(b("op_not", { a: "1 == 2" })), p(b("op_cond", { c: "1 < 2", a: "10", b: "20" })),
  p(b("min", { a: "3", b: "2.5" })), p(b("max", { a: "3", b: "7" })), p(b("clamp", { x: "150" })), p(b("abs", { x: "-3" })), p(b("sign", { x: "-3" })), p(b("lerp")),
  p(b("round", { x: "2.5" })), p(b("floor", { x: "-1.5" })), p(b("ceil", { x: "1.2" })), p(b("trunc", { x: "-1.5" })), p(b("fmod", { a: "5.5", b: "2" })), p(b("cast", { value: "3.9" })),
  p(b("pow")), p(b("sqrt", { x: "2.25" })), p(b("hypot")), p(b("exp", { x: "0" })), p(b("log", { x: "1" })), p(b("log2", { x: "8" })), p(b("log10", { x: "1000" })),
  p(b("to_rad", { x: "0" })), p(b("to_deg", { x: b("pi") })), p(b("sin", { x: "0" })), p(b("cos", { x: "0" })), p(b("tan")), p(b("atan2", { y: "0", x: "1" })), p(b("asin", { x: "0" })), p(b("acos", { x: "1" })), p(b("atan", { x: "0" })),
  p(b("sinh", { x: "0" })), p(b("cosh", { x: "0" })), p(b("tanh", { x: "0" })), p(b("tau")), p(b("euler")),
  p(b("op_bit_and", { a: "6", b: "3" })), p(b("op_bit_or", { a: "6", b: "3" })), p(b("op_bit_xor", { a: "6", b: "3" })), p(b("op_bit_not", { a: "0" })), p(b("op_shl", { a: "1", b: "4" })), p(b("op_shr", { a: "16", b: "2" })),
  p(b("bit_popcount", { x: "7" })), p(b("bit_clz")), p(b("bit_ctz", { x: "8" })), p(b("bit_width", { x: "8" })), p(b("bit_rotl")), p(b("bit_rotr", { x: "2" })),
  p(b("is_nan", { x: "0.0 / 0.0" })), p(b("is_inf", { x: "1 / 0.0" })), p(b("is_finite", { x: "1" })), p(b("sizeof", { type: "double" })),
), `3\n-1\n6\n3\n3\n0\n1\n1\n1\n0\n0\n1\n1\n0\n1\n0\n0\n1\n10\n2.5\n7\n100\n3\n-1\n5\n3\n-2\n2\n-1\n1.5\n3\n8\n1.5\n5\n1\n0\n3\n3\n0\n180\n0\n1\n0\n0\n0\n0\n0\n0\n1\n0\n6.28319\n2.71828\n2\n7\n5\n-1\n16\n4\n3\n31\n3\n4\n2\n1\n1\n1\n1\n8`);

program("変数とポインタ", ({ b, top, main, p }) => {
  top(b("decl", { name: "g", value: "5" }), b("decl_const", { name: "K", value: "7" }), b("decl_auto", { name: "au", value: "1.5" }), b("decl_static", { name: "st", value: "3" }));
  top(b("global_const"));
  top(b("decl", { name: "x", value: "99" })); // main の中の x が隠す
  main(
    b("decl", { value: "10" }), b("decl_uninit", { name: "u" }), b("set", { target: "u", value: "1" }),
    b("add_to", { target: "x", value: "5" }), b("sub_to", { target: "x", value: "3" }), b("mul_to", { target: "x", value: "4" }), b("div_to", { target: "x", value: "5" }), p("x"), b("mod_to", { target: "x", value: "5" }), p("x"),
    b("inc", { target: "x" }), b("inc", { target: "x" }), b("dec", { target: "x" }), p("x"),
    p(b("post_inc", { target: "x" })), p(b("pre_inc", { target: "x" })), p(b("post_dec", { target: "x" })), p(b("pre_dec", { target: "x" })), p("x++ + ++x"), p("x"),
    b("set", { target: "x", value: "12" }), b("and_to", { target: "x", value: "10" }), b("or_to", { target: "x", value: "1" }), b("xor_to", { target: "x", value: "3" }), b("shl_to", { target: "x", value: "2" }), b("shr_to", { target: "x", value: "1" }), p("x"),
    b("swap", { a: "x", b: "u" }), p("x * 100 + u"),
    p("g + K + MAX + st"), p("au"),
    b("decl", { name: "q", type: "int*", value: b("address_of", { x: "x" }) }), b("set", { target: b("deref", { x: "q" }), value: "42" }), p("x"), p("*q + 1"), b("set", { target: "q", value: b("nullptr") }), b("if", { cond: "!q" }, [p('"空"')]),
    b("unique_new", { name: "up", args: "8" }), p(b("deref", { x: "up" })), b("decl", { name: "up2", type: "unique_ptr<int>", value: b("move", { x: "up" }) }), p("*up2 + 1"), p("up == nullptr"),
    b("shared_new", { name: "sp", args: "9" }), b("decl_auto", { name: "sp2", value: "sp" }), p("sp.use_count()"), b("set", { target: "*sp2", value: "11" }), p("*sp"),
    b("decl", { name: "raw", type: "int*", value: b("new_obj", { type: "int", args: "6" }) }), p("*raw"), b("delete_obj", { ptr: "raw" }),
    b("decl", { name: "mu", type: "unique_ptr<int>", value: b("make_unique", { type: "int", args: "4" }) }), b("decl", { name: "ms", type: "shared_ptr<int>", value: b("make_shared", { type: "int", args: "3" }) }), p("*mu * 10 + *ms"),
    p(b("var_value", { name: "g" })),
    b("decl", { name: "ar", type: "array<int, 4>", value: "{1, 2, 3}" }), b("decl", { name: "ap", type: "int*", value: "&ar[0]" }), b("inc", { target: "ap" }), p("*ap + ap[1]"),
    b("decl", { name: "ll", type: "long long", value: "3000000000" }), p("ll * 2"), b("decl", { name: "fl", type: "float", value: "1.5f" }), p("fl / 2"), b("decl", { name: "sz", type: "size_t", value: "3" }), p("sz"),
    b("decl", { name: "ｚ", value: "１２＋３" }), p("z"),
  );
}, `9\n4\n5\n5\n7\n7\n5\n12\n7\n20\n120\n115\n1.5\n42\n43\n空\n8\n9\n1\n2\n11\n6\n43\n5\n5\n6000000000\n0.75\n3\n15`);

program("制御", ({ b, main, p, top }) => {
  top(b("func_def", { name: "sgn", params: "int v", ret: "int" }), b("if", { cond: "v > 0" }, [b("return", { value: "1" })]), b("cpp_comment"), b("else_if", { cond: "v < 0" }, [b("return", { value: "-1" })]), b("else", {}, [b("return", { value: "0" })]));
  main(
    b("cpp_comment", { text: "行末の \\" }),
    b("for", { cond: "i < 3" }, [b("print_inline", { value: "i" })]), p('""'),
    b("for", { start: "5", cond: "i > 0", step: "i -= 2" }, [b("if", { cond: "i == 3" }, [b("continue")]), b("print_inline", { value: "i" })]), p('""'),
    b("decl", { name: "xs", type: "vector<int>", value: "{1, 2, 3}" }),
    b("for_each", { name: "&x", list: "xs" }, [b("mul_to", { target: "x", value: "10" })]), b("for_each", { name: "x", list: "xs" }, [b("print_inline", { value: "x" })]), p('""'),
    b("for_each", { name: "auto c", list: '"abc"' }, [b("print_inline", { value: "c" }), b("print_inline", { value: '"-"' })]), p('""'),
    b("decl", { name: "d", type: "dict<string, int>", value: "" }), b("set", { target: 'd["b"]', value: "2" }), b("set", { target: 'd["a"]', value: "1" }),
    b("for_each_kv", { key: "k", name: "v", dict: "d" }, [b("add_to", { target: "v", value: "5" }), b("print2", { a: "k", b: "v" })]), p("d"),
    b("decl", { name: "n", value: "0" }), b("while", {}, [b("inc", { target: "n" }), b("if", { cond: "n >= 4" }, [b("break")])]), p("n"),
    b("do_while", {}, [b("inc", { target: "n" })]), p("n"),
    b("switch", { value: "n" }, [b("case", { value: "4" }, [p('"四"'), b("break")]), b("case", { value: "5" }, [p('"五"'), b("break")]), b("default", {}, [p('"他"')])]),
    p("sgn(5) * 100 + sgn(-2) * 10 + sgn(0)"),
    b("try_catch", { type: "string", err: "e" }, [b("throw", { value: '"だめ"' })], [p("e")]),
    b("defer", {}, [p('"最後"')]), b("assert"),
    b("decl", { name: "a", type: "list<int>", value: "" }), b("list_resize", { list: "a", size: "2000" }),
    b("cpu_for", { cond: "i < 2000" }, [b("set", { target: "a[i]", value: "i * 2" })]), b("cpu_for_each", { list: "a" }, [b("add_to", { target: "x", value: "1" })]),
    b("gpu_for", { cond: "i < 2000" }, [b("add_to", { target: "a[i]", value: "1" })]), b("gpu_for_each", { list: "a" }, [b("add_to", { target: "x", value: "1" })]), p("sum(a)"),
    b("wait_frame"), p('"次"'),
    b("if", { cond: "true" }, [b("exit", { code: "0" })]), p('"来ない"'),
  );
}, `012\n51\n102030\na-b-c-\na6\nb7\n{a: 6, b: 7}\n4\n5\n五\n90\nだめ\n${1999 * 2000 + 3 * 2000}\n次`);

program("文字列", ({ b, main, p }) => main(
  p(b("to_string", { x: "0.1" })), p('"点数: " + to_string(5) + "!"'), p(b("str_concat")), p(b("str_repeat")), p(b("str_len")), p(b("str_find")), p(b("str_find", { needle: '"zz"' })), p(b("str_rfind")),
  p(b("str_contains")), p(b("str_starts_with")), p(b("str_ends_with")), p(b("str_sub", { pos: "1", count: "3" })), p(b("str_replace")), p(b("str_upper")), p(b("str_lower")), p(b("str_trim")),
  p(b("str_split")), p(b("str_join")), p(b("str_to_int")), p(b("str_to_double")), p(b("char_code")), p(b("char_from_code")),
  b("decl", { name: "s", type: "string", value: '"abc"' }), b("set", { target: "s[0]", value: "'X'" }), b("add_to", { target: "s", value: '"!"' }), p("s"), p("s.substr(1) + s.back()"), p("s.find(\"q\") == string::npos"), p("s[1] == 'b' && s.length() == 4"),
  p("stoi(\"12\") + 1"), p("to_string(true) + to_string('c')"),
), `0.1\n点数: 5!\nこんにちは 世界\nababab\n5\n2\n-1\n3\n1\n1\n1\nell\nheLLo\nHELLO\nhello\nhi\n[a, b, c]\na,b\n123\n3.14\n65\nA\nXbc!\nbc!!\n1\n1\n13\ntruec`);

program("リストと辞書", ({ b, main, p, top }) => {
  top(b("func_def", { name: "desc", params: "int a, int b", ret: "bool" }), b("return", { value: "a > b" }));
  main(
    b("decl", { name: "a", type: "list<int>", value: b("list_make", { items: "3, 1, 2" }) }), b("list_append", { list: "a", value: "1" }), b("list_insert", { list: "a", index: "1", value: "9" }), p("a"),
    b("list_erase", { list: "a", index: "0" }), p("a"), b("list_pop_back", { list: "a" }), p("a"), p(b("op_len", { x: "a" })), p(b("list_empty", { x: "a" })), p(b("list_front", { x: "a" })), p(b("list_back", { x: "a" })),
    p(b("contains", { list: "a", value: "9" })), p(b("index_of", { list: "a", value: "2" })), p(b("index_of", { list: "a", value: "77" })), p(b("count_of", { list: "a", value: "1" })), p(b("sum", { list: "a" })), p(b("min_of", { list: "a" })), p(b("max_of", { list: "a" })),
    b("sort", { list: "a" }), p("a"), b("sort_by", { list: "a", cmp: "desc" }), p("a"), b("reverse", { list: "a" }), p("a"), p(b("sorted", { list: "{3, 1}" })), p(b("reversed", { list: "a" })), p(b("unique", { list: "list<int>{2, 1, 2}" })), p(b("range")),
    b("fill", { list: "a", value: "4" }), p("a"), b("list_clear", { list: "a" }), p(b("list_empty", { x: "a" })),
    b("set", { target: "a", value: "range(0, 50)" }), b("shuffle", { list: "a" }), p("sum(a)"), p("a[0] == 0 && a[1] == 1 && a[2] == 2"),
    b("decl", { name: "g", type: "list<list<int>>", value: "{{1, 2}, {3}}" }), b("list_append", { list: "g[1]", value: "4" }), p("g"), p("g[1][1] + g[0].size()"),
    b("decl", { name: "ds", type: "list<double>", value: "{1, 2.5}" }), b("decl", { name: "k", value: "3" }), b("list_append", { list: "ds", value: "k" }), b("set", { target: "ds", value: "{k, 1}" }), p("ds"),
    b("decl", { name: "d", type: "map<string, int>", value: "" }), b("set", { target: 'd["x"]', value: "1" }), b("add_to", { target: 'd["x"]', value: "4" }), b("set", { target: 'd["y"]', value: "2" }), p(b("dict_has", { dict: "d", key: '"x"' })), p(b("dict_keys", { dict: "d" })), p(b("dict_values", { dict: "d" })), b("dict_erase", { dict: "d", key: '"x"' }), p("d"), p('d.count("x") + d.size()'),
    b("decl", { name: "bs", type: "list<bool>", value: "{true, false}" }), p("bs"), b("class_new", { cls: "list<int>", name: "z", args: "3, 7" }), p("z"),
  );
}, `[3, 9, 1, 2, 1]\n[9, 1, 2, 1]\n[9, 1, 2]\n3\n0\n9\n2\n1\n2\n-1\n1\n12\n1\n9\n[1, 2, 9]\n[9, 2, 1]\n[1, 2, 9]\n[1, 3]\n[9, 2, 1]\n[1, 2]\n[0, 1, 2, 3, 4]\n[4, 4, 4]\n1\n1225\n0\n[[1, 2], [3, 4]]\n6\n[3, 1]\n1\n[x, y]\n[5, 2]\n{y: 2}\n1\n[1, 0]\n[7, 7, 7]`);

program("関数・ラムダ・template・namespace", ({ b, main, p, top, call }) => {
  top(b("func_def", { name: "add", params: "int a, int b = 5", ret: "int" }), b("return", { value: "a + b" }));
  top(b("func_def", { name: "say", params: "const string& s", ret: "void" }), p("s"));
  top(b("func_def", { name: "twice", params: "function<int(int)> f, int v", ret: "int" }), b("return", { value: "f(f(v))" }));
  top(b("func_def", { name: "up", params: "int& r", ret: "void" }), b("inc", { target: "r" }));
  top(b("func_def", { name: "big", params: "list<int>& v, int i", ret: "int&" }), b("return", { value: "v[i]" }));
  top(b("func_def", { name: "slow", params: "int n", ret: "int" }), b("wait_frame"), b("if", { cond: "n < 0" }, [b("throw", { value: '"負"' })]), b("return", { value: "n * 2" }));
  top(b("template_func", { name: "firstOf", params: "const list<T>& v", ret: "T" }, [b("return", { value: "v[0]" })]));
  top(b("namespace_def", {}, [b("decl", { name: "x", value: "3" }), b("method_def", { ret: "int", name: "inc", params: "int d" }, [b("add_to", { target: "x", value: "d" }), b("return", { value: "x" })])]));
  main(
    p(call("call_value", "add", "1", "2")), p(call("call_value", "add", "1")), call("call", "say", '"やあ"'), call("call", "add", "1", "1"),
    b("decl", { name: "n", value: "10" }), call("call", "up", "n"), p("n"),
    b("lambda_def", {}, [b("add_to", { target: "n", value: "1" }), b("return", { value: "x * n" })]), p(b("call_var_value")), p("fn(2)"), b("call_var", { args: "1" }), p("n"),
    b("lambda_def", { name: "hi", capture: "n", params: "", ret: "" }, [p("n * 2")]), b("call_var", { fn: "hi", args: "" }),
    p("twice(fn, 1)"), b("lambda_def", { name: "sq", capture: "", params: "int v", ret: "" }, [b("return", { value: "v * v" })]), p("twice(sq, 3)"),
    b("decl", { name: "xs", type: "list<int>", value: "{5, 3, 8}" }), b("lambda_def", { name: "gt", capture: "", params: "int a, int b", ret: "bool" }, [b("return", { value: "a > b" })]), b("sort_by", { list: "xs", cmp: "gt" }), p("xs"),
    b("set", { target: "big(xs, 0)", value: "100" }), p("xs"),
    p('firstOf(xs)'), p('firstOf(list<string>{"a"})'),
    p("my_ns::inc(4)"), p("my_ns::x"), p(call("call_value", "my_ns::inc", "1")),
    p("slow(4)"), b("try_catch", { type: "string" }, [p("slow(-1)")], [p('"受け取った " + e')]),
    b("decl", { name: "fv", type: "function<int(int, int)>", value: "add" }), p("fv(20, 3)"),
  );
}, `3\n6\nやあ\n11\n12\n26\n14\n28\n240\n81\n[8, 5, 3]\n[100, 5, 3]\n100\na\n7\n7\n8\n8\n受け取った 負\n23`);

program("template", ({ b, main, p, top }) => {
  top(b("template_func", {}, [b("decl", { name: "r", type: "T", value: "a + b" }), b("return", { value: "r" })]));
  top(b("template_func", { tparam: "T, U", name: "show", params: "const T& a, U b", ret: "void" }, [b("print2", { a: "a", b: "b" })]));
  main(p("add(1, 2)"), p("add(1.5, 2.0)"), p('add("a", "b")'), b("raw_cpp", { code: "show(1, 2.5);" }), p(b("raw_cpp_expr", { code: "add(2, 2)" })));
}, `3\n3.5\nab\n12.5\n4`);

program("構造体・enum・using", ({ b, main, p, top }) => {
  top(b("struct_def", {}, [b("decl", { name: "x" }), b("decl", { name: "y", type: "double", value: "1.5" }), b("method_def", { ret: "double", name: "len", params: "" }, [b("return", { value: "hypot(x, y)" })])]));
  top(b("enum_def", { members: "Idle, Walk," }));
  top(b("using_def"));
  top(b("using_def", { name: "Pts", type: "list<Point>" }));
  top(b("struct_def", { name: "Node" }, [b("decl", { name: "v" }), b("decl", { name: "next", type: "Node*", value: "nullptr" })]));
  main(
    b("decl", { name: "p", type: "Point", value: b("struct_make", { values: "3, 4" }) }), p("p.x + p.y"), p("p.len()"), b("set", { target: "p.y", value: "0" }), b("inc", { target: "p.x" }), p("p.x"),
    b("decl", { name: "i", value: "2" }), b("decl", { name: "q", type: "Point", value: "{i, i}" }), p("q.y"),
    b("decl", { name: "ps", type: "Pts", value: "{{1, 2}, {3, 4}}" }), b("for_each", { name: "&t", list: "ps" }, [b("add_to", { target: "t.x", value: "10" })]), p("ps[1].x + ps[0].x"),
    b("decl", { name: "s", type: "State", value: b("enum_value") }), p("s == State::Idle"), b("switch", { value: "s" }, [b("case", { value: "State::Walk" }, [p("1")]), b("case", { value: "State::Idle" }, [p('"止まっている"')])]), p("s"),
    b("decl", { name: "l", type: "IntList", value: "{1, 2}" }), p("l"),
    b("decl", { name: "n2", type: "Node", value: "{2, nullptr}" }), b("decl", { name: "n1", type: "Node", value: "{1, &n2}" }), p("n1.next->v"), b("set", { target: "n1.next->v", value: "8" }), p("n2.v"), p("n1.next->next == nullptr"),
    b("decl", { name: "pp", type: "Point*", value: "&p" }), p("pp->len() > 3.9"), p("(*pp).x"),
  );
}, `7\n5\n4\n2\n24\n1\n止まっている\n0\n[1, 2]\n2\n8\n1\n1\n4`);

program("クラス", ({ b, main, p, top, call }) => {
  top(b("class_def", { name: "Animal" }, [
    b("class_public", {}, [
      b("ctor_def", { name: "Animal", params: "int h" }, [b("set", { target: "hp", value: "h" }), b("inc", { target: "made" })]),
      b("dtor_def", { name: "Animal" }, [b("print2", { a: '"さよなら "', b: "hp" })]),
      b("virtual_method_def", { ret: "string", name: "voice", params: "" }, [b("return", { value: '"..."' })]),
      b("method_const_def", {}, [b("return", { value: "hp" })]),
      b("method_def", { name: "damage", params: "int d = 1" }, [b("sub_to", { target: "hp", value: "d" }), b("if", { cond: "hp < 0" }, [b("method_call", { obj: "*this", name: "reset", args: "" })])]),
      b("method_def", { name: "reset", params: "" }, [b("set", { target: "this->hp", value: "0" })]),
      b("method_static_def", { ret: "int", name: "count" }, [b("return", { value: "made" })]),
      b("decl_static", { name: "made" }),
    ]),
    b("class_protected", {}, [b("decl", { name: "hp", value: "1" })]),
    b("class_private", {}, [b("decl", { name: "secret" })]),
  ]));
  top(b("class_extends", {}, [b("class_public", {}, [
    b("ctor_base_def", { params: "int h, string n", superArgs: "h + 1" }, [b("set", { target: "this->name", value: "n" })]),
    b("override_method_def", { ret: "string", name: "voice", params: "" }, [b("return", { value: 'name + "ワン" + to_string(hp)' })]),
    b("decl", { name: "name", type: "string", value: "" }),
  ])]));
  top(b("class_def", { name: "Shape" }, [b("class_public", {}, [b("pure_virtual_def", { ret: "double", name: "area" })])]));
  top(b("class_extends", { name: "Sq", base: "Shape" }, [b("class_public", {}, [b("ctor_def", { name: "Sq", params: "double a" }, [b("set", { target: "s", value: "a" })]), b("ctor_def", { name: "Sq", params: "" }, [b("set", { target: "s", value: "1" })]), b("override_method_def", { ret: "double", name: "area" }, [b("return", { value: "s * s" })])]), b("class_private", {}, [b("decl", { name: "s", type: "double" })])]));
  top(b("struct_def", { name: "Vec2" }, [b("decl", { name: "x" }), b("decl", { name: "y" })]));
  top(b("operator_def", {}, [b("return", { value: "Vec2{a.x + b.x, a.y + b.y}" })]));
  top(b("operator_def", { ret: "bool", op: "==" }, [b("return", { value: "a.x == b.x && a.y == b.y" })]));
  top(b("operator_def", { ret: "Vec2", op: "-", params: "const Vec2& a" }, [b("return", { value: "{-a.x, -a.y}" })]));
  top(b("operator_def", { ret: "int&", op: "[ ]", params: "Vec2& v, int i" }, [b("if", { cond: "i == 0" }, [b("return", { value: "v.x" })]), b("return", { value: "v.y" })]));
  top(b("func_def", { name: "look", params: "const Animal& a", ret: "int" }), b("return", { value: "a.getHp()" }));
  main(
    b("class_new", { cls: "Dog", name: "d", args: '10, "ポチ"' }), p(b("method_value", { obj: "d", name: "voice" })), b("method_call", { obj: "d", name: "damage", args: b("op_add", { a: "1", b: "2" }) }), p("d.getHp()"), b("method_call", { obj: "d", name: "damage", args: "" }), p("look(d)"), b("method_call", { obj: "d", name: "damage", args: "99" }), p("d.getHp()"),
    b("decl", { name: "a", type: "Animal*", value: "&d" }), p("a->voice()"), p(call("call_value", "Animal::count")), p("Animal::made"),
    b("decl", { name: "ss", type: "list<unique_ptr<Shape>>", value: "" }), b("list_append", { list: "ss", value: b("make_unique", { type: "Sq", args: "3" }) }), b("list_append", { list: "ss", value: "make_unique<Sq>()" }), b("decl", { name: "t", type: "double", value: "0" }), b("for_each", { name: "&s", list: "ss" }, [b("add_to", { target: "t", value: "s->area()" })]), p("t"),
    p(b("method_value", { obj: b("class_make", { cls: "Sq", args: "4" }), name: "area" })),
    b("decl", { name: "v", type: "Vec2", value: "Vec2{1, 2} + Vec2{3, 4}" }), b("add_to", { target: "v", value: "v" }), p("v.x * 100 + v.y"), p("v == Vec2{8, 12}"), b("set", { target: "v[1]", value: "5" }), p("v[0] + v[1]"), p("(-v).x"),
    b("decl", { name: "np", type: "Animal*", value: "new Animal(77)" }), b("delete_obj", { ptr: "np" }),
  );
}, `ポチワン11\n8\n7\n0\nポチワン0\n1\n1\n10\n16\n812\n1\n13\n-8\nさよなら 77\nさよなら 0`);

program("入力とファイル", ({ b, main, p, top }) => {
  top(b("cpp_include")); top(b("raw_cpp_top", { code: "static int twice_(int x) { return x * 2; }" }));
  main(
    b("decl", { name: "n", value: "0" }), b("cin", { target: "n" }), b("decl", { name: "w", type: "string", value: "" }), b("cin", { target: "w" }), p(b("read_line")), p(b("input_int")), p(b("input_double")), b("print3", { a: "n", b: '" "', c: "w" }),
    b("write_text_file", { path: '"t.txt"', text: '"い"' }), b("append_text_file", { path: '"t.txt"', text: '"ろ"' }), p(b("read_text_file", { path: '"t.txt"' })), p(b("file_exists", { path: '"t.txt"' })), p(b("env_get", { name: '"NAI_YO"' })),
    p(b("raw_cpp_expr", { code: "twice_(4)" })), p(b("op_ge", { a: b("time_sec"), b: "0" })), p(b("op_ge", { a: b("time_ms"), b: "0" })), p(b("op_gt", { a: b("unix_time"), b: "1000" })),
    b("random_seed"), b("decl", { name: "r", value: b("random_int") }), p("r >= 1 && r <= 6"), p(b("op_lt", { a: b("random_double"), b: "1" })), b("random_randomize"),
  );
}, `1 行目\n42\n2.5\n5 abc\nいろ\n1\n\n8\n1\n1\n1\n1\n1`, { stdin: "5 abc\n1 行目\n42\n2.5\n" });

program("描画 (ウィンドウなし)", ({ b, main, p }) => main(
  b("clear_all"), b("clear_rect"), b("fill_circle", { color: "0xFF0000" }), b("fill_rect", { color: b("rgba") }), b("fill_triangle"), b("draw_line"), b("draw_circle"), b("draw_rect"), b("fill_ellipse"), b("fill_rect_rad", { angle: "0.5", color: b("hsv", { h: "-240" }) }), b("fill_rect", { color: "hsv(200, 50, 40)" }),
  b("decl", { name: "px", type: "list<unsigned>", value: "" }), b("list_resize", { list: "px", size: "4" }), b("put_pixels_rect", { w: "2", h: "2", list: "px" }), b("list_resize", { list: "px", size: "stage_width * stage_height" }), b("put_pixels", { list: "px" }),
  p(b("op_add", { a: b("stage_width"), b: b("stage_height") })), p(b("key_held")), p(b("mouse_held")), p(b("op_add", { a: b("mouse_x"), b: b("mouse_y") })), p(b("frame_count")),
), `1120\n0\n0\n0\n0\nf0 clear_all\nf0 clear_rect 0 0 100 100\nf0 fill_circle 320 240 10 FF0000FF\nf0 fill_rect 0 0 32 32 FF0000FF\nf0 fill_triangle 320 100 220 300 420 300 00AA00FF\nf0 draw_line 0 0 100 100 2 000000FF\nf0 draw_circle 320 240 50 2 FF0000FF\nf0 draw_rect 0 0 100 60 2 0000FFFF\nf0 fill_ellipse 320 240 100 40 FF0000FF\nf0 fill_rect_rad 320 240 100 20 0.5 00FF00FF\nf0 fill_rect 0 0 32 32 335566FF\nf0 put_pixels 0 0 2 2 00000000 00000000 00000000 00000000\nf0 put_pixels 0 0 640 480 #307200 hash=B6005DC5`);
program("3D (ウィンドウなし)", ({ b, main, p }) => main(
  p(b("op_add", { a: b("screen3d_x"), b: b("screen3d_y") })), b("camera3d", { x: "0", y: "10", z: "0.001" }), b("camera3d_angle", { deg: "60" }), b("light3d"), b("box3d"), b("fill_rect"), b("box3d_rad", { yaw: "0.5" }), b("ball3d"), b("cylinder3d"), b("cone3d"), b("line3d"), b("triangle3d"),
  p(b("op_lt", { a: b("abs", { x: b("ground3d_x", { sx: "320", sy: "240" }) }), b: "0.001" })), p(b("op_lt", { a: b("abs", { x: b("ground3d_z", { sx: "320", sy: "240" }) }), b: "0.001" })),
), `560\n1\n1\nf0 camera3d 0 10 0.001 0 0 0\nf0 camera3d_angle 60 0 0\nf0 light3d 0.45 1 0.55\nf0 box3d 0 0.5 0 1 1 1 FF8A3DFF\nf0 fill_rect 0 0 32 32 0000FFFF\nf0 box3d_rad 0 0.5 0 1 1 1 0.5 0 0 FF8A3DFF\nf0 ball3d 0 1 0 1 3D9BFFFF\nf0 cylinder3d 0 1 0 0.5 2 4CAF50FF\nf0 cone3d 0 1 0 1 2 4CAF50FF\nf0 line3d 0 0 0 2 2 0 0.1 333333FF\nf0 triangle3d -1 0 0 1 0 0 0 2 0 E91E63FF`);
program("3D モデル (ウィンドウなし)", ({ b, main }) => main(
  b("write_text_file", { path: '"model.obj"', text: '"v 0 0 0\\nv 1 0 0\\nv 0 1 0\\nf 1 2 3\\n"' }), b("model3d", { x: "1", yaw: "0.5" }), b("model3d_rad", { size: "2", roll: "1", color: "0xFF000080" }),
), "f0 model3d_rad model.obj 1 0 0 1 0.5 0 0 FFFFFFFF\nf0 model3d_rad model.obj 0 0 0 2 0 0 1 FF000080");
program("3D モデル: ファイルがない", ({ b, main }) => main(b("model3d", { file: '"nothing.obj"' })), "", { err: "ファイル「nothing.obj」を開けません" });
program("3D モデル: 形がない", ({ b, main }) => main(b("write_text_file", { path: '"empty.obj"', text: '"v 0 0 0\\n"' }), b("model3d", { file: '"empty.obj"' })), "", { err: "3D の形 (面) がありません" });
program("3D モデル: こわれたファイル", ({ b, main }) => main(b("write_text_file", { path: '"bad.obj"', text: '"v 0 0 0\\nf 1 2 9\\n"' }), b("model3d", { file: '"bad.obj"' })), "", { err: "がこわれています" });
program("3D: カメラの場所と見る所が同じ", ({ b, main }) => main(b("camera3d", { x: "1", y: "2", z: "3", lx: "1", ly: "2", lz: "3" })), "", { err: "カメラの場所と、見る所が同じです" });
program("画面の大きさ・名前・全画面", ({ b, main, p }) => main(b("window_size"), p("stage_width * 1000 + stage_height"), b("window_size"), b("window_title"), b("fullscreen"), b("fullscreen", { on: "false" }), b("set_fps"), b("set_fps", { fps: "0" })),
  "window_size 800 600\n800600\nwindow_title ぼくのゲーム\nfullscreen on\nfullscreen off\nfps 120\nfps 0");

const errorOf = (name: string, build: (h: ReturnType<typeof helpers>) => void, want: string) => {
  if (only && !name.includes(only)) return;
  const h = helpers();
  build(h);
  const c = convertWorkspace(h.ws, DEFS);
  const msgs = c.diags.map((d) => d.msg);
  if (!c.diags.some((d) => d.sev === "error")) { const r = toCpp(c.text); msgs.push(...(r.ok ? ["(エラーなし)", ...r.warnings.map((w) => w.msg)] : r.errors)); }
  ok(`エラー文: ${name}`, msgs.some((m) => m.includes(want)), msgs.join(" | ").slice(0, 300));
};
// ================ 標準ライブラリの入れ物・イテレータ・アルゴリズム ================
program("文字・押した瞬間・当たり判定", ({ b, main, p }) => main(
  b("draw_text"), b("draw_text", { text: "1.5", x: "1", y: "2", size: "10", color: "0xFF0000" }), b("draw_text", { text: '"あ\\nb"', x: "0", y: "0", size: "20" }), b("draw_text_center", { text: '"あab"', x: "100", y: "50", size: "20" }), b("draw_text", { text: "{1, 2}" }),
  p(b("text_width", { text: '"あab"', size: "20" })), p(b("key_pressed")), p(b("key_released")), p(b("mouse_pressed")), p(b("mouse_released")), p(b("mouse_wheel")),
  p(b("hit_circle", { x2: "19" })), p(b("hit_circle", { x2: "20" })), p(b("hit_rect", { x2: "31" })), p(b("hit_rect", { x2: "32" })), p(b("hit_circle_rect", { cx: "-9" })), p(b("hit_circle_rect", { cx: "-8", cy: "-8" })), p(b("hit_circle_rect", { cx: "16", cy: "16", r: "1" })),
  p(b("point_in_rect", { px: "0", py: "39" })), p(b("point_in_rect", { px: "100", py: "0" })), p(b("point_in_circle", { px: "19", py: "0" })), p(b("point_in_circle", { px: "20", py: "0" })),
), "40\n0\n0\n0\n0\n0\n1\n0\n1\n0\n1\n0\n1\n1\n0\n1\n0\nf0 draw_text 10 10 24 000000FF SCORE 100\nf0 draw_text 1 2 10 FF0000FF 1.5\nf0 draw_text 0 0 20 000000FF あ\nf0 draw_text 0 25 20 000000FF b\nf0 draw_text 80 40 20 FF0000FF あab\nf0 draw_text 10 10 24 000000FF [1, 2]");
errorOf("かけない値の文字", ({ b, main, top }) => { top(b("struct_def", {}, [b("decl")])); main(b("decl_uninit", { name: "p", type: "Point" }), b("draw_text", { text: "p" })); }, "表示できる値だけ");
program("入れ物", ({ b, main, p, top }) => {
  top(b("func_def", { ret: "optional<int>", name: "half", params: "int n" }), b("if", { cond: "n % 2" }, [b("return", { value: b("nullopt") })]), b("return", { value: "n / 2" }));
  main(
    b("decl", { type: "set<int>", name: "s", value: "{3, 1}" }), b("set_insert", { q: "s", value: "2" }), b("set_insert", { q: "s", value: "2" }), b("set_erase", { q: "s", value: "3" }), p(b("set_has", { q: "s", value: "2" })), p("s"),
    b("decl", { type: "queue<int>", name: "q", value: "" }), b("q_push", { q: "q", value: "1" }), b("q_push", { q: "q", value: "2" }), p(b("q_front", { q: "q" })), b("q_pop", { q: "q" }), p("q"),
    b("decl", { type: "priority_queue<int>", name: "pq", value: "" }), b("q_push", { q: "pq", value: "1" }), b("q_push", { q: "pq", value: "9" }), p(b("q_top", { q: "pq" })),
    b("decl", { type: "deque<int>", name: "d", value: "{1, 2}" }), b("push_front", { list: "d", value: "0" }), p("d"), b("pop_front", { list: "d" }), p("d[0]"),
    b("decl", { type: "pair<int, string>", name: "pr", value: '{1, "a"}' }), p(b("pair_first", { p: "pr" })), p(b("pair_second", { p: "pr" })), p(b("make_pair")),
    b("decl_auto", { name: "t", value: b("tuple_make") }), p(b("tuple_get", { i: "1", t: "t" })), b("decl_bind"), p("a + b"),
    p(b("opt_has", { o: "half(3)" })), p(b("opt_value", { o: "half(8)" })), p(b("opt_value_or", { o: "half(3)", value: "-1" })),
  );
}, "1\n{1, 2}\n1\n[2]\n9\n[0, 1, 2]\n1\n1\na\n(1, 2)\na\n3\n0\n4\n-1");
program("イテレータとアルゴリズム", ({ b, main, p }) => main(
  b("decl", { type: "vector<int>", name: "a", value: "{3, 1, 2, -5}" }), p(b("deref", { x: b("it_begin", { list: "a" }) })),
  p(b("op_ne", { a: b("it_find", { value: "2" }), b: b("it_end", { list: "a" }) })), p(b("it_distance", { last: b("it_find", { value: "2" }) })), p(b("deref", { x: b("it_next", { it: "a.begin()", n: "2" }) })),
  b("remove_if", { list: "a" }), b("it_sort"), p("a"), p(b("deref", { x: b("find_if") })), p(b("count_if", { f: "[](int x) { return x >= 2; }" })), p(b("all_of")), p(b("any_of", { f: "[](auto x) { return x > 9; }" })),
  b("for_each_fn"), p("a"), b("transform"), p("a"), p(b("accumulate")), p(b("deref", { x: b("max_element") })), p(b("deref", { x: b("min_element") })),
  b("sort", { list: "a" }), p(b("deref", { x: b("lower_bound", { value: "5" }) })), p(b("binary_search", { value: "8" })), b("while", { cond: b("next_permutation") }), p("a"),
  b("sort_by", { list: "a", cmp: b("lambda_value") }), p("a"), p(b("gcd")), p(b("lcm")),
  b("decl", { type: "map<string, int>", name: "m", value: '{{"x", 1}, {"y", 2}}' }), b("decl_auto", { name: "it", value: b("dict_find", { dict: "m", key: '"y"' }) }), p("it->second"),
  b("for_each", { name: "auto& [k, v]", list: "m" }, [b("add_to", { target: "v", value: "10" })]), p("m"),
), "3\n1\n2\n2\n[3, 2, 1]\n3\n2\n1\n0\n[6, 4, 2]\n[12, 8, 4]\n24\n12\n4\n8\n1\n[4, 8, 12]\n[12, 8, 4]\n6\n12\n2\n{x: 11, y: 12}");
program("std::array のブロック", ({ b, top, main, p }) => {
  const A = (a: object = {}) => b("decl_std_array", a as any);
  top(b("decl_const", { name: "N", value: "4" })); top(A({ name: "g", size: "N", value: "" }));
  top(b("struct_def", { name: "S" }, [A({ name: "m", type: "double", size: "2", value: "{0.5, 1.5}" }), A({ name: "c", type: "const int", size: "2", value: "{7, 8}" })]));
  main(A(), p("a[2]"), p("a.size()"), p("a"), A({ name: "z", value: "a" }), b("set", { target: "z[0]", value: "9" }), p("z[0] + a[0]"), b("set", { target: "a", value: "z" }), p("a[0]"),
    A({ name: "e", type: "string", size: "2", value: "" }), p("e[1].size()"), b("set", { target: "g[3]", value: "6" }), p("g"),
    A({ name: "t", type: "array<int, 3>", size: "2", value: "{{{1, 2, 3}, {4, 5, 6}}}" }), p("t[1][2]"), b("decl_const", { name: "M", value: "2" }), A({ name: "k", type: "const int", size: "M", value: "{3, 4}" }), p("k[1]"), A({ name: "w", type: "array<int, M>", size: "M * 2", value: "" }), p("w.size()"),
    b("decl_uninit", { name: "s", type: "S" }), p("s.m[1]"), p("s.c[0]"));
}, "3\n3\n[1, 2, 3]\n10\n9\n0\n[0, 0, 0, 6]\n6\n4\n4\n1.5\n7");
program("配列・catch・{ }", ({ b, main, p }) => main(
  b("decl_array"), p("a[2]"), p("size(a)"), b("decl", { name: "g[2][2]", value: "{{1, 2}, {3, 4}}" }), p("g[1][0]"), b("decl", { type: "char", name: "s[]", value: '"hi"' }), p("s"),
  b("decl", { type: "int*", name: "h", value: "new int[3]" }), b("set", { target: "h[1]", value: "5" }), p("h[0] + h[1]"), b("delete_arr", { ptr: "h" }),
  b("decl", { name: "i", value: "3" }), b("try_catch", {}, [p("a[i]")], [p('"範囲外"')]),
  b("try_catch", { type: "int", err: "n" }, [b("throw")], [p("n")]), b("catch", { type: "const exception&" }, [p("e.what()")]),
  b("try_catch", {}, [b("throw", { value: "5" })], []), b("catch_all", {}, [p('"なにか"')]),
  b("try_catch", {}, [b("try_catch", {}, [p('stoi("x")')], [p('"中"'), b("rethrow")])], [p('"外"')]),
  b("scope", {}, [b("decl", { name: "i", value: "1" }), p("i")]), p("i"),
  b("cpp_line", { line: "int u = 1, w = 2" }), p("u + w"), b("cpp_line", { line: "for (int k = 0, m = 3; k < m; k++, m--) { if (k == 1) break; cout << k << m; } cout << endl;" }), b("cout"),
  b("for", { start: "0, j = 9", cond: "i < 2", step: "i++, j--" }, [b("print2", { a: "i", b: "j" })]),
), "3\n3\n3\nhi\n5\n範囲外\nエラー\nなにか\n中\n外\n1\n3\n3\n03\nx = 1\n09\n18".replace("3\n3\n03", "3\n3\n03"));
program("クラスの template・多重継承・friend", ({ b, main, p, top }) => {
  top(b("template_class", {}, [b("class_private", {}, [b("decl", { type: "vector<T>", name: "v", value: "" })]), b("class_public", {}, [
    b("method_def", { name: "add", params: "const T& x" }, [b("list_append", { list: "v", value: "x" })]), b("method_const_def", { ret: "T", name: "get", params: "int i" }, [b("return", { value: "v[i]" })]),
  ])]));
  top(b("struct_def", { name: "A" }, [b("decl", { name: "a", value: "1" })]));
  top(b("struct_extends", { name: "B", base: "A" }, [b("decl", { name: "b", value: "2" })]));
  top(b("class_def", { name: "Shape" }, [b("class_public", {}, [b("pure_virtual_const_def"), b("virtual_const_def", { ret: "string", name: "name" }, [b("return", { value: '"図形"' })])])]));
  top(b("class_extends", { name: "Sq", base: "Shape, public B" }, [b("friend_decl", { name: "peek" }), b("class_private", {}, [b("decl", { type: "double", name: "w" }), b("decl_const", { type: "int", name: "id", value: "" })]), b("class_public", {}, [
    b("ctor_init_def", { name: "Sq", params: "double w", inits: "w(w), id(7)" }), b("override_const_def", {}, [b("return", { value: "w * w" })]),
  ])]));
  top(b("func_def", { ret: "int", name: "peek", params: "const Sq& s" }), b("return", { value: "s.id" }));
  top(b("func_def", { ret: "string", name: "kind", params: "int x" }), b("return", { value: '"int"' }));
  top(b("func_def", { ret: "string", name: "kind", params: "const string& x" }), b("return", { value: '"string"' }));
  main(b("cpp_line", { line: 'Box<int> x; x.add(5); Box<string> y; y.add("s");' }), p("x.get(0)"), p("y.get(0)"),
    b("class_new", { cls: "Sq", name: "q", args: "3" }), b("decl", { type: "Shape*", name: "sp", value: "&q" }), p("sp->area()"), p("sp->name()"), p("q.a + q.b"), p("peek(q)"),
    p(b("op_ne", { a: b("dynamic_cast", { type: "Sq*", value: "sp" }), b: "nullptr" })), p("kind(1)"), p('kind("a")'));
}, "5\ns\n9\n図形\n3\n7\n1\nint\nstring");
program("goto・union・クラスの中の型・型変換の演算子", ({ b, main, p, top }) => {
  top(b("union_def", {}, [b("decl_uninit", { type: "int", name: "i" }), b("decl_uninit", { type: "float", name: "f" })]));
  top(b("struct_def", { name: "Animal" }, [b("decl", { name: "legs", value: "4" })]));
  top(b("class_def", { name: "Room" }, [
    b("class_public", {}, [
      b("inner_enum"), b("inner_using", { name: "Ids" }),
      b("inner_struct", { name: "Node" }, [b("decl", { name: "v", value: "3" })]),
      b("inner_class", { name: "Key" }, [b("class_public", {}, [b("decl", { name: "no", value: "8" })])]),
      b("inner_extends", { name: "Pet", base: "Animal" }, [b("class_public", {}, [b("decl", { name: "age", value: "2" })])]),
      b("inner_union", {}, [b("decl_uninit", { type: "int", name: "num" }), b("decl_uninit", { type: "char", name: "ch" })]),
      b("decl", { type: "Ids", name: "ids", value: "{1, 2}" }), b("decl", { type: "State", name: "st", value: "State::Walk" }),
      b("conv_def", { type: "int" }, [b("return", { value: "ids.size()" })]),
      b("explicit_conv_def", { type: "bool" }, [b("return", { value: "st == State::Walk" })]),
    ]),
  ]));
  main(b("decl_uninit", { type: "Value", name: "v" }), b("set", { target: "v.i", value: "5" }), p("v.i"),
    b("decl_uninit", { type: "Room", name: "r" }), b("set", { target: "r.num", value: "65" }), p("r.num"),
    b("decl_uninit", { type: "Room::Node", name: "n" }), b("decl_uninit", { type: "Room::Key", name: "k" }), b("decl_uninit", { type: "Room::Pet", name: "pet" }), p("n.v + k.no + pet.legs + pet.age"),
    b("decl", { name: "size", value: "r" }), p("size"), b("if", { cond: "r" }, [p('"歩き"')]),
    b("decl", { name: "c", value: "0" }), b("label_def", { label: "again" }), b("inc", { target: "c" }), b("if", { cond: "c < 3" }, [b("goto", { label: "again" })]), p("c"));
}, "5\n65\n17\n2\n歩き\n3");
program("右辺値参照・ムーブ", ({ b, main, p, top }) => {
  top(b("class_def", { name: "Player" }, [b("class_public", {}, [
    b("decl", { type: "string", name: "name", value: '"a"' }), b("ctor_auto_def", { params: "", mods: "= default" }), b("ctor_auto_def"), b("ctor_move_def"), b("method_auto_def"),
    b("method_mods_def", {}, [b("cpp_line", { line: "name = std::exchange(o.name, \"\");" }), b("return", { value: "*this" })]),
  ])]));
  top(b("template_func", { tparam: "T", ret: "string", name: "take", params: "T&& x" }, [b("return", { value: b("forward") })]));
  main(b("decl_uninit", { type: "Player", name: "p" }), b("decl", { type: "Player", name: "q", value: b("move", { x: "p" }) }), p("q.name"), b("set", { target: "p", value: b("move", { x: "q" }) }), p("p.name"), p("q.name.size()"),
    b("decl", { type: "string", name: "s", value: '"b"' }), p("take(s)"), p("s"), p("take(std::move(s))"), b("decl", { type: "int", name: "n", value: "5" }), p(b("exchange", { x: "n", value: "6" })), p("n"));
}, "a\na\n0\nb\nb\nb\n5\n6");
program("メソッドの template・noexcept", ({ b, main, p, top }) => {
  top(b("struct_def", { name: "Player" }, [b("decl", { type: "int", name: "hp", value: "0" }), b("ctor_tmpl_def", { inits: "hp(static_cast<int>(h))" }), b("method_tmpl_def", {}, [b("cpp_line", { line: "hp += static_cast<int>(x);" })]), b("method_tmpl_static_def", {}, [b("return", { value: "x * 2" })])]));
  top(b("func_noexcept_def", { name: "plus" }), b("return", { value: "a + b" }));
  top(b("template_noexcept_func", {}, [b("cpp_line", { line: "T t = a; a = b; b = t;" })]));
  top(b("template_class", { tparam: "T", name: "Box" }, [b("class_public", {}, [b("decl_uninit", { type: "T", name: "v" })])]));
  top(b("template_operator_def", {}, [b("return", { value: 'os << "[" << b.v << "]"' })]));
  top(b("operator_noexcept_def", { params: "const Player& a, const Player& b" }, [b("return", { value: "a.hp == b.hp" })]));
  main(b("cpp_line", { line: "Player x(3.5); x.add(2.5); x.add<int>(1); int m = 1, n = 2; swapValues(m, n);" }), p("x.hp"), p("Player::twice(1.5)"), p("Player::twice<int>(4)"), p("plus(1, 2)"), p("m"), p("x == x ? 1 : 0"), b("cpp_line", { line: "Box<int> c; Box<string> s; c.v = 0; s.v = \"a\"; cout << c << s << endl;" }));
}, "6\n3\n8\n3\n2\n1\n[0][a]");
program("可変長 template・concept", ({ b, main, p, top, call }) => {
  top(b("template_pack_func", {}, [b("return", { value: b("fold") })]));
  top(b("template_func", { tparam: "T, typename... Rest", ret: "void", name: "show", params: "T first, Rest... rest" }, [p("first"), b("if_constexpr", {}, [b("cpp_line", { line: "show(rest...);" })]), b("else", {}, [p(b("pack_size", { name: "rest" }))])]));
  top(b("template_pack_class", {}, [b("class_public", {}, [b("method_const_def", { ret: "int", name: "count", params: "" }, [b("return", { value: b("pack_size", { name: "Ts" }) })])])]));
  top(b("concept_def"));
  top(b("concept_req_def", {}, [b("req_ret")]));
  top(b("concept_req_def", { name: "HasValue", params: "T a" }, [b("req_type"), b("cpp_line", { line: "a.size();" })]));
  top(b("template_con_func", {}, [b("return", { value: "x / 2" })]));
  top(b("template_con_func", { con: "Number", name: "triple" }, [b("return", { value: "x * 3" })]));
  top(b("template_req_func", {}, [b("return", { value: "x * 2" })]));
  top(b("template_con_class", {}, [b("class_public", {}, [b("decl", { type: "T", name: "x", value: "1.5" })])]));
  main(b("static_assert"), p(call("call_value", "sum", "1, 2, 3")), call("call", "show", "1", '"a", 2.5'), b("decl_uninit", { type: "Event<int, string>", name: "e" }), p("e.count()"),
    p(call("call_value", "half", "9")), p(call("call_value", "triple", "1.5")), p(call("call_value", "twice", "4")), b("decl_uninit", { type: "Vec<double>", name: "v" }), p("v.x"),
    p("Addable<int> ? 1 : 0"), p("HasValue<vector<int>> ? 1 : 0"), p("HasValue<int> ? 1 : 0"));
}, "6\n1\na\n2.5\n0\n2\n4\n4.5\n8\n1.5\n1\n1\n0");
program("1行読む", ({ b, main, p }) => main(b("decl", { type: "string", name: "s", value: "" }), b("getline", { target: "s" }), p("s"), b("decl", { name: "n" }), b("while", { cond: "cin >> n" }, [p("n * 2")])), "a b\n2\n4", { stdin: "a b\n1 2" });

errorOf("打ち間違い", ({ b, main, p }) => main(b("decl", { name: "score" }), p("scroe")), "もしかして「score」");
errorOf("関数の打ち間違い", ({ main, p }) => main(p("sqtr(2)")), "もしかして「sqrt」");
errorOf("別の場所の変数", ({ b, main, p, top }) => { top(b("func_def", { name: "f" }), b("decl", { name: "k" })); main(p("k")); }, "f() の中で宣言");
errorOf("= と ==", ({ b, main }) => main(b("decl", { name: "a" }), b("if", { cond: "a = 1" })), "==");
errorOf("文字列 + 数", ({ main, p }) => main(p('"a" + 1')), "to_string");
errorOf("else だけ", ({ b, main }) => main(b("else")), "if か else if のすぐ下");
errorOf("ポインタに .", ({ b, main, p, top }) => { top(b("struct_def", {}, [b("decl")])); main(b("decl_uninit", { name: "a", type: "Point" }), b("decl", { name: "q", type: "Point*", value: "&a" }), p("q.x")); }, "->");
errorOf("private", ({ b, main, p, top }) => { top(b("class_def", {}, [b("class_private", {}, [b("decl", { name: "hp" })])])); main(b("class_new"), p("p.hp")); }, "private");
errorOf("protected", ({ b, main, p, top }) => { top(b("class_def", {}, [b("class_protected", {}, [b("decl", { name: "hp" })])])); main(b("class_new"), p("p.hp")); }, "protected");
errorOf("抽象クラス", ({ b, main, top }) => { top(b("class_def", {}, [b("class_public", {}, [b("pure_virtual_def")])])); main(b("class_new")); }, "中身のない仮想関数");
errorOf("override の相手なし", ({ b, main, top }) => { top(b("class_def", {}, [b("override_method_def")])); main(); }, "override する相手");
errorOf("unique_ptr のコピー", ({ b, main }) => main(b("unique_new"), b("decl_auto", { name: "q", value: "p" })), "std::move");
errorOf("[ ] に書き忘れ", ({ b, main }) => main(b("decl", { name: "n" }), b("lambda_def", { capture: "" }, [b("return", { value: "n" })])), "[ ] の中に");
errorOf("ラムダの中で待つ", ({ b, main }) => main(b("lambda_def", { ret: "" }, [b("wait_frame")])), "ラムダ の中では");
errorOf("break 忘れ", ({ b, main, p }) => main(b("switch", {}, [b("case", {}, [p("1")]), b("default")])), "break で終わっていない");
errorOf("queue の範囲 for", ({ b, main }) => main(b("decl", { name: "d", type: "queue<int>", value: "" }), b("for_each", { list: "d" })), "while で empty()");
errorOf("配列の大きさが決まらない", ({ b, main }) => main(b("decl", { name: "n" }), b("decl", { name: "a[n]", value: "" })), "決まった整数");
errorOf("std::array の大きさ", ({ b, main }) => main(b("decl", { name: "n" }), b("decl_std_array", { size: "n", value: "" })), "決まった整数");
errorOf("std::array の項目に static", ({ b, main, top }) => { top(b("struct_def", { name: "S" }, [b("decl_std_array", { type: "static int" })])); main(); }, "型「static array<int, 3>」");
errorOf("std::array の中身の型", ({ b, main }) => main(b("decl_std_array", { type: "itn" })), "中身の型「itn」");
errorOf("std::array の const に代入", ({ b, main }) => main(b("decl_std_array", { type: "const int" }), b("set", { target: "a[0]", value: "1" })), "const");
errorOf("std::array に多すぎる値", ({ b, main }) => main(b("decl_std_array", { size: "2" })), "入りません");
errorOf("C の配列の代入", ({ b, main }) => main(b("decl_array"), b("decl_array", { name: "b" }), b("set", { target: "a", value: "b" })), "まとめて代入できません");
errorOf("template の < > 忘れ", ({ b, main, top }) => { top(b("template_class")); main(b("class_new", { cls: "Box", name: "x" })); }, "< > を付けて");
errorOf("どちらの親か", ({ b, main, p, top }) => { for (const n of ["A", "B"]) top(b("struct_def", { name: n }, [b("decl")])); top(b("struct_extends", { name: "C", base: "A, B" })); main(b("decl_uninit", { name: "c", type: "C" }), p("c.x")); }, "両方にある");
errorOf("上の catch が先に受け取る", ({ b, main }) => main(b("try_catch", {}, [], []), b("catch", { type: "const runtime_error&" })), "上の catch");
errorOf("catch だけ", ({ b, main }) => main(b("catch")), "try … catch のすぐ下");
errorOf("set に比べられない型", ({ b, main, top }) => { top(b("struct_def", {}, [b("decl")])); main(b("decl", { name: "s", type: "set<Point>", value: "" })); }, "operator < を作る");
errorOf("同じ引数の関数が2つ", ({ b, main, top }) => { top(b("func_def", { name: "f", params: "int a" })); top(b("func_def", { name: "f", params: "int b" })); main(); }, "同じ引数で2つ");
errorOf("無名ラムダの中の間違い", ({ b, main }) => main(b("decl", { name: "a", type: "list<int>", value: "{1}" }), b("sort_by", { list: "a", cmp: "[](int x, int y) { return xx > y; }" })), "「xx」は未宣言");
errorOf("const の項目の初期化忘れ", ({ b, main, top }) => { top(b("struct_def", {}, [b("decl_const", { name: "id", value: "" })])); main(); }, "最初の値を入れて");
errorOf("1行の C++ の間違い", ({ b, main }) => main(b("cpp_line", { line: 'int a = "x"' })), "入れられません");
errorOf("結果を捨てる", ({ b, main, top, call }) => { top(b("template_func", {}, [b("return", { value: "a + b" })])); main(b("decl", { name: "a", type: "string", value: "" }), call("call", "add", "1", "a")); }, "両方になっています");
errorOf("親のコンストラクタ", ({ b, main, top }) => { top(b("class_def", { name: "Animal" }, [b("class_public", {}, [b("ctor_def", { name: "Animal" })])])); top(b("class_extends")); main(); }, "親クラス「Animal」のコンストラクタ");
errorOf("const のメソッド", ({ b, main, p, top }) => { top(b("class_def", {}, [b("class_public", {}, [b("method_def", { ret: "int", name: "hp", params: "" }, [b("return", { value: "1" })])])])); top(b("func_def", { params: "const Player& a" }), p("a.hp()")); main(); }, "const");
errorOf("値を変えない", ({ b, main }) => main(b("decl_const"), b("inc", { target: "x" })), "const");
errorOf("閉じ忘れ", ({ main, p }) => main(p('"abc')), "閉じていません");
errorOf("範囲外の配列初期値", ({ b, main }) => main(b("decl", { name: "a", type: "array<int, 2>", value: "{1, 2, 3}" })), "入りません");

program("実行時エラー", ({ b, main }) => main(b("decl", { name: "a", type: "list<int>", value: "{1, 2}" }), b("set", { target: "a[-1]", value: "3" })), "", { err: "番号 -1 / 長さ 2 (C++ " });
program("空の back", ({ b, main, p }) => main(b("decl", { name: "a", type: "list<int>", value: "" }), p("a.back()")), "", { err: "空なので back()" });

if (!only) {
  const skip = new Set(["stamp", "stamp_rad", "stamp_i", "stamp_i_rad", "costume_hit", "costume_hit_group", "costume_hit_rad", "costume_hit_point", "costume_hit_point_rad", ...Object.keys(DEFS).filter((d) => d.startsWith("sound_"))]); // 音は sound.ts で確かめる。画像のファイルが要るので、e2e.ts と runner.ts で確かめる
  const missing = Object.keys(DEFS).filter((d) => !used.has(d) && !HIDDEN_DEFS.has(d) && !skip.has(d));
  ok("全部のブロックを使っている", !missing.length, missing.join(", "));
  ok("全部のブロックに説明がある", Object.values(DEFS).every((d) => d.desc && d.group));
}
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
