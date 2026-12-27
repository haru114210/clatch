// goto・union・クラスの中のクラス・型変換の演算子・可変長 template・concept・右辺値参照とムーブを、ブロックで組んで動かす。間違った書き方のエラー文も確かめる。
// 実行: node tests/cpp_more.ts [名前の一部] (g++ が必要)。CPP=1 を付けると、出した C++ も表示する。SH=0/4 なら、4つに分けた1つ目だけ (同時に流すため)
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile, runExe } from "../src/build.ts";
import { toCpp } from "../src/build.ts";
import { convertWorkspace } from "../editor/core/convert.ts";
import { DEFS } from "../editor/core/defs.ts";
import { createBlock, newWorkspace } from "../editor/core/edit.ts";

const only = process.argv[2];
let good = 0, n = 0, seq = 0;
const [part, partOf] = (process.env.SH ?? "0/1").split("/").map(Number);
const skip = (name: string) => (!!only && !name.includes(only)) || seq++ % partOf !== part;
type Build = (b: any, top: (...x: any[]) => void, main: (...x: any[]) => void) => void;
function setup(build: Build) {
  const ws = newWorkspace();
  const top = (...blocks: any[]) => void ws.scripts.push({ id: `s${ws.scripts.length}`, x: 0, y: 0, blocks });
  const b = (def: string, args: Record<string, any> = {}, ...bodies: any[][]) => {
    const x = createBlock(ws, DEFS, def);
    for (const [k, v] of Object.entries(args)) {
      if (!(k in x.args)) throw new Error(`${def} に欄 ${k} はありません`);
      x.args[k] = typeof v === "string" ? { lit: v } : { blk: v };
    }
    bodies.forEach((l, i) => { x.bodies![`body${i}`] = l; });
    return x;
  };
  build(b, top, (...x) => top(b("main"), ...x));
  return convertWorkspace(ws, DEFS);
}
// want は、改行を / にした出力。警告が出ないことも確かめる
function T(name: string, want: string, build: Build, has: string[] = []) {
  if (skip(name)) return;
  n++;
  const ng = (what: string, detail: string) => console.log(`NG  ${name}: ${what} ${detail.slice(0, 600)}`);
  const c = setup(build);
  if (c.diags.length) return ng("変換", c.diags.map((d) => d.msg).join(" | "));
  const r = toCpp(c.text);
  if (!r.ok) return ng("型検査", `${r.errors.join(" | ")}${process.env.CPP ? `\n${c.text}` : ""}`);
  if (process.env.CPP) console.log(r.cpp.slice(r.cpp.lastIndexOf("#include")));
  if (r.warnings?.length) return ng("警告", r.warnings.map((w: any) => w.msg ?? w).join(" | "));
  const miss = has.find((h) => !r.cpp.includes(h));
  if (miss) return ng("C++ の形", `「${miss}」がありません`);
  const x = compile(r.cpp, { outDir: join(tmpdir(), "clatch-more"), name: `p${part}_${n}` });
  if (!x.ok) return ng("g++", x.log.split("\n").filter((l) => /error/.test(l)).join(" | "));
  const w = x.log.split("\n").filter((l) => /warning/.test(l));
  if (w.length) return ng("g++ の警告", w.join(" | "));
  const o = runExe(x.exe), got = o.stdout.trim().replace(/\n/g, "/");
  if (o.code === 0 && got === want.trim()) good++; else ng("出力", `期待「${want}」 実際「${got}」 ${o.stderr}`);
}
// この文字の入ったエラー (か警告) が出ること
function E(name: string, part: string, build: Build) {
  if (skip(name)) return;
  n++;
  const c = setup(build), msgs = c.diags.map((d) => d.msg);
  if (!c.diags.some((d) => d.sev === "error")) { const r = toCpp(c.text); msgs.push(...(r.ok ? [] : r.errors), ...(r.warnings ?? []).map((w: any) => w.msg ?? w)); }
  if (msgs.some((m) => m.includes(part))) good++; else console.log(`NG  ${name}: 「${part}」が出ません。出たのは「${msgs.join(" | ").slice(0, 400)}」`);
}
const P = (b: any, value: any) => b("print", { value }), C = (b: any, line: string) => b("cpp_line", { line });
const D = (b: any, type: string, name: string, value = "") => (value ? b("decl", { type, name, value }) : b("decl_uninit", { type, name }));
const M = (b: any, ret: string, name: string, params: string, ...body: any[]) => b("method_def", { ret, name, params }, body);
const K = (b: any, ret: string, name: string, params: string, ...body: any[]) => b("method_const_def", { ret, name, params }, body);
const R = (b: any, value: any) => b("return", { value });
const F = (b: any, ret: string, name: string, params: string, ...body: any[]) => [b("func_def", { ret, name, params }), ...body];
const pub = (b: any, ...x: any[]) => b("class_public", {}, x), pri = (b: any, ...x: any[]) => b("class_private", {}, x);
const go = (b: any, label: string) => b("goto", { label }), at = (b: any, label: string) => b("label_def", { label });

// ---- goto ----
T("goto: 二重のくり返しを抜ける", "2 3/終わり", (b, t, m) => m(
  C(b, "for (int i = 0; i < 5; i++) { for (int j = 0; j < 5; j++) { if (i * j == 6) { cout << i << \" \" << j << endl; goto done; } } }"), P(b, '"見つからない"'), at(b, "done"), P(b, '"終わり"')), ["goto done;", "done:"]);
T("goto: 上へ戻ってくり返す", "0/1/2", (b, t, m) => m(D(b, "int", "i", "0"), at(b, "again"), P(b, "i"), C(b, "i++;"), b("if", { cond: "i < 3" }, [go(b, "again")])));
T("goto: 片付けへ進む関数", "-1/片付け/5/片付け", (b, t, m) => {
  t(...F(b, "int", "f", "int x", D(b, "int", "r", "-1"), b("if", { cond: "x < 0" }, [go(b, "end")]), C(b, "r = x;"), at(b, "end"), P(b, "r"), P(b, '"片付け"'), R(b, "r")));
  m(C(b, "f(-3); f(5);"));
});
T("goto: 予約語や日本語の名前", "1", (b, t, m) => m(D(b, "int", "a", "1"), b("if", { cond: "a == 1" }, [go(b, "終わり")]), C(b, "a = 5;"), at(b, "終わり"), P(b, "a")));
T("goto: ラムダの中だけで飛ぶ", "3", (b, t, m) => m(C(b, "auto f = [](int n) { int s = 0; top: s++; if (s < n) goto top; return s; }; cout << f(3) << endl;")));
E("goto: 飛び先がない", "goto の飛び先「x:」が、この関数の中にありません", (b, t, m) => m(go(b, "x")));
E("goto: 飛び先が2つ", "同じ関数の中に2つあります", (b, t, m) => m(go(b, "x"), at(b, "x"), at(b, "x")));
E("goto: 宣言を飛び越す", "変数「a」の宣言を飛び越してしまいます", (b, t, m) => m(b("if", { cond: "true" }, [go(b, "x")]), D(b, "int", "a", "1"), P(b, "a"), at(b, "x"), P(b, "2")));
E("goto: くり返しの中へ入る", "くり返しの中へは、外から入れません", (b, t, m) => m(go(b, "x"), b("for", {}, [at(b, "x"), P(b, "1")])));
E("goto: try の中へ入る", "try の中へは、外から入れません", (b, t, m) => m(go(b, "x"), b("try_catch", {}, [at(b, "x"), P(b, "1")])));
E("goto: ラムダの外へは飛べない", "goto の飛び先「x:」が", (b, t, m) => m(b("lambda_def", { name: "f", capture: "", params: "", ret: "void" }, [go(b, "x")]), at(b, "x")));
E("goto: 使っていない飛び先", "「x:」へ飛ぶ goto がありません", (b, t, m) => m(at(b, "x"), P(b, "1")));

// ---- union ----
T("union: 同じ場所を分け合う", "7/65/4", (b, t, m) => {
  t(b("union_def", { name: "V" }, [D(b, "int", "i"), D(b, "char", "c"), D(b, "float", "f")]));
  m(D(b, "V", "v", ""), C(b, "v.i = 7; cout << v.i << endl; v.i = 0; v.c = 'A'; cout << (int)v.c << endl; cout << sizeof(V) << endl;"));
}, ["union V {"]);
T("union: タグと名前のない union", "整数 5/小数 2.5", (b, t, m) => {
  t(b("enum_def", { name: "Kind", members: "I, D" }));
  t(b("struct_def", { name: "Num" }, [D(b, "Kind", "kind", "Kind::I"), b("inner_union", { name: "" }, [D(b, "int", "i"), D(b, "double", "d")])]));
  t(...F(b, "void", "show", "const Num& n", C(b, 'if (n.kind == Kind::I) cout << "整数 " << n.i << endl; else cout << "小数 " << n.d << endl;')));
  m(C(b, "Num a; a.i = 5; show(a); a.kind = Kind::D; a.d = 2.5; show(a);"));
}, ["  union {"]);
T("union: 値を並べて作る・初期値", "3/9", (b, t, m) => {
  t(b("union_def", { name: "V" }, [D(b, "int", "i"), D(b, "double", "d")]));
  t(b("union_def", { name: "W" }, [D(b, "double", "d"), D(b, "int", "i", "9")]));
  m(C(b, "V v = V{3}; W w; cout << v.i << endl << w.i << endl;"));
});
E("union: string は入れられない", "項目「s」に string は使えません", (b, t, m) => { t(b("union_def", { name: "V" }, [D(b, "int", "i"), D(b, "string", "s")])); m(D(b, "V", "v")); });
E("union: 初期値が2つ", "最初の値を付けられる変数は1つだけです", (b, t, m) => { t(b("union_def", { name: "V" }, [D(b, "int", "i", "1"), D(b, "int", "j", "2")])); m(D(b, "V", "v")); });
E("union: 受けつげない", "union は、受けつげません", (b, t, m) => { t(b("union_def", { name: "V" }, [D(b, "int", "i")])); t(b("struct_extends", { name: "A", base: "V" }, [D(b, "int", "j", "1")])); m(D(b, "A", "v")); });

// ---- クラスの中のクラス ----
T("中のクラス: 連結リストの Node", "3/2/1/合計 6", (b, t, m) => {
  t(b("class_def", { name: "List" }, [
    pri(b, b("inner_struct", { name: "Node" }, [D(b, "int", "value", "0"), D(b, "Node*", "next", "nullptr")]), D(b, "Node*", "head", "nullptr")),
    pub(b, M(b, "void", "push", "int x", C(b, "Node* n = new Node{x, head}; head = n;")),
      K(b, "int", "sum", "", C(b, "int s = 0; for (Node* p = head; p != nullptr; p = p->next) { cout << p->value << endl; s += p->value; } return s;")),
      b("dtor_def", { name: "List" }, [C(b, "while (head) { Node* n = head; head = n->next; delete n; }")]))]));
  m(C(b, "List l; l.push(1); l.push(2); l.push(3); int s = l.sum(); cout << \"合計 \" << s << endl;"));
}, ["struct Node {"]);
T("中のクラス: 外から Outer::Inner", "1 2/5/1", (b, t, m) => {
  t(b("class_def", { name: "Game" }, [pub(b, b("inner_struct", { name: "Pos" }, [D(b, "int", "x", "0"), D(b, "int", "y", "0"), K(b, "int", "sum", "", R(b, "x + y"))]), b("inner_enum", { name: "State", members: "Play, Over" }), b("inner_using", { name: "Items", type: "vector<Pos>" }),
    D(b, "State", "state", "State::Play"), D(b, "Items", "items"), K(b, "Pos", "first", "", R(b, "items[0]")))]));
  m(D(b, "Game::Pos", "p", "Game::Pos{1, 2}"), C(b, "cout << p.x << \" \" << p.y << endl; Game g; g.items.push_back(Game::Pos{2, 3}); auto q = g.first(); cout << q.sum() << endl; Game::Items copy = g.items; g.state = Game::State::Over; cout << (g.state == Game::State::Over && copy.size() == 1) << endl;"));
});
T("中のクラス: template の List<T>::Node", "b/a/2/9", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "List" }, [pub(b, b("inner_struct", { name: "Node" }, [D(b, "T", "value"), D(b, "Node*", "next", "nullptr")]), D(b, "Node*", "head", "nullptr"), D(b, "int", "size", "0"),
    M(b, "void", "push", "const T& x", C(b, "Node* n = new Node(); n->value = x; n->next = head; head = n; size++;")))]));
  m(C(b, "List<string> l; l.push(\"a\"); l.push(\"b\"); for (List<string>::Node* p = l.head; p; p = p->next) cout << p->value << endl; cout << l.size << endl; List<int> k; k.push(9); cout << k.head->value << endl;"));
});
T("中のクラス: 外側の private を使う・中で受けつぐ", "42/子 1", (b, t, m) => {
  t(b("class_def", { name: "Bank" }, [pri(b, D(b, "int", "secret", "42")), pub(b, b("inner_class", { name: "Peek" }, [pub(b, M(b, "int", "look", "const Bank& x", R(b, "x.secret")))]),
    b("inner_class", { name: "Base" }, [pub(b, D(b, "int", "n", "1"), b("virtual_const_def", { ret: "string", name: "name", params: "" }, [R(b, '"親"')]), b("method_const_def", { ret: "int", name: "id", params: "" }, [R(b, "n")]))]),
    b("inner_extends", { name: "Sub", base: "Base" }, [pub(b, b("override_const_def", { ret: "string", name: "name", params: "" }, [R(b, '"子"')]))]))]));
  m(C(b, "Bank k; Bank::Peek p; cout << p.look(k) << endl; Bank::Sub s; Bank::Base& r = s; cout << r.name() << \" \" << r.id() << endl;"));
});
T("中のクラス: 同じ名前が別のクラスにあってもよい", "1/2", (b, t, m) => {
  for (const [c, v] of [["A", "1"], ["B", "2"]]) t(b("class_def", { name: c }, [pub(b, b("inner_struct", { name: "In" }, [D(b, "int", "x", v)]), M(b, "int", "get", "", C(b, "In i; return i.x;")))]));
  m(C(b, "A a; B c; cout << a.get() << endl << c.get() << endl;"));
});
T("中のクラス: 三段・外に書いたメソッド", "7/8", (b, t, m) => {
  t(b("class_def", { name: "A" }, [pub(b, b("inner_class", { name: "B" }, [pub(b, b("inner_struct", { name: "C" }, [D(b, "int", "v", "7")]), M(b, "int", "next", "C c", R(b, "c.v + 1")))]))]));
  m(C(b, "A::B::C c; A::B x; cout << c.v << endl << x.next(c) << endl;"));
});
E("中のクラス: private は外から使えない", "「List::Node」は private なので、クラスの外からは使えません", (b, t, m) => { t(b("class_def", { name: "List" }, [pri(b, b("inner_struct", { name: "Node" }, [D(b, "int", "v", "0")])), pub(b, D(b, "int", "n", "0"))])); m(D(b, "List::Node", "x")); });
E("中のクラス: 名前だけでは外から使えない", "Node", (b, t, m) => { t(b("class_def", { name: "List" }, [pub(b, b("inner_struct", { name: "Node" }, [D(b, "int", "v", "0")]))])); m(D(b, "Node", "x")); });

// ---- 型変換の演算子 ----
const Frac = (b: any, t: any, def = "conv_def") => t(b("struct_def", { name: "Frac" }, [D(b, "int", "n", "0"), D(b, "int", "d", "1"), b(def, { type: "double" }, [R(b, "(double)n / d")])]));
T("型変換: operator double", "0.75/1.75/0.5/1", (b, t, m) => {
  Frac(b, t);
  m(D(b, "Frac", "f", "Frac{3, 4}"), D(b, "double", "x", "f"), P(b, "x"), P(b, "f + 1"), C(b, "f.n = 2; cout << sqrt(f * f) << endl; cout << (f < 0.6) << endl;"));
}, ["operator double() const"]);
T("型変換: explicit operator bool を if で使う", "空/ある/1", (b, t, m) => {
  t(b("class_def", { name: "Slot" }, [pri(b, D(b, "int", "n", "0")), pub(b, M(b, "void", "add", "", C(b, "n++;")), b("explicit_conv_def", { type: "bool" }, [R(b, "n > 0")]))]));
  m(C(b, 'Slot s; if (!s) cout << "空" << endl; s.add(); if (s) cout << "ある" << endl; bool ok = static_cast<bool>(s); cout << ok << endl;'));
}, ["explicit operator bool() const"]);
T("型変換: 引数・string・自分の型へ", "名前/6/3", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "int", "v", "3")]));
  t(b("struct_def", { name: "Name" }, [D(b, "string", "s", '"名前"'), b("conv_def", { type: "string" }, [R(b, "s")]), b("conv_def", { type: "A" }, [R(b, "A{3}")]), b("conv_def", { type: "int" }, [R(b, "5")])]));
  t(...F(b, "void", "show", "string s", P(b, "s")));
  t(...F(b, "int", "add1", "int x", R(b, "x + 1")));
  m(C(b, "Name n; show(n); cout << add1(n) << endl; A a = n; cout << a.v << endl;"));
});
E("型変換: explicit は、そのまま入れられない", "double", (b, t, m) => { Frac(b, t, "explicit_conv_def"); m(D(b, "Frac", "f"), D(b, "double", "x", "f"), P(b, "x")); });
E("型変換: 同じものが2つ", "2つあります", (b, t, m) => { t(b("struct_def", { name: "A" }, [D(b, "int", "v", "3"), b("conv_def", { type: "int" }, [R(b, "v")]), b("conv_def", { type: "int" }, [R(b, "v")])])); m(D(b, "A", "a")); });
E("型変換: メソッドの名前で書いた", "「operator 型 ( ) const」のブロックで作ってください", (b, t, m) => { t(b("struct_def", { name: "A" }, [D(b, "int", "v", "3"), K(b, "bool", "operator bool", "", R(b, "true"))])); m(D(b, "A", "a")); });

// ---- 可変長 template ----
const V = (b: any, ret: string, name: string, params: string, body: any[], tparam = "Ts") => b("template_pack_func", { tparam, ret, name, params }, body);
const G = (b: any, tparam: string, ret: string, name: string, params: string, ...body: any[]) => b("template_func", { tparam, ret, name, params }, body);
T("可変長: 全部を足す (args + ...)", "6/3.5/ab", (b, t, m) => {
  t(V(b, "auto", "sum", "Ts... args", [R(b, "(args + ...)")]));
  m(P(b, "sum(1, 2, 3)"), P(b, "sum(1, 2.5)"), P(b, 'sum(string("a"), string("b"))'));
}, ["template <typename... Ts>", "(args + ...)", "auto sum(Ts... args)"]);
T("可変長: 順番に表示する (カンマ)", "1 a 2.5 /x /終わり", (b, t, m) => {
  t(V(b, "void", "show", "const Ts&... args", [C(b, '((cout << args << " "), ...); cout << endl;')]));
  m(C(b, 'show(1, "a", 2.5); show("x"); cout << "終わり" << endl;'));
}, ["const Ts&... args", ", ...)"]);
T("可変長: 引数なしでも呼べる", "0/3/1/0", (b, t, m) => {
  t(V(b, "int", "total", "Ts... args", [R(b, "(args + ... + 0)")]));
  t(V(b, "bool", "all", "Ts... args", [R(b, "(args && ...)")]));
  m(P(b, "total()"), P(b, "total(1, 2)"), P(b, "all()"), P(b, "all(true, 1 > 2)"));
}, ["(args + ... + 0)"]);
T("可変長: 1つずつはがす (if constexpr と sizeof...)", "1/two/3.5/3", (b, t, m) => {
  t(G(b, "T, typename... Rest", "void", "put", "const T& first, const Rest&... rest", C(b, "cout << first << endl;"), b("if_constexpr", { cond: "sizeof...(rest) > 0" }, [C(b, "put(rest...);")])));
  t(V(b, "int", "count", "Ts... args", [R(b, b("pack_size", { name: "args" }))]));
  m(C(b, 'put(1, "two", 3.5); cout << count(1, 2, 3) << endl;'));
}, ["if constexpr (", "sizeof...(rest)", "put(rest...);"]);
T("可変長: 引数の数が違う関数で終わらせる", "1/2/おわり", (b, t, m) => {
  t(...F(b, "void", "log", "", P(b, '"おわり"')));
  t(G(b, "T, typename... Rest", "void", "log", "T first, Rest... rest", C(b, "cout << first << endl; log(rest...);")));
  m(C(b, "log(1, 2);"));
});
T("可変長: ほかの関数へそのまま渡す・式を付けて渡す", "[1, 2, 3]/[2, 4]/9/2", (b, t, m) => {
  t(V(b, "vector<int>", "listOf", "Ts... args", [R(b, "vector<int>{args...}")]));
  t(V(b, "vector<int>", "twice", "Ts... args", [R(b, "listOf(args * 2 ...)")]));
  t(...F(b, "int", "add3", "int a, int b, int c", R(b, "a + b + c")));
  t(G(b, "typename F, typename... Ts", "auto", "callWith", "F f, Ts... args", R(b, "f(args...)")));
  m(P(b, "listOf(1, 2, 3)"), P(b, "twice(1, 2)"), P(b, "callWith([](int a, int b, int c) { return a + b + c; }, 2, 3, 4)"), C(b, "auto t = make_tuple(1, 2); cout << get<1>(t) << endl;"));
}, ["args..."]);
T("可変長: << のまとめ・左から引く", "123/-4/2", (b, t, m) => {
  t(V(b, "void", "join", "Ts... args", [C(b, "(cout << ... << args); cout << endl;")]));
  t(V(b, "int", "minus", "Ts... args", [R(b, b("fold", { left: "...", op: "-", right: "args" }))]));
  t(V(b, "int", "rminus", "Ts... args", [R(b, "(args - ...)")]));
  m(C(b, "join(1, 2, 3); cout << minus(1, 2, 3) << endl << rminus(1, 2, 3) << endl;"));
}, ["(std::cout << ... << args)", "(... - args)"]);
T("可変長: 数の並び int... Ns", "6/3", (b, t, m) => {
  t(b("template_func", { tparam: "int... Ns", ret: "int", name: "total", params: "" }, [R(b, "(Ns + ... + 0)")]));
  t(b("template_func", { tparam: "int... Ns", ret: "int", name: "many", params: "" }, [R(b, "(int)sizeof...(Ns)")]));
  m(C(b, "cout << total<1, 2, 3>() << endl << many<5, 5, 5>() << endl;"));
});
T("可変長のクラス: Event<Ts...>", "A 5 hi/B 5/0", (b, t, m) => {
  t(b("template_pack_class", { name: "Event" }, [pri(b, D(b, "vector<function<void(Ts...)>>", "fs")), pub(b, M(b, "void", "add", "function<void(Ts...)> f", C(b, "fs.push_back(f);")), M(b, "void", "emit", "Ts... args", C(b, "for (auto& f : fs) f(args...);")))]));
  m(C(b, 'Event<int, string> e; e.add([](int n, string s) { cout << "A " << n << " " << s << endl; }); e.add([](int n, string s) { cout << "B " << n << endl; }); e.emit(5, "hi"); Event<> z; int c = 0; z.add([&]() { c++; }); cout << c << endl; z.emit();'));
}, ["template <typename... Ts>", "std::function<void(Ts...)>"]);
T("可変長: 型ごとに形が変わる", "1/[1, 2]/3/x", (b, t, m) => {
  t(V(b, "void", "each", "Ts... args", [C(b, "((cout << args << endl), ...);")]));
  m(C(b, 'vector<int> v = {1, 2}; each(1, v); each(3, "x");'));
});
T("auto の戻り値", "3/2.5/6", (b, t, m) => {
  t(...F(b, "auto", "twice", "int x", R(b, "half(x) * 2.0 + 1")));
  t(...F(b, "auto", "half", "int x", R(b, "x / 2")));
  t(G(b, "T, U", "auto", "add", "T a, U c", R(b, "a + c")));
  m(P(b, "twice(2)"), P(b, "add(1, 1.5)"), P(b, "add(2, 4)"));
});
E("可変長: … を忘れた", "のように … を付けて使います", (b, t, m) => { t(V(b, "int", "f", "Ts... args", [R(b, "args")])); m(P(b, "f(1, 2)")); });
E("可変長: まとめ計算に渡す値がない", "渡す値が1つもありません", (b, t, m) => { t(V(b, "auto", "f", "Ts... args", [R(b, "(args + ...)")])); m(P(b, "f()")); });
E("可変長: 足せない型", "Ts =", (b, t, m) => { t(b("struct_def", { name: "A" }, [D(b, "int", "x", "1")])); t(V(b, "auto", "f", "Ts... args", [R(b, "(args + ...)")])); m(D(b, "A", "a", "A{1}"), P(b, "f(a, a).x")); });
E("可変長: 途中に置いた", "最後の引数にしてください", (b, t, m) => { t(V(b, "void", "f", "Ts... args, int x", [P(b, "x")])); m(C(b, "f(1, 2);")); });

// ---- concept ----
const CF = (b: any, con: string, ret: string, name: string, params: string, ...body: any[]) => b("template_con_func", { con, tparam: "T", ret, name, params }, body);
T("concept: 標準の条件で関数を分ける", "整数 5/小数 1.5", (b, t, m) => {
  t(CF(b, "integral", "void", "kind", "T x", C(b, 'cout << "整数 " << x << endl;')));
  t(CF(b, "floating_point", "void", "kind", "T x", C(b, 'cout << "小数 " << x << endl;')));
  m(C(b, "kind(5); kind(1.5);"));
}, ["template <std::integral T>", "template <std::floating_point T>"]);
T("concept: 自分で作った条件", "6/7.5", (b, t, m) => {
  t(b("concept_def", { name: "Number", cond: "integral<T> || floating_point<T>" }));
  t(CF(b, "Number", "T", "triple", "T x", R(b, "x * 3")));
  m(P(b, "triple(2)"), P(b, "triple(2.5)"));
}, ["concept Number = (std::integral<T> || std::floating_point<T>);", "template <Number T>"]);
T("concept: requires で式を条件にする", "12/ab/3.14", (b, t, m) => {
  t(b("concept_req_def", { name: "Addable", params: "T a, T b" }, [b("req_ret", { value: "a + b", con: "convertible_to<T>" })]));
  t(b("concept_def", { name: "Shape", cond: "requires (const T& s) { { s.area() } -> same_as<double>; s.name; }" }));
  t(CF(b, "Addable", "T", "add", "T a, T b", R(b, "a + b")));
  t(b("struct_def", { name: "Circle" }, [D(b, "string", "name", '"円"'), K(b, "double", "area", "", R(b, "3.14"))]));
  t(CF(b, "Shape", "double", "areaOf", "const T& s", R(b, "s.area()")));
  m(P(b, "add(5, 7)"), P(b, 'add(string("a"), string("b"))'), D(b, "Circle", "c", ""), P(b, "areaOf(c)"));
}, ["concept Addable = requires(T a, T b) { { (a + b) } -> std::convertible_to<T>; };"]);
T("concept: requires の条件・型の中の型", "10/3/値", (b, t, m) => {
  t(b("template_req_func", { req: "integral<T> && sizeof(T) >= 4", ret: "T", name: "twice", params: "T x" }, [R(b, "x * 2")]));
  t(b("concept_req_def", { name: "Box", params: "T a" }, [b("req_type", { type: "T::value_type" }), C(b, "a.size();")]));
  t(CF(b, "Box", "int", "countOf", "const T& x", R(b, "x.size()")));
  m(P(b, "twice(5)"), C(b, "vector<int> v = {1, 2, 3}; cout << countOf(v) << endl;"), b("if_constexpr", { cond: "Box<int>" }, [P(b, '"箱"')]), b("else", {}, [P(b, '"値"')]));
}, ["requires (", "typename T::value_type;"]);
T("concept: if constexpr と is_same_v", "文字 a/数 6/ほか", (b, t, m) => {
  t(G(b, "T", "void", "f", "T x", b("if_constexpr", { cond: "is_same_v<T, string>" }, [C(b, 'cout << "文字 " << x.substr(0, 1) << endl;')]), b("else_if", { cond: "is_arithmetic_v<T>" }, [C(b, 'cout << "数 " << x * 2 << endl;')]), b("else", {}, [P(b, '"ほか"')])));
  m(C(b, 'f(string("abc")); f(3); vector<int> v; f(v);'));
}, ["std::is_same_v<T, std::string>"]);
T("concept: クラスの条件・2つの型", "3/1/0", (b, t, m) => {
  t(b("template_con_class", { con: "floating_point", tparam: "T", name: "Vec" }, [pub(b, D(b, "T", "x", "0"), D(b, "T", "y", "0"), K(b, "T", "sum", "", R(b, "x + y")))]));
  t(b("concept_def", { tparam: "T, typename U", name: "Eq", cond: "requires (T a, U c) { { a == c } -> convertible_to<bool>; }" }));
  m(C(b, "Vec<double> v; v.x = 1; v.y = 2; cout << v.sum() << endl << Eq<int, double> << endl << Eq<int, string> << endl;"));
}, ["template <std::floating_point T>"]);
T("concept: 可変長と組み合わせる", "10", (b, t, m) => {
  t(b("template_func", { tparam: "integral... Ts", ret: "auto", name: "sum", params: "Ts... args" }, [R(b, "(args + ...)")]));
  m(P(b, "sum(1, 2, 3, 4)"));
}, ["template <std::integral... Ts>"]);
E("concept: 合わない型を渡す", "T = string は、concept「Number」の条件に合いません", (b, t, m) => { t(b("concept_def", { name: "Number", cond: "integral<T> || floating_point<T>" })); t(CF(b, "Number", "T", "f", "T x", R(b, "x"))); m(P(b, 'f(string("a"))')); });
E("concept: ない名前", "「Numbr」という concept はありません", (b, t, m) => { t(CF(b, "Numbr", "T", "f", "T x", R(b, "x"))); m(P(b, "f(1)")); });
E("concept: クラスに合わない型", "「Vec<int>」は使えません", (b, t, m) => { t(b("template_con_class", {}, [pub(b, D(b, "T", "x", "0"))])); m(D(b, "Vec<int>", "v")); });
E("concept: requires に合わない", "条件に合いません", (b, t, m) => { t(b("template_req_func", { req: "sizeof(T) >= 8", ret: "T", name: "f", params: "T x" }, [R(b, "x")])); m(P(b, "f(1)")); });
E("if constexpr: 実行しないと決まらない条件", "実行する前に決まる値", (b, t, m) => m(D(b, "int", "x", "1"), b("if_constexpr", { cond: "x > 0" }, [P(b, "1")])));

// ---- よく書く形 ----
T("形: tuple を持つクラス", "2/7", (b, t, m) => { t(b("template_pack_class", { name: "Pack" }, [pub(b, D(b, "tuple<Ts...>", "data"), K(b, "int", "size", "", R(b, "sizeof...(Ts)")))])); m(C(b, "Pack<int, double> p; p.data = make_tuple(7, 1.5); cout << p.size() << endl << get<0>(p.data) << endl;")); });
T("形: static_assert", "4", (b, t, m) => { t(b("concept_def", {})); t(G(b, "T", "T", "dbl", "T x", C(b, 'static_assert(Number<T>, "数だけ");'), R(b, "x * 2"))); m(P(b, "dbl(2)")); });
T("形: concept を重ねる", "1/0", (b, t, m) => { t(b("concept_def", {})); t(b("concept_def", { name: "Big", cond: "Number<T> && sizeof(T) == 8" })); m(C(b, "cout << Big<double> << endl << Big<int> << endl;")); });
T("形: 条件なしと条件つきの重ね", "数/ほか", (b, t, m) => { t(G(b, "T", "void", "f", "T x", P(b, '"ほか"'))); t(CF(b, "integral", "void", "f", "T x", P(b, '"数"'))); m(C(b, 'f(1); f(string("a"));')); });
T("形: 引数の integral auto", "6", (b, t, m) => { t(...F(b, "auto", "f", "integral auto x", R(b, "x * 2"))); m(P(b, "f(3)")); });
T("形: 再帰で合計", "10", (b, t, m) => { t(...F(b, "int", "sum", "", R(b, "0"))); t(G(b, "T, typename... Rest", "int", "sum", "T a, Rest... rest", R(b, "a + sum(rest...)"))); m(P(b, "sum(1, 2, 3, 4)")); });
T("形: ループから抜ける goto", "2 3/ok", (b, t, m) => m(C(b, 'for (int i = 0; i < 5; i++) { for (int j = 0; j < 5; j++) { if (i * j == 6) { cout << i << " " << j << endl; goto done; } } } done: cout << "ok" << endl;')));
T("形: 印つき union", "5/2.5", (b, t, m) => { t(b("struct_def", { name: "Var" }, [D(b, "bool", "isInt", "true"), b("inner_union", {}, [D(b, "int", "i"), D(b, "float", "f")])])); t(...F(b, "void", "show", "const Var& v", C(b, "if (v.isInt) cout << v.i << endl; else cout << v.f << endl;"))); m(C(b, "Var a; a.i = 5; show(a); a.isInt = false; a.f = 2.5f; show(a);")); });
T("形: max をまとめて", "9", (b, t, m) => { t(G(b, "T, typename... Ts", "T", "maxOf", "T first, Ts... rest", D(b, "T", "r", "first"), C(b, "((r = rest > r ? rest : r), ...);"), R(b, "r"))); m(P(b, "maxOf(3, 9, 4)")); });
T("形: vector に全部入れる", "[1, 2, 3]", (b, t, m) => { t(G(b, "T, typename... Ts", "void", "pushAll", "vector<T>& v, Ts... xs", C(b, "(v.push_back(xs), ...);"))); m(C(b, "vector<int> v; pushAll(v, 1, 2, 3);"), P(b, "v")); });
T("形: requires を後ろの式で", "3", (b, t, m) => { t(b("template_req_func", { req: "requires (T a) { a.size(); }", ret: "int", name: "len", params: "const T& x" }, [R(b, "x.size()")])); m(P(b, 'len(string("abc"))')); });
T("形: どれかの式が書けない条件", "1/1/0", (b, t, m) => { t(b("concept_def", { name: "Sized", cond: "requires (T a) { a.size(); a.begin(); } || integral<T>" })); m(C(b, "cout << Sized<int> << endl << Sized<string> << endl << Sized<double> << endl;")); });
T("形: 項目・添字・ポインタ・++", "1/0/1/1", (b, t, m) => { t(b("struct_def", { name: "N" }, [D(b, "string", "name", '"n"')])); t(b("concept_def", { name: "Named", cond: "requires (T a) { a.name; }" })); t(b("concept_def", { name: "Idx", cond: "requires (T a, int i) { a[i]; } || requires (T a) { ++a; *a; }" })); m(C(b, "cout << Named<N> << endl << Named<int> << endl << Idx<vector<int>> << endl << Idx<int*> << endl;")); });
T("形: cout に出せる条件", "7/出せない", (b, t, m) => { t(b("struct_def", { name: "N" }, [D(b, "int", "v", "1")])); t(b("concept_def", { name: "Show", cond: "requires (T a) { cout << a; }" })); t(G(b, "T", "void", "f", "T x", b("if_constexpr", { cond: "Show<T>" }, [P(b, "x")]), b("else", {}, [P(b, '"出せない"')]))); m(C(b, "f(7); N n; f(n);")); });
T("形: 関数を呼べる条件", "4/1/0", (b, t, m) => { t(b("concept_def", { tparam: "F", name: "IntFn", cond: "requires (F f, int x) { { f(x) } -> convertible_to<int>; }" })); t(CF(b, "IntFn", "int", "run", "T f", R(b, "f(2)"))); m(C(b, "cout << run([](int a) { return a * 2; }) << endl << IntFn<function<int(int)>> << endl << IntFn<int> << endl;")); });
T("形: auto の引数いろいろ", "5/abc/1 2 3 /9", (b, t, m) => { t(...F(b, "auto", "add", "auto a, auto c", R(b, "a + c"))); t(...F(b, "void", "show", "const auto& x", P(b, "x"))); t(...F(b, "void", "all", "const auto&... xs", C(b, '((cout << xs << " "), ...); cout << endl;'))); t(...F(b, "void", "inc", "integral auto& x", C(b, "x++;"))); m(P(b, "add(2, 3)"), C(b, 'show(string("abc")); all(1, 2, 3); int k = 8; inc(k); cout << k << endl;')); }, ["std::integral T1"]);
T("形: static_assert のブロック", "ok", (b, t, m) => m(b("static_assert"), b("static_assert", { cond: "is_same_v<int, int>", msg: "" }), P(b, '"ok"')), ['== 4), "int は 4 バイトのはずです");', "static_assert(std::is_same_v<int, int>);"]);
E("形: static_assert が成り立たない", "static_assert の条件が成り立ちません: だめ", (b, t, m) => m(b("static_assert", { cond: "sizeof(int) == 8", msg: '"だめ"' })));
E("形: auto の引数に合わない型", "concept「integral」の条件に合いません", (b, t, m) => { t(...F(b, "int", "f", "integral auto x", R(b, "1"))); m(P(b, "f(1.5)")); });
T("形: 呼び出しブロックで auto の関数", "6", (b, t, m) => { t(...F(b, "int", "f", "integral auto x", R(b, "x * 2"))); m(P(b, "f(3)")); });
// ---- 右辺値参照・ムーブ ----
const N = (b: any, ret: string, name: string, params: string, mods: string, ...body: any[]) => b("method_mods_def", { ret, name, params, mods }, body);
const CA = (b: any, name: string, params: string, mods: string) => b("ctor_auto_def", { name, params, mods }), MA = (b: any, ret: string, name: string, params: string, mods: string) => b("method_auto_def", { ret, name, params, mods });
const Mv = (b: any, name: string, params: string, inits: string, ...body: any[]) => b("ctor_move_def", { name, params, inits }, body), Ct = (b: any, name: string, params: string, inits: string, ...body: any[]) => b("ctor_init_def", { name, params, inits }, body);
// 5つのうちどれが呼ばれたかを表示するクラス
const Log = (b: any, t: any) => t(b("class_def", { name: "S" }, [pub(b, D(b, "string", "s"), Ct(b, "S", "string v", "s(v)", P(b, '"作る"')), Ct(b, "S", "const S& o", "s(o.s)", P(b, '"コピー"')), Mv(b, "S", "S&& o", "s(std::move(o.s))", P(b, '"ムーブ"')),
  M(b, "S&", "operator =", "const S& o", C(b, 's = o.s; cout << "コピー代入" << endl; return *this;')), N(b, "S&", "operator =", "S&& o", "noexcept", C(b, 's = std::move(o.s); cout << "ムーブ代入" << endl; return *this;')))]));
T("&&: コピーとムーブを使い分ける", "作る/コピー/ムーブ/コピー代入/ムーブ代入/作る/ムーブ代入/a a", (b, t, m) => {
  Log(b, t);
  m(C(b, 'S a("a"); S c = a; S d = std::move(c); c = a; d = std::move(c); d = S("x"); d.s = a.s; cout << a.s << " " << d.s << endl;'));
}, ["S(S&& o) noexcept;", "S& operator=(S&& o) noexcept;"]);
T("&&: 引数の種類で関数を選ぶ", "変数/値/値/変数", (b, t, m) => {
  t(...F(b, "void", "f", "const string& s", P(b, '"変数"'))); t(...F(b, "void", "f", "string&& s", P(b, '"値"')));
  m(C(b, 'string a = "x"; f(a); f("y"); f(std::move(a)); const string c = "z"; f(c);'));
}, ["std::string&& s"]);
T("&&: int&& の引数と変数", "6/7/8", (b, t, m) => {
  t(...F(b, "int", "inc", "int&& x", C(b, "x++; return x;")));
  m(P(b, "inc(5)"), D(b, "int&&", "r", "6"), C(b, "r++; cout << r << endl; int n = 7; cout << inc(std::move(n)) << endl;"));
}, ["int&& r = 6;"]);
T("&&: unique_ptr を && で受け取る", "5/空", (b, t, m) => {
  t(...F(b, "void", "take", "unique_ptr<int>&& p", D(b, "unique_ptr<int>", "q", "std::move(p)"), P(b, "*q")));
  m(b("decl", { type: "unique_ptr<int>", name: "p", value: b("make_unique", { type: "int", args: "5" }) }), C(b, 'take(std::move(p)); if (!p) cout << "空" << endl;'));
});
T("&&: 転送参照と std::forward", "変数/値/変数/const", (b, t, m) => {
  t(...F(b, "void", "g", "string& s", P(b, '"変数"'))); t(...F(b, "void", "g", "const string& s", P(b, '"const"'))); t(...F(b, "void", "g", "string&& s", P(b, '"値"')));
  t(b("template_func", { tparam: "T", ret: "void", name: "wrap", params: "T&& x" }, [C(b, "g(std::forward<T>(x));")]));
  m(C(b, 'string a = "x"; wrap(a); wrap(string("y")); wrap(a); const string c = "z"; wrap(c);'));
}, ["void wrap(T&& x)", "std::forward<T>(x)"]);
T("&&: Ts&&... を make_unique に渡す", "3 猫/4 犬", (b, t, m) => {
  t(b("struct_def", { name: "Pet" }, [D(b, "int", "age"), D(b, "string", "name"), Ct(b, "Pet", "int a, string n", "age(a), name(std::move(n))")]));
  t(b("template_pack_func", { tparam: "Ts", ret: "unique_ptr<Pet>", name: "makePet", params: "Ts&&... args" }, [R(b, "make_unique<Pet>(std::forward<Ts>(args)...)")]));
  m(C(b, 'auto p = makePet(3, "猫"); cout << p->age << " " << p->name << endl; int n = 4; string s = "犬"; auto q = makePet(n, s); cout << q->age << " " << q->name << endl;'));
}, ["Ts&&... args", "std::forward<Ts>(args)..."]);
T("&&: template で変数を書きかえる", "2 20/5", (b, t, m) => {
  t(b("template_func", { tparam: "F, T", ret: "auto", name: "apply2", params: "F&& f, T&& x" }, [C(b, "f(x); return x;")]));
  m(C(b, 'int n = 1; auto add = [](int& v) { v++; }; apply2(add, n); double d = 2; auto k = [](double& v) { v *= 10; }; apply2(k, d); cout << n << " " << d << endl; cout << apply2(add, 4) << endl;'));
});
T("&&: auto&& の変数・範囲 for・ラムダ", "2 4 6 /10/9/a1 b2 /3 4 ", (b, t, m) => {
  t(...F(b, "vector<int>", "make", "", R(b, "vector<int>{3, 4}")));
  m(C(b, "vector<int> v = {1, 2, 3}; for (auto&& x : v) x *= 2; for (auto&& x : v) cout << x << \" \"; cout << endl; auto&& a = v[0]; a = 10; cout << v[0] << endl; auto&& t = 4 + 5; cout << t << endl;"),
    C(b, 'map<string, int> d = {{"a", 1}, {"b", 2}}; for (auto&& [k, n] : d) cout << k << n << " "; cout << endl; auto show = [](int&& q) { cout << q << " "; };'), b("for_each", { name: "&& e", list: "make()" }, [C(b, "show(std::move(e));")]));
}, ["for (auto&& x : v)", "auto&& a = "]);
T("&&: 関数の auto&& と decltype", "変数/値", (b, t, m) => {
  t(...F(b, "void", "g", "int& s", P(b, '"変数"'))); t(...F(b, "void", "g", "int&& s", P(b, '"値"')));
  t(...F(b, "void", "h", "auto&& x", C(b, "g(std::forward<decltype(x)>(x));")));
  m(C(b, "int n = 1; h(n); h(2);"));
}, ["std::forward<decltype(x)>(x)"]);
T("&&: 標準のアルゴリズムに auto&& のラムダ", "2 3 4 ", (b, t, m) => m(C(b, 'vector<int> v = {1, 2, 3}; for_each(v.begin(), v.end(), [](auto&& x) { x++; }); for (int x : v) cout << x << " ";')), ["(auto&& x)"]);
T("&&: ラムダに unique_ptr を移して入れる", "7/8/12", (b, t, m) => m(
  C(b, "auto p = make_unique<int>(7); auto f = [p = std::move(p)] { cout << *p << endl; }; f(); int n = 7; auto g = [&r = n, k = n + 1]() mutable { r += 5; return k; }; cout << g() << endl; cout << n << endl;")), ["[p = std::move(p)]"]);
T("&&: ラムダのブロックの [ ] に書く", "3", (b, t, m) => m(D(b, "string", "s", '"abc"'), b("lambda_def", { name: "f", capture: "t = std::move(s)", params: "", ret: "int" }, [R(b, "t.size()")]), P(b, "f()")));
T("&&: 生のポインタを持つクラス", "1/片付け 1/2 空/5/片付け 2", (b, t, m) => {
  t(b("class_def", { name: "Buf" }, [pri(b, D(b, "int*", "p", "nullptr")), pub(b, Ct(b, "Buf", "int v", "p(new int(v))"), CA(b, "Buf", "const Buf& o", "= delete"), MA(b, "Buf&", "operator =", "const Buf& o", "= delete"),
    Mv(b, "Buf", "Buf&& o", "p(std::exchange(o.p, nullptr))"), N(b, "Buf&", "operator =", "Buf&& o", "noexcept", C(b, "if (this != &o) { drop(); p = std::exchange(o.p, nullptr); } return *this;")),
    M(b, "void", "drop", "", C(b, 'if (p) { cout << "片付け " << *p << endl; delete p; p = nullptr; }')), b("dtor_def", { name: "Buf" }, [C(b, "drop();")]), K(b, "bool", "empty", "", R(b, "p == nullptr")), K(b, "int", "get", "", R(b, "*p")))]));
  m(C(b, 'Buf a(1); cout << a.get() << endl; Buf c(2); a = std::move(c); cout << a.get() << " " << (c.empty() ? "空" : "ある") << endl; vector<Buf> v; v.push_back(std::move(a)); cout << v[0].get() + 3 << endl;'));
}, ["Buf(const Buf& o) = delete;", "Buf& operator=(const Buf& o) = delete;"]);
T("&&: = default の5つ", "x x y y/1", (b, t, m) => {
  t(b("class_def", { name: "A" }, [pub(b, D(b, "string", "s", '"x"'), CA(b, "A", "", "= default"), CA(b, "A", "const A& o", "= default"), CA(b, "A", "A&& o", "noexcept = default"), MA(b, "A&", "operator =", "const A& o", "= default"), MA(b, "A&", "operator =", "A&& o", "noexcept = default"), CA(b, "~A", "", "= default"),
    MA(b, "bool", "operator ==", "const A& o", "const = default"))]));
  m(C(b, 'A a; A c = a; A d; d.s = "y"; A e = std::move(d); cout << a.s << " " << c.s << " " << e.s << " "; d = e; cout << d.s << endl; cout << (a == c) << endl;'));
}, ["A() = default;", "A(A&& o) noexcept = default;", "~A() = default;", "operator==(const A& o) const = default;"]);
T("&&: <=> の = default で並べる", "1 2 3 ", (b, t, m) => {
  t(b("struct_def", { name: "V" }, [D(b, "int", "n", "0"), MA(b, "auto", "operator <=>", "const V& o", "const = default")]));
  m(C(b, 'vector<V> v = {V{3}, V{1}, V{2}}; sort(v.begin(), v.end()); for (const V& x : v) cout << x.n << " ";'));
});
T("&&: vector が増えるときにムーブする", "ムーブ/0", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "int", "copies", "0"), CA(b, "A", "", "= default"), Ct(b, "A", "const A& o", "copies(o.copies + 1)"), Mv(b, "A", "A&& o", "copies(o.copies)", P(b, '"ムーブ"'))]));
  m(C(b, "vector<A> v; v.reserve(1); v.emplace_back(); v.emplace_back(); cout << v[0].copies << endl;"));
});
T("&&: template のクラスの push(T&&)", "a b/5", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Stack" }, [pri(b, D(b, "vector<T>", "v")), pub(b, M(b, "void", "push", "const T& x", C(b, "v.push_back(x);")), M(b, "void", "push", "T&& x", C(b, "v.push_back(std::move(x));")), K(b, "const T&", "at", "int i", R(b, "v[i]")))]));
  m(C(b, 'Stack<string> s; string a = "a"; s.push(a); s.push("b"); cout << s.at(0) << " " << s.at(1) << endl; Stack<int> k; k.push(5); cout << k.at(0) << endl;'));
}, ["void push(T&& x);"]);
T("&&: ムーブだけできるクラスを関数で作って返す", "9", (b, t, m) => {
  t(b("struct_def", { name: "H" }, [D(b, "unique_ptr<int>", "p"), Ct(b, "H", "int v", "p(make_unique<int>(v))"), Mv(b, "H", "H&& o", "p(std::move(o.p))"), N(b, "H&", "operator =", "H&& o", "noexcept", C(b, "p = std::move(o.p); return *this;"))]));
  t(...F(b, "H", "make", "int v", D(b, "H", "h", "H(v)"), R(b, "h")));
  m(C(b, "H a = make(1); a = make(9); cout << *a.p << endl;"));
});
T("&&: 深いコピーを自分で書く (unique_ptr)", "5 6", (b, t, m) => {
  t(b("struct_def", { name: "H" }, [D(b, "unique_ptr<int>", "p"), Ct(b, "H", "int v", "p(make_unique<int>(v))"), Ct(b, "H", "const H& o", "p(make_unique<int>(*o.p))")]));
  m(C(b, 'H a(5); H c = a; *c.p = 6; cout << *a.p << " " << *c.p << endl;'));
});
T("&&: コピーして入れ替える代入", "2 1", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "string", "s"), Ct(b, "A", "string v", "s(v)"), CA(b, "A", "const A& o", "= default"), CA(b, "A", "A&& o", "= default"), M(b, "A&", "operator =", "A o", C(b, "swap(s, o.s); return *this;"))]));
  m(C(b, 'A a("1"), c("2"); A d = a; a = c; c = std::move(d); cout << a.s << " " << c.s << endl;'));
});
T("&&: && を返す関数・static_cast<T&&>", "abc/空/xy", (b, t, m) => {
  t(b("class_def", { name: "Box" }, [pub(b, D(b, "string", "s", '"abc"'), M(b, "string&&", "take", "", R(b, "std::move(s)")))]));
  m(C(b, 'Box a; string t = a.take(); cout << t << endl; cout << (a.s.empty() ? "空" : "ある") << endl; string u = "xy"; string w = static_cast<string&&>(u); cout << w << endl;'));
});
T("&&: noexcept override・const noexcept", "箱/3", (b, t, m) => {
  t(b("class_def", { name: "Shape" }, [pub(b, b("virtual_const_def", { ret: "string", name: "name", params: "" }, [R(b, '"形"')]), N(b, "int", "size", "", "const noexcept", R(b, "3")))]));
  t(b("class_extends", { name: "Box", base: "Shape" }, [pub(b, N(b, "string", "name", "", "const noexcept override", R(b, '"箱"')))]));
  m(C(b, "Box x; const Shape& s = x; cout << s.name() << endl << s.size() << endl;"));
}, ["name() const noexcept override;", "size() const noexcept;"]);
T("&&: 親クラスのムーブを呼ぶ", "a b", (b, t, m) => {
  t(b("struct_def", { name: "Base" }, [D(b, "string", "s"), Ct(b, "Base", "string v", "s(v)"), Mv(b, "Base", "Base&& o", "s(std::move(o.s))")]));
  t(b("struct_extends", { name: "Sub", base: "Base" }, [D(b, "string", "u", '"b"'), Ct(b, "Sub", "string v", "Base(v)"), Mv(b, "Sub", "Sub&& o", "Base(std::move(o)), u(std::move(o.u))")]));
  m(C(b, 'Sub x("a"); Sub y = std::move(x); cout << y.s << " " << y.u << endl;'));
});
T("&&: std::decay_t と is_rvalue_reference_v", "整数 0/整数 1", (b, t, m) => {
  t(b("template_func", { tparam: "T", ret: "void", name: "f", params: "T&& x" }, [C(b, 'if constexpr (is_same_v<std::decay_t<T>, int>) cout << "整数 "; cout << std::is_rvalue_reference_v<T&&> << endl;')]));
  m(C(b, "int n = 1; f(n); f(2);"));
});
T("&&: ブロックの forward と exchange", "1 0/2", (b, t, m) => {
  t(...F(b, "void", "g", "int& s", C(b, "s = 2;")));
  t(b("template_func", { tparam: "T", ret: "void", name: "w", params: "T&& x" }, [b("decl", { type: "auto&&", name: "y", value: b("forward", { type: "T", x: "x" }) }), C(b, "g(y);")]));
  m(D(b, "int", "a", "1"), b("decl", { type: "int", name: "o", value: b("exchange", { x: "a", value: "0" }) }), C(b, 'cout << o << " " << a << endl; w(a); cout << a << endl;'));
});
E("&&: 変数をそのまま渡す", "std::move(a) と書いてください", (b, t, m) => { t(...F(b, "void", "f", "string&& s", P(b, "s"))); m(C(b, 'string a = "x"; f(a);')); });
E("&&: && の変数に変数を入れる", "変数はそのままでは渡せません", (b, t, m) => m(C(b, "int a = 1; int&& r = a;")));
E("&&: & の引数に move した値", "int& では受け取れません", (b, t, m) => { t(...F(b, "void", "f", "int& s", P(b, "s"))); m(C(b, "int a = 1; f(std::move(a));")); });
E("&&: = delete のコピー", "= delete が付いています", (b, t, m) => { t(b("struct_def", { name: "A" }, [CA(b, "A", "", "= default"), CA(b, "A", "const A& o", "= delete")])); m(C(b, "A a; A c = a;")); });
E("&&: ムーブを書くとコピーは消える", "ムーブを自分で作ったクラスは", (b, t, m) => { t(b("struct_def", { name: "A" }, [D(b, "int", "n", "0"), CA(b, "A", "", "= default"), Mv(b, "A", "A&& o", "n(o.n)")])); m(C(b, "A a; A c = a;")); });
E("&&: ムーブ代入がない", "代入できません", (b, t, m) => { t(b("struct_def", { name: "A" }, [D(b, "int", "n", "0"), CA(b, "A", "", "= default"), Mv(b, "A", "A&& o", "n(o.n)")])); m(C(b, "A a; A c; a = std::move(c);")); });
E("&&: ムーブできないものを vector に", "vector には足せません", (b, t, m) => { t(b("struct_def", { name: "A" }, [CA(b, "A", "", "= default"), CA(b, "A", "const A& o", "= delete")])); m(C(b, "vector<A> v; v.emplace_back();")); });
E("&&: = delete の関数を呼ぶ", "= delete なので使えません", (b, t, m) => { t(b("struct_def", { name: "A" }, [MA(b, "void", "f", "double x", "= delete")])); m(C(b, "A a; a.f(1.5);")); });
E("&&: = default を付けられない関数", "= default を付けられるのは", (b, t, m) => { t(b("struct_def", { name: "A" }, [MA(b, "void", "f", "int x", "= default")])); m(C(b, "A a;")); });
E("&&: コピーできないラムダを function に", "コピーできないラムダ", (b, t, m) => m(C(b, "auto p = make_unique<int>(1); function<void()> f = [p = std::move(p)] { cout << *p; };")));
E("&&: ( ) の後ろの言葉が変", "の後ろの「hello」が不正です", (b, t, m) => { t(b("struct_def", { name: "A" }, [N(b, "void", "f", "", "hello")])); m(C(b, "A a;")); });
E("&&: forward に変数以外", "T&& の引数", (b, t, m) => { t(b("template_func", { tparam: "T", ret: "void", name: "f", params: "T&& x" }, [C(b, "cout << std::forward<int>(1 + 2);")])); m(C(b, "f(1);")); });
T("&&2: 文字をそのまま渡す・const T& と T&& の template", "値 a/変数 b/値 c", (b, t, m) => {
  t(b("template_func", { tparam: "T", ret: "void", name: "f", params: "const T& x" }, [C(b, 'cout << "変数 " << x << endl;')])); t(b("template_func", { tparam: "T", ret: "void", name: "f", params: "T&& x" }, [C(b, 'cout << "値 " << x << endl;')]));
  m(C(b, 'f("a"); const string s = "b"; f(s); f(string("c"));'));
});
T("&&2: 関数と引数をそのまま渡す", "5/7/ab", (b, t, m) => {
  t(b("template_func", { tparam: "F, typename... Ts", ret: "auto", name: "call", params: "F&& f, Ts&&... args" }, [C(b, "return std::forward<F>(f)(std::forward<Ts>(args)...);")]));
  m(C(b, 'auto add = [](int x, int y) { return x + y; }; cout << call(add, 2, 3) << endl; int n = 4; cout << call(add, n, 3) << endl; cout << call([](string a, const string& c) { return a + c; }, string("a"), string("b")) << endl;'));
});
T("&&2: 自分の swap", "2 1/b a", (b, t, m) => {
  t(b("template_func", { tparam: "T", ret: "void", name: "swap2", params: "T& a, T& c" }, [C(b, "T t = std::move(a); a = std::move(c); c = std::move(t);")]));
  m(C(b, 'int x = 1, y = 2; swap2(x, y); cout << x << " " << y << endl; auto p = make_unique<string>("a"); auto q = make_unique<string>("b"); swap2(p, q); cout << *p << " " << *q << endl;'));
});
T("&&2: unique_ptr を入れる template のクラス", "5/a", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Stack" }, [pri(b, D(b, "vector<T>", "v")), pub(b, M(b, "void", "push", "const T& x", C(b, "v.push_back(x);")), M(b, "void", "push", "T&& x", C(b, "v.push_back(std::move(x));")), M(b, "T", "pop", "", C(b, "T r = std::move(v.back()); v.pop_back(); return r;")))]));
  m(C(b, 'Stack<unique_ptr<int>> s; s.push(make_unique<int>(5)); auto p = s.pop(); cout << *p << endl; Stack<string> k; string a = "a"; k.push(a); cout << k.pop() << endl;'));
});
T("&&2: auto&& [a, b] に関数の結果", "1 x/2", (b, t, m) => {
  t(...F(b, "pair<int, string>", "f", "", R(b, 'make_pair(1, "x")')));
  m(C(b, 'auto&& [n, s] = f(); cout << n << " " << s << endl; pair<int, int> p = {1, 1}; auto&& [c, d] = p; c = 2; cout << p.first << endl;'));
});
T("&&2: 可変長のクラスで送る", "1 a/2 b", (b, t, m) => {
  t(b("template_pack_class", { tparam: "Ts", name: "Event" }, [pri(b, D(b, "vector<function<void(Ts...)>>", "fs")), pub(b, M(b, "void", "add", "function<void(Ts...)> f", C(b, "fs.push_back(std::move(f));")), M(b, "void", "emit", "Ts... args", C(b, "for (auto&& f : fs) f(args...);")))]));
  m(C(b, 'Event<int, string> e; e.add([](int n, string s) { cout << n << " " << s << endl; }); e.emit(1, "a"); e.emit(2, "b");'));
});
T("&&2: bool のリストと文字列の auto&&", "0 1 /b c ", (b, t, m) => m(C(b, 'vector<bool> v = {true, false}; for (auto&& x : v) x = !x; for (auto&& x : v) cout << x << " "; cout << endl; string s = "ab"; for (auto&& c : s) c++; for (char c : s) cout << c << " ";')));
T("&&2: move した値のメソッド・項目", "abc/3", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "string", "s", '"abc"'), M(b, "string", "take", "", R(b, "std::move(s)"))]));
  m(C(b, "A a; string t = std::move(a).take(); cout << t << endl; A c; string u = std::move(c.s); string w = std::move(A()).s; cout << w.size() << endl;"));
});
T("&&2: 継承で virtual があるクラスのムーブ", "a", (b, t, m) => {
  t(b("class_def", { name: "Shape" }, [pub(b, b("pure_virtual_const_def", { ret: "string", name: "name", params: "" }))]));
  t(b("class_extends", { name: "Box", base: "Shape" }, [pub(b, D(b, "unique_ptr<string>", "p"), CA(b, "Box", "", "= default"), b("override_const_def", { ret: "string", name: "name", params: "" }, [R(b, "*p")]))]));
  m(C(b, 'Box a; a.p = make_unique<string>("a"); Box c = std::move(a); cout << c.name() << endl; vector<Box> v; v.push_back(std::move(c));'));
});
T("&&2: template のクラスのムーブコンストラクタ", "3 0", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Vec" }, [pub(b, D(b, "T*", "p", "nullptr"), D(b, "int", "n", "0"), Ct(b, "Vec", "int n", "p(new T[n]), n(n)"), Mv(b, "Vec", "Vec&& o", "p(std::exchange(o.p, nullptr)), n(std::exchange(o.n, 0))"), N(b, "Vec&", "operator =", "Vec<T>&& o", "noexcept", C(b, "std::swap(p, o.p); std::swap(n, o.n); return *this;")), CA(b, "Vec", "const Vec& o", "= delete"), b("dtor_def", { name: "Vec" }, [C(b, "delete[] p;")]))]));
  m(C(b, 'Vec<int> a(3); Vec<int> c = std::move(a); cout << c.n << " " << a.n << endl; a = std::move(c); Vec<string> s(2); Vec<string> u = std::move(s);'));
});
T("&&2: 引数の値を移して返す・decltype(auto)", "ab!/5", (b, t, m) => {
  t(...F(b, "string", "add", "string&& s", C(b, 's += "!"; return s;')));
  t(b("template_func", { tparam: "F", ret: "decltype(auto)", name: "run", params: "F&& f" }, [C(b, "return f();")]));
  m(C(b, 'cout << add("ab") << endl; int n = 1; run([&]() -> int& { return n; }) = 5; cout << n << endl;'));
});
T("&&2: move したあとに入れ直す", "x 0", (b, t, m) => m(C(b, 'vector<string> v; string s = "x"; v.push_back(std::move(s)); s = ""; map<string, vector<int>> d; vector<int> a = {1}; d["k"] = std::move(a); a.clear(); cout << v[0] << " " << a.size() << endl;')));
T("&&3: いろいろな場所を T&& に", "変 変 変 変 値 値 変 c c 値 値 ", (b, t, m) => {
  t(...F(b, "void", "g", "int& s", C(b, 'cout << "変 ";'))); t(...F(b, "void", "g", "const int& s", C(b, 'cout << "c ";'))); t(...F(b, "void", "g", "int&& s", C(b, 'cout << "値 ";')));
  t(b("struct_def", { name: "A" }, [D(b, "int", "n", "1"), K(b, "int", "get", "", R(b, "n")), K(b, "const int&", "ref", "", R(b, "n"))]));
  t(b("template_func", { tparam: "T", ret: "void", name: "w", params: "T&& x" }, [C(b, "g(std::forward<T>(x));")]));
  m(C(b, 'vector<int> v = {1, 2}; map<string, int> d; A a; auto it = v.begin(); w(v[0]); w(d["a"]); w(a.n); w(*it); w(a.get()); w(v[0] + 1); w(true ? v[0] : v[1]); const A c = A(); w(c.n); w(a.ref()); w(A().n); w((int)2.5);'));
});
T("&&3: return std::move・値渡し・for で移す", "3 0/2 2/a", (b, t, m) => {
  t(...F(b, "vector<int>", "f", "vector<int> v", C(b, "v.push_back(3); return std::move(v);")));
  m(C(b, 'vector<int> a = {1, 2}; vector<int> c = f(std::move(a)); cout << c.size() << " " << a.size() << endl; vector<unique_ptr<int>> p, q; p.push_back(make_unique<int>(1)); p.push_back(make_unique<int>(2)); for (auto& x : p) q.push_back(std::move(x)); cout << q.size() << " " << p.size() << endl;'), D(b, "pair<unique_ptr<string>, int>", "pr", "make_pair(make_unique<string>(\"a\"), 1)"), C(b, "auto r = std::move(pr); cout << *r.first << endl;"));
});
T("&&3: function<void(string&&)>", "x!", (b, t, m) => m(C(b, 'function<void(string&&)> f = [](string&& s) { s += "!"; cout << s << endl; }; f("x");')));
T("&&3: 子クラスを Base&& に・コンストラクタの && ", "Sub/値/変数", (b, t, m) => {
  t(b("struct_def", { name: "Base" }, [D(b, "string", "s", '"B"')])); t(b("struct_extends", { name: "Sub", base: "Base" }, [D(b, "int", "n", "1")]));
  t(...F(b, "void", "f", "Base&& x", P(b, "x.s")));
  t(b("struct_def", { name: "N" }, [D(b, "string", "s"), Ct(b, "N", "const string& x", "s(x)", P(b, '"変数"')), Ct(b, "N", "string&& x", "s(std::move(x))", P(b, '"値"'))]));
  m(C(b, 'Sub u; u.s = "Sub"; f(std::move(u)); N a("x"); string q = "y"; N c(q);'));
});
T("&&3: operator+ の &&", "コピー 3/ムーブ 6", (b, t, m) => {
  t(b("struct_def", { name: "V" }, [D(b, "int", "n", "0")]));
  t(b("operator_def", { ret: "V", op: "+", params: "const V& a, const V& c" }, [C(b, 'cout << "コピー " << a.n + c.n << endl; return V{a.n + c.n};')])); t(b("operator_def", { ret: "V", op: "+", params: "V&& a, const V& c" }, [C(b, 'cout << "ムーブ " << a.n + c.n << endl; a.n += c.n; return std::move(a);')]));
  m(C(b, "V a{1}, c{2}, d{3}; V r = a + c + d;"));
});
T("&&3: デストラクタだけのクラスの move", "2 2/x", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "vector<int>", "v"), b("dtor_def", { name: "A" }, [])])); t(b("struct_def", { name: "R" }, [D(b, "const string", "s", '"x"')]));
  m(C(b, 'A a; a.v = {1, 2}; A c = std::move(a); cout << c.v.size() << " " << a.v.size() << endl; R r; R q = std::move(r); cout << q.s << endl;'));
});
T("&&3: 生の C++ の型・配列・ラムダを T&& に", "1/3/9", (b, t, m) => {
  t(b("template_func", { tparam: "T", ret: "int", name: "n", params: "T&& x" }, [R(b, "std::size(x)")])); t(b("template_func", { tparam: "F", ret: "auto", name: "call", params: "F&& f" }, [R(b, "f(3)")]));
  m(D(b, "std::list<int>", "l", ""), C(b, "l.push_back(1); cout << n(l) << endl; int a[3] = {1, 2, 3}; cout << n(a) << endl; cout << call([](int x) { return x * x; }) << endl;"));
});
T("&&3: const の auto&& ・静的なもの", "1 1", (b, t, m) => m(C(b, "const vector<int> v = {1}; auto&& x = v[0]; for (auto&& y : v) cout << x << \" \" << y << endl;")));
T("&&3: 別の型からの代入とコピー", "5/7", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "int", "n", "0"), M(b, "A&", "operator =", "int v", C(b, "n = v; return *this;"))]));
  m(C(b, "A a, c; a = 5; c = a; cout << c.n << endl; c = 7; a = std::move(c); cout << a.n << endl;"));
});
T("&&3: template を2つの型で: 右辺・左辺で表示が違う", "[1, 2]/ab/[1, 2]", (b, t, m) => {
  t(b("template_func", { tparam: "T", ret: "void", name: "show", params: "T&& x" }, [P(b, "x")]));
  m(C(b, 'vector<int> v = {1, 2}; show(v); show("ab"); show(std::move(v));'));
});
T("&&3: 値を取っておくクラス", "a b/1", (b, t, m) => {
  t(b("template_func", { tparam: "T", ret: "auto", name: "keep", params: "T&& x" }, [C(b, "std::decay_t<T> y = std::forward<T>(x); return y;")]));
  m(C(b, 'string s = "a"; auto p = keep(s); auto q = keep(string("b")); cout << s << " " << q << endl; cout << keep(1) << endl;'));
});
T("&&3: noexcept の関数の中・ムーブのあと使える", "0/~A", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "int", "n", "0"), b("dtor_def", { name: "A" }, [P(b, '"~A"')])]));
  m(C(b, "auto p = make_unique<A>(); unique_ptr<A> q; q = std::move(p); cout << q->n << endl;"));
});
E("&&3: const の項目に代入", "代入", (b, t, m) => { t(b("struct_def", { name: "R" }, [D(b, "const int", "n", "1")])); m(C(b, "R a, c; a = c;")); });
E("&&3: nullptr を T&& に", "決められません", (b, t, m) => { t(b("template_func", { tparam: "T", ret: "void", name: "f", params: "T&& x" }, [P(b, "1")])); m(C(b, "f(nullptr);")); });
E("&&3: 使っていないメソッドの書き間違いは出る", "未宣言です", (b, t, m) => { t(b("template_class", { tparam: "T", name: "B" }, [pub(b, D(b, "T", "x"), M(b, "void", "f", "", C(b, "y = 1;")))])); m(C(b, "B<int> a;")); });
E("&&3: 使えないメソッドを呼ぶ", "コピーできません", (b, t, m) => { t(b("template_class", { tparam: "T", name: "B" }, [pub(b, D(b, "vector<T>", "v"), M(b, "void", "push", "const T& x", C(b, "v.push_back(x);")))])); m(C(b, "B<unique_ptr<int>> a; a.push(make_unique<int>(1));")); });
// ---- メソッドの template・( ) の後ろの & と &&・クラスの外の noexcept ----
const MT = (b: any, tparam: string, ret: string, name: string, params: string, mods: string, ...body: any[]) => b("method_tmpl_def", { tparam, ret, name, params, mods }, body);
const MS = (b: any, tparam: string, ret: string, name: string, params: string, ...body: any[]) => b("method_tmpl_static_def", { tparam, ret, name, params }, body);
const CT = (b: any, tparam: string, name: string, params: string, inits: string, ...body: any[]) => b("ctor_tmpl_def", { tparam, name, params, inits }, body);
const MD = (b: any, ret: string, name: string, params: string, mods: string, ...body: any[]) => b("method_mods_def", { ret, name, params, mods }, body);
T("メ: ふつうのクラスの template のメソッド", "1 2.5 a /3", (b, t, m) => {
  t(b("struct_def", { name: "Log" }, [D(b, "int", "n", "0"), MT(b, "typename T", "void", "add", "const T& x", "", C(b, 'cout << x << " "; n++;'))]));
  m(C(b, 'Log g; g.add(1); g.add(2.5); g.add(string("a")); cout << endl << g.n << endl;'));
});
T("メ: 引数の auto", "3 ab/7", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "int", "k", "2"), M(b, "auto", "plus", "auto x, auto y", R(b, "x + y")), K(b, "int", "mul", "integral auto x", R(b, "x * k + 1"))]));
  m(C(b, 'A a; cout << a.plus(1, 2) << " " << a.plus(string("a"), string("b")) << endl; cout << a.mul(3) << endl;'));
});
T("メ: 型を書いて呼ぶ", "3 3.5 0/5 7", (b, t, m) => {
  t(b("struct_def", { name: "V" }, [D(b, "double", "x", "3.5"), MT(b, "typename T", "T", "get", "", "const", R(b, "static_cast<T>(x)")), MT(b, "int N", "int", "add", "int a", "const", R(b, "a + N")), K(b, "int", "both", "", R(b, "get<int>() + this->get<int>() + 1"))]));
  m(C(b, 'V v; V* p = &v; cout << v.get<int>() << " " << p->get<double>() << " " << (v.get<int>() < 2 ? 1 : 0) << endl; cout << v.add<4>(1) << " " << v.both() << endl;'));
});
T("メ: static の template のメソッド", "5 2.5/1 x/9", (b, t, m) => {
  t(b("struct_def", { name: "Make" }, [MS(b, "typename T", "T", "zero", "T x", R(b, "x")), MS(b, "typename T, typename U", "T", "to", "U x", R(b, "static_cast<T>(x)")), K(b, "int", "nine", "", R(b, "to<int>(9.5)"))]));
  m(C(b, 'cout << Make::zero(5) << " " << Make::zero<double>(2.5) << endl; cout << Make::to<int>(1.9) << " " << Make::zero(string("x")) << endl; cout << Make().nine() << endl;'));
});
T("メ: template のクラスの template のメソッド", "3 1.5/a1 a2.5/4", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Box" }, [pub(b, D(b, "T", "v"), Ct(b, "Box", "T x", "v(x)"), MT(b, "typename U", "U", "as", "", "const", R(b, "static_cast<U>(v)")), MT(b, "typename U", "void", "show", "const U& x", "const", C(b, "cout << v << x;")), MT(b, "typename U", "Box<U>", "change", "U x", "const", R(b, "Box<U>(x)")))]));
  m(C(b, 'Box<double> a(3.5); Box<int> c(1); Box<string> s("a"); cout << a.as<int>() << " " << c.as<double>() + 0.5 << endl; s.show(1); cout << " "; s.show(2.5); cout << endl; cout << s.change(4).v << endl;'));
});
T("メ: template のクラスの static の template", "7 3/6", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Conv" }, [pub(b, MS(b, "typename U", "T", "from", "U x", R(b, "static_cast<T>(x)")), K(b, "T", "six", "", R(b, "from<double>(6.5)")))]));
  m(C(b, 'cout << Conv<int>::from(7.9) << " " << Conv<int>::from<double>(3) << endl; Conv<int> c; cout << c.six() << endl;'));
});
T("メ: 数の決まらない引数のメソッド", "6 0/1 a 2.5 ", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [MT(b, "typename... Ts", "int", "sum", "Ts... xs", "const", R(b, "(0 + ... + xs)")), MT(b, "typename... Ts", "void", "print", "const Ts&... xs", "const", C(b, '((cout << xs << " "), ...);'))]));
  m(C(b, 'A a; cout << a.sum(1, 2, 3) << " " << a.sum() << endl; a.print(1, "a", 2.5); cout << endl;'));
});
T("メ: emplace のようにそのまま渡す", "2 b/3", (b, t, m) => {
  t(b("struct_def", { name: "P" }, [D(b, "int", "n"), D(b, "string", "s"), Ct(b, "P", "int a, string c", "n(a), s(c)")]));
  t(b("template_class", { tparam: "T", name: "Pool" }, [pub(b, D(b, "vector<T>", "v"), MT(b, "typename... Args", "T&", "make", "Args&&... args", "", C(b, "v.emplace_back(std::forward<Args>(args)...); return v.back();")))]));
  m(C(b, 'Pool<P> p; P& a = p.make(2, "b"); cout << a.n << " " << a.s << endl; Pool<int> q; cout << q.make(3) << endl;'));
});
T("メ: 転送参照のメソッド", "変/値/2", (b, t, m) => {
  t(...F(b, "void", "g", "string& s", P(b, '"変"'))); t(...F(b, "void", "g", "string&& s", P(b, '"値"')));
  t(b("struct_def", { name: "A" }, [D(b, "vector<string>", "v"), MT(b, "typename T", "void", "add", "T&& x", "", C(b, "g(std::forward<T>(x)); v.push_back(std::forward<T>(x));"))]));
  m(C(b, 'A a; string s = "x"; a.add(s); a.add(string("y")); cout << a.v.size() << endl;'));
});
T("メ: template のコンストラクタ", "3 2/変", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "string", "s"), D(b, "int", "n", "0"), CT(b, "typename T", "A", "const T& x", "s(to_string(x))", C(b, "n = 2;")), CT(b, "typename T, typename U", "A", "T a, U c", "", C(b, 's = "変";'))]));
  m(C(b, 'A a(3); cout << a.s << " " << a.n << endl; A c(1, 2.5); cout << c.s << endl;'));
});
T("メ: template のコンストラクタとコピー", "作る コピー ", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [CT(b, "typename T", "A", "const T& x", "", C(b, 'cout << "作る ";')), Ct(b, "A", "const A& o", "", C(b, 'cout << "コピー ";'))]));
  m(C(b, "A a(1); A c(a); cout << endl;"));
});
T("メ: 別の型の Box から作る", "3/4", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Box" }, [pub(b, D(b, "T", "v"), Ct(b, "Box", "T x", "v(x)"), CT(b, "typename U", "Box", "const Box<U>& o", "v(static_cast<T>(o.v))"), MT(b, "typename U", "Box&", "operator =", "const Box<U>& o", "", C(b, "v = static_cast<T>(o.v); return *this;")))]));
  m(C(b, "Box<double> a(3.5); Box<int> c(a); cout << c.v << endl; Box<double> d(4.5); c = d; cout << c.v << endl;"));
});
T("メ: 演算子の template", "1 a 2.5/6 ab/3", (b, t, m) => {
  t(b("struct_def", { name: "Log" }, [D(b, "string", "s"), MT(b, "typename T", "Log&", "operator <<", "const T& x", "", C(b, "cout << x; return *this;"))]));
  t(b("struct_def", { name: "Add" }, [K(b, "auto", "operator ()", "auto x, auto y", R(b, "x + y"))])); t(b("struct_def", { name: "Acc" }, [D(b, "int", "n", "0"), M(b, "Acc&", "operator +=", "auto x", C(b, "n += x; return *this;"))]));
  m(C(b, 'Log g; g << 1 << " " << string("a") << " " << 2.5; cout << endl; Add f; cout << f(2, 4) << " " << f(string("a"), string("b")) << endl; Acc a; a += 1; a += 2; cout << a.n << endl;'));
});
T("メ: 条件つきのメソッド", "整数 2/小数 2.5/3", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [MT(b, "integral T", "void", "f", "T x", "const", C(b, 'cout << "整数 " << x << endl;')), MT(b, "floating_point T", "void", "f", "T x", "const", C(b, 'cout << "小数 " << x << endl;')), MT(b, "typename T", "T", "g", "T x", "const noexcept requires (integral<T>)", R(b, "x + 1"))]));
  m(C(b, "A a; a.f(2); a.f(2.5); cout << a.g(2) << endl;"));
});
T("メ: ふつうのメソッドと template", "int/T/T", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [M(b, "void", "f", "int x", P(b, '"int"')), MT(b, "typename T", "void", "f", "T x", "", P(b, '"T"'))]));
  m(C(b, "A a; a.f(1); a.f(2.5); a.f<int>(1);"));
});
T("メ: 型ごとに中身が違うもの", "数 1/文字 a/数 2", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Box" }, [pub(b, D(b, "T", "v"), MT(b, "typename U", "void", "f", "U x", "", b("if_constexpr", { cond: "is_same_v<U, string>" }, [C(b, 'cout << "文字 " << x << endl;')]), b("else", {}, [C(b, 'cout << "数 " << x + 0 << endl;')])))]));
  m(C(b, 'Box<int> a; Box<string> c; a.f(1); a.f(string("a")); c.f(2);'));
});
T("メ: クラスの外に書いた auto のメソッド", "3 a", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "int", "n", "3")])); t(...F(b, "void", "A::show", "auto x", C(b, 'cout << n << " " << x << endl;')));
  m(C(b, 'A a; a.show(string("a"));'));
});
T("メ: 子クラス・中のクラスから", "1 2/5", (b, t, m) => {
  t(b("struct_def", { name: "Base" }, [MT(b, "typename T", "T", "id", "T x", "const", R(b, "x"))])); t(b("struct_extends", { name: "Sub", base: "Base" }, [M(b, "int", "two", "", R(b, "id<int>(2)")), b("inner_struct", { name: "In" }, [M(b, "auto", "same", "auto x", R(b, "x"))])]));
  m(C(b, 'Sub s; cout << s.id(1) << " " << s.two() << endl; Sub::In i; cout << i.same(5) << endl;'));
});
T("メ: 呼ばれない template のメソッド", "ok", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Box" }, [pub(b, D(b, "T", "v"), MT(b, "typename U", "void", "f", "U x", "", C(b, "v = x;")))]));
  m(C(b, 'Box<int> a; Box<string> c; c.f("x"); cout << "ok" << endl;'));
});
T("メ: & と && で分ける", "変数 a/移す a/空 0/変数 値 b", (b, t, m) => {
  t(b("class_def", { name: "Buf" }, [pub(b, D(b, "string", "s", '"a"'), MD(b, "string&", "get", "", "&", C(b, 'cout << "変数 "; return s;')), MD(b, "string", "get", "", "&&", C(b, 'cout << "移す "; return std::move(s);')))]));
  m(C(b, 'Buf x; cout << x.get() << endl; string t = std::move(x).get(); cout << t << endl; cout << "空 " << x.s.size() << endl; Buf y; y.s = "b"; const string z = y.get(); cout << "値 " << z << endl;'));
});
T("メ: const & と &&", "読む 1/読む 1/移す 1/読む 1", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "int", "n", "1"), MD(b, "int", "f", "", "const &", C(b, 'cout << "読む "; return n;')), MD(b, "int", "f", "", "&& noexcept", C(b, 'cout << "移す "; return n;'))]));
  m(C(b, "A a; const A c = A(); cout << a.f() << endl; cout << c.f() << endl; cout << A().f() << endl; A* p = &a; cout << p->f() << endl;"));
});
T("メ: 演算子の & と &&", "3/3", (b, t, m) => {
  t(b("struct_def", { name: "Opt" }, [D(b, "unique_ptr<int>", "p", "make_unique<int>(3)"), MD(b, "int&", "operator *", "", "&", R(b, "*p")), MD(b, "int", "operator *", "", "&&", R(b, "*p")), MD(b, "Opt&", "operator =", "Opt&& o", "& noexcept", C(b, "p = std::move(o.p); return *this;"))]));
  m(C(b, "Opt a; cout << *a << endl; Opt c; c = std::move(a); cout << *std::move(c) << endl;"));
});
T("メ: override の & ", "子", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [b("virtual_method_def", { ret: "void", name: "f", params: "" }, [P(b, '"親"')])])); t(b("struct_extends", { name: "B", base: "A" }, [MD(b, "void", "f", "", "noexcept override", P(b, '"子"'))]));
  m(C(b, "B x; A& a = x; a.f();"));
});
T("メ: クラスの外の noexcept", "3/2 1/1/5", (b, t, m) => {
  t(b("func_noexcept_def", { ret: "int", name: "add", params: "int a, int b" }), R(b, "a + b")); t(b("template_noexcept_func", {}, [C(b, "T t = std::move(a); a = std::move(b); b = std::move(t);")]));
  t(b("struct_def", { name: "V" }, [D(b, "int", "x", "0"), b("friend_decl", { name: "add" })])); t(b("operator_noexcept_def", { ret: "bool", op: "==", params: "const V& a, const V& b" }, [R(b, "a.x == b.x")]));
  t(b("namespace_def", { name: "ns" }, [b("method_mods_def", { ret: "int", name: "five", params: "", mods: "noexcept" }, [R(b, "5")])]));
  m(C(b, "cout << add(1, 2) << endl; int p = 1, q = 2; swapValues(p, q); cout << p << \" \" << q << endl; V a, c; cout << (a == c) << endl; cout << ns::five() << endl;"));
});
T("メ: namespace の中の template", "3 2.5/4", (b, t, m) => {
  t(b("namespace_def", { name: "ns" }, [M(b, "auto", "id", "auto x", R(b, "x")), MT(b, "typename T", "T", "to", "double x", "noexcept", R(b, "static_cast<T>(x)"))]));
  m(C(b, 'cout << ns::id(3) << " " << ns::id(2.5) << endl; cout << ns::to<int>(4.5) << endl;'));
});
E("メ: && の関数を変数から", "std::move", (b, t, m) => { t(b("struct_def", { name: "A" }, [MD(b, "int", "f", "", "&&", R(b, "1"))])); m(C(b, "A a; cout << a.f();")); });
E("メ: & の関数を計算した値から", "変数に入れて", (b, t, m) => { t(b("struct_def", { name: "A" }, [MD(b, "int", "f", "", "&", R(b, "1"))])); m(C(b, "cout << A().f();")); });
E("メ: & の付いたものと付かないもの", "全部に付けて", (b, t, m) => { t(b("struct_def", { name: "A" }, [M(b, "int", "f", "", R(b, "1")), MD(b, "int", "f", "", "&&", R(b, "1"))])); m(C(b, "A a; a.f();")); });
E("メ: virtual の auto", "template にできません", (b, t, m) => { t(b("struct_def", { name: "A" }, [b("virtual_method_def", { ret: "void", name: "f", params: "auto x" }, [])])); m(C(b, "A a;")); });
E("メ: 決められない型", "決められません", (b, t, m) => { t(b("struct_def", { name: "A" }, [MT(b, "typename T", "T", "f", "", "", R(b, "T{}"))])); m(C(b, "A a; a.f();")); });
E("メ: 条件に合わない", "integral", (b, t, m) => { t(b("struct_def", { name: "A" }, [M(b, "void", "f", "integral auto x")])); m(C(b, "A a; a.f(2.5);")); });
E("メ: const から呼べない", "const なので", (b, t, m) => { t(b("struct_def", { name: "A" }, [D(b, "int", "n", "0"), M(b, "void", "f", "auto x", C(b, "n = x;"))])); m(C(b, "const A a = A(); a.f(1);")); });
E("メ: 中身が合わない", "T = string", (b, t, m) => { t(b("struct_def", { name: "A" }, [MT(b, "typename T", "int", "f", "T x", "", R(b, "x * 2"))])); m(C(b, 'A a; a.f(string("a"));')); });
E("メ: コンストラクタに &", "付けられません", (b, t, m) => { t(b("struct_def", { name: "A" }, [b("ctor_auto_def", { name: "A", params: "", mods: "& = default" })])); m(C(b, "A a;")); });
E("メ: クラスの T と同じ名前", "使えません", (b, t, m) => { t(b("template_class", { tparam: "T", name: "A" }, [pub(b, MT(b, "typename T", "void", "f", "T x", ""))])); m(C(b, "A<int> a;")); });
T("メ2: イベント: 関数を受け取るメソッド", "10 20 /30", (b, t, m) => {
  t(b("class_def", { name: "List" }, [pri(b, D(b, "vector<int>", "v", "{1, 2}")), pub(b, MT(b, "typename F", "void", "each", "F f", "const", C(b, "for (int x : v) f(x);")), MT(b, "typename F", "auto", "fold", "int init, F f", "const", C(b, "int r = init; for (int x : v) r = f(r, x); return r;")))]));
  m(C(b, 'List l; l.each([](int x) { cout << x * 10 << " "; }); cout << endl; cout << l.fold(0, [](int a, int c) { return a + c * 10; }) << endl;'));
});
T("メ2: map を使う template のクラス", "2 a/b", (b, t, m) => {
  t(b("template_class", { tparam: "K, V", name: "Dict" }, [pri(b, D(b, "map<K, V>", "d")), pub(b, MT(b, "typename U", "void", "put", "const K& k, U&& v", "", C(b, "d[k] = std::forward<U>(v);")), MT(b, "typename F", "void", "each", "F&& f", "const", C(b, "for (const auto& [k, v] : d) f(k, v);")), K(b, "V", "at", "const K& k", R(b, "d.at(k)")))]));
  m(C(b, 'Dict<int, string> d; string s = "b"; d.put(1, string("a")); d.put(2, s); int n = 0; d.each([&](int k, const string& v) { n++; }); cout << n << " " << d.at(1) << endl << d.at(2) << endl;'));
});
T("メ2: 自分を呼ぶ template のメソッド", "120/3 2 1 ", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [MT(b, "typename T", "T", "fact", "T n", "const", R(b, "n <= 1 ? 1 : n * fact(n - 1)")), MT(b, "typename T, typename... Ts", "void", "show", "T x, Ts... xs", "", C(b, 'cout << x << " "; if constexpr (sizeof...(xs) > 0) show(xs...);'))]));
  m(C(b, 'A a; cout << a.fact(5) << endl; a.show(3, 2, 1); cout << endl;'));
});
T("メ2: クラスと関数の両方が 数の決まらない型", "3 2", (b, t, m) => {
  t(b("template_pack_class", { tparam: "Ts", name: "Ev" }, [pub(b, MT(b, "typename... Us", "int", "count", "Us... us", "const", R(b, "sizeof...(Ts) + sizeof...(Us)")))]));
  m(C(b, 'Ev<int> a; Ev<int, string> c; cout << a.count(1, 2) << " " << c.count() << endl;'));
});
T("メ2: 関数のクラスを template に渡す", "7/x", (b, t, m) => {
  t(b("struct_def", { name: "Id" }, [K(b, "auto", "operator ()", "auto x", R(b, "x"))])); t(b("template_func", { tparam: "F, T", ret: "auto", name: "ap", params: "F f, T x" }, [R(b, "f(x)")]));
  m(C(b, 'cout << ap(Id(), 7) << endl << ap(Id(), string("x")) << endl;'));
});
T("メ2: ポインタ・unique_ptr・リストの要素から", "1 2 3", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [MT(b, "typename T", "T", "id", "T x", "", R(b, "x"))]));
  m(C(b, 'auto p = make_unique<A>(); vector<A> v(1); map<string, A> d; cout << p->id(1) << " " << v[0].id<int>(2) << " " << d["a"].id(3) << endl;'));
});
T("メ2: 戻り値が参照の template", "5/6", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "tuple<int, string>", "t", '{1, "a"}'), D(b, "vector<int>", "v", "{1, 2}"), MT(b, "int N", "int&", "at", "", "", R(b, "v[N]")), MT(b, "typename T", "decltype(auto)", "same", "T&& x", "", R(b, "std::forward<T>(x)"))]));
  m(C(b, "A a; a.at<1>() = 5; cout << a.v[1] << endl; int n = 1; a.same(n) = 6; cout << n << endl;"));
});
T("メ2: static の template を template のクラスの外から", "2/a", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Mk" }, [pub(b, MS(b, "typename... As", "T", "make", "As&&... as", R(b, "T(std::forward<As>(as)...)")))])); t(b("struct_def", { name: "P" }, [D(b, "int", "a"), Ct(b, "P", "int x, int y", "a(x + y)")]));
  m(C(b, 'cout << Mk<P>::make(1, 1).a << endl; cout << Mk<string>::make("a") << endl;'));
});
T("メ2: template の中から x.get<T>()", "3 3", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [MT(b, "typename T", "T", "get", "", "const", R(b, "static_cast<T>(3.7)"))])); t(b("template_class", { tparam: "T", name: "W" }, [pub(b, D(b, "T", "in"), MT(b, "typename U", "U", "get", "", "const", R(b, "in.get<U>()")))]));
  t(b("template_func", { tparam: "T", ret: "int", name: "g", params: "const T& x" }, [R(b, "x.get<int>()")]));
  m(C(b, "A a; W<A> w; cout << g(a) << \" \" << w.get<int>() << endl;"));
});
T("メ2: ムーブだけの型を渡す", "4", (b, t, m) => {
  t(b("struct_def", { name: "Own" }, [D(b, "vector<unique_ptr<int>>", "v"), MT(b, "typename T", "void", "add", "T&& x", "", C(b, "v.push_back(std::forward<T>(x));"))]));
  m(C(b, "Own o; o.add(make_unique<int>(4)); cout << *o.v[0] << endl;"));
});
T("メ2: 転送のコンストラクタ", "作る a/作る b", (b, t, m) => {
  t(b("struct_def", { name: "Nm" }, [D(b, "string", "s"), CT(b, "convertible_to<string> T", "Nm", "T&& x", "s(std::forward<T>(x))", C(b, 'cout << "作る " << s << endl;'))]));
  m(C(b, 'string q = "a"; Nm a(q); Nm c(string("b")); Nm d(a);'));
});
T("メ2: 継承して初期値を渡す", "5", (b, t, m) => {
  t(b("struct_def", { name: "Base" }, [D(b, "int", "n"), CT(b, "typename T", "Base", "T x", "n(static_cast<int>(x))")])); t(b("struct_extends", { name: "Sub", base: "Base" }, [Ct(b, "Sub", "double d", "Base(d)")]));
  m(C(b, "Sub s(5.9); cout << s.n << endl;"));
});
T("メ2: private の template・友だち", "3", (b, t, m) => {
  t(b("class_def", { name: "A" }, [pri(b, MT(b, "typename T", "T", "in", "T x", "const", R(b, "x + 1"))), pub(b, K(b, "int", "out", "", R(b, "in(2)")))])); m(C(b, "A a; cout << a.out() << endl;"));
});
T("メ2: デフォルトの引数", "3 13", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [MT(b, "typename T", "T", "add", "T x, int y = 10", "const", R(b, "x + y"))])); m(C(b, 'A a; cout << a.add(1, 2) << " " << a.add(3) << endl;'));
});
T("メ2: 待つ template のメソッド", "a b", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [MT(b, "typename T", "void", "w", "T x", "", b("wait_frame"), C(b, "cout << x << ' ';"))])); m(C(b, 'A a; a.w("a"); a.w(string("b")); cout << endl;'));
});
T("メ2: template のクラスに std の型", "2", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "L" }, [pub(b, D(b, "std::list<T>", "l"), M(b, "void", "add", "T x", C(b, "l.push_back(x);")))])); m(D(b, "L<int>", "a"), C(b, "a.add(1); a.add(2); cout << a.l.size() << endl;"));
});
T("メ2: 比べる演算子の template", "1 0", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Box" }, [pub(b, D(b, "T", "v"), Ct(b, "Box", "T x", "v(x)"), MT(b, "typename U", "bool", "operator ==", "const Box<U>& o", "const", R(b, "v == o.v")))]));
  m(C(b, 'Box<int> a(1); Box<double> c(1.0), d(2.0); cout << (a == c) << " " << (a == d) << endl;'));
});
T("メ2: [] の template", "2 b", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "vector<string>", "v", '{"a", "b"}'), MT(b, "integral I", "string&", "operator []", "I i", "", R(b, "v[static_cast<int>(i)]"))])); m(C(b, 'A a; size_t i = 1; cout << a.v.size() << " " << a[i] << endl;'));
});
T("メ2: 待つ noexcept でない関数と noexcept の再帰", "8", (b, t, m) => { t(b("func_noexcept_def", { ret: "int", name: "fib", params: "int n" }), R(b, "n < 2 ? n : fib(n - 1) + fib(n - 2)")); m(P(b, "fib(6)")); });
T("メ2: noexcept を調べる", "1 0", (b, t, m) => { t(b("func_noexcept_def", { ret: "void", name: "f", params: "" }), C(b, "int a = 1; a++;")); t(...F(b, "void", "g", "", C(b, "int a = 1; a++;"))); m(b("raw_cpp", { code: 'std::cout << noexcept(f()) << " " << noexcept(g()) << "\\n";' })); });
T("メ2: && で中身を出す for", "a b ", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Q" }, [pub(b, D(b, "vector<T>", "v"), MD(b, "vector<T>&", "all", "", "&", R(b, "v")), MD(b, "vector<T>", "all", "", "&&", R(b, "std::move(v)")), MD(b, "Q&", "add", "T x", "&", C(b, "v.push_back(x); return *this;")))]));
  m(C(b, 'Q<string> q; q.add("a").add("b"); for (auto& x : q.all()) cout << x << " "; cout << endl; auto w = std::move(q).all();'));
});
T("メ2: 組み立てる (builder)", "ab", (b, t, m) => {
  t(b("class_def", { name: "Bd" }, [pri(b, D(b, "string", "s")), pub(b, MD(b, "Bd&&", "add", "const string& x", "&&", C(b, "s += x; return std::move(*this);")), MD(b, "string", "done", "", "&&", R(b, "std::move(s)")))]));
  m(C(b, 'cout << Bd().add("a").add("b").done() << endl;'));
});
E("メ2: 使っているのに合わない template のメソッド", "Box<int>、U = string", (b, t, m) => { t(b("template_class", { tparam: "T", name: "Box" }, [pub(b, D(b, "T", "v"), MT(b, "typename U", "void", "f", "U x", "", C(b, "v = x;")))])); m(C(b, 'Box<int> a; a.f(string("x"));')); });
E("メ2: < > が多い", "個まで", (b, t, m) => { t(b("struct_def", { name: "A" }, [MT(b, "typename T", "T", "f", "T x", "", R(b, "x"))])); m(C(b, "A a; a.f<int, int>(1);")); });
E("メ2: template でないメソッドに < >", "template", (b, t, m) => { t(b("struct_def", { name: "A" }, [MT(b, "typename T", "T", "f", "T x", "", R(b, "x"))])); t(b("struct_def", { name: "B" }, [M(b, "int", "f", "int x", R(b, "x"))])); m(C(b, "B a; a.f<int>(1);")); });
E("メ2: namespace の const", "noexcept だけ", (b, t, m) => { t(b("namespace_def", { name: "ns" }, [b("method_mods_def", { ret: "int", name: "f", params: "", mods: "const" }, [R(b, "1")])])); m(P(b, "1")); });
T("メ2: void f<int>(x);", "1", (b, t, m) => { t(b("template_func", { tparam: "T", ret: "void", name: "f", params: "T x" }, [P(b, "x")])); m(C(b, "f<int>(1);")); });
T("メ2: map/transform で別の型", "3 x!", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Seq" }, [pub(b, D(b, "vector<T>", "v"), MT(b, "typename U, typename F", "Seq<U>", "map", "F f", "const", C(b, "Seq<U> r; for (const auto& x : v) r.v.push_back(f(x)); return r;")), MT(b, "typename U", "void", "eat", "Seq<U>& o", "", C(b, "for (auto& x : o.v) v.push_back(static_cast<T>(x)); o.v.clear();")))]));
  m(C(b, 'Seq<int> a; a.v = {1, 2}; auto s = a.map<string>([](int x) { return string("x!"); }); Seq<double> d; d.v = {2.5}; a.eat(d); cout << a.v.size() << " " << s.v[0] << endl;'));
});
T("メ2: 外側のクラスの template", "3 4", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Out" }, [pub(b, b("inner_struct", { name: "In" }, [D(b, "T", "v"), MT(b, "typename U", "T", "plus", "U x", "const", R(b, "v + static_cast<T>(x)"))]), D(b, "In", "i"))]));
  m(C(b, 'Out<int> a; a.i.v = 1; cout << a.i.plus(2.5) << " "; Out<double> c; c.i.v = 2.0; cout << c.i.plus(2) << endl;'));
});
T("メ2: 文字列そのまま", "a b/3", (b, t, m) => {
  t(b("struct_def", { name: "S" }, [D(b, "string", "s"), CT(b, "typename T", "S", "T x", "s(x)"), MT(b, "typename T", "void", "add", "const T& x", "", C(b, "s += x;")), MT(b, "typename T", "int", "len", "T x", "", R(b, "static_cast<int>(x.size())"))]));
  m(C(b, 'S a("a"); a.add(" b"); cout << a.s << endl; cout << a.len("abc") << endl;'));
});
T("メ2: 式で条件", "1 2", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "B" }, [pub(b, D(b, "T", "v"), MT(b, "typename U", "int", "k", "U x", "const requires (is_same_v<U, T>)", R(b, "1")), MT(b, "typename U", "int", "k", "U x", "const requires (!is_same_v<U, T>)", R(b, "2")))]));
  m(C(b, 'B<int> a; cout << a.k(1) << " " << a.k(2.5) << endl;'));
});
T("メ2: concept の中でメソッドを調べる", "1 0", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [MT(b, "typename T", "void", "put", "T x", "")])); t(b("struct_def", { name: "N" }, [D(b, "int", "n", "0")]));
  t(b("concept_def", { tparam: "T", name: "Putter", cond: "requires (T a) { a.put(1); }" }));
  m(C(b, 'cout << (Putter<A> ? 1 : 0) << " " << (Putter<N> ? 1 : 0) << endl;'));
});
T("メ2: delete した template", "1", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [M(b, "int", "f", "int x", R(b, "x")), b("method_auto_def", { ret: "int", name: "f", params: "auto x", mods: "= delete" })])); m(C(b, "A a; cout << a.f(1) << endl;"));
});
E("メ2: delete した template を呼ぶ", "= delete", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [M(b, "int", "f", "int x", R(b, "x")), b("method_auto_def", { ret: "int", name: "f", params: "auto x", mods: "= delete" })])); m(C(b, "A a; cout << a.f(1.5) << endl;"));
});
T("メ2: algorithm に渡す関数オブジェクト", "3 2 1 ", (b, t, m) => {
  t(b("struct_def", { name: "Gt" }, [K(b, "bool", "operator ()", "auto a, auto c", R(b, "a > c"))])); m(C(b, 'vector<int> v = {1, 3, 2}; sort(v.begin(), v.end(), Gt()); for (int x : v) cout << x << " "; cout << endl;'));
});
T("メ2: クラスの外の noexcept: 参照・auto・待つ", "2/3", (b, t, m) => {
  t(b("func_noexcept_def", { ret: "auto", name: "g", params: "auto x" }), R(b, "x + 1")); t(b("func_noexcept_def", { ret: "void", name: "w", params: "" }), b("wait_frame"), P(b, "3")); m(P(b, "g(1)"), C(b, "w();"));
});
T("メ2: 前の宣言どおりの A::f と noexcept", "4", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "int", "n", "4")])); t(b("func_noexcept_def", { ret: "int", name: "A::f", params: "" }), R(b, "n")); m(C(b, "A a; cout << a.f() << endl;"));
});
// ---- 1 行で書く C++: 本物の g++ と答えを比べて見つけた、違いのあった所 ----
T("1行: 数と文字の書き方", "15 3 31 A A 3", (b, _t, m) => { m(C(b, "cout << 017 << \" \" << 2. + 1 << \" \" << int('\\x1f') << \" \" << '\\x41' << \" \" << \"\\101\" << \" \" << \"ab\"s.size() + 1 << endl;")); });
T("1行: 色を付ける文字", "5", (b, _t, m) => { m(C(b, "string s = \"\\033[31m\"; cout << s.size() << endl;")); });
T("1行: 関数の中の定数で配列", "3 6 5", (b, _t, m) => { m(C(b, "const int N = 3; int a[N] = {1, 2, 3}; constexpr int M = N * 2; array<int, M> b{}; cout << a[2] << \" \" << b.size() << \" \"; { int N = 5; vector<int> v(N); cout << v.size() << endl; }")); });
T("1行: cout の設定", "1 true 1 +3", (b, _t, m) => { m(C(b, "cout << true << \" \" << boolalpha << true << noboolalpha << \" \" << true << \" \" << showpos << 3 << noshowpos << flush << endl;")); });
T("1行: ranges と views", "1 24 45 123", (b, _t, m) => { m(C(b, "vector<int> v{3, 1, 2}; ranges::sort(v); cout << v[0] << \" \"; vector<int> w{1, 2, 3, 4, 5}; for (int x : w | views::filter([](int n) { return n % 2 == 0; })) cout << x; cout << \" \"; for (int x : w | views::drop(3)) cout << x; cout << \" \"; for (int x : views::iota(1, 4)) cout << x; cout << endl;")); });
T("1行: chrono と variant", "1 1 5", (b, _t, m) => { m(C(b, "auto t0 = chrono::steady_clock::now(); auto ms = chrono::duration_cast<chrono::milliseconds>(chrono::steady_clock::now() - t0).count(); cout << (ms >= 0) << \" \"; variant<int, string> v = 5; cout << holds_alternative<int>(v) << \" \" << get<int>(v) << endl;")); });
T("1行: set と map の insert の結果", "1 0 0 1 9", (b, _t, m) => { m(C(b, "set<int> s; cout << s.insert(1).second << \" \" << s.insert(1).second << \" \"; map<string, int> m; m.insert({\"a\", 1}); auto r = m.insert({\"a\", 5}); cout << r.second << \" \" << r.first->second << \" \"; m.insert_or_assign(\"a\", 9); cout << m[\"a\"] << endl;")); });
T("1行: algorithm を増やす", "2 1 3 1 ABC", (b, _t, m) => { m(C(b, "vector<int> v{3, 1, 2}; auto [lo, hi] = minmax_element(v.begin(), v.end()); int n = 0; vector<int> g(3); generate(g.begin(), g.end(), [&n]() { return n++; }); cout << g[2] << \" \" << *lo << \" \" << *hi << \" \"; fill_n(v.begin(), 1, 1); cout << v[0]; string s = \"abc\"; transform(s.begin(), s.end(), s.begin(), ::toupper); cout << \" \" << s << endl;")); });
T("1行: format・tie・単項の +", "1-2.50 1 a 255", (b, _t, m) => { m(C(b, "cout << format(\"{}-{:.2f}\", 1, 2.5) << \" \"; tuple<int, string> t{1, \"a\"}; int a; string b; tie(a, b) = t; uint8_t u = 255; cout << a << \" \" << b << \" \" << +u << endl;")); });
T("1行: 名前のない catch と [[ ]]", "inv 3", (b, _t, m) => { m(C(b, "try { throw invalid_argument(\"x\"); } catch (const invalid_argument&) { cout << \"inv \"; } [[maybe_unused]] int x = 3; cout << x << endl;")); });
T("1行: 大きい順の map と set", "b2a1 321 2", (b, _t, m) => { m(C(b, "map<string, int, greater<string>> m{{\"a\", 1}, {\"b\", 2}}; for (auto& [k, v] : m) cout << k << v; set<int, greater<int>> s{1, 3, 2}; cout << \" \"; for (int x : s) cout << x; multiset<int, greater<>> t{1, 2, 2}; cout << \" \" << t.count(2) << endl;")); });
T("1行: int* const", "1 1", (b, _t, m) => { m(C(b, "int x = 5; int* const r = &x; *r = 1; cout << x; const int* const q = &x; cout << \" \" << *q << endl;")); });
T("1行: 引数が auto のラムダ", "3.5 ab 2/2.5 3.5 2 2.5", (b, _t, m) => { m(C(b, "auto add = [](auto a, auto b) { return a + b; }; cout << add(1, 2.5) << \" \" << add(string(\"a\"), \"b\"); auto half = [](auto x) { return x / 2; }; cout << \" \" << half(5) << \"/\" << half(5.0); auto y = half(5.0) + 1; auto inc = [](auto& x) { x += 1; }; int i = 1; double d = 1.5; inc(i); inc(d); cout << \" \" << y << \" \" << i << \" \" << d << endl;")); });
T("1行: 関数の中の struct", "b0.5 a1.5 3.5 7 9", (b, _t, m) => { m(C(b, "struct P { double x; string name; }; vector<P> v; v.push_back({1.5, \"a\"}); v.push_back(P{0.5, \"b\"}); sort(v.begin(), v.end(), [](const P& a, const P& b) { return a.x < b.x; }); for (const auto& p : v) cout << p.name << p.x << \" \"; P p{2.5, \"z\"}; auto y = p.x + 1; cout << y << \" \"; struct Q { int n = 1; int sum(int k) const { return n + k; } } q; cout << q.sum(6) << \" \"; class C { public: C(int v) : v_(v) {} int get() const { return v_; } private: int v_; }; C c(9); cout << c.get() << endl;")); });
T("1行: 関数の中の enum", "50G 11b", (b, _t, m) => { m(C(b, "enum Color { Red, Green = 5 }; Color c = Green; cout << c << Red; if (c == Green) cout << \"G \"; enum class S { A, B }; S s = S::B; cout << (s == S::B) << (int)s; switch (s) { case S::A: cout << \"a\" << endl; break; case S::B: cout << \"b\" << endl; break; }")); });
T("1行: 関数の中の using と typedef", "5 2 7", (b, _t, m) => { m(C(b, "using namespace std; using ll = long long; ll x = 5; typedef vector<int> vi; vi v{1, 2}; vector<vi> g(2, vi(3, 7)); cout << x << \" \" << v.size() << \" \" << g[1][2] << endl;")); });
T("1行: こまかい書き方", "7 b 2 abcdexx 5 3 0516", (b, _t, m) => { m(C(b, "vector<int> v{1, 2, 3}; v.insert(v.end(), {4, 5}); v.insert(v.end(), v.begin(), v.begin() + 2); cout << v.size(); vector<string> w; w.insert(w.begin(), {\"a\", \"b\"}); cout << \" \" << w[1]; vector<int> u{1, 2, 2, 3}; erase(u, 2); cout << \" \" << u.size(); string s = \"abc\"; s.append(\"de\").append(2, 'x'); cout << \" \" << s; int a; tie(a, ignore) = make_tuple(5, 6); cout << \" \" << a << \" \" << __builtin_popcount(7) << \" \"; for (int i = 0; auto x : {5, 6}) cout << i++ << x; cout << endl;")); });
T("1行: 関数の中の型は、その関数の中だけ", "1 z", (b, t, m) => {
  t(...F(b, "int", "f", "", C(b, "struct A { int x; }; A a{1};"), R(b, "a.x"))); t(...F(b, "string", "g", "", C(b, 'struct A { string x; }; A a{"z"};'), R(b, "a.x"))); m(C(b, 'cout << f() << " " << g() << endl;'));
});
E("1行: 別の関数の中の型は使えない", "A", (b, t, m) => { t(...F(b, "void", "f", "", C(b, "struct A { int x; };"))); m(C(b, "A a{1};")); });
T("型の欄に、大きい順の map と int* const", "b 1", (b, _t, m) => { m(D(b, "map<string, int, greater<string>>", "k", '{{"a", 1}, {"b", 2}}'), D(b, "int", "x", "1"), D(b, "int* const", "p", "&x"), C(b, 'cout << k.begin()->first << " " << *p << endl;')); });
E("1行: 8 進数に 8 や 9", "8 進数", (b, _t, m) => { m(P(b, "089")); });
E("1行: 大きすぎる文字の番号", "まで。日本語", (b, _t, m) => { m(P(b, "\"\\xff\"")); });
// ---- 勉強でよく書く形を、本物の g++ と比べて見つけたもの ----
T("比べて: for (auto [a, b] : v) は写し、auto& は元のもの", "02041 9 a9 7", (b, _t, m) => { m(C(b, "vector<pair<int, int>> v{{1, 2}, {3, 4}}; for (auto [a, b] : v) { a = 0; cout << a << b; } cout << v[0].first << \" \"; for (auto& [a, b] : v) a = 9; cout << v[1].first; map<string, int> m{{\"a\", 1}}; cout << \" \"; for (auto [k, x] : m) { x = 9; cout << k << x; } for (auto& [k, x] : m) x += 6; cout << \" \" << m[\"a\"] << endl;")); });
T("比べて: 3 つ以上や構造体を [ ] で取り出す", "014 5 a6", (b, _t, m) => { m(C(b, "vector<tuple<int, int, int>> e{{0, 1, 4}}; for (auto [a, b, w] : e) cout << a << b << w; for (auto& [a, b, w] : e) w++; cout << \" \" << get<2>(e[0]) << \" \"; struct P { string n; int s; }; vector<P> v{{\"a\", 3}}; for (auto& [n, s] : v) s *= 2; for (const auto& [n, s] : v) cout << n << s; cout << endl;")); });
T("比べて: for (auto [i, j] = …; …)", "46", (b, _t, m) => { m(C(b, "for (auto [i, j] = make_pair(0, 10); i < j; i++, j--) if (i == 4) cout << i << j << endl;")); });
T("比べて: ポインタのリストを for で回す", "1020 1", (b, _t, m) => { m(C(b, "int x = 1, y = 2; vector<int*> v{&x, &y}; for (int* p : v) *p *= 10; for (auto* p : v) cout << *p; x = 1; for (int*& p : v) p = &x; cout << \" \" << *v[1] << endl;")); });
T("比べて: 関数の中のクラスの継承", "1~A10~B~A 4", (b, _t, m) => { m(C(b, "struct A { int v = 1; virtual int f() { return v; } virtual ~A() { cout << \"~A\"; } }; struct B : A { int x = 4; int f() override { return v * 10; } ~B() { cout << \"~B\"; } }; A* a[2] = {new A, new B}; for (A* p : a) { cout << p->f(); delete p; } B b; A* q = &b; if (B* r = dynamic_cast<B*>(q)) cout << \" \" << r->x << endl; exit(0);")); });
T("比べて: new 型[ ]{ }・pair{ }・添字に bool", "2 5 3.5 2 1", (b, _t, m) => { m(C(b, "int* a = new int[3]{1, 2, 3}; cout << a[1]; delete[] a; int* c = new int[]{4, 5}; cout << \" \" << c[1]; delete[] c; pair p{1, 2.5}; cout << \" \" << p.first + p.second; int d[] = {1, 2}; bool t = true; cout << \" \" << d[t]; time_t z = 0; cout << \" \" << (time(nullptr) > z) << endl;")); });
T("比べて: 消した個数・stoi の n 進数", "102 101 31 10 122", (b, _t, m) => { m(C(b, "set<int> s{1, 5, 9}; cout << s.erase(5) << s.erase(7) << s.size() << \" \"; map<string, int> m{{\"a\", 1}, {\"b\", 2}}; cout << m.erase(\"a\") << m.erase(\"z\") << m.size() << \" \" << stoi(\"0x1F\", nullptr, 16) << \" \" << stoi(\"1010\", nullptr, 2) << \" \"; size_t p = 0; cout << stoi(\"12ab\", &p) << p << endl;")); });
T("比べて: 1 列に並べた 2 次元の配列・文字の配列の並び", "436 dec 7", (b, _t, m) => { m(C(b, "int a[2][3] = {1, 2, 3, 4, 5, 6}; cout << a[1][0] << a[0][2] << a[1][2]; char w[2][4] = {\"abc\", \"de\"}; cout << \" \" << w[1] << w[0][2]; int g[3][3] = {}; int k = 0; for (auto& row : g) for (auto& c : row) c = k++; cout << \" \" << g[2][1] << endl;")); });
T("比べて: 型を省いた vector・auto*", "44 4 b 26 9", (b, _t, m) => { m(C(b, "vector v{1, 2, 3}; v.push_back(4); cout << v.size() << v[3] << \" \"; vector w = {1.5, 2.5}; cout << w[0] + w[1] << \" \"; vector c{'a', 'b'}; cout << c[1] << \" \"; int a[2] = {1, 2}, x = 5; auto* p = a; auto *q = &x; *q = 6; cout << p[1] << x << \" \"; vector<int*> ps{&x}; for (auto* i : ps) *i = 9; cout << x << endl;")); });
E("比べて: 長すぎる文字を入れた文字の配列", "は char[3] に入りません", (b, _t, m) => { m(C(b, "char w[2][3] = {\"abc\"};")); });
T("比べて: 型を書いた範囲 for", "1.5 97 98 1.5 xy! xy 34", (b, _t, m) => { m(C(b, "vector<int> v{3}; for (double x : v) cout << x / 2 << \" \"; vector<char> c{'a', 'b'}; for (int x : c) cout << x << \" \"; array<int, 1> a{3}; for (float x : a) cout << x / 2 << \" \"; vector<string> w{\"xy\"}; for (string t : w) { t += \"!\"; cout << t << \" \"; } for (const string& t : w) cout << t << \" \"; for (int& x : v) x++; for (long long x : v) cout << 3 << x << endl;")); });
T("比べて: 範囲 for の中で、リストの中身を書きかえる", "1 100 104 127 4 2", (b, _t, m) => { m(C(b, "vector<int> v{1, 2, 3}; for (int x : v) { v[1] = 100; v[2] += x; cout << x << \" \"; } array<int, 3> a{1, 2, 3}; for (int x : a) { a[2] = 7; cout << x; } vector<int> w{1, 2}; for (int x : w) if (w.size() < 4) w.push_back(x); cout << \" \" << w.size(); vector<shared_ptr<int>> p{make_shared<int>(3)}; for (auto q : p) cout << \" \" << q.use_count(); cout << endl;")); });
T("比べて: 文字列の終わりの '\\0'", "abc 3 1 1", (b, _t, m) => { m(C(b, "string s = \"abc\"; int n = 0; while (s[n]) cout << s[n++]; cout << \" \" << n << \" \" << (s[s.size()] == '\\0') << \" \"; string e; cout << (e[0] == 0) << endl;")); });
T("比べて: 文字を throw して、const char* と string で受ける", "c:bad s:one s:two!", (b, _t, m) => { m(C(b, "try { throw \"bad\"; } catch (const char* e) { cout << \"c:\" << e; } try { throw string(\"one\"); } catch (const char* e) { cout << \"x\"; } catch (const string& e) { cout << \" s:\" << e; } try { throw string(\"two\"); } catch (string e) { e += \"!\"; cout << \" s:\" << e << endl; }")); });
T("比べて: virtual のあるクラスのムーブ", "3 1 3", (b, _t, m) => { m(C(b, "struct A { unique_ptr<int> p; virtual int f() { return *p; } }; A a; a.p = make_unique<int>(3); A b = move(a); cout << b.f() << \" \" << (a.p == nullptr); vector<A> v; v.push_back(move(b)); cout << \" \" << v[0].f() << endl;")); });
T("比べて: 引数なしで作れないクラスを、変数に持つ", "4 5", (b, _t, m) => { m(C(b, "struct M { int k; M(int k) : k(k) {} }; struct W { M m; int z; W() : m(4), z(5) {} }; W w; cout << w.m.k << \" \" << w.z << endl;")); });
T("比べて: 親クラスの関数と変数を A:: で使う", "BA 16 8", (b, _t, m) => { m(C(b, "struct A { int hp = 5; virtual string f() { return \"A\"; } virtual int calc(int k) const { return hp + k; } void hit(int n) { hp += n; } }; struct B : A { string f() override { return \"B\" + A::f(); } int calc(int k) const override { return A::calc(k) * 2; } void hit(int n) { A::hit(n); A::hp++; } }; B b; A* a = &b; cout << a->f() << \" \" << a->calc(3); b.hit(2); cout << \" \" << b.hp << endl;")); });
T("比べて: 後ろに付ける operator++(int)", "2 0 2 53", (b, _t, m) => { m(C(b, "struct C { int v = 0; C& operator++() { ++v; return *this; } C operator++(int) { C t = *this; ++v; return t; } }; C a; C b = a++; C c = ++a; cout << a.v << \" \" << b.v << \" \" << c.v << \" \"; struct D { int v = 1; D operator++(int) { D t = *this; v += 2; return t; } }; D d; d++; cout << d.v + 2 << d.v << endl;")); });
T("比べて: [*this] は、そのときの写し", "1 9", (b, _t, m) => { m(C(b, "struct T { int n = 1; auto g() { return [*this] { return n; }; } auto h() { return [this] { return n; }; } }; T t; auto a = t.g(); auto b = t.h(); t.n = 9; cout << a() << \" \" << b() << endl;")); });
T("比べて: !(cin >> x) は、読めなかったら", "ok12 bad0 abc 1 4", (b, _t, m) => { m(C(b, "istringstream in(\"12 abc\"); int a = 7, b = 3; if (!(in >> a)) { cout << \"bad\" << a; } else { cout << \"ok\" << a << \" \"; } if (!(in >> b)) { cout << \"bad\" << b << \" \"; in.clear(); string t; in >> t; cout << t << \" \"; } istringstream s2(\"4 5\"); int c = 0; cout << (s2 >> c).good() << \" \" << c << endl;")); });
T("待つ関数を cout << でつなぐ・引数なしで作れないクラスを返す", "01122 46", (b, t, m) => {
  t(D(b, "int", "c", "0"));
  t(b("struct_def", { name: "M" }, [D(b, "int", "k"), Ct(b, "M", "int k", "k(k)")]));
  t(b("func_def", { ret: "int", name: "inc", params: "" }), C(b, "c++;"), b("wait_frame"), C(b, "return c;"));
  t(b("func_def", { ret: "M", name: "mk", params: "int k" }), b("wait_frame"), C(b, "return M(k + 1);"));
  m(C(b, "cout << c << inc() << c << inc() << c << \" \"; M a = mk(3); cout << a.k << mk(5).k << endl;"));
});
// クラスはブロックで作る (cpp_line の中の struct は、そのまま C++ に出るので、変換のテストにならない)
T("比べて: (++p)->v と (++p)[0] と -(--x)", "5 15 1 -1 5 9 6", (b, t, m) => {
  t(b("struct_def", { name: "Q" }, [D(b, "int", "v"), b("method_def", { ret: "int", name: "g", params: "" }, [C(b, "return v;")])]));
  m(C(b, "int a[4] = {1, 5, 9, 3}; int* p = a; cout << (++p)[0]; cout << \" \" << a[0] << a[1] << \" \" << (p - a); int x = 2; cout << \" \" << -(--x); Q qs[2] = {{4}, {5}}; Q* w = qs; cout << \" \" << (++w)->v; map<int, int> k{{1, 7}, {2, 9}}; auto j = k.begin(); cout << \" \" << (++j)->second; Q one{6}; cout << \" \" << (&one)->g() << endl;"));
});
T("比べて: 変数の名前が len・on・set", "34 1 7 7", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "int", "len", "3"), D(b, "int", "size", "4"), D(b, "bool", "on", "true"), D(b, "int", "set", "7"), b("method_def", { ret: "int", name: "sum", params: "" }, [C(b, "return len + on;")])]));
  m(C(b, "A a; cout << a.len << a.size << \" \" << a.on << \" \"; a.len = 6; cout << a.sum() << \" \" << a.set << endl;"));
});
T("比べて: : v{1, 2} は中身を並べる", "2 2 4 ab 7 5 y 1", (b, t, m) => {
  t(b("struct_def", { name: "A" }, [D(b, "vector<int>", "v"), D(b, "vector<int>", "w"), D(b, "set<int>", "s"), D(b, "string", "t"), D(b, "array<int, 2>", "z"), D(b, "int", "c[2]"), D(b, "vector<string>", "n"), D(b, "vector<int>", "o"),
    Ct(b, "A", "int q", "v{q, q + 1}, w(2, q), s{3, 1, q, 9}, t{\"ab\"}, z{q, q + 2}, c{q, 9}, n{\"x\", \"y\"}, o{q}")]));
  m(C(b, "A a(5); cout << a.v.size() << \" \" << a.w.size() << \" \" << a.s.size() << \" \" << a.t << \" \" << a.z[1] << \" \" << a.c[0] << \" \" << a.n[1] << \" \" << a.o.size() << endl;"));
});
T("比べて: S{f(1), f(2)} は、左から順に計算する", "12 5", (b, t, m) => {
  t(b("struct_def", { name: "S" }, [D(b, "int", "a"), D(b, "int", "b"), Ct(b, "S", "int a, int b", "a(a), b(b)")]));
  m(C(b, "int c = 0; auto f = [&](int x) { c = c * 10 + x; return x; }; S s{f(1), f(2)}; cout << c << \" \"; int* r = &s.a; *r = 5; (*r)++; (*r)--; cout << s.a << endl;"));
});
T("比べて: 次の行が (*p) で始まっても、つながらない", "45", (b, t, m) => {
  t(b("struct_def", { name: "Q" }, [D(b, "int", "v")]));
  m(C(b, "Q q{4}; Q* p = &q; int y = q.v; (*p).v++; cout << y << q.v << endl;"));
});
T("比べて: 親が template のときの Sh<int>::area()", "8", (b, t, m) => {
  t(b("template_class", { tparam: "T", name: "Sh" }, [b("class_public", {}, [D(b, "T", "k"), Ct(b, "Sh", "T k", "k(k)"), b("virtual_const_def", { ret: "T", name: "area", params: "" }, [C(b, "return k;")])])]));
  t(b("class_extends", { name: "Sq", base: "Sh<int>" }, [b("class_public", {}, [Ct(b, "Sq", "int a", "Sh<int>(a)"), b("override_const_def", { ret: "int", name: "area", params: "" }, [C(b, "return Sh<int>::area() * 4;")])])]));
  m(C(b, "Sq s(2); cout << s.area() << endl;"));
});
// ---- template の、クラスの外の演算子 ----
const O = (b: any, tparam: string, ret: string, op: string, params: string, ...body: any[]) => b("template_operator_def", { tparam, ret, op, params }, body);
const box = (b: any, ...more: any[]) => b("template_class", { tparam: "T", name: "Box" }, [pub(b, D(b, "T", "v"), Ct(b, "Box", "T x", "v(x)")), ...more]);
T("外演算子: cout <<", "[5]/[あ][2.5]", (b, t, m) => {
  t(box(b)); t(O(b, "typename T", "ostream&", "<<", "ostream& os, const Box<T>& b", R(b, 'os << "[" << b.v << "]"')));
  m(C(b, 'Box<int> a(5); Box<string> s("あ"); Box<double> d(2.5); cout << a << endl; cout << s << d << endl;'));
}, ["template <typename T> std::ostream& operator<<(std::ostream& os, const Box<T>& b)"]);
T("外演算子: 計算と比べるもの", "7 ab 1 0 1 -3 12", (b, t, m) => {
  t(box(b));
  t(O(b, "typename T", "Box<T>", "+", "const Box<T>& a, const Box<T>& b", R(b, "Box<T>(a.v + b.v)"))); t(O(b, "typename T", "bool", "==", "const Box<T>& a, const Box<T>& b", R(b, "a.v == b.v")));
  t(O(b, "typename T", "bool", "<", "const Box<T>& a, const Box<T>& b", R(b, "a.v < b.v"))); t(O(b, "typename T", "Box<T>", "-", "const Box<T>& a", R(b, "Box<T>(-a.v)"))); t(O(b, "typename T", "Box<T>", "*", "T k, const Box<T>& a", R(b, "Box<T>(k * a.v)")));
  m(C(b, 'Box<int> a(3), c(4); Box<string> s("a"), u("b"); cout << (a + c).v << " " << (s + u).v << " " << (a == a) << " " << (a == c) << " " << (a < c) << " " << (-a).v << " " << (3 * c).v << endl;'));
});
T("外演算子: += と sort", "6 1 2 3", (b, t, m) => {
  t(box(b)); t(O(b, "typename T", "Box<T>&", "+=", "Box<T>& a, const Box<T>& b", C(b, "a.v += b.v;"), R(b, "a"))); t(O(b, "typename T", "bool", "<", "const Box<T>& a, const Box<T>& b", R(b, "a.v < b.v")));
  m(C(b, "Box<int> a(2); a += Box<int>(4); cout << a.v; vector<Box<int>> l{Box<int>(3), Box<int>(1), Box<int>(2)}; sort(l.begin(), l.end()); for (const auto& x : l) cout << \" \" << x.v; cout << endl;"));
});
T("外演算子: 型が 2 つ・整数・private と friend", "(1, x) 6 <9>", (b, t, m) => {
  t(b("template_class", { tparam: "A, typename B", name: "Two" }, [pub(b, D(b, "A", "a"), D(b, "B", "b"), Ct(b, "Two", "A a, B b", "a(a), b(b)"))]));
  t(O(b, "typename A, typename B", "ostream&", "<<", "ostream& os, const Two<A, B>& p", R(b, 'os << "(" << p.a << ", " << p.b << ")"')));
  t(b("template_class", { tparam: "T, int N", name: "Arr" }, [pub(b, D(b, "T", "d", "0"))])); t(O(b, "typename T, int N", "int", "*", "const Arr<T, N>& a, int k", R(b, "N * k")));
  t(b("template_class", { tparam: "T", name: "Sec" }, [b("friend_decl", { name: "operator <<" }), pri(b, D(b, "T", "v")), pub(b, Ct(b, "Sec", "T x", "v(x)"))])); t(O(b, "typename T", "ostream&", "<<", "ostream& os, const Sec<T>& s", R(b, 'os << "<" << s.v << ">"')));
  m(C(b, 'Two<int, string> p(1, "x"); Arr<int, 3> r; Sec<int> s(9); cout << p << " " << r * 2 << " " << s << endl;'));
});
T("外演算子: 条件・型で変わる中身・リスト", "整数 1 / 文字 a / 1 2 3", (b, t, m) => {
  t(box(b)); t(O(b, "typename T", "ostream&", "<<", "ostream& os, const Box<T>& b", b("if_constexpr", { cond: "is_same_v<T, int>" }, [C(b, 'os << "整数 ";')]), b("if_constexpr", { cond: "!is_same_v<T, int>" }, [C(b, 'os << "文字 ";')]), R(b, "os << b.v")));
  t(O(b, "typename T", "ostream&", "<<", "ostream& os, const vector<T>& l", C(b, 'for (size_t i = 0; i < l.size(); i++) { if (i) os << " "; os << l[i]; }'), R(b, "os")));
  m(C(b, 'vector<int> l{1, 2, 3}; cout << Box<int>(1) << " / " << Box<string>("a") << " / " << l << endl;'));
});
T("外演算子: ふつうの演算子のほうを先に使う", "int だけ/何でも", (b, t, m) => {
  t(box(b)); t(O(b, "typename T", "string", "+", "const Box<T>& a, int k", R(b, '"何でも"'))); t(b("operator_def", { ret: "string", op: "+", params: "const Box<int>& a, int k" }, [R(b, '"int だけ"')]));
  m(C(b, "cout << Box<int>(1) + 1 << endl << Box<double>(1) + 1 << endl;"));
});
T("外演算子: 使っていない", "1", (b, t, m) => { t(box(b)); t(O(b, "typename T", "ostream&", "<<", "ostream& os, const Box<T>& b", R(b, "os << b.v"))); m(P(b, "1")); });
T("外演算子: リストや文字列に作ったもの", "1 2 3/ababab/4 6/<1:あ>", (b, t, m) => {
  t(b("operator_def", { ret: "ostream&", op: "<<", params: "ostream& os, const vector<int>& l" }, [C(b, 'for (size_t i = 0; i < l.size(); i++) { if (i) os << " "; os << l[i]; }'), R(b, "os")]));
  t(b("operator_def", { ret: "string", op: "*", params: "const string& s, int n" }, [C(b, "string r; for (int i = 0; i < n; i++) r += s;"), R(b, "r")]));
  t(b("operator_def", { ret: "vector<int>", op: "+", params: "const vector<int>& a, const vector<int>& c" }, [C(b, "vector<int> r = a; for (size_t i = 0; i < r.size(); i++) r[i] += c[i];"), R(b, "r")]));
  t(O(b, "typename A, typename B", "ostream&", "<<", "ostream& os, const pair<A, B>& p", R(b, 'os << "<" << p.first << ":" << p.second << ">"')));
  m(C(b, 'vector<int> l{1, 2, 3}; cout << l << endl; string s = "ab"; cout << s * 3 << endl; cout << vector<int>{1, 2} + vector<int>{3, 4} << endl; cout << pair<int, string>(1, "あ") << endl;'));
});
T("外演算子: enum・リストの += と >>", "赤 [5, 6] 1:5 1:6 /7", (b, t, m) => {
  t(b("enum_def", { name: "Color", members: "Red, Blue" }));
  t(b("operator_def", { ret: "ostream&", op: "<<", params: "ostream& os, Color c" }, [R(b, 'os << (c == Color::Red ? "赤" : "青")')]));
  t(b("operator_def", { ret: "vector<int>&", op: "+=", params: "vector<int>& a, int k" }, [C(b, "a.push_back(k);"), R(b, "a")]));
  t(O(b, "typename T", "istream&", ">>", "istream& is, vector<T>& l", C(b, "T x; is >> x; l.push_back(x);"), R(b, "is")));
  m(C(b, 'Color c = Color::Red; vector<int> v; v += 5; v += 6; cout << c << " " << v << " "; for (int x : v) cout << 1 << ":" << x << " "; cout << endl; stringstream ss("7"); vector<int> w; ss >> w; cout << w[0] << endl;'));
});
T("外演算子: += を作った型と、+ だけの型", "3 7 5 65", (b, t, m) => {
  for (const n of ["A", "B"]) t(b("struct_def", { name: n }, [D(b, "int", "x", "0")]));
  t(b("operator_def", { ret: "A&", op: "+=", params: "A& a, const A& c" }, [C(b, "a.x += c.x;"), R(b, "a")])); t(b("operator_def", { ret: "B", op: "+", params: "const B& a, const B& c" }, [R(b, "B{a.x + c.x}")]));
  t(box(b)); t(O(b, "typename T", "Box<T>", "+", "const Box<T>& a, const Box<T>& c", R(b, "Box<T>(a.v + c.v)")));
  m(C(b, "A a{1}; a += A{2}; B c{3}; c += B{4}; Box<int> d(2); d += Box<int>(3); A e{1}, f{1}; e += (f += A{4}); cout << a.x << \" \" << c.x << \" \" << d.v << \" \" << e.x << f.x << endl;"));
});
E("外演算子: 型が合わない", "", (b, t, m) => { t(box(b)); t(O(b, "typename T", "Box<T>", "+", "const Box<T>& a, const Box<T>& b", R(b, "Box<T>(a.v + b.v)"))); m(C(b, "Box<int> a(1); Box<double> c(2); cout << (a + c).v << endl;")); });
E("外演算子: 中身の間違い", "T = ", (b, t, m) => { t(box(b)); t(O(b, "typename T", "Box<T>", "+", "const Box<T>& a, const Box<T>& b", R(b, "Box<T>(a.v * b.v)"))); m(C(b, 'Box<string> a("1"); cout << (a + a).v << endl;')); });
E("外演算子: [] はクラスの中", "クラスの中に", (b, t, m) => { t(box(b)); t(O(b, "typename T", "T", "[]", "Box<T>& b, int i", R(b, "b.v"))); m(P(b, "1")); });
E("外演算子: 引数の数", "「左, 右」の2つ", (b, t, m) => { t(box(b)); t(O(b, "typename T", "T", "/", "Box<T>& b", R(b, "b.v"))); m(P(b, "1")); });
// ---- 自動の型変換・explicit・範囲 for・mutable・-> ・<=>・並べ方のクラス (動くほうは tests/book.ts にも) ----
const Yen = (b: any, name = "Yen") => b("class_def", { name: "Yen" }, [pri(b, D(b, "int", "n", "0")), pub(b, b("ctor_init_def", { name, params: "int x", inits: "n(x)" }), K(b, "int", "get", "", R(b, "n")))]);
T("自動の型変換: explicit でも、はっきり書けば作れる", "5 6 7", (b, t, m) => { t(Yen(b, "explicit Yen")); m(C(b, 'Yen a(5); auto c = Yen(6); auto d = static_cast<Yen>(7); cout << a.get() << " " << c.get() << " " << d.get() << endl;')); }, ["explicit Yen(int x)"]);
E("自動の型変換: explicit なら、入れられない", "入れられません", (b, t, m) => { t(Yen(b, "explicit Yen")); m(C(b, "Yen a = 5;")); });
E("自動の型変換: 型が合わない", "入れられません", (b, t, m) => { t(Yen(b)); m(C(b, 'Yen a = "abc";')); });
E("自動の型変換: 2 回はつながらない", "渡されています", (b, t, m) => { t(Yen(b)); t(b("struct_def", { name: "Bag" }, [D(b, "Yen", "y", "0"), b("ctor_init_def", { name: "Bag", params: "Yen a", inits: "y(a)" })])); t(...F(b, "void", "f", "Bag b")); m(C(b, "f(5);")); });
E("自動の型変換: メソッドの演算子の左は、変わらない", "使えません", (b, t, m) => { t(b("struct_def", { name: "Yen" }, [D(b, "int", "n", "0"), b("ctor_init_def", { name: "Yen", params: "int x", inits: "n(x)" }), K(b, "Yen", "operator +", "const Yen& o", R(b, "Yen(n + o.n)"))])); m(C(b, "Yen a = 1; Yen c = 1 + a;")); });
E("自動の型変換: 変えられる参照には、渡せない", "渡", (b, t, m) => { t(Yen(b)); t(...F(b, "void", "f", "Yen& y")); m(C(b, "f(5);")); });
T("自動の型変換: 同じ型を受け取る関数を先に選ぶ", "int double Yen", (b, t, m) => {
  t(Yen(b)); for (const [ty, n] of [["Yen", "Yen"], ["double", "double"]]) t(...F(b, "string", "f", `${ty} x`, R(b, `"${n}"`))); t(...F(b, "string", "f", "int x", R(b, '"int"')));
  m(C(b, 'Yen y = 3; cout << f(1) << " " << f(1.5) << " " << f(y) << endl;'));
});
T("template のコンストラクタの explicit", "3", (b, t, m) => { t(b("struct_def", { name: "A" }, [D(b, "int", "n", "0"), b("ctor_tmpl_def", { tparam: "typename T", name: "explicit A", params: "T x", inits: "n(static_cast<int>(x))" })])); m(C(b, "A a(3.5); cout << a.n << endl;")); }, ["explicit A(T x)"]);
T("mutable: const のメソッドの中で数える", "2", (b, t, m) => { t(b("class_def", { name: "A" }, [pri(b, D(b, "mutable int", "n", "0")), pub(b, K(b, "int", "hit", "", C(b, "n++;"), R(b, "n")))])); m(C(b, "const A a; a.hit(); cout << a.hit() << endl;")); }, ["mutable int n"]);
E("mutable: const と一緒には書けない", "mutable は", (b, t, m) => { t(b("struct_def", { name: "A" }, [D(b, "mutable const int", "n", "0")])); m(P(b, "1")); });
const Up = (b: any, it: any[], end = "It{3}") => b("class_def", { name: "Up" }, [pub(b, b("inner_struct", { name: "It" }, [D(b, "int", "v", "0"), ...it]), K(b, "It", "begin", "", R(b, "It{0}")), K(b, "It", "end", "", R(b, end)))]);
const step = (b: any) => M(b, "It&", "operator ++", "", C(b, "v++;"), R(b, "*this")), eq = (b: any) => K(b, "bool", "operator ==", "const It& o", R(b, "v == o.v")), star = (b: any) => K(b, "int", "operator *", "", R(b, "v"));
T("範囲 for: == だけを作ったイテレータ", "0 1 2 ", (b, t, m) => { t(Up(b, [star(b), step(b), eq(b)])); m(C(b, 'for (int x : Up()) cout << x << " "; cout << endl;')); });
E("範囲 for: 比べられない", "operator !=", (b, t, m) => { t(Up(b, [star(b), step(b)])); m(C(b, "for (int x : Up()) cout << x;")); });
E("範囲 for: 進められない", "operator ++", (b, t, m) => { t(Up(b, [star(b), eq(b)])); m(C(b, "for (int x : Up()) cout << x;")); });
E("範囲 for: 中身を取り出せない", "operator *", (b, t, m) => { t(Up(b, [step(b), eq(b)])); m(C(b, "for (int x : Up()) cout << x;")); });
E("範囲 for: begin() のないクラス", "begin() と end()", (b, t, m) => { t(Yen(b)); m(C(b, "Yen y = 1; for (int x : y) cout << x;")); });
E("-> を作っていないクラス", "operator ->", (b, t, m) => { t(Yen(b)); m(C(b, "Yen y = 1; cout << y->get();")); });
T("(*p).x と p->x: * だけを作ったクラス", "4 4", (b, t, m) => { t(b("struct_def", { name: "V" }, [D(b, "int", "x", "4"), K(b, "int", "get", "", R(b, "x"))])); t(b("struct_def", { name: "P" }, [D(b, "V", "v"), M(b, "V&", "operator *", "", R(b, "v"))])); m(C(b, 'P p; cout << (*p).x << " " << (*p).get() << endl;')); });
T("<=>: 数・文字・小数・リスト", "1 1 1 1 0", (b, _t, m) => m(C(b, 'string a = "a", c = "b"; vector<int> v{1, 2}, w{1, 3}; auto r = 3 <=> 5; cout << (r < 0) << " " << ((a <=> c) < 0) << " " << ((2.5 <=> 1.5) > 0) << " " << ((v <=> w) < 0) << " " << ((1 <=> 1) != 0) << endl;')));
T("とても大きい整数", "18446744073709551615 9223372036854775807 -9223372036854775807 9007199254740993 18446744073709551615", (b, _t, m) => m(C(b, 'cout << 18446744073709551615ULL << " " << 9223372036854775807 << " " << -9223372036854775807 << " " << 9007199254740993LL << " " << 0xFFFFFFFFFFFFFFFF << endl;')));
E("大きすぎる整数", "大きすぎます", (b, _t, m) => m(C(b, "cout << 18446744073709551616ULL;")));
E("ULL の要る整数", "ULL", (b, _t, m) => m(C(b, "cout << 9223372036854775808;")));
E("並べ方のクラス: operator () がない", "operator ()", (b, t, m) => { t(b("struct_def", { name: "Cmp" }, [D(b, "int", "k", "0")])); m(C(b, "set<int, Cmp> s;")); });
E("並べ方のクラス: const を忘れた", "const を忘れずに", (b, t, m) => { t(b("struct_def", { name: "Cmp" }, [M(b, "bool", "operator ()", "int a, int c", R(b, "a > c"))])); m(C(b, "set<int, Cmp> s;")); });
E("ハッシュ: == がない", "operator ==", (b, t, m) => { t(b("struct_def", { name: "Pt" }, [D(b, "int", "x", "0")])); t(b("struct_def", { name: "H" }, [K(b, "size_t", "operator ()", "const Pt& p", R(b, "p.x"))])); m(C(b, "unordered_set<Pt, H> s;")); });
T("tie: const の変数は、比べるだけなら渡せる", "1", (b, t, m) => { t(...F(b, "bool", "less2", "const int& a, const int& c", R(b, "tie(a, c) < tie(c, a)"))); m(C(b, "cout << less2(1, 2) << endl;")); });
E("tie: const の変数には、入れられない", "tie()", (b, _t, m) => m(C(b, "const int a = 1; int c = 0; tie(a, c) = make_pair(1, 2);")));
// ---- initializer_list のコンストラクタ・クラスの中の定数 など (動くほうは tests/book.ts にも) ----
const Il = (b: any, ex = "", ty = "int") => b("struct_def", { name: "Il" }, [D(b, "vector<int>", "v"), D(b, "string", "how"), b("ctor_init_def", { name: `${ex}Il`, params: `initializer_list<${ty}> l`, inits: "v(l.begin(), l.end()), how(\"並び\")" }), b("ctor_init_def", { name: `${ex}Il`, params: "int n", inits: 'v(n), how("数")' })]);
T("initializer_list: { } は並び、( ) は数", "1並び 3数 2並び 0並び", (b, t, m) => { t(Il(b)); m(C(b, 'Il a{3}, c(3); Il d = {1, 2}; Il e({}); cout << a.v.size() << a.how << " " << c.v.size() << c.how << " " << d.v.size() << d.how << " " << e.v.size() << e.how << endl;')); });
E("initializer_list: 型の合わない中身", "", (b, t, m) => { t(Il(b)); m(C(b, 'Il a{1, "x"};')); });
E("initializer_list: private なら作れない", "private", (b, t, m) => { t(b("class_def", { name: "A" }, [pri(b, b("ctor_def", { name: "A", params: "initializer_list<int> l" }))])); m(C(b, "A a{1, 2};")); });
T("クラスの中の const の数を、配列の大きさに使う", "8 6", (b, t, m) => { t(b("struct_def", { name: "A" }, [b("decl_static", { type: "const int", name: "N", value: "4" }), b("decl_static", { type: "const int", name: "M", value: "N * 2" }), D(b, "int", "a[M]"), D(b, "array<int, N>", "c"), M(b, "int", "f", "", D(b, "int", "t[N]", "{1, 2, 3}"), R(b, "t[0] + t[1] + t[2]"))])); m(C(b, "A x; cout << sizeof(x.a) / sizeof(x.a[0]) << \" \" << x.f() << endl;")); });
E("クラスの中の const の数は、ほかのクラスでは使えない", "大きさ", (b, t, m) => { t(b("struct_def", { name: "A" }, [b("decl_static", { type: "const int", name: "N", value: "4" })])); t(b("struct_def", { name: "B" }, [D(b, "int", "a[N]")])); m(P(b, "1")); });
T("項目の最初の値に、クラスの static を使う", "5 15 7", (b, t, m) => {
  const st = (type: string, name: string, value: string) => b("decl_static", { type, name, value });
  t(b("class_def", { name: "A" }, [pri(b, st("const int", "W", "10")), pub(b, D(b, "int", "x", "W / 2"), D(b, "vector<int>", "v", "vector<int>(W + x0())"), b("method_static_def", { ret: "int", name: "x0", params: "" }, [R(b, "W / 2")]))])); t(b("class_extends", { name: "B", base: "A" }, [pub(b, st("int", "k", "x0() + 2"))]));
  m(C(b, 'B a; cout << a.x << " " << a.v.size() << " " << B::k << endl;'));
});
E("項目の最初の値に、下にある static は使えない", "まだ作られていません", (b, t, m) => { t(b("struct_def", { name: "A" }, [b("decl_static", { type: "const int", name: "M", value: "N * 2" }), b("decl_static", { type: "const int", name: "N", value: "4" })])); m(P(b, "1")); });
T("ラムダ: 名前のない引数", "7 3", (b, _t, m) => m(C(b, 'int o = 7; auto f = [&](int) { return o; }; auto g = [](int, const string& s) { return s.size(); }; cout << f(1) << " " << g(1, "abc") << endl;')));
T("関数ポインタ: &関数", "9 16", (b, t, m) => { t(...F(b, "int", "sq", "int x", R(b, "x * x"))); t(...F(b, "int", "ap", "int (*f)(int), int x", R(b, "f(x)"))); m(C(b, 'int (*p)(int) = &sq; cout << p(3) << " " << ap(&sq, 4) << endl;')); });
T("文字列: += toupper・3 つの引数の compare・string_view", "ABC 0 4", (b, _t, m) => m(C(b, 'string t; for (char c : string("abc")) t += toupper(c); cout << t << " " << string("the cat").compare(0, 3, "the") << " " << string_view("good").size() << endl;')));
E("文字列: += に数は足せない", "to_string", (b, _t, m) => m(C(b, 'string t = "a"; int n = 5; t += n;')));
T("numeric_limits: using の別名", "9223372036854775807", (b, t, m) => { t(b("using_def", { name: "ll", type: "long long" })); t(b("using_def", { name: "Num", type: "ll" })); m(C(b, "cout << numeric_limits<Num>::max() << endl;")); });
T("範囲 for: const char* で受ける", "ab2 c1 ", (b, _t, m) => m(C(b, 'for (const char* s : {"ab", "c"}) cout << s << strlen(s) << " "; cout << endl;')));
console.log(`${good}/${n} 成功`);
process.exit(good === n ? 0 : 1);
