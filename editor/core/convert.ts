// ブロック -> IR のテキスト (一方向。IR -> ブロックの逆変換はしない)。画面に依存しない純粋な処理。
// 穴に打たれた式の文字は、スコープに従って「名前」を「名前#ID」に結びつけてから、IRの解析器に渡す。
// 生成した各行がどのブロックから来たかを lineMap に残す (型検査のエラーを、そのブロックの位置に出すため)。
import { BUILTINS } from "../../src/builtins.ts";
import { GENERICS } from "../../src/generics.ts";
import { ALGOS } from "../../src/algos.ts";
import { RAW_TYPES, STD_CLASSES, STD_NAMES, RAW_FUNCS, STD_SPACES } from "../../src/stdlib.ts";
import type { Type } from "../../src/ir.ts";
import { GENERIC_BLOCKS, METHOD_BLOCKS } from "./defs.ts";
import { QUOTED, allDeclNames, eachBlock, syncCalls, withoutDisabled } from "./edit.ts";
import type { Workspace } from "./edit.ts";
import { isConceptName } from "../../src/concepts.ts";
import { FUNC_DEFS, GLOBAL_DEFS, NS_FUNCS, OPERATOR_DEFS, TEMPLATE_CLASSES, TEMPLATE_FUNCS, TEMPLATE_METHODS, isGlobalScript, tparamText as tparamSource } from "./model.ts";
import type { Blk, BlockDef, Part } from "./model.ts";
import { IDENT, TYPE_TEMPLATES, arrayType, constValue, normalizeText, parseParams, resolveType, splitDims, splitTop, stdArrayText } from "./typesyntax.ts";
import type { ParamText } from "./typesyntax.ts";

export interface Diag {
  blockId: string;
  msg: string;
  sev: "error" | "warning";
}
// 名前が使われている場所 (名前をまとめて変えるときに使う)
export interface Use { blockId: string; name: string; id: string }
export interface Converted {
  text: string;
  lineMap: string[]; // lineMap[行番号 - 1] = その行を作ったブロックのID
  diags: Diag[];
  uses: Use[];
}

const LOCAL_TYPES = new Set(["struct", "class", "union", "enum"]);
const KEEP_WORDS = new Set(["true", "false", "and", "or", "not", "idiv", "nullptr"]);
const CAST_WORDS = new Set(["int", "double", "float", "bool", "char", "unsigned", "long", "size_t", "time_t", "short", "uint8_t", "int8_t", "uint16_t", "int16_t", "uint32_t", "int32_t", "uint64_t", "int64_t"]);
const ANGLE_WORDS: Record<string, string> = { cast: "cast", static_cast: "cast", dynamic_cast: "dynamic_cast", reinterpret_cast: "reinterpret_cast", const_cast: "const_cast", sizeof: "sizeof", make_unique: "make_unique", make_shared: "make_shared", new: "new", forward: "forward" };
// 標準ライブラリの戻り値の型を、IR の文字にする
const typeText = (t: Type): string => (t.k === "struct" ? `${t.nm}#${t.id}` : t.k === "uint" ? "unsigned" : t.k === "ptr" ? "cptr<char>" : t.k);
// ブロックでは表せない C++ の書き方
const NOT_HERE = new Set("struct class union typedef template asm decltype typeid concept requires friend operator extern using enum co_await co_return co_yield".split(" "));
const isAlgo = (n: string) => Object.hasOwn(ALGOS, n);
const INFIX: Record<string, string> = {
  op_add: "+", op_sub: "-", op_mul: "*", op_div: "/", op_mod: "%", op_idiv: "idiv", str_concat: "+",
  op_lt: "<", op_le: "<=", op_gt: ">", op_ge: ">=", op_eq: "==", op_ne: "!=",
  op_and: "&&", op_or: "||",
  op_bit_and: "&", op_bit_or: "|", op_bit_xor: "^", op_shl: "<<", op_shr: ">>",
};
const COMPOUND: Record<string, string> = {
  set: "=", add_to: "+=", sub_to: "-=", mul_to: "*=", div_to: "/=", mod_to: "%=",
  and_to: "&=", or_to: "|=", xor_to: "^=", shl_to: "<<=", shr_to: ">>=",
};
// C++ の名前のうち、中では別の名前で持っているもの
const FN_ALIAS: Record<string, string> = { __gcd: "gcd", stoi: "str_to_int", stod: "str_to_double", popcount: "bit_popcount", countl_zero: "bit_clz", countr_zero: "bit_ctz", rotl: "bit_rotl", rotr: "bit_rotr", isnan: "is_nan", isinf: "is_inf", isfinite: "is_finite", fabs: "abs", accumulate: "sum" };
const CONST_ALIAS: Record<string, string> = { M_PI: "pi()", NULL: "nullptr" };
export const FIELD_DEFS = new Set(["decl", "decl_uninit", "decl_const", "decl_static", "decl_array", "decl_std_array"]);
export const METHOD_DEFS = new Set([...TEMPLATE_METHODS, "method_def", "method_const_def", "method_static_def", "virtual_method_def", "override_method_def", "pure_virtual_def", "virtual_const_def", "override_const_def", "pure_virtual_const_def", "ctor_def", "ctor_base_def", "ctor_init_def", "ctor_move_def", "ctor_auto_def", "dtor_def", "conv_def", "explicit_conv_def", "method_mods_def", "method_auto_def"]);
const CTOR_DEFS = new Set(["ctor_def", "ctor_base_def", "ctor_init_def", "ctor_move_def", "ctor_auto_def", "ctor_tmpl_def", "dtor_def"]);
// ( ) の後ろの const & noexcept override = default
const MODS = /^(const\b)?\s*(&{1,2})?\s*(noexcept\b)?\s*(override\b)?\s*(?:=\s*(default|delete|0))?\s*;?$/;
const isStaticDef = (b: Blk) => b.def === "method_static_def" || b.def === "method_tmpl_static_def";

const CLASS_DEFS = new Set(["struct_def", "class_def", "class_extends", "struct_extends", "union_def", ...TEMPLATE_CLASSES]);
const STRUCT_DEFS = new Set(["struct_def", "struct_extends", "union_def", "inner_struct", "inner_union"]);
// クラスの中に置く型
export const INNER_CLASS_DEFS = new Set(["inner_struct", "inner_class", "inner_extends", "inner_union"]);
export const INNER_DEFS = new Set([...INNER_CLASS_DEFS, "inner_enum", "inner_using"]);
const OPERATORS = /^(\+|-|\*|\/|%|==|!=|<|<=|>|>=|<=>|=|\+=|-=|\*=|\/=|%=|\[\]|\(\)|<<|>>|&|\||\^|&&|\|\||!|~|\+\+|--|->)$/;
const TOP_DEFS = new Set([...CLASS_DEFS, "enum_def", "global_const", "using_def", "cpp_include", "raw_cpp_top", "namespace_def", ...OPERATOR_DEFS, "concept_def", "concept_req_def", ...TEMPLATE_FUNCS]);
const TYPE_HELP = "int, unsigned, long long, float, double, bool, char, string, 作った構造体やクラスの名前, list<型>, array<型, 大きさ>, dict<型, 型> が使えます";

// スコープの中身: ふつうの変数は ID。クラスの変数は "@this:<thisのID>"、static の変数は "@static:<クラス名>"。
// クラスの関数は "()名前" で登録する
class Scope {
  private stack: Map<string, string>[] = [new Map()];
  push() { this.stack.push(new Map()); this.undo.push([]); }
  private undo: (() => void)[][] = [[]];
  pop() { this.stack.pop(); this.undo.pop()?.reverse().forEach((f) => f()); }
  close() { while (this.undo.length) this.undo.pop()!.reverse().forEach((f) => f()); } // 関数の終わり
  onPop(f: () => void) { this.undo[this.undo.length - 1].push(f); }
  declare(name: string, id: string) { this.stack[this.stack.length - 1].set(name, id); }
  lookup(name: string): string | undefined {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const v = this.stack[i].get(name);
      if (v) return v;
    }
    return undefined;
  }
  names(): string[] { return [...new Set(this.stack.flatMap((m) => [...m.keys()]))].filter((n) => !/^(\(\)|=)/.test(n)); }
  // 関数の中の定数 (配列の大きさに使う)。"=N" -> 値
  consts(): [string, string][] { return this.stack.flatMap((m) => [...m].filter(([k]) => k.startsWith("="))); }
}

// 打ち間違いの候補 (1〜2文字の違い)
export function closest(name: string, pool: Iterable<string>): string | undefined {
  const dist = (a: string, b: string) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[a.length][b.length];
  };
  let best: string | undefined, bestD = Math.min(2, Math.ceil(name.length / 3)) + 0.5;
  for (const p of pool) {
    if (p === name) continue;
    const d = p.toLowerCase() === name.toLowerCase() ? 0 : name.length < (/[^\x00-\x7f]/.test(name) ? 2 : 3) ? 9 : dist(name, p);
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}

interface TParam { name: string; int: boolean; pack: boolean; con?: string } // con は、型への条件 (concept)
interface Inner { b: Blk; key: string; outer: string; access: string }
// tb と tps は、中で使える template の T と、それを作ったブロック (中のクラスは、外側のクラスのもの)
interface ClassInfo { block: Blk; outer?: string; access: string; tb: Blk; tps: TParam[]; bases: { name: string; text: string; virtual: boolean }[]; tparams: TParam[]; friends: Blk[]; fields: { name: string; isStatic: boolean }[]; methods: { m: Blk; access: string; name: string; op?: string }[]; members: { x: Blk; access: string; un?: string }[] }
const lastName = (key: string) => key.replace(/^.*::/, "");
// 「T, U」「typename T, int N」を分ける
const parseTParams = (text: string): TParam[] => splitTop(normalizeText(text)).map((x) => {
  const m = /^\s*(?:(typename|class|int|size_t)(?![\p{L}\p{N}_])|([\p{L}_][\p{L}\p{N}_:]*\s*(?:<.*>)?)(?=\s*\.\.\.|\s+[\p{L}_]|(?<=>)\s*[\p{L}_]))?\s*(\.\.\.)?\s*(.*?)\s*$/su.exec(x)!;
  return { name: m[4], int: m[1] === "int" || m[1] === "size_t", pack: !!m[3], ...(m[2] ? { con: m[2].trim() } : {}) };
});
const tparamsOf = (b: Blk): TParam[] => ([...TEMPLATE_FUNCS, ...TEMPLATE_CLASSES, ...TEMPLATE_METHODS, "template_operator_def"].includes(b.def) ? parseTParams(tparamSource(b)) : []);

export function convertWorkspace(source: Workspace, defs: Record<string, BlockDef>): Converted {
  syncCalls(source); // 呼び出しブロックの引数の数を、定義ブロックの今の状態に合わせる
  const ws = withoutDisabled(source);
  const out: string[] = [];
  const map: string[] = [];
  const diags: Diag[] = [];
  const uses: Use[] = [];
  const err = (blockId: string, msg: string) => void diags.push({ blockId, msg, sev: "error" });
  const warn = (blockId: string, msg: string) => void diags.push({ blockId, msg, sev: "warning" });
  const emit = (line: string, blockId: string, ind: number) => { for (const l of line.split("\n")) { out.push("  ".repeat(ind) + l); map.push(blockId); } };

  const rawOf = (b: Blk, k: string) => { const a = b.args[k]; return a && "lit" in a ? a.lit : ""; };
  const litOf = (b: Blk, k: string) => normalizeText(rawOf(b, k)).trim();
  const has = (b: Blk, k: string) => { const a = b.args[k]; return !!a && ("blk" in a || a.lit.trim() !== ""); };
  const headParts = (b: Blk): Part[] => { const d = defs[b.def]; return typeof d.head === "function" ? d.head(b) : d.head; };
  const goodIdent = (b: Blk, name: string, what: string): boolean => {
    if (IDENT.test(name)) return true;
    err(b.id, !name ? `${what}の名前が空です` : /^[0-9]/.test(name) ? `${what}の名前「${name}」が不正です (数字から始めることはできません)` : `${what}の名前「${name}」が不正です (文字・数字・_ だけが使えます)`);
    return false;
  };

  const tops = ws.scripts.map((s) => s.blocks[0]).filter(Boolean);
  const topsOf = (...ids: string[]) => tops.filter((b) => ids.includes(b.def));

  // ================ 1. 名前を集める (使う場所より後ろで定義されていてもよい) ================
  const structs = new Map<string, string>(); // 型の名前 -> ID (構造体・クラス・enum・using・template の T)
  const enumNames = new Set<string>();
  const classes = new Map<string, ClassInfo>();
  // 定数 (配列の大きさに使う)
  const seenConst = new Set<string>();
  eachBlock(ws.scripts.flatMap((s) => s.blocks), (b) => {
    if (b.def !== "global_const" && b.def !== "decl_const") return;
    const n = `=${litOf(b, "name")}`, v = litOf(b, "value");
    if (seenConst.has(n) && structs.get(n) !== v) structs.delete(n); // 同じ名前で値の違う定数は、どちらか決められない
    else structs.set(n, v);
    seenConst.add(n);
  });
  const addType = (b: Blk, what: string): string | null => {
    const name = litOf(b, "name");
    if (!goodIdent(b, name, what)) return null;
    if (structs.has(name)) { err(b.id, `${what}「${name}」が重複しています`); return null; }
    structs.set(name, b.id);
    return name;
  };
  const usingBlocks = topsOf("using_def").filter((b) => addType(b, "型の別名"));
  const enumBlocks = topsOf("enum_def").filter((b) => {
    const n = addType(b, "enum");
    if (n) enumNames.add(n);
    return !!n;
  });
  const innerEnums: Inner[] = [], innerUsings: Inner[] = [];
  const innerTypes = new Map<string, string[]>(); // クラス -> 中の型の名前 (Outer::Inner の形)
  // using で付けた別名なら、元の型
  const unalias = (t: string | null, n = 0): string | null => {
    const id = t && n < 9 ? /^[\p{L}_][\p{L}\p{N}_:]*#([^\s<>#]+)$/u.exec(t)?.[1] : undefined, u = id ? usingBlocks.find((b) => b.id === id) ?? innerUsings.find((x) => x.b.id === id)?.b : undefined;
    return u ? unalias(resolveType(litOf(u, "type"), structs), n + 1) : t;
  };
  const kindOf = (b: Blk) => (/struct/.test(b.def) ? "構造体" : /union/.test(b.def) ? "union" : /enum/.test(b.def) ? "enum" : /using/.test(b.def) ? "型の別名" : "クラス");
  function addInner(x: Blk, outer: string, access: string): void {
    const n = litOf(x, "name"), key = `${outer}::${n}`;
    if (!goodIdent(x, n, kindOf(x))) return;
    if (structs.has(key) || n === lastName(outer)) { err(x.id, `${kindOf(x)}「${n}」が重複しています`); return; }
    structs.set(key, x.id);
    innerTypes.set(outer, [...(innerTypes.get(outer) ?? []), key]);
    if (x.def === "inner_enum") { enumNames.add(key); innerEnums.push({ b: x, key, outer, access }); }
    else if (x.def === "inner_using") innerUsings.push({ b: x, key, outer, access });
    else addClass(x, key, outer, access);
  }
  function addClass(b: Blk, name: string, outer?: string, outAccess = ""): void {
    // public: / protected: / private: の中身を並べ直す。区画の外は、C++ と同じく struct なら public、class なら private
    const access: Record<string, string> = { class_public: "", class_protected: "protected ", class_private: "private " };
    const dflt = STRUCT_DEFS.has(b.def) ? "" : "private ";
    const members = (b.bodies?.body0 ?? []).flatMap((c) => (c.def in access ? (c.bodies?.body0 ?? []).map((x) => ({ x, access: access[c.def] })) : [{ x: c, access: dflt }]))
      .filter((m) => m.x.def !== "cpp_comment")
      .flatMap((m): ClassInfo["members"] => { // 名前のない union { } の中の変数は、クラスの変数と同じように使える
        if (m.x.def !== "inner_union" || litOf(m.x, "name")) return [m];
        const xs = (m.x.bodies?.body0 ?? []).filter((y) => y.def !== "cpp_comment"), bad = xs.find((y) => !FIELD_DEFS.has(y.def));
        if (bad) err(bad.id, "名前のない union の中には、変数の宣言だけを置けます");
        if (!xs.length) err(m.x.id, "union の中に、変数を置いてください");
        return bad ? [] : xs.map((y) => ({ x: y, access: m.access, un: m.x.id }));
      });
    const tparams = tparamsOf(b), oi = outer ? classes.get(outer) : undefined;
    const info: ClassInfo = { block: b, outer, access: outAccess, tb: oi?.tb ?? b, tps: oi?.tps ?? tparams, bases: [], tparams, friends: [], fields: [], methods: [], members };
    classes.set(name, info);
    // 親クラス。「A, public B」のように並べると多重継承になる
    if (["class_extends", "struct_extends", "inner_extends"].includes(b.def)) for (const t of splitTop(litOf(b, "base"))) {
      const m = /^\s*((?:(?:public|protected|private|virtual)\s+)*)(.*?)\s*$/.exec(t)!;
      if (/private|protected/.test(m[1])) err(b.id, `継承は public だけ使えます (「${m[1].trim()}」は使えません)`);
      info.bases.push({ name: m[2].replace(/^std::/, "").replace(/\s*<.*$/, ""), text: m[2], virtual: /virtual/.test(m[1]) });
    }
    for (const { x, access: ac } of members) {
      const op = /^operator\s*([^\p{L}\s].*)$/u.exec(litOf(x, "name"))?.[1].replace(/\s+/g, "");
      if (METHOD_DEFS.has(x.def)) info.methods.push({ m: x, access: ac, name: x.def === "dtor_def" || (x.def === "ctor_auto_def" && litOf(x, "name").startsWith("~")) ? "dtor" : CTOR_DEFS.has(x.def) ? "ctor" : x.def.endsWith("conv_def") ? `conv_${x.id}` : op ? `op_${x.id}` : litOf(x, "name"), op });
      else if (FIELD_DEFS.has(x.def)) info.fields.push({ name: splitDims(litOf(x, "name")).name, isStatic: x.def === "decl_static" });
      else if (x.def === "friend_decl") info.friends.push(x);
      else if (INNER_DEFS.has(x.def)) addInner(x, name, ac);
      else err(x.id, x.def.startsWith("class_") ? `「${lastName(name)}」の中の ${x.def.slice(6)}: は、public: などの中ではなく、クラスのすぐ下に置いてください` : `${b.def.endsWith("union") || b.def === "union_def" ? "union" : STRUCT_DEFS.has(b.def) ? "struct" : "class"} の中には、変数の宣言と、クラスの関数や「クラスの中の型」のブロックだけを置けます`);
    }
  }
  for (const b of tops) if (CLASS_DEFS.has(b.def) && addType(b, kindOf(b))) addClass(b, litOf(b, "name"));
  // 中のクラスの親が、同じクラスの中にあるとき (Node -> List::Node)
  for (const info of classes.values()) for (const x of info.bases) for (let o = info.outer; o; o = classes.get(o)?.outer) if (classes.has(`${o}::${x.name}`)) { x.name = `${o}::${x.name}`; break; }
  const chainOf = (name: string): string[] => { // 親から順に
    const c: string[] = [], open = new Set<string>();
    const visit = (n: string) => { if (!classes.has(n) || open.has(n)) return; open.add(n); classes.get(n)!.bases.forEach((b) => visit(b.name)); c.push(n); };
    visit(name);
    return c;
  };
  // template の T や N を、型の名前として使えるようにする
  const packIds = new Set<string>(); // 数の決まっていない Ts と args の ID
  const withTParams = (b: Blk, ps: TParam[], f: () => void) => {
    ps.forEach((t, i) => { if (t.pack) packIds.add(`${b.id}_t${i}`); });
    const bad = ps.find((t) => !IDENT.test(t.name) || structs.has(t.name));
    if (bad) { err(b.id, `template の「${ps.map((t) => t.name).join(", ")}」は使えません (T のように、ほかの型と重ならない名前にしてください)`); return; }
    ps.forEach((t, i) => structs.set(t.int ? `#${t.name}` : t.name, `${b.id}_t${i}`));
    f();
    ps.forEach((t) => structs.delete(t.int ? `#${t.name}` : t.name));
  };
  // クラスの中から見た名前にする: T と、中の型 (Outer::Inner を Inner とだけ書ける)
  const alias = new Map<string, string>(); // Inner -> Outer::Inner
  const inClass = (key: string, f: () => void) => {
    const info = classes.get(key)!, saved = [...structs], savedA = [...alias];
    const run = () => {
      const outs: string[] = [];
      for (let o: string | undefined = key; o; o = classes.get(o)?.outer) outs.unshift(o);
      for (const o of outs) for (const c of chainOf(o)) for (const full of innerTypes.get(c) ?? []) {
        for (const [k, id] of saved) if (k === full || k.startsWith(`${full}::`)) { const s = lastName(full) + k.slice(full.length); structs.set(s, id); alias.set(s, k); }
      }
      for (const o of outs) for (const c of chainOf(o)) for (const { x } of classes.get(c)?.members ?? []) { // static const int N = 8; は、配列の大きさに使える
        if (x.def !== "decl_static" || !/^const(expr)?\s/.test(litOf(x, "type"))) continue;
        const v = constValue(litOf(x, "value"), structs);
        if (v !== null) structs.set(`=${litOf(x, "name")}`, String(v)); else structs.delete(`=${litOf(x, "name")}`);
      }
      f();
    };
    if (info.tps.length) withTParams(info.tb, info.tps, run); else run();
    structs.clear(); alias.clear();
    saved.forEach(([k, v]) => structs.set(k, v)); savedA.forEach(([k, v]) => alias.set(k, v));
  };
  // 引数の auto は、template の型として読む: 「integral auto x」 -> 「T1 x」と、条件つきの T1
  const autoParams = (text: string): [string, TParam[]] => {
    const add: TParam[] = [];
    const ps = splitTop(normalizeText(text)).map((p) => p.replace(/^(\s*(?:const\s+)?)(?:((?!const\b)[\p{L}_][\p{L}\p{N}_:]*\s*(?:<.*>)?)\s*(?<=[\s>]))?auto(?![\p{L}\p{N}_])(?=\s*&{0,2}\s*(\.\.\.)?)/su, (_m, c: string, con: string | undefined, dots: string | undefined) => {
      let n = add.length + 1;
      while (structs.has(`T${n}`)) n++;
      add.push({ name: `T${n}`, int: false, pack: !!dots, ...(con ? { con: con.trim() } : {}) });
      return `${c}T${n}`;
    }));
    return [add.length ? ps.join(",") : text, add];
  };
  const tmplNames = new Set(topsOf(...TEMPLATE_FUNCS, ...TEMPLATE_CLASSES).map((b) => litOf(b, "name"))); // 後ろに < > が付く名前
  // template のメソッドと、namespace の中の template。引数が auto のものも入れる
  const tmplMethods = new Set<string>();
  const seeTmpl = (b: Blk) => { if (TEMPLATE_METHODS.includes(b.def) || /(?<![\p{L}\p{N}_])auto(?![\p{L}\p{N}_])/u.test(litOf(b, "params"))) { tmplMethods.add(litOf(b, "name")); tmplNames.add(litOf(b, "name")); } };
  for (const info of classes.values()) for (const x of info.methods) seeTmpl(x.m);
  for (const b of topsOf("namespace_def")) for (const x of b.bodies?.body0 ?? []) if (NS_FUNCS.includes(x.def)) seeTmpl(x);
  for (const b of topsOf(...FUNC_DEFS, ...TEMPLATE_FUNCS)) { const n = litOf(b, "name"); if (/::|\./.test(n)) { tmplMethods.add(lastName(n.replace(/\s*\.\s*/g, "::"))); tmplNames.add(lastName(n.replace(/\s*\.\s*/g, "::"))); } }
  // req は「requires ( 条件 )」の条件
  const tparamList = (b: Blk, ps: TParam[]) => ps.map((t, i) => `${t.pack ? "..." : ""}${t.int ? "int " : ""}${t.name}#${b.id}_t${i}`).join(", ");
  const tparamText = (b: Blk, ps: TParam[], req?: string | null) => {
    if (!ps.length) return "";
    const cons = ps.map((t, i) => { const c = t.con && conceptIr(t.con, b.id); return c ? `bound ${t.name}#${b.id}_t${i} ${c} ` : ""; }).join("");
    return `template <${tparamList(b, ps)}> ${cons}${req ? `requires (${req}) ` : ""}`;
  };
  const conceptIds = new Map<string, string>();
  for (const b of topsOf("concept_def", "concept_req_def")) {
    const n = litOf(b, "name");
    if (!goodIdent(b, n, "concept")) continue;
    if (conceptIds.has(n) || structs.has(n)) err(b.id, `「${n}」という名前の${conceptIds.has(n) ? " concept " : "型"}が、もうあります`);
    else conceptIds.set(n, b.id);
  }
  // concept の名前「Number」「std::same_as<int>」 -> IR
  function conceptIr(text: string, blockId: string): string | null {
    const m = /^\s*(?:std\s*::\s*)?([\p{L}_][\p{L}\p{N}_]*)\s*(?:<(.*)>)?\s*$/su.exec(text), name = m?.[1] ?? "", id = conceptIds.get(name);
    if (!m || (!id && !isConceptName(name))) { err(blockId, `「${text.trim()}」という concept はありません。integral・floating_point・same_as<int> などの標準のものか、「concept」のブロックで作ったものを書いてください`); return null; }
    const as = (m[2]?.trim() ? splitTop(m[2]) : []).map((t) => (t.trim() === "void" ? 'raw "void"' : resolveType(t, structs) ?? constValue(t, structs)?.toString() ?? null));
    if (as.includes(null)) { err(blockId, `「${text.trim()}」の < > の中の型を読めません`); return null; }
    if (id) uses.push({ blockId, name, id });
    return `${id ? `${name}#${id}` : JSON.stringify(name)}${as.length ? ` <${as.join(", ")}>` : ""}`;
  }
  // requires の { } の中の1行
  function reqLine(line: string, scope: Scope, blockId: string): string | null {
    const t = line.trim();
    if (!t) return null;
    if (t.startsWith("{")) {
      const end = matching(t, 0), m = end < 0 ? null : /^\s*(?:noexcept\s*)?(?:->\s*(.+))?$/s.exec(t.slice(end + 1));
      if (!m) { err(blockId, `requires の中の「${t}」が不正です。「{ 式 } -> 条件;」の形で書いてください`); return null; }
      const e = rewrite(t.slice(1, end), scope, blockId), c = m[1] ? conceptIr(m[1], blockId) : "";
      return c === null ? null : c ? `ret ${e} : ${c};` : `${e};`;
    }
    const ty = /^typename\s+(.+)::\s*([\p{L}_][\p{L}\p{N}_]*)$/su.exec(t);
    if (ty) { const r = resolveType(ty[1], structs); if (!r) { err(blockId, `型「${ty[1]}」が不正です`); return null; } return `member ${JSON.stringify(ty[2])} ${r};`; }
    const need = /^requires\s+(?![({])(.+)$/s.exec(t);
    return need ? `need ${rewrite(need[1], scope, blockId)};` : `${rewrite(t, scope, blockId)};`;
  }
  // 「requires (T a) { a + a; }」
  function requiresText(text: string, i: number, scope: Scope, blockId: string): { ir: string; end: number } | null {
    let k = i + "requires".length, ps: string[] = [];
    const ws = () => { while (/\s/.test(text[k] ?? "")) k++; };
    ws();
    scope.push();
    if (text[k] === "(") {
      const e = matching(text, k);
      if (e < 0) { scope.pop(); return null; }
      ps = reqParams(text.slice(k + 1, e), scope, blockId);
      k = e + 1;
      ws();
    }
    const e = text[k] === "{" ? matching(text, k) : -1;
    if (e < 0) { scope.pop(); return null; }
    const lines = splitSemi(text.slice(k + 1, e)).map((x) => reqLine(x, scope, blockId)).filter(Boolean);
    scope.pop();
    return { ir: `req (${ps.join(", ")}) { ${lines.join(" ")} }`, end: e + 1 };
  }
  function reqParams(text: string, scope: Scope, blockId: string): string[] {
    const pr = parseParams(text, structs);
    if (pr.error) err(blockId, pr.error);
    return pr.params.map((p) => { const id = `${blockId}_x${textN++}`; scope.declare(p.name, id); return `${p.const ? "const " : ""}${p.name}#${id}: ${p.type}`; });
  }
  // ; で分ける ({ } の中は分けない)
  function splitSemi(t: string): string[] {
    const r: string[] = [];
    let a = 0;
    for (let j = 0; j < t.length; j++) { if ("({[".includes(t[j])) { const e = matching(t, j); if (e < 0) break; j = e; } else if (t[j] === ";") { r.push(t.slice(a, j)); a = j + 1; } }
    r.push(t.slice(a));
    return r;
  }
  const declareN = (b: Blk, ps: TParam[], scope: Scope) => ps.forEach((t, i) => { if (t.int) scope.declare(t.name, `${b.id}_t${i}`); });

  const funcs = new Map<string, string>(); // 名前 -> ID。クラスの static 関数は クラス名__関数名、namespace の中は ns::名前
  const irName = new Map<string, string>(); // ID -> IR での名前
  const addFunc = (b: Blk, key: string, ir: string) => {
    if (!funcs.has(key)) funcs.set(key, b.id); // 引数が違えば、同じ名前の関数を作れる。どれを呼ぶかは型検査が選ぶ
    irName.set(b.id, ir);
  };
  for (const f of topsOf(...FUNC_DEFS, ...TEMPLATE_FUNCS)) {
    const name = litOf(f, "name").replace(/\s*(::|\.)\s*/g, "::");
    const ps = name.split("::"); // 「クラス名::メソッド名」は、クラスの外に書いたメソッド
    if (!ps.every((x) => IDENT.test(x)) || (ps.length > 2 && !classes.has(ps.slice(0, -1).join("::")))) goodIdent(f, name, "関数");
    else if (ps.length > 1) irName.set(f.id, `${ps.slice(0, -1).join("::")}__${ps[ps.length - 1]}`);
    else addFunc(f, name, name);
  }
  for (const [cname, info] of classes) for (const { m, name } of info.methods) if (isStaticDef(m) && IDENT.test(name)) addFunc(m, `${cname}__${name}`, `${cname}__${name}`);
  const nsNames = new Set<string>();
  const nsVars = new Map<string, string>(); // ns::名前 -> ID
  for (const b of topsOf("namespace_def")) {
    const ns = litOf(b, "name");
    if (!goodIdent(b, ns, "namespace ")) continue;
    if (structs.has(ns)) { err(b.id, `「${ns}」は型の名前と重なっています`); continue; }
    nsNames.add(ns);
    for (const x of b.bodies?.body0 ?? []) {
      const n = litOf(x, "name");
      if (NS_FUNCS.includes(x.def)) addFunc(x, `${ns}::${n}`, n);
      else if (GLOBAL_DEFS.has(x.def) && x.def !== "cpp_comment") nsVars.set(`${ns}::${n}`, x.id);
    }
  }
  const declOwners = allDeclNames(source); // 名前 -> 宣言されている場所 (エラー文用)

  // ================ 2. 式 ================
  // 開きかっこ (< ( {) に対応する閉じかっこの位置
  function matching(text: string, i: number): number {
    const open = text[i], close = open === "<" ? ">" : open === "(" ? ")" : open === "[" ? "]" : "}";
    let d = 0;
    for (let j = i; j < text.length; j++) {
      if (text[j] === '"' || (text[j] === "'" && !/[0-9]/.test(text[j - 1] ?? ""))) { const q = text[j++]; while (j < text.length && text[j] !== q) { if (text[j] === "\\") j++; j++; } continue; }
      if (text[j] === open) d++;
      else if (text[j] === close && !(close === ">" && text[j - 1] === "-") && --d === 0) return j;
    }
    return -1;
  }
  // 名前 -> 名前#ID
  function rewrite(source: string, scope: Scope, blockId: string): string {
    let text = normalizeText(source).replace(/;\s*$/, ""); // 最後の ; は要らない
    if (text.includes("string_view")) text = text.split(QUOTED).map((p, i) => (i % 2 ? p : p.replace(/\bstring_view(?=\s*(\(|\{|::))/g, "string"))).join(""); // string_view は string として扱う
    let o = "";
    let i = 0;
    const n = text.length;
    const use = (name: string, id: string) => { uses.push({ blockId, name, id }); return `${name}#${id}`; };
    while (i < n) {
      const c = text[i];
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < n && text[j] !== c) { if (text[j] === "\\") j++; j++; }
        if (j >= n) err(blockId, `${c === '"' ? "文字列" : "文字"}が閉じていません (最後に ${c} が必要です)`);
        else if (c === "'" && [...text.slice(i + 1, j).replace(/\\(x[0-9a-fA-F]+|[0-7]{1,3}|.)/g, "x")].length !== 1) err(blockId, `' ' の中は、英数字か記号の1文字だけです。文字列は "${text.slice(i + 1, j)}" と書きます`);
        const lit = text.slice(i, Math.min(j + 1, n)), std = c === '"' && /^s(?![\p{L}\p{N}_])/u.test(text.slice(j + 1)); // "…"s は string
        o += std ? `string(${lit})` : lit;
        i = j + (std ? 2 : 1);
        continue;
      }
      const num = /^(0[xX][0-9a-fA-F']+[uUlL]*|0[bB][01']+[uUlL]*|(\d[\d']*(\.\d+|\.(?=[eE][+-]?\d|[fFlL](?![\p{L}\p{N}_])|(?![\p{L}_.])))?|\.\d+)([eE][+-]?\d+)?[uUlLfF]*)/u.exec(text.slice(i));
      if (num && !/[\p{L}\p{N}_]$/u.test(o)) {
        const after = /^[\p{L}\p{N}_]+/u.exec(text.slice(i + num[0].length))?.[0];
        if (after) err(blockId, `「${num[0]}${after}」は数としても名前としても読めません`);
        o += num[0];
        i += num[0].length + (after?.length ?? 0);
        continue;
      }
      const before = o.trimEnd();
      const valueEnd = /[\p{L}\p{N}_)\]}"'#]$/u.test(before) && !/(^|[^\p{L}\p{N}_#])(return|and|or|not|idiv|case|throw)$/u.test(before); // 直前が値で終わっているか
      // ---- 無名ラムダ [&](int x) { return x; } ----
      if (c === "[" && !valueEnd) {
        const r = lambdaText(text, i, scope, blockId);
        if (r) { o += r.ir; i = r.end; continue; }
      }
      // ---- まとめ計算 (args + ...) ----
      if (c === "(" && !(valueEnd && !/(^|[^\p{L}\p{N}_#])(return|constexpr)$/u.test(before))) {
        const end = matching(text, i), t = end < 0 ? "" : text.slice(i + 1, end).trim();
        const OP = "(<<|>>|&&|\\|\\||[=!<>]=|[-+*/%&|^,<>])", f = (e: string) => rewrite(e, scope, blockId);
        const mid = new RegExp(`^(.*?\\S)\\s*${OP}\\s*\\.\\.\\.\\s*${OP}\\s*(.+)$`, "s").exec(t), l = new RegExp(`^\\.\\.\\.\\s*${OP}\\s*(.+)$`, "s").exec(t), r = new RegExp(`^(.*?\\S)\\s*${OP}\\s*\\.\\.\\.$`, "s").exec(t);
        const isPack = (e: string) => [...e.matchAll(/[\p{L}_][\p{L}\p{N}_]*/gu)].some((w) => packIds.has(scope.lookup(w[0]) ?? structs.get(w[0]) ?? ""));
        let ir = "";
        if (mid && mid[2] === mid[3]) ir = isPack(mid[4]) ? `fold ${JSON.stringify(mid[2])} left (${f(mid[4])}, ${f(mid[1])})` : `fold ${JSON.stringify(mid[2])} right (${f(mid[1])}, ${f(mid[4])})`;
        else if (l) ir = `fold ${JSON.stringify(l[1])} left (${f(l[2])})`;
        else if (r) ir = `fold ${JSON.stringify(r[2])} right (${f(r[1])})`;
        if (ir) { o += ir; i = end + 1; continue; }
      }
      // ---- (double)x の形の型変換 ----
      if (c === "(" && !valueEnd) {
        const end = matching(text, i), t = end < 0 ? "" : text.slice(i + 1, end).trim();
        const after = text.slice(end + 1).trimStart();
        if (t && /^[\p{L}\p{N}_("'~!&*-]/u.test(after) && !/^(and|or|idiv)\b/.test(after) && !scope.lookup(t) && !/^[-*&]/.test(after.slice(0, structs.has(t) ? 1 : 0))) {
          const ty = resolveType(t, structs);
          if (ty) { o += `cast<${ty}> `; i = end + 1; continue; }
        }
      }
      const m = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(text.slice(i));
      if (!m) { o += c; i++; continue; }
      let name = m[0];
      let j = i + name.length;
      let std = false; // std:: が付いていた
      const skipWs = (k: number) => { while (text[k] === " ") k++; return k; };
      if ((name === "std" || (name === "numbers" && !scope.lookup(name))) && text.startsWith("::", skipWs(j))) {
        const k = skipWs(skipWs(j) + 2), w = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(text.slice(k))?.[0] ?? "";
        if (w === "numbers") { i = k; continue; }
        std = name === "std";
        name = w;
        j = k + w.length;
      }
      if (!std && !before.endsWith(".") && !before.endsWith("->") && !scope.lookup(name)) { // クラスの中の型: Inner / Outer::Inner
        name = alias.get(name) ?? name;
        for (let m2; (m2 = /^\s*::\s*([\p{L}_][\p{L}\p{N}_]*)/u.exec(text.slice(j))) && structs.has(`${name}::${m2[1]}`); j += m2[0].length) name = `${name}::${m2[1]}`;
      }
      const next = text[skipWs(j)];
      const scoped = text.startsWith("::", skipWs(j)); // 名前::
      const arrow = text.startsWith("->", skipWs(j));
      const afterScope = () => { // 「::」の次の名前を読む
        const k = skipWs(skipWs(j) + 2);
        const w = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(text.slice(k))?.[0] ?? "";
        j = k + w.length;
        return w;
      };
      const push = (t: string) => { o += t; i = j; };
      const angle = (): string | null => { // 名前の後ろの「<int, 3>」。後ろに ( がなければ、小なりの記号
        const k = skipWs(j), end = text[k] === "<" ? matching(text, k) : -1;
        if (end < 0 || text[skipWs(end + 1)] !== "(") return null;
        const as = splitTop(text.slice(k + 1, end)).map((t) => resolveType(t, structs) ?? constValue(t, structs)?.toString() ?? null);
        if (as.includes(null)) return null;
        j = end + 1;
        return `<${as.join(", ")}>`;
      };
      const staticAngle = (cls = "<>") => { const a = angle(); return a ? `::${cls}::${a}` : cls === "<>" ? "" : `::${cls}`; }; // static のメソッドは、クラスの < > と関数の < > を並べる

      if (before.endsWith(".") || before.endsWith("->")) { const a = tmplMethods.has(name) ? angle() : null; push(a ? `${name}::${a}` : name); continue; } // 項目・メソッドの名前。型検査で調べる
      if (KEEP_WORDS.has(name)) { push(name); continue; }
      if (name === "sizeof" && text.startsWith("...", skipWs(j))) { // sizeof...(args)
        const m2 = /^\s*\.\.\.\s*\(\s*([\p{L}_][\p{L}\p{N}_]*)\s*\)/u.exec(text.slice(j)), w = m2?.[1] ?? "", id = scope.lookup(w) ?? structs.get(w);
        if (!m2 || !id) { err(blockId, "sizeof...( ) の中には、typename... Ts の Ts か、その引数の名前を書いてください"); i = n; continue; }
        j += m2[0].length;
        push(`packsize ${w}#${id}`);
        continue;
      }
      if (name === "requires" && !std) {
        const r = requiresText(text, i, scope, blockId);
        if (r) { o += r.ir; i = r.end; continue; }
      }
      if ((conceptIds.has(name) || isConceptName(name) || isConceptName(`${name}_v`)) && next === "<" && !scope.lookup(name) && !funcs.has(name)) { // Number<T>、is_same_v<T, int>、is_same<T, int>::value
        const k = skipWs(j), end = matching(text, k), val = conceptIds.has(name) || isConceptName(name) ? "" : /^\s*::\s*value\b/.exec(text.slice(end + 1))?.[0];
        if (end > 0 && val !== undefined) {
          const c = conceptIr(`${name}${val ? "_v" : ""}${text.slice(k, end + 1)}`, blockId);
          j = end + 1 + val.length;
          push(c ? `con ${c}${c.includes("<") ? "" : " <>"}` : "false");
          continue;
        }
      }
      if (!std && structs.has(`!${name}`) && !scope.lookup(name)) { // 関数の中で作った struct・enum
        let path = name;
        const alias = structs.get(`!${name}`)!.slice(1);
        if (structs.get(`!${name}`)!.startsWith("=")) { push(next === "(" && /^\w+$/.test(alias) && alias !== "string" ? `cast<${alias}>` : alias); continue; } // using の別名
        for (let m; (m = /^\s*::\s*([\p{L}_][\p{L}\p{N}_]*)/u.exec(text.slice(j))); j += m[0].length) path += `::${m[1]}`;
        push(`${text[skipWs(j)] === "{" ? "raw" : "rawx"} "${path}"`);
        continue;
      }
      if (NOT_HERE.has(name) && !std && !scope.lookup(name)) {
        err(blockId, ["struct", "class", "enum", "union", "using", "template", "typedef"].includes(name) ? `「${name}」は、文の途中では使えません。関数の外に、「型」や「クラス」のブロックで作ってください` : `「${name}」はここでは使えません。使うときは「C++ { }」のブロックにそのまま書いてください`);
        push(name);
        continue;
      }
      const rs = name === "R" ? /^R"([^()\\\s]{0,16})\(([\s\S]*?)\)\1"/.exec(text.slice(i)) : null; // R"(そのままの文字列)"
      if (rs) { o += JSON.stringify(rs[2]); i += rs[0].length; continue; }
      // ---- 名前:: ----
      if (scoped) {
        if (name === "string") { afterScope(); push("(-1)"); continue; } // string::npos。find() は見つからないと -1
        if (enumNames.has(name)) { const w = afterScope(); push(`${name}#${structs.get(name)}.${w}`); continue; }
        if (nsNames.has(name)) {
          const w = afterScope(), full = `${name}::${w}`, a = funcs.has(full) ? angle() : null;
          const call = text[skipWs(j)] === "(";
          const id = call ? funcs.get(full) ?? nsVars.get(full) : nsVars.get(full) ?? funcs.get(full);
          if (!id) { err(blockId, `「${full}」はありません`); push(w); continue; }
          uses.push({ blockId, name: w, id });
          push(`${irName.get(id) ?? w}#${id}${a ? `::${a}` : ""}`);
          continue;
        }
        if (classes.has(name)) {
          const w = afterScope(), a = tmplMethods.has(w) ? staticAngle() : "";
          if (text[skipWs(j)] !== "(") {
            // クラスの中の enum の値 (Door::Closed) と、親クラスの変数 (this->Base::hp と同じ Base::hp)
            const inner = innerEnums.find((x) => x.outer === name && litOf(x.b, "members").split(",").some((v) => v.replace(/=.*/s, "").trim() === w)), self = scope.lookup("this");
            if (inner) { push(`${inner.key}#${structs.get(inner.key)}.${w}`); continue; }
            const has = (k: string) => classes.get(k)!.fields.some((x) => x.name === w && !x.isStatic);
            if (self && chainOf(name).some(has)) {
              const me = [...classes].find(([, c]) => c.methods.some((m) => `${m.m.id}_this` === self))?.[0], low = me && chainOf(me).filter(has).at(-1);
              if (low && low !== chainOf(name).filter(has).at(-1)) err(blockId, `「${name}」と「${low}」の両方に変数「${w}」があります。どちらかの名前を変えてください (親クラスのほうの「${name}::${w}」は、まだ使えません)`);
              push(`this#${self}.${w}`);
              continue;
            }
            push(`${name}#${structs.get(name)}::${w}`);
            continue;
          }
          const id = chainOf(name).reverse().map((k) => funcs.get(`${k}__${w}`)).find(Boolean);
          const self = id ? undefined : scope.lookup("this");
          if (self && chainOf(name).some((k) => classes.get(k)!.methods.some((m) => m.name === w))) { push(`this#${self}.${name}#${structs.get(name)}::${w}`); continue; } // 親クラス::関数()
          if (!id) { err(blockId, `「${name}::${w}」という static の関数はありません`); push(w); continue; }
          uses.push({ blockId, name: w, id });
          push(`${irName.get(id)}#${id}${a}`);
          continue;
        }
        if (std || STD_SPACES.has(name)) { const r = rawName(text, i, blockId); if (r) { o += r.ir; i = r.end; continue; } }
        const g = closest(name, [...enumNames, ...classes.keys(), ...nsNames]);
        err(blockId, `「${name}」という enum・クラス・namespace はありません${g ? `。もしかして「${g}」?` : ""}`);
        afterScope();
        push(name);
        continue;
      }
      // ---- this ----
      if (name === "this") {
        const id = scope.lookup("this");
        if (!id) { err(blockId, "this は、クラスの関数の中だけで使えます"); push(name); continue; }
        if (next === ".") { push(`this#${id}`); continue; } // this.x (C++ では this->x) も読める
        if (arrow) { j = skipWs(j) + 2; push(`this#${id}.`); continue; } // this->x
        const star = /(^|[(,=+\-/<>!&|?:{[])\s*\*$/.exec(before); // *this は自分自身
        if (star) { o = before.slice(0, -1); push(`this#${id}`); continue; }
        push(`&(this#${id})`);
        continue;
      }
      // ---- 型を書く式: static_cast<int>(x) / sizeof(int) / list<int>{1, 2} / new Player(10) ----
      const typeError = (t: string) => { err(blockId, `型「${t}」が不正です (${TYPE_HELP})`); push(name); };
      const mine = !std && (!!scope.lookup(name) || funcs.has(name)); // 自分で作った変数・関数の名前
      if (name === "get" && next === "<" && !mine) { // std::get<0>(t)
        const k = skipWs(j), end = matching(text, k), t = text.slice(k + 1, end < 0 ? n : end).trim(), v = constValue(t, structs);
        if (v !== null) { j = end + 1; push(`tget<${v}>`); continue; }
        if (!/(\.|->)\s*$/.test(o) && !tmplMethods.has(name) && resolveType(t, structs)) { const r = rawName(text, i, blockId); if (r) { o += r.ir; i = r.end; continue; } } // variant の get<int>(v)
      }
      if ((name === "pair" || name === "tuple") && (next === "{" || next === "(") && !scope.lookup(name)) { // pair{1, 2} は make_pair(1, 2) と同じ
        const at = skipWs(j), end = matching(text, at);
        if (end > 0 && text.slice(at + 1, end).trim()) { j = end + 1; push(rewrite(`make_${name}(${text.slice(at + 1, end)})`, scope, blockId)); continue; }
      }
      if (!mine && classes.get(name)?.tparams.length && next === "<") { // Box<int>(5)、Box<int>::make()
        const k = skipWs(j);
        let end = matching(text, k), full = name;
        for (let m2; end > 0 && (m2 = /^\s*::\s*([\p{L}_][\p{L}\p{N}_]*)/u.exec(text.slice(end + 1))) && structs.has(`${full}::${m2[1]}`); end += m2[0].length) full = `${full}::${m2[1]}`; // List<int>::Node
        const t = text.slice(i, end + 1).replace(/^std::/, ""), r = end < 0 ? null : resolveType(t, structs);
        if (!r) { typeError(t); continue; }
        j = end + 1;
        if (enumNames.has(full)) { push(`${full}#${structs.get(full)}.${afterScope()}`); continue; }
        if (text.startsWith("::", skipWs(j))) {
          const w = afterScope(), id = funcs.get(`${full}__${w}`);
          const a = staticAngle(r.slice(r.indexOf("<")));
          if (id && text[skipWs(j)] === "(") { uses.push({ blockId, name: w, id }); push(`${irName.get(id)}#${id}${a}`); continue; }
          const self = id ? undefined : scope.lookup("this");
          if (self && text[skipWs(j)] === "(" && chainOf(full).some((k) => classes.get(k)!.methods.some((m) => m.name === w))) { push(`this#${self}.${full}#${structs.get(full)}::${w}`); continue; } // 親クラス<int>::関数()
          err(blockId, `「${full}::${w}」という static の関数はありません`);
        }
        push(r);
        continue;
      }
      if (!std && next === "<" && tmplMethods.has(name) && !scope.lookup(name)) { // クラスの中から、自分の template のメソッドを呼ぶ
        const meth = scope.lookup(`()${name}`), a = meth ? angle() : null;
        if (meth && a) { push(meth.startsWith("@this:") ? `this#${meth.slice(6)}.${name}::${a}` : `${irName.get(meth)}#${meth}::<>::${a}`); continue; }
      }
      if (funcs.has(name) && !std && next === "<" && !scope.lookup(name)) { // template の関数 f<int>(x)
        const a = angle();
        if (a) { push(`${use(name, funcs.get(name)!)}::${a}`); continue; }
      }
      if (name === "numeric_limits" && next === "<" && !mine) { // numeric_limits<int>::max()
        const k = skipWs(j), end = matching(text, k), t = unalias(resolveType(text.slice(k + 1, end), structs)), tail = /^\s*::\s*(\w+)/.exec(text.slice(end + 1));
        const cpp: Record<string, string> = { int: "int", unsigned: "unsigned int", long: "long long", ulong: "unsigned long long", float: "float", double: "double", char: "char", short: "short" };
        if (t && cpp[t] && tail) { j = end + 1 + tail[0].length; push(`rawx<${t}> "std::numeric_limits<${cpp[t]}>::${tail[1]}"`); continue; }
      }
      if (name in ANGLE_WORDS || (TYPE_TEMPLATES.has(name) && next === "<" && !mine)) {
        const word = ANGLE_WORDS[name];
        const k = skipWs(j);
        if (text[k] === "<") {
          let end = matching(text, k);
          const t = text.slice(k + 1, end < 0 ? n : end);
          if (end < 0) { typeError(t); continue; }
          if (word) {
            if (word === "forward" && /^\s*decltype\s*\(/.test(t)) { j = end + 1; push("fwdx"); continue; } // std::forward<decltype(x)>(x)
            const r = resolveType(t, structs);
            if (!r) { typeError(t); continue; }
            j = end + 1;
            push(`${word}<${r}>`);
          } else {
            const tail = /^\s*::\s*(iterator|const_iterator)\b/.exec(text.slice(end + 1));
            if (tail) end += tail[0].length;
            const r = resolveType(`${name}<${t}>${tail ? "::iterator" : ""}`, structs);
            if (!r) { typeError(`${name}<${t}>`); continue; }
            j = end + 1;
            push(r);
          }
          continue;
        }
        if (name === "sizeof" && text[k] === "(") {
          const end = matching(text, k), t = text.slice(k + 1, end < 0 ? n : end), r = resolveType(t, structs);
          if (!r && end > 0 && t.trim()) { push('rawx<int> "sizeof"'); continue; } // sizeof(a) は変数の大きさ
          if (!r) { typeError(t); continue; }
          j = end + 1;
          push(`sizeof<${r}>`);
          continue;
        }
        if (name === "new") {
          const br = /^([^([{,)]+?)\s*\[/.exec(text.slice(k)); // new int[n]
          if (br) {
            const at = k + br[0].length - 1, end = matching(text, at), r = resolveType(br[1], structs);
            if (!r || end < 0) { typeError(br[1]); continue; }
            j = end + 1;
            const more = text[skipWs(j)] === "(" && text[skipWs(skipWs(j) + 1)] === ")" ? skipWs(skipWs(j) + 1) + 1 : j; // new int[n]()
            j = more;
            let size = text.slice(at + 1, end), init = "";
            if (text[skipWs(j)] === "{") { // new int[3]{1, 2, 3}
              const e2 = matching(text, skipWs(j)), items = e2 < 0 ? [] : splitTop(text.slice(skipWs(j) + 1, e2)).filter((x) => x.trim());
              if (e2 > 0) j = e2 + 1;
              if (!size.trim()) size = String(items.length);
              init = items.map((x) => `, ${rewrite(x.trim(), scope, blockId)}`).join("");
            }
            push(`new_arr<${r}>(${rewrite(size, scope, blockId)}${init})`);
            continue;
          }
          const cl = /^[^([{,)}\];:?]*?(?:([({,)}\];?]|:(?!:))|$)/.exec(text.slice(k)); // new Node、new Node(1)、new Node{1}
          if (cl && cl[1] !== "(") {
            const t = text.slice(k, k + cl[0].length - (cl[1] ?? "").length).trim(), r = resolveType(t, structs);
            if (!r) { typeError(t); continue; }
            j = k + cl[0].length - (cl[1] ?? "").length;
            if (cl[1] !== "{") { push(`new<${r}>()`); continue; }
            const end = matching(text, j);
            const a = rewrite(text.slice(j + 1, end), scope, blockId);
            j = end + 1;
            push(`new<${r}>(${a})`);
            continue;
          }
          const p = text.indexOf("(", k), t = (p < 0 ? text.slice(k) : text.slice(k, p)).trim(), r = resolveType(t, structs);
          if (!r) { typeError(t); continue; }
          j = p < 0 ? n : p;
          push(`new<${r}>${p < 0 ? "()" : ""}`);
          continue;
        }
      }
      // ---- 変数・関数 ----
      const id = std ? undefined : scope.lookup(name);
      const field = (x: string) => (x.startsWith("@raw:") ? `rawx "${name}"` : x.startsWith("@this:") ? `this#${x.slice(6)}.${name}` : x.startsWith("@static:") ? `${x.slice(8)}#${structs.get(x.slice(8))}::${name}` : use(name, x));
      if (next === "(") {
        const meth = std ? undefined : scope.lookup(`()${name}`);
        const fid = std ? undefined : funcs.get(name);
        const end = matching(text, skipWs(j)), argc = end < 0 ? 0 : splitTop(text.slice(skipWs(j) + 1, end)).filter((x) => x.trim()).length;
        const alias = name === "accumulate" && argc === 1 ? "sum" : GENERICS[name] || BUILTINS[name] || isAlgo(name) ? name : argc > 1 && Object.hasOwn(STD_NAMES, name) ? undefined : FN_ALIAS[name]; // stoi(s, nullptr, 16) は std::stoi のまま
        if (id) push(field(id)); // 変数に入った関数 (ラムダなど)
        else if (meth) push(meth.startsWith("@this:") ? `this#${meth.slice(6)}.${name}` : `${irName.get(meth)}#${meth}`);
        else if (fid) push(use(name, fid));
        else if (classes.has(name)) push(`${name}#${structs.get(name)}`); // コンストラクタ
        else if (structs.has(name) && !enumNames.has(name)) push(`${name}#${structs.get(name)}`); // using の別名・template の T
        else if (name === "size" || name === "len") push("size");
        else if (alias) push(alias);
        else if (CAST_WORDS.has(name)) push(`cast<${resolveType(name)}>`); // int(x)
        else if (name === "string" && argc === 0) { j = end + 1; push('""'); }
        else if (name === "string") push(argc === 1 && !/begin/.test(text.slice(j, end)) ? "" : "string"); // string("abc") / string(3, 'a')
        else if (Object.hasOwn(STD_CLASSES, name)) push(`${name}#std_${name}`); // runtime_error("…")
        else if (Object.hasOwn(STD_NAMES, name) && !STD_NAMES[name].value) push(`rawx${STD_NAMES[name].ret && STD_NAMES[name].ret!.k !== "raw" ? `<${typeText(STD_NAMES[name].ret!)}>` : ""} "${name.startsWith("__builtin") ? "" : "std::"}${name}"`);
        else if (std || RAW_TYPES.has(name) || RAW_FUNCS.has(name)) { const r = rawName(text, i, blockId); if (r) { j = r.end; push(r.ir); } else { err(blockId, `「std::${name}」を読めません`); push(name); } }
        else {
          const g = closest(name, [...funcs.keys(), ...Object.keys(GENERICS), ...Object.keys(ALGOS), ...Object.keys(BUILTINS), ...Object.keys(FN_ALIAS), ...Object.keys(STD_NAMES)]);
          err(blockId, `関数「${name}」は定義されていません${g ? `。もしかして「${g}」?` : ""}`);
          push(name);
        }
        continue;
      }
      if (next === "{" && structs.has(name) && !enumNames.has(name)) { push(`${name}#${structs.get(name)}`); continue; }
      if (enumNames.has(name) && next === ".") { push(`${name}#${structs.get(name)}`); continue; }
      if (id) { push(field(id)); continue; }
      if (funcs.has(name) && !std) { push(use(name, funcs.get(name)!)); continue; } // 関数の名前を値として使う
      if (CONST_ALIAS[name]) { push(CONST_ALIAS[name]); continue; }
      if (next === "{" && Object.hasOwn(STD_CLASSES, name)) { push(`${name}#std_${name}`); continue; }
      if (Object.hasOwn(STD_NAMES, name) && STD_NAMES[name].value) { const s = STD_NAMES[name]; push(`rawx${s.ret && s.ret.k !== "raw" ? `<${typeText(s.ret)}>` : ""} "${s.cpp}"`); continue; }
      if ((std || RAW_TYPES.has(name)) && (std || next === "<" || next === "{")) { const r = rawName(text, i, blockId); if (r) { j = r.end; push(r.ir); continue; } }
      if (/^(to(upper|lower)|is(digit|alpha|alnum|upper|lower|space|punct))$/.test(name)) { o = o.replace(/::\s*$/, ""); push(`rawx "::${name}"`); continue; } // transform(…, ::toupper)
      if (BUILTINS[name]?.ret && !BUILTINS[name].params.length) { push(`${name}()`); continue; } // pi は pi() と同じ
      if (CAST_WORDS.has(name) || TYPE_TEMPLATES.has(name) || name === "string" || name === "auto" || name === "void") { err(blockId, `「${text.trim().slice(0, 30)}」の宣言が読めません。「型 名前 = 値」の形で書いてください (名前は数字から始められません)`); push(name); continue; }
      const en = [...enumBlocks, ...innerEnums.map((x) => x.b)].find((e) => litOf(e, "members").split(",").some((x) => x.split("=")[0].trim() === name));
      if (en) { err(blockId, `「${name}」は enum の値です。「${litOf(en, "name")}::${name}」と書いてください`); push(name); continue; }
      const where = declOwners.get(name);
      const g = closest(name, [...scope.names(), ...funcs.keys()]);
      err(blockId, `変数「${name}」は未宣言です${where ? ` (${where.join("、")} の中で宣言されていますが、ここからは使えません。宣言より下の、同じ { } の中で使ってください)` : g ? `。もしかして「${g}」?` : structs.has(name) ? " (これは型の名前です)" : ` (先に「int ${name} = 0」のブロックを置いてください。文字なら "${name}" と書きます)`}`);
      push(name);
    }
    return o;
  }

  // 中身を調べない標準ライブラリの名前: std::foo<int>(…) / greater<int>()
  function rawName(text: string, i: number, blockId: string): { ir: string; end: number } | null {
    let k = /^\s*(std\s*::\s*)?/.exec(text.slice(i))![0].length + i, nm = "std", targs = "";
    for (;;) {
      const w = /^\s*([\p{L}_][\p{L}\p{N}_]*)/u.exec(text.slice(k));
      if (!w) return null;
      nm += `::${w[1]}`;
      k += w[0].length;
      if (/^\s*<(?![<=])/.test(text.slice(k)) && !targs) {
        const at = text.indexOf("<", k), end = matching(text, at);
        if (end > 0) {
          const inner = text.slice(at + 1, end), as = inner.trim() ? splitTop(inner).map((t) => resolveType(t, structs) ?? constValue(t, structs)?.toString() ?? null) : [];
          if (!as.includes(null)) { targs = `<${as.join(", ")}>`; k = end + 1; }
          else if (/^\s*[({]/.test(text.slice(end + 1))) { err(blockId, `「${nm}<${inner}>」の < > の中を読めません`); return null; }
        }
      }
      const m = /^\s*::/.exec(text.slice(k));
      if (!m) break;
      if (targs) return null;
      k += m[0].length;
    }
    if (/^\s*\{/.test(text.slice(k))) return { ir: `raw ${JSON.stringify(nm)}${targs ? ` ${targs}` : ""}`, end: k };
    return { ir: `rawx ${JSON.stringify(nm)}${targs ? ` ::${targs}` : ""}`, end: k };
  }

  // ---- 文字で書いた C++ (無名ラムダの { } の中と、「C++ を1行」のブロック) ----
  let textN = 0; // 文字の中で作った変数の ID
  const autoTypes = () => new Map([...structs, ["auto", "auto"]]);
  // [ ] の中の名前を ID に結びつける。クラスの変数を使うときは this
  // [p = std::move(p)] は inits に入れて返す
  function captureList(text: string, scope: Scope, blockId: string, inits: { name: string; id: string; ir: string }[]): string {
    const caps = splitTop(text).map((x) => x.trim()).filter(Boolean).flatMap((x) => {
      if (x === "&" || x === "=") return x;
      const eq = /^(&?)\s*([\p{L}_][\p{L}\p{N}_]*)\s*=(?!=)\s*([\s\S]+)$/u.exec(x);
      if (eq) { const id = `${blockId}_x${textN++}`; inits.push({ name: eq[2], id, ir: `${eq[1]}${eq[2]}#${id} = ${rewrite(eq[3], scope, blockId)}` }); return []; }
      if (x === "*this" && scope.lookup("this")) return `*this#${scope.lookup("this")}`;
      const amp = x.startsWith("&") ? "&" : "", n = x.replace(/^&\s*/, ""), id = scope.lookup(n);
      if (id?.startsWith("@")) return `&this#${scope.lookup("this")}`;
      if (!id) { err(blockId, `[ ] の中の「${n}」という変数はありません`); return "&"; }
      uses.push({ blockId, name: n, id });
      return n === "this" ? `&this#${id}` : `${amp}${n}#${id}`;
    });
    return [...new Set(caps)].join(", ");
  }
  // ラムダの中で使えるように名前を登録して、IR の [ ] を返す
  const capInit = (inits: { name: string; id: string; ir: string }[], scope: Scope): string => { inits.forEach((x) => scope.declare(x.name, x.id)); return inits.length ? ` [${inits.map((x) => x.ir).join(", ")}]` : ""; };
  function lambdaText(text: string, i: number, scope: Scope, blockId: string): { ir: string; end: number } | null {
    const e1 = matching(text, i);
    if (e1 < 0) return null;
    const m0 = /^\s*(\()?/.exec(text.slice(e1 + 1))!;
    let k = e1 + 1, ptext = "";
    if (m0[1]) { const at = e1 + m0[0].length, e2 = matching(text, at); if (e2 < 0) return null; ptext = text.slice(at + 1, e2); k = e2 + 1; }
    const m = /^\s*(mutable\b)?\s*(?:noexcept\b)?\s*(?:->\s*([^{]+?))?\s*\{/.exec(text.slice(k));
    if (!m) return null;
    const at = k + m[0].length - 1, e3 = matching(text, at);
    if (e3 < 0) { err(blockId, "ラムダの { } が閉じていません"); return null; }
    const inits: { name: string; id: string; ir: string }[] = [], cap = captureList(text.slice(i + 1, e1), scope, blockId, inits);
    const pr = parseParams(ptext, autoTypes(), "unused_");
    if (pr.error) err(blockId, pr.error);
    let ret = "";
    if (m[2]) { const r = m[2].trim() === "void" ? "void" : resolveType(m[2], structs); if (!r) err(blockId, `ラムダの返す型「${m[2]}」が不正です`); else ret = ` -> ${r}`; }
    scope.push();
    const ci = capInit(inits, scope);
    const ps = pr.params.map((p) => { const id = `${blockId}_x${textN++}`; scope.declare(p.name, id); return `${p.const ? "const " : ""}${p.name}#${id}: ${p.type}`; });
    const lines = cppStmts(text.slice(at + 1, e3), scope, blockId);
    scope.pop();
    return { ir: `fn ${JSON.stringify(cap)}${ci} (${ps.join(", ")})${m[1] ? " mutable" : ""}${ret} {\n${lines.join("\n")}\n}`, end: e3 + 1 };
  }
  // throw string("文字") は、いつも string で投げる。throw "文字" は、受ける catch に合わせて型検査が決める
  const asString = (t: string) => (/^(std::)?string\s*[({]/.test(t.trim()) ? "string " : "");
  // C++ の文を、IR の行にする
  function cppStmts(source: string, scope: Scope, blockId: string): string[] {
    const s = normalizeText(source).replace(/("(?:\\.|[^"\\])*"|(?<![\p{L}\p{N}_])'(?:\\.|[^'\\])+')|\/\/[^\n]*|\/\*[\s\S]*?\*\//gu, (_m, q: string | undefined) => q ?? " ").replace(/\[\[\s*(fallthrough|maybe_unused|nodiscard|likely|unlikely)\s*\]\]\s*;?/g, "");
    let i = 0;
    const res: string[] = [];
    const ws = () => { while (/\s/.test(s[i] ?? "")) i++; };
    const word = () => { ws(); return /^[\p{L}_][\p{L}\p{N}_]*/u.exec(s.slice(i))?.[0] ?? ""; };
    const eatWord = (w: string) => { if (word() !== w) return false; i += w.length; return true; };
    const paren = (): string => { ws(); const e = s[i] === "(" ? matching(s, i) : -1; if (e < 0) { err(blockId, "( ) が必要です"); i = s.length; return ""; } const t = s.slice(i + 1, e); i = e + 1; return t; };
    // 一番外側の stop の文字までを読む
    const until = (stop: string, t = s, from = i): number => { for (let j = from; j < t.length; j++) { if (stop.includes(t[j]) && !(t[j] === ":" && (t[j + 1] === ":" || t[j - 1] === ":"))) return j; if ("({[\"'".includes(t[j]) && !(t[j] === "'" && /[0-9]/.test(t[j - 1] ?? ""))) { if (t[j] === '"' || t[j] === "'") { const q = t[j++]; while (j < t.length && t[j] !== q) { if (t[j] === "\\") j++; j++; } } else { const e = matching(t, j); if (e < 0) return t.length; j = e; } } else if (t[j] === "<") j = angleEnd(t, j); } return t.length; };
    const parts = (t: string, sep: string): string[] => { const r: string[] = []; let a = 0; for (;;) { const e = until(sep, t, a); r.push(t.slice(a, e)); if (e >= t.length) return r; a = e + 1; } };
    const rw = (t: string) => rewrite(t.trim().replace(/\s*\n\s*/g, " "), scope, blockId);
    const body = () => { scope.push(); ws(); if (s[i] === "{") { i++; ws(); while (i < s.length && s[i] !== "}") { one(); ws(); } if (i >= s.length) err(blockId, "{ } の「}」が足りません"); i++; } else one(); scope.pop(); };
    const simple = (t: string) => { if (!t.trim()) return; const d = textDecl(t, scope, blockId); if (d) res.push(...d); else parts(t, ",").forEach((x) => res.push(rw(x))); }; // 「a = 1, b = 2」は順に実行する
    // 関数の中の struct・enum・using。using と typedef は別名として、ほかはそのままの C++ として出す
    const setType = (name: string, v: string) => { const k = `!${name}`, old = structs.get(k); structs.set(k, v); scope.onPop(() => { if (old === undefined) structs.delete(k); else structs.set(k, old); }); };
    const localType = (t: string, kw: string) => {
      if (/^using\s+(namespace\s+)?[\p{L}_][\p{L}\p{N}_:]*$/u.test(t)) return; // using namespace std; は、なくても同じ
      const u = kw === "using" ? /^using\s+([\p{L}_][\p{L}\p{N}_]*)\s*=\s*([\s\S]+)$/u.exec(t) : null, d = kw === "typedef" ? /^typedef\s+([\s\S]*[\s*&>])([\p{L}_][\p{L}\p{N}_]*)$/u.exec(t) : null;
      if (kw === "using" || kw === "typedef") {
        const name = u?.[1] ?? d?.[2], src = u?.[2] ?? d?.[1], ty = src && resolveType(src, structs);
        if (!name || !ty) err(blockId, `「${t}」が読めません。「using 名前 = 型」の形で書いてください`); else setType(name, `=${ty}`);
        return;
      }
      const m = /^(struct|class|union|enum(?:\s+(?:class|struct))?)\s+([\p{L}_][\p{L}\p{N}_]*)\s*(?::[^{]*)?\{/u.exec(t);
      if (!m) { const v = t.replace(/^(struct|class|union|enum)\s+/, ""); if (/^\w+\s*\{/.test(t)) err(blockId, `「${kw}」の後ろに、名前を書いてください`); else simple(v); return; } // struct P p;
      const end = matching(t, m[0].length - 1);
      if (end < 0) { err(blockId, "{ } の「}」が足りません"); return; }
      setType(m[2], "raw");
      if (m[1] === "enum") for (const x of splitTop(t.slice(m[0].length, end))) { const n = x.split("=")[0].trim(); if (IDENT.test(n)) scope.declare(n, `@raw:${n}`); }
      res.push(`raw_cpp(${JSON.stringify(`using namespace std; ${t.slice(0, end + 1)};`)})`);
      const rest = t.slice(end + 1).trim(); // struct P { … } p;
      if (rest) simple(`${m[2]} ${rest}`);
    };
    const one = (): void => {
      ws();
      if (i >= s.length) return;
      if (s[i] === ";") { i++; return; }
      if (s[i] === "}") { err(blockId, "「}」が多すぎます"); i = s.length; return; }
      if (s[i] === "{") { res.push("scope {"); body(); res.push("}"); return; }
      if (eatWord("if")) {
        const ct = eatWord("constexpr") ? "constexpr " : "";
        const cs = parts(paren(), ";");
        const dn = cs.length === 1 ? /^\s*(?:const\s+)?[\p{L}_][^=()]*[\s*&]([\p{L}_][\p{L}\p{N}_]*)\s*=(?!=)/u.exec(cs[0])?.[1] : undefined; // if (auto d = f())
        if (dn) cs.push(dn);
        if (cs.length > 1) { res.push("scope {"); scope.push(); simple(cs[0]); }
        res.push(`if ${ct}${rw(cs[cs.length - 1])} {`);
        body();
        if (eatWord("else")) { res.push("} else {"); body(); }
        res.push("}");
        if (cs.length > 1) { scope.pop(); res.push("}"); }
        return;
      }
      if (eatWord("while")) { res.push(`while ${rw(paren())} {`); body(); res.push("}"); return; }
      if (eatWord("do")) { res.push("do {"); body(); eatWord("while"); res.push(`} while ${rw(paren())}`); ws(); if (s[i] === ";") i++; return; }
      if (eatWord("for")) {
        const h = paren(), ps = parts(h, ";");
        scope.push();
        if (ps.length === 1) { // 範囲 for
          const [l, r] = [h.slice(0, until(":", h, 0)), h.slice(until(":", h, 0) + 1)];
          const v = rangeVar(l.trim(), blockId), list = rw(r);
          if (!v) { scope.pop(); body(); return; }
          v.vars.forEach((x) => scope.declare(x.name, x.id));
          res.push(v.vars.length === 2 ? `for ${v.mark}[${v.vars.map((x) => `${x.name}#${x.id}`).join(", ")}] in ${list} {` : `for ${v.mark}${v.vars[0].name}#${v.vars[0].id}${v.type ?? ""} in ${list} {`, ...(v.more ? [v.more] : []));
        } else if (ps.length === 2 && until(":", ps[1], 0) < ps[1].length) { // for (int i = 0; auto x : v)
          res.push("scope {");
          simple(ps[0]);
          const c = until(":", ps[1], 0), v = rangeVar(ps[1].slice(0, c).trim(), blockId), list = rw(ps[1].slice(c + 1));
          if (v) { v.vars.forEach((x) => scope.declare(x.name, x.id)); res.push(v.vars.length === 2 ? `for ${v.mark}[${v.vars.map((x) => `${x.name}#${x.id}`).join(", ")}] in ${list} {` : `for ${v.mark}${v.vars[0].name}#${v.vars[0].id}${v.type ?? ""} in ${list} {`, ...(v.more ? [v.more] : [])); }
          else res.push("scope {");
          body();
          scope.pop();
          res.push("}", "}");
          return;
        } else {
          const ds = ps[0].trim() ? textDecl(ps[0], scope, blockId) : null;
          if (!ds && ps[0].trim()) res.push(rw(ps[0]));
          const bound = ds?.[0]?.startsWith("bind "); // for (auto [i, j] = p; …) は、外側で取り出しておく
          if (bound) res.push("scope {", ...ds!);
          const step = parts(ps[2] ?? "", ",").filter((x) => x.trim()).map(rw).join(", ");
          res.push(`for ${(bound ? undefined : ds?.join(", ")) ?? `var _loop#${blockId}_x${textN++}: int = 0`}; ${ps[1].trim() ? rw(ps[1]) : "true"}; ${step} {`);
          if (bound) { body(); scope.pop(); res.push("}", "}"); return; }
        }
        body();
        scope.pop();
        res.push("}");
        return;
      }
      if (eatWord("switch")) {
        const h = parts(paren(), ";"), init = h.length === 2; // switch (int r = f(); r)
        if (init) { scope.push(); res.push("scope {"); simple(h[0]); }
        res.push(`switch ${rw(h[init ? 1 : 0])} {`);
        ws();
        if (s[i] === "{") i++;
        ws();
        while (i < s.length && s[i] !== "}") {
          const isCase = eatWord("case");
          if (!isCase && !eatWord("default")) { err(blockId, "switch の中には case か default を書いてください"); i = s.length; break; }
          const e = until(":");
          res.push(isCase ? `case ${rw(s.slice(i, e))} {` : "default {");
          i = e + 1;
          scope.push();
          ws();
          while (i < s.length && s[i] !== "}" && !["case", "default"].includes(word())) { one(); ws(); }
          scope.pop();
          res.push("}");
        }
        i++;
        res.push("}");
        if (init) { scope.pop(); res.push("}"); }
        return;
      }
      if (eatWord("try")) {
        res.push("try {");
        body();
        while (eatWord("catch")) {
          const p = paren().trim();
          scope.push();
          if (p === "...") res.push("} catch (...) {");
          else {
            const pr = parseParams(/^(const\s+)?[\p{L}_][\p{L}\p{N}_:]*(\s*&)?$/u.test(p) ? `${p} _e` : p, structs), q = pr.params[0], id = `${blockId}_x${textN++}`;
            if (!q) { err(blockId, pr.error ?? `catch ( ${p} ) が不正です`); res.push("} catch (...) {"); }
            else { scope.declare(q.name, id); res.push(`} catch (${q.name}#${id}: ${q.type}) {`); }
          }
          body();
          scope.pop();
        }
        res.push("}");
        return;
      }
      const lab = /^([\p{L}_][\p{L}\p{N}_]*)\s*:(?!:)/u.exec(s.slice(i)); // goto の飛び先「名前:」
      if (lab && !["case", "default", "public", "private", "protected"].includes(lab[1])) { i += lab[0].length; res.push(`label ${JSON.stringify(lab[1])}`); return; }
      const kw = word();
      const e = until(";");
      const t = s.slice(i, e).trim();
      i = e + 1;
      if (kw === "return" || kw === "throw") { const v = t.slice(kw.length).trim(); res.push(v ? `${kw} ${kw === "throw" ? asString(v) : ""}${rw(v)}` : kw); return; }
      if (kw === "break" || kw === "continue") { res.push(kw); return; }
      if (kw === "goto") { const n = t.slice(4).trim(); if (IDENT.test(n)) res.push(`goto ${JSON.stringify(n)}`); else err(blockId, `goto の飛び先「${n}」が不正です`); return; }
      if (kw === "static_assert") { const a = parts(t.slice(kw.length).trim().replace(/^\(([\s\S]*)\)$/, "$1"), ","); res.push(`static_assert ${a.map(rw).join(", ")}`); return; }
      if (kw === "delete") { const a = /^delete\s*\[\s*\]/.test(t); res.push(`${a ? "delete_arr" : "delete"}(${rw(t.replace(/^delete\s*(\[\s*\])?/, ""))})`); return; }
      if (kw === "else" || kw === "case") { err(blockId, `「${kw}」の場所が正しくありません`); return; }
      if (kw === "using" || kw === "typedef" || LOCAL_TYPES.has(kw)) { localType(t, kw); return; }
      simple(t);
    };
    while (ws(), i < s.length) one();
    return res;
  }
  // 名前の前の & (参照)・&& (auto&&)・* (ポインタ)
  const markOf = (t: string): string => (/^&\s*&/.test(t) ? "rref " : /^[&*]/.exec(t)?.[0] ?? "");
  // 範囲 for の変数の前に書いた型。中身と違う型 (vector<int> を double で受けるなど) のときに、型検査が使う
  const ITEM_TYPE = /^(const\s+)?[\p{L}_][\p{L}\p{N}_:<>, ]*?(?=[&*\s]\s*[&*]?\s*[\p{L}_][\p{L}\p{N}_]*$)/u;
  const CHARS = /^\s*const\s+char\s*\*\s*(?=[\p{L}_][\p{L}\p{N}_]*\s*$)/u; // for (const char* s : …)
  function itemType(text: string, mark: string): string {
    if (CHARS.test(text)) return `: ${resolveType("const char*", autoTypes())}`;
    const m = ITEM_TYPE.exec(text);
    if (!m || (mark && mark !== "&") || /^\s*\*/.test(text.slice(m[0].length))) return ""; // int*& p は、中身の型のままでよい
    const t = resolveType(m[0].slice(m[1]?.length ?? 0).trim(), autoTypes());
    return !t || /\bauto\b/.test(t) ? "" : `: ${m[1] ? "const " : ""}${t}`;
  }
  // 範囲 for の変数「auto& x」「auto& [k, v]」「int x」
  // more: 3 つ以上を取り出すとき (for (auto [a, b, c] : v))。1 つの変数で受けてから、中で分ける
  function rangeVar(text: string, blockId: string): { mark: string; vars: { name: string; id: string }[]; type?: string; more?: string } | null {
    const mb = /^(?:const\s+)?auto\s*(&{0,2})\s*\[([^\]]+)\]$/u.exec(text), ns = mb?.[2].split(",").map((x) => x.trim()) ?? [];
    if (mb && ns.length > 2 && ns.every((x) => IDENT.test(x))) {
      const tmp = { name: `_item${textN}`, id: `${blockId}_x${textN++}` }, vars = ns.map((name) => ({ name, id: `${blockId}_x${textN++}` }));
      return { mark: mb[1] ? "&" : "", vars: [tmp, ...vars], more: `bind ${mb[1] ? "&" : ""}[${vars.map((x) => `${x.name}#${x.id}`).join(", ")}] = ${tmp.name}#${tmp.id}` };
    }
    const kv = /^(?:const\s+)?(?:auto\s*)?&{0,2}\s*\[\s*([^\],]+?)\s*,\s*([^\],]+?)\s*\]$/u.exec(text);
    if (kv && IDENT.test(kv[1]) && IDENT.test(kv[2])) return { mark: /&\s*\[/.test(text) ? "" : "=", vars: [kv[1], kv[2]].map((name) => ({ name, id: `${blockId}_x${textN++}` })) };
    const raw = text.replace(CHARS, "").replace(ITEM_TYPE, "").trim().replace(/^\*\s*&/, "&");
    const mark = markOf(raw), name = raw.replace(/^[&*]+\s*/, "");
    if (!IDENT.test(name)) { err(blockId, `取り出す変数「${text}」が不正です`); return null; }
    return { mark, vars: [{ name, id: `${blockId}_x${textN++}` }], type: itemType(text, mark) };
  }
  // 「int x = 1, y = 2」の形の宣言なら、IR の宣言にする。宣言でなければ null
  // f<1, 2>(x) や Eq<int, T> の < から、対応する > の位置。型引数の < でなければ、そのままの位置
  function angleEnd(t: string, i: number): number {
    const nm = /([\p{L}_][\p{L}\p{N}_]*)\s*$/u.exec(t.slice(0, i))?.[1] ?? "";
    const known = TYPE_TEMPLATES.has(nm) || conceptIds.has(nm) || isConceptName(nm) || isConceptName(`${nm}_v`) || tmplNames.has(nm) || /_cast$|^get$/.test(nm);
    if (!known || t[i + 1] === "<") return i;
    for (let j = i, d = 0; j < t.length; j++) {
      if (t[j] === "<") d++;
      else if (t[j] === ">" && --d === 0) return j;
      else if ("({[".includes(t[j])) { const e = matching(t, j); if (e < 0) return i; j = e; }
      else if (";\"".includes(t[j])) return i;
    }
    return i;
  }
  function textDecl(text: string, scope: Scope, blockId: string): string[] | null {
    let t = text.trim().replace(/\s*\n\s*/g, " "), kw = "var";
    for (let m; (m = /^(static|constexpr|inline|volatile)\s+/.exec(t)); t = t.slice(m[0].length)) if (m[1] === "static") kw = "static"; else if (m[1] === "constexpr") kw = "const";
    t = t.replace(/^((?:const\s+)?)(?:std::)?(pair|tuple)\s+([\p{L}_][\p{L}\p{N}_]*)\s*(?=[({])/u, "$1auto $3 = $2"); // pair p{1, 2.5}
    t = t.replace(/^((?:const\s+)?)(?:std::)?vector\s+(?=[\p{L}_][\p{L}\p{N}_]*\s*=?\s*\{([\s\S]*)\}$)/u, (all, c: string, items: string) => { const e = litType(splitTop(items)); return e ? `${c}vector<${e}> ` : all; }); // vector v{1, 2, 3}
    const bind = /^(?:const\s+)?auto\s*(&{0,2})\s*\[([^\]]+)\]\s*=?\s*(.*)$/.exec(t);
    if (bind) {
      const v = rewrite(bind[3].replace(/^\{(.*)\}$/, "$1"), scope, blockId);
      const vs = bind[2].split(",").map((x) => x.trim()).map((n) => { const id = `${blockId}_x${textN++}`; scope.declare(n, id); return `${n}#${id}`; });
      return [`bind ${bind[1] === "&&" ? "rref " : bind[1]}[${vs.join(", ")}] = ${v}`];
    }
    const names = new Map([...autoTypes(), ...scope.consts()]);
    const fp = /^(.+?)\s*\(\s*\*\s*([\p{L}_][\p{L}\p{N}_]*)\s*\)\s*\(([^()]*)\)\s*(?:=\s*&?\s*([\s\S]+))?$/u.exec(t); // int (*f)(int) = g
    const ft = fp && resolveType(`function<${fp[1]}(${fp[3]})>`, structs);
    if (fp && ft) {
      const id = `${blockId}_x${textN++}`, v = fp[4] ? rewrite(fp[4], scope, blockId) : "";
      scope.declare(fp[2], id);
      return [`${kw} ${fp[2]}#${id}: ${ft}${v ? ` = ${v}` : ""}`];
    }
    for (const m of t.matchAll(/([\p{L}_][\p{L}\p{N}_]*)\s*((?:\[[^\]]*\]\s*)*)(?==(?!=)|\(|\{|,|$)/gu)) {
      const head = t.slice(0, m.index).trim();
      if (!head || (scope.lookup(head) && !structs.has(head))) continue;
      let ty = resolveType(head, names), k = kw;
      if (!ty && /\*\s*const$/.test(head)) { ty = resolveType(head.replace(/\s*const$/, ""), names); k = "const"; } // int* const p
      if (!ty && /^const\s/.test(head)) { ty = resolveType(head.slice(5), names); k = "const"; }
      if (!ty) continue;
      const base = head.replace(/^const\s+(?=.*[^&*]$)/, "").replace(/[\s*&]+$/, "");
      const out: string[] = [];
      for (const [q, d] of splitTop(t.slice(m.index!)).entries()) {
        const x = /^\s*([*&]*)\s*([\p{L}_][\p{L}\p{N}_]*)\s*((?:\[[^\]]*\]\s*)*)\s*(=|\(|\{)?([\s\S]*)$/u.exec(d);
        if (!x) { err(blockId, `「${d.trim()}」の宣言が不正です`); continue; }
        let type: string | null = q ? resolveType(base + x[1], names) : ty;
        if (q && /^cptr|^cref/.test(ty) && x[1]) type = resolveType(`const ${base}${x[1]}`, names);
        if (/^ptr<auto>$/.test(type ?? "")) type = "auto"; // auto* p = &x は、auto p = &x と同じ
        let init = x[4] === "=" ? x[5].trim() : x[4] === "{" ? `{${x[5].trim()}` : x[4] === "(" ? x[5].trim().replace(/\)$/, "") : "";
        if (x[3] && type) {
          const dims = [...x[3].matchAll(/\[([^\]]*)\]/g)].map((y) => y[1].trim());
          type = arrayType(type, dims, names, arrayCount(init));
          if (!type) err(blockId, `配列「${x[2]}」の大きさは、決まった整数 (または const の定数) にしてください。あとから大きさを決めるなら vector を使います`);
        }
        if (!type) continue;
        const id = `${blockId}_x${textN++}`;
        if (type.startsWith("function<")) scope.declare(x[2], id); // 再帰するラムダは、自分の名前を中で使う
        if (x[4] === "=" && !init) { err(blockId, `「${x[2]} =」の後ろに、最初の値を書いてください`); continue; }
        if (type === "auto" && x[4] === "{") init = init.replace(/^\{([\s\S]*)\}\s*$/, "$1"); // auto x{5} は int
        const v = init || x[4] === "(" ? rewrite(init, scope, blockId) : "";
        scope.declare(x[2], id);
        const size = k === "const" ? constValue(init.replace(/^\{(.*)\}$/, "$1"), names) : null;
        if (size !== null || names.has(`=${x[2]}`)) { scope.declare(`=${x[2]}`, String(size)); names.set(`=${x[2]}`, String(size)); } // 定数でなくなったら、外の同じ名前の定数も隠す
        if (type === "auto") out.push(`${k === "const" ? "const" : "auto"} ${x[2]}#${id}${k === "const" ? ": auto" : ""} = ${v}`);
        else out.push(`${k} ${x[2]}#${id}: ${type}${x[4] === "(" ? `(${v})` : v ? ` = ${v}` : ""}`);
      }
      return out;
    }
    return null;
  }
  // 値がどれも同じ種類の決まった値なら、その型 (vector v{1, 2, 3} の int)
  const litType = (xs: string[]): string | undefined => { const k = xs.map((x) => (/^[-+]?\d+$/.test(x.trim()) ? "int" : /^[-+]?(\d+\.\d*|\.\d+)$/.test(x.trim()) ? "double" : /^(true|false)$/.test(x.trim()) ? "bool" : /^'(\\.|[^'\\])'$/.test(x.trim()) ? "char" : "")); return k[0] && k.every((x) => x === k[0]) ? k[0] : undefined; };
  // int a[] = {1, 2, 3} の個数
  const arrayCount = (init: string): number | undefined => { const m = /^\{([\s\S]*)\}$/.exec(init.trim()); if (m) return splitTop(m[1]).filter((x) => x.trim()).length || undefined; const q = /^"((?:\\.|[^"\\])*)"$/.exec(init.trim()); return q ? new TextEncoder().encode(q[1].replace(/\\./g, "x")).length + 1 : undefined; };

  // ---- 値の穴 ----
  function slot(b: Blk, name: string, scope: Scope, what: string, required = true): string | null {
    const a = b.args[name];
    if (a && "blk" in a) return exprOf(a.blk, scope);
    const t = a && "lit" in a ? a.lit.trim() : "";
    if (!t) {
      if (required) err(b.id, `${what}の穴が空です`);
      return null;
    }
    return rewrite(t, scope, b.id);
  }
  // 条件の穴。= と == の打ち間違いを教える
  function condSlot(b: Blk, name: string, scope: Scope, what: string): string | null {
    const a = b.args[name];
    if (a && "lit" in a && /[^=<>!+\-*/%&|^]=[^=]/.test(` ${normalizeText(a.lit).replace(/"(\\.|[^"])*"|'(\\.|[^'\\])'/g, "")} `)) { err(b.id, `${what}で比べるときは = ではなく == を使います`); return null; }
    return slot(b, name, scope, what);
  }
  // いくつかの引数を , で並べる欄。空でもよい
  const argList = (b: Blk, name: string, scope: Scope): string | null => (has(b, name) ? slot(b, name, scope, "引数") : "");
  function inSlots(b: Blk, scope: Scope): (string | null)[] {
    return headParts(b).filter((p) => p.k === "in").map((p) => {
      const name = (p as { name: string }).name;
      const v = slot(b, name, scope, "値");
      // 色の欄は 0xRRGGBB と書けば、右端に不透明の FF を付けて 0xRRGGBBAA にする
      if (name === "color" && v !== null && /^0x[0-9a-fA-F]{6}$/.test(v)) return v + "FF";
      return v;
    });
  }
  const paren = (x: string) => (/^[\p{L}\p{N}_#.]+$/u.test(x) || (/^[\p{L}\p{N}_#.]+[([][^\n]*[)\]]$/u.test(x) && matching(x, x.search(/[([]/)) === x.length - 1) || /^"[^"]*"$/.test(x) ? x : `(${x})`);

  // 作った関数の呼び出し。後ろの空の欄は、デフォルト値があれば省略できる
  function callText(b: Blk, scope: Scope): string | null {
    const fid = typeof b.extra?.fid === "string" ? b.extra.fid : undefined;
    const name = fid ? irName.get(fid) : undefined;
    if (!fid || !name) { err(b.id, "呼び出す関数が見つかりません (定義のブロックが消されたか、名前が不正です)"); return null; }
    const argc = Number(b.extra?.argc ?? 0);
    const optional = Number(b.extra?.optional ?? 0);
    let last = argc;
    while (last > argc - optional && !has(b, `a${last - 1}`)) last--;
    const args: (string | null)[] = [];
    const labels = (b.extra?.labels as string[] | undefined) ?? [];
    for (let i = 0; i < last; i++) if (labels[i]?.endsWith("...")) { const a = has(b, `a${i}`) ? argList(b, `a${i}`, scope) : ""; if (a !== "") args.push(a); } else args.push(slot(b, `a${i}`, scope, `${i + 1}番目の引数${labels[i] ? `「${labels[i]}」` : ""}`));
    return args.includes(null) ? null : `${name}#${fid}(${args.join(", ")})`;
  }
  // 決まった形のブロック (メソッドの形・標準関数の形)
  function tableCall(b: Blk, scope: Scope): string | null | undefined {
    const m = METHOD_BLOCKS[b.def], g = GENERIC_BLOCKS[b.def];
    if (!m && !g) return undefined;
    const keys = m ? [m[0], ...m.slice(2)] : g.slice(1);
    const JP: Record<string, string> = { it: "イテレータ", first: "始まり", last: "終わり", f: "関数", p: "pair", q: "入れ物", o: "optional", t: "tuple", n: "数", init: "最初の値", list: "リスト", x: "値", dict: "辞書", key: "キー", index: "番号", size: "大きさ", s: "文字列", target: "変数", value: "値", cmp: "並べ方の関数" };
    const vs = keys.map((k) => slot(b, k, scope, JP[k] ?? "値"));
    if (vs.includes(null)) return null;
    return m ? `${paren(vs[0]!)}.${m[1]}(${vs.slice(1).join(", ")})` : `${g[0]}(${vs.join(", ")})`;
  }
  const typeOk = (b: Blk, t: string, what: string): string | null => {
    const resolved = resolveType(t, structs);
    if (resolved) return resolved;
    const w = /[\p{L}_][\p{L}\p{N}_]*/u.exec(t.replace(/\b(std::|const|list|vector|array|dict|map)\b/g, ""))?.[0] ?? "";
    const g = w ? closest(w, [...[...structs.keys()].filter((k) => IDENT.test(k)), "int", "double", "string", "bool", "char", "float", "unsigned", "vector", "list", "dict"]) : undefined;
    err(b.id, !t ? `${what}の型が空です` : /^const\b/.test(t) ? `${what}の型「${t}」が不正です。変えられない変数は「const」のブロックを使ってください` : `${what}の型「${t}」が不正です${g ? `。もしかして「${g}」?` : ` (${TYPE_HELP})`}`);
    return null;
  };

  // 穴に文字で「1 + 2」と打ったものは、ブロックを入れたときと同じように、先に計算する
  const typed = (b: Blk, k: string, x: string): string => { const a = b.args[k]; return a && "lit" in a ? paren(x) : x; };
  function exprOf(b: Blk, scope: Scope): string | null {
    const infix = INFIX[b.def];
    if (infix) {
      const x = slot(b, "a", scope, "左の値"), y = slot(b, "b", scope, "右の値");
      return x === null || y === null ? null : `(${typed(b, "a", x)} ${infix} ${typed(b, "b", y)})`;
    }
    const t = tableCall(b, scope);
    if (t !== undefined) return t;
    switch (b.def) {
      case "op_not": case "op_bit_not": { const x = slot(b, "a", scope, "値"); return x === null ? null : `(${b.def === "op_not" ? "!" : "~"}${paren(x)})`; }
      case "op_xor": case "op_xand": { // 数が入っても、正しいか正しくないかで比べる
        const x = slot(b, "a", scope, "左の値"), y = slot(b, "b", scope, "右の値");
        return x === null || y === null ? null : `(!(${x}) ${b.def === "op_xor" ? "!=" : "=="} !(${y}))`;
      }
      case "op_nand": case "op_nor": {
        const x = slot(b, "a", scope, "左の値"), y = slot(b, "b", scope, "右の値");
        return x === null || y === null ? null : `(!((${x}) ${b.def === "op_nand" ? "&&" : "||"} (${y})))`;
      }
      case "address_of": { const x = slot(b, "x", scope, "対象"); return x === null ? null : `&(${x})`; }
      case "deref": { const x = slot(b, "x", scope, "対象"); return x === null ? null : `(*(${x}))`; }
      case "post_inc": case "post_dec": { const x = slot(b, "target", scope, "対象"); return x === null ? null : `(${paren(x)}${b.def === "post_inc" ? "++" : "--"})`; }
      case "pre_inc": case "pre_dec": { const x = slot(b, "target", scope, "対象"); return x === null ? null : `(${b.def === "pre_inc" ? "++" : "--"}${paren(x)})`; }
      case "nullptr": return "nullptr";
      case "nullopt": return 'rawx<nullopt> "std::nullopt"';
      case "pair_first": case "pair_second": { const x = slot(b, "p", scope, "pair"); return x === null ? null : `${paren(x)}.${b.def.slice(5)}`; }
      case "tuple_get": {
        const x = slot(b, "t", scope, "tuple"), n = litOf(b, "i");
        if (!/^\d+$/.test(n)) { err(b.id, "get< > の中は、0 から始まる番号にしてください"); return null; }
        return x === null ? null : `tget<${n}>(${x})`;
      }
      case "tuple_make": { const a = argList(b, "items", scope); return a === null ? null : `make_tuple(${a})`; }
      case "dynamic_cast": { const ty = typeOk(b, litOf(b, "type"), "変換先"), v = slot(b, "value", scope, "値"); return !ty || v === null ? null : `dynamic_cast<${ty}>(${v})`; }
      case "lambda_value": {
        const inits: { name: string; id: string; ir: string }[] = [], v = b.args.value, cap = captureList(litOf(b, "capture"), scope, b.id, inits), pr = parseParams(litOf(b, "params"), autoTypes(), "unused_");
        if (pr.error) { err(b.id, pr.error); return null; }
        scope.push();
        const ci = capInit(inits, scope), ps = paramList(b, pr.params, scope), r = v && has(b, "value") ? slot(b, "value", scope, "返す値") : "";
        scope.pop();
        return r === null ? null : `fn ${JSON.stringify(cap)}${ci} (${ps.join(", ")}) { ${r ? `return ${r}` : ""} }`;
      }
      case "raw_cpp_expr": return `raw_cpp_expr(${JSON.stringify(rawOf(b, "code"))})`;
      case "var_value": { const n = litOf(b, "name"); if (!n) { err(b.id, "変数の名前が空です"); return null; } return rewrite(n, scope, b.id); }
      case "cast": {
        const ty = typeOk(b, litOf(b, "type"), "変換先"), v = slot(b, "value", scope, "値");
        return !ty || v === null ? null : `cast<${ty}>(${v})`;
      }
      case "forward": {
        const t = litOf(b, "type"), dt = /^decltype\s*\(/.test(t), ty = dt ? "" : typeOk(b, t, "渡す"), v = slot(b, "x", scope, "引数");
        return ty === null || v === null ? null : dt ? `fwdx(${v})` : `forward<${ty}>(${v})`;
      }
      case "fold": return rewrite(`(${litOf(b, "left")} ${litOf(b, "op")} ${litOf(b, "right")})`, scope, b.id);
      case "pack_size": return rewrite(`sizeof...(${litOf(b, "name")})`, scope, b.id);
      case "sizeof": { const ty = typeOk(b, litOf(b, "type"), "sizeof "); return ty && `sizeof<${ty}>`; }
      case "new_obj": case "make_unique": case "make_shared": {
        const ty = typeOk(b, litOf(b, "type"), "作るもの"), a = argList(b, "args", scope);
        return !ty || a === null ? null : `${b.def === "new_obj" ? "new" : b.def}<${ty}>(${a})`;
      }
      case "list_make": {
        const ty = typeOk(b, litOf(b, "elem"), "中身"), a = argList(b, "items", scope);
        return !ty || a === null ? null : `list<${ty}>{${a}}`;
      }
      case "struct_make": case "class_make": {
        const key = b.def === "struct_make" ? "name" : "cls", n0 = litOf(b, key), n = alias.get(n0) ?? n0, a = argList(b, b.def === "struct_make" ? "values" : "args", scope);
        if (!classes.has(n)) { const g = closest(n, classes.keys()); err(b.id, `構造体・クラス「${n}」はありません${g ? `。もしかして「${g}」?` : ""}`); return null; }
        return a === null ? null : b.def === "struct_make" ? `${n}#${structs.get(n)}{${a}}` : `${n}#${structs.get(n)}(${a})`;
      }
      case "enum_value": {
        const n0 = litOf(b, "name"), name = alias.get(n0) ?? n0, id = structs.get(name);
        if (!id || !enumNames.has(name)) { const g = closest(name, enumNames); err(b.id, `enum「${name}」がありません${g ? `。もしかして「${g}」?` : ""}`); return null; }
        return `${name}#${id}.${litOf(b, "member")}`;
      }
      case "op_cond": {
        const c = condSlot(b, "c", scope, "条件"), x = slot(b, "a", scope, "左の値"), y = slot(b, "b", scope, "右の値");
        return c === null || x === null || y === null ? null : `(${typed(b, "c", c)} ? ${typed(b, "a", x)} : ${typed(b, "b", y)})`;
      }
      case "method_value": return methodText(b, scope);
      case "call_value": return callText(b, scope);
      case "call_var_value": return callVarText(b, scope);
    }
    if (BUILTINS[b.def]) {
      const args = inSlots(b, scope);
      return args.includes(null) ? null : `${b.def}(${args.join(", ")})`;
    }
    err(b.id, "このブロックは値としては使えません");
    return null;
  }
  function methodText(b: Blk, scope: Scope): string | null {
    const o = slot(b, "obj", scope, "オブジェクト"), m = litOf(b, "name"), a = argList(b, "args", scope);
    if (!goodIdent(b, m, "メソッド")) return null;
    return o === null || a === null ? null : `${paren(o)}.${m}(${a})`;
  }
  function callVarText(b: Blk, scope: Scope): string | null {
    const f = litOf(b, "fn"), a = argList(b, "args", scope);
    if (!goodIdent(b, f, "関数")) return null;
    return a === null ? null : rewrite(`${f}(`, scope, b.id) + `${a})`;
  }

  // ================ 3. 文 ================
  function stmts(list: Blk[], ind: number, scope: Scope): void {
    let prev = "", ct = false; // ct: if constexpr の続き
    list.forEach((b, i) => {
      if (b.def === "cpp_comment" && ["else", "else_if"].includes(list.slice(i + 1).find((x) => x.def !== "cpp_comment")?.def ?? "")) return; // if と else の間のメモは出さない
      if ((b.def === "catch" || b.def === "catch_all") && prev !== "try_catch" && prev !== "catch") { err(b.id, "catch は、try … catch のすぐ下に置いてください"); return; }
      if ((b.def === "else" || b.def === "else_if") && prev !== "if" && prev !== "else_if" && prev !== "if_constexpr") { err(b.id, `「${b.def === "else" ? "else" : "else if"}」は、if か else if のすぐ下に置いてください`); return; }
      if (b.def !== "else_if" && b.def !== "cpp_comment") ct = b.def === "if_constexpr";
      stmt(b, ind, scope, ct);
      if (b.def !== "cpp_comment") prev = b.def;
    });
  }
  function body(b: Blk, key: string, ind: number, scope: Scope): void {
    scope.push();
    stmts(b.bodies?.[key] ?? [], ind + 1, scope);
    scope.pop();
  }
  // 引数を宣言して、IR の「名前#ID: 型 = 値」の並びにする
  function paramList(b: Blk, ps: ParamText[], scope: Scope): string[] {
    const seen = new Set<string>();
    return ps.map((p, i) => {
      if (seen.has(p.name)) err(b.id, `引数「${p.name}」が2つあります`);
      seen.add(p.name);
      const def = p.def ? ` = ${rewrite(p.def, scope, b.id)}` : "";
      return { p, id: `${b.id}_p${i}`, def };
    }).map(({ p, id, def }) => { scope.declare(p.name, id); if (p.type.endsWith("...")) packIds.add(id); return `${p.const ? "const " : ""}${p.name}#${id}: ${p.type}${def}`; });
  }

  // 変数のブロックの型。std::array のブロックは、型と大きさの欄を 1 つの型にする
  const declType = (b: Blk) => (b.def === "decl_std_array" ? stdArrayText(litOf(b, "type"), litOf(b, "size")) : litOf(b, "type"));
  const declTypeOk = (b: Blk, t: string, what: string, names: ReadonlyMap<string, string>): string | null => {
    if (b.def !== "decl_std_array") return typeOk(b, t, what);
    const type = resolveType(t, names), elem = litOf(b, "type").replace(/^(?:(?:static|inline|volatile|constexpr|const|mutable)\s+)*/, "");
    if (!type && resolveType(stdArrayText(elem, litOf(b, "size")), names)) return typeOk(b, t, what); // 型と大きさは正しい: ここでは使えない static など
    if (!type && (resolveType(elem, names) || typeOk(b, elem, `${what}の中身`))) err(b.id, `配列「${litOf(b, "name")}」の大きさは、決まった整数 (または const の定数) にしてください。あとから大きさを決めるなら vector<型> を使います`);
    return type;
  };
  // 変数を作るブロック。place: グローバル変数として出すときの修飾 (null ならローカル)
  function declare(b: Blk, ind: number, scope: Scope, place: string | null): void {
    const { name, dims } = splitDims(b.def === "decl_array" ? `${litOf(b, "name")}[${litOf(b, "size")}]` : litOf(b, "name"));
    const kw = place === null ? { decl_const: "const", decl_static: "static", decl_auto: "auto" }[b.def] ?? "var" : b.def === "decl_const" ? `${place}const` : `${place}global`;
    if (!goodIdent(b, name, "変数")) return;
    const done = (line: string) => { scope.declare(name, b.id); emit(line, b.id, ind); };
    const unknown = () => { scope.declare(name, b.id); }; // エラーがあっても名前は登録して、使う側に余計なエラーを出さない
    switch (b.def) {
      case "decl_auto": {
        const v = slot(b, "value", scope, "最初の値");
        if (v === null) return unknown();
        return done(place === null ? `auto ${name}#${b.id} = ${v}` : `${kw} ${name}#${b.id}: auto = ${v}`);
      }
      case "class_new": case "unique_new": case "shared_new": {
        const type = typeOk(b, litOf(b, b.def === "class_new" ? "cls" : "type"), b.def === "class_new" ? "クラス" : "ポインタ"), a = argList(b, "args", scope);
        if (!type || a === null) return unknown();
        if (b.def !== "class_new") { const u = b.def === "unique_new" ? "unique" : "shared"; return done(`${kw} ${name}#${b.id}: ${u}_ptr<${type}> = make_${u}<${type}>(${a})`); }
        if (place !== null) return done(`${kw} ${name}#${b.id}: ${type}${a ? ` = ${type}(${a})` : ""}`);
        return done(`var ${name}#${b.id}: ${type}${a ? `(${a})` : ""}`);
      }
      default: {
        let tt = declType(b).replace(/^(inline|volatile)\s+/, ""), k = kw;
        if (/^static\s/.test(tt) && place === null) { tt = tt.slice(6).trim(); k = "static"; }
        // 型の欄に「const int」と書いたら、const の変数にする
        if (/^(const|constexpr)\s/.test(tt) && !resolveType(tt, structs) && resolveType(tt.replace(/^\w+/, ""), structs) && (b.def === "decl" || b.def === "decl_std_array")) { tt = tt.replace(/^\w+/, "").trim(); k = `${place ?? ""}const`; }
        if (/\*\s*const$/.test(tt)) { tt = tt.replace(/\s*const$/, ""); k = `${place ?? ""}const`; } // int* const p (指す先を変えられないポインタ)
        // 「auto」「auto&」「const auto&」は、最初の値から型を決める
        if (/^(const\s+)?auto\b/.test(tt) && place === null && !dims.length) {
          const c = /^const/.test(tt), ref = tt.replace(/^const\s+/, "").slice(4).trim();
          const v = slot(b, "value", scope, "最初の値");
          if (v === null) return unknown();
          if (ref === "*" || !ref) return done(c ? `const ${name}#${b.id}: auto = ${v}` : `auto ${name}#${b.id} = ${v}`);
          if (ref === "&" || ref === "&&") return done(`var ${name}#${b.id}: ${ref === "&&" ? `rref<${c ? "const " : ""}` : c ? "cref<" : "ref<"}auto> = ${v}`);
        }
        let type = declTypeOk(b, tt, "変数", new Map([...structs, ...scope.consts()]));
        if (type && dims.length) {
          type = arrayType(type, dims, new Map([...structs, ...scope.consts()]), arrayCount(litOf(b, "value")));
          if (!type) err(b.id, `配列「${name}」の大きさは、決まった整数 (または const の定数) にしてください。あとから大きさを決めるなら vector<型> を使います`);
        }
        if (!type) return unknown();
        if (type.startsWith("function<") && place === null) scope.declare(name, b.id); // 再帰するラムダは、自分の名前を中で使う
        const v = b.def !== "decl_uninit" && has(b, "value") ? slot(b, "value", scope, "最初の値") : null; // 最初の値の中では、この変数はまだ使えない
        if (b.def !== "decl_uninit" && has(b, "value") && v === null) return unknown();
        if (/const$/.test(k) && !v) { err(b.id, "const の変数には、最初の値が必要です"); return unknown(); }
        return done(`${k} ${name}#${b.id}: ${type}${b.def === "decl_uninit" ? (place === null ? " uninit" : "") : v ? ` = ${v}` : ""}`);
      }
    }
  }

  function stmt(b: Blk, ind: number, scope: Scope, ct = false): void {
    const block = (head: string, key = "body0") => { emit(`${head} {`, b.id, ind); body(b, key, ind, scope); emit("}", b.id, ind); };
    if (b.def === "cpp_comment") { emit(`comment(${JSON.stringify(rawOf(b, "text"))})`, b.id, ind); return; }
    if (GLOBAL_DEFS.has(b.def)) { declare(b, ind, scope, null); return; }
    if (b.def === "decl_bind") {
      const ns = litOf(b, "names").replace(/^\[|\]$/g, "").split(",").map((x) => x.trim()), v = slot(b, "value", scope, "分ける値");
      const amp = /^&/.test(ns[0]) ? "&" : "";
      if (amp) ns[0] = ns[0].slice(1).trim();
      if (!ns.every((n) => goodIdent(b, n, "変数"))) return;
      ns.forEach((n, i) => scope.declare(n, `${b.id}_n${i}`));
      if (v !== null) emit(`bind ${amp}[${ns.map((n, i) => `${n}#${b.id}_n${i}`).join(", ")}] = ${v}`, b.id, ind);
      return;
    }
    if (b.def === "cpp_line") { for (const l of cppStmts(rawOf(b, "line"), scope, b.id)) emit(l, b.id, ind); return; }
    if (b.def === "cout") { const v = slot(b, "value", scope, "表示する値"); if (v !== null) emit(`rawx<ostream#std_ostream> "std::cout" << ${v}`, b.id, ind); return; }
    if (b.def === "getline") { const t = slot(b, "target", scope, "変数"); if (t !== null) emit(`getline(rawx<istream#std_istream> "std::cin", ${t})`, b.id, ind); return; }
    if (COMPOUND[b.def]) {
      const t = slot(b, "target", scope, "代入先"), v = slot(b, "value", scope, "値");
      if (t !== null && v !== null) emit(`${t} ${COMPOUND[b.def]} ${v}`, b.id, ind);
      return;
    }
    const tc = tableCall(b, scope);
    if (tc !== undefined) { if (tc !== null) emit(tc, b.id, ind); return; }
    switch (b.def) {
      case "if": case "if_else": {
        const c = condSlot(b, "cond", scope, "条件");
        emit(`if ${c ?? "true"} {`, b.id, ind);
        body(b, "body0", ind, scope);
        if (b.def === "if_else") { emit("} else {", b.id, ind); body(b, "body1", ind, scope); }
        emit("}", b.id, ind);
        return;
      }
      case "if_constexpr": block(`if constexpr ${condSlot(b, "cond", scope, "条件") ?? "true"}`); return;
      case "else_if": block(`else if ${ct ? "constexpr " : ""}${condSlot(b, "cond", scope, "条件") ?? "false"}`); return;
      case "else": block("else"); return;
      case "case": case "default": err(b.id, `「${b.def}」は switch の中に置いてください`); return;
      case "switch": {
        const value = slot(b, "value", scope, "switch の値");
        scope.push();
        emit(`switch ${value ?? "0"} {`, b.id, ind);
        for (const arm of b.bodies?.body0 ?? []) {
          if (arm.def === "cpp_comment") continue;
          if (arm.def === "case") emit(`case ${slot(arm, "value", scope, "case の値") ?? "0"} {`, arm.id, ind + 1);
          else if (arm.def === "default") emit("default {", arm.id, ind + 1);
          else { err(arm.id, "switch の中には case または default ブロックだけ置けます"); continue; }
          body(arm, "body0", ind + 1, scope);
          emit("}", arm.id, ind + 1);
        }
        emit("}", b.id, ind);
        scope.pop();
        return;
      }
      case "repeat": block(`repeat ${slot(b, "count", scope, "回数") ?? "0"}`); return;
      case "forever": block("forever"); return;
      case "defer": block("defer"); return;
      case "scope": block("scope"); return;
      case "while": block(`while ${condSlot(b, "cond", scope, "while の条件") ?? "false"}`); return;
      case "do_while": {
        const c = condSlot(b, "cond", scope, "do … while の条件");
        emit("do {", b.id, ind);
        body(b, "body0", ind, scope);
        emit(`} while ${c ?? "false"}`, b.id, ind);
        return;
      }
      case "for_each": case "cpu_for_each": case "gpu_for_each": {
        const par = b.def === "gpu_for_each" ? "gpu " : b.def === "cpu_for_each" ? "cpu " : "";
        // 名前の前の & は参照、* はポインタ。「auto& x」や「int x」のように型まで書いてもよい
        const kv = /^(?:const\s+)?(?:auto\s*)?&{0,2}\s*\[\s*([^\],]+?)\s*,\s*([^\],]+?)\s*\]$/u.exec(litOf(b, "name")); // auto& [k, v]
        if (kv && !par) {
          const d = slot(b, "list", scope, "リスト");
          if (!goodIdent(b, kv[1], "1つ目の変数") || !goodIdent(b, kv[2], "2つ目の変数")) return;
          scope.push();
          scope.declare(kv[1], `${b.id}_k`);
          scope.declare(kv[2], `${b.id}_i`);
          if (d !== null) block(`for ${/^(const\s+)?auto\s*\[/.test(litOf(b, "name")) ? "=" : ""}[${kv[1]}#${b.id}_k, ${kv[2]}#${b.id}_i] in ${d}`); else body(b, "body0", ind, scope);
          scope.pop();
          return;
        }
        const raw = litOf(b, "name").replace(CHARS, "").replace(ITEM_TYPE, "").trim();
        const mark = markOf(raw), name = raw.replace(/^[&*\s]+/, "");
        const list = slot(b, "list", scope, "リスト");
        if (!goodIdent(b, name, "取り出す変数")) return;
        scope.push();
        const id = `${b.id}_i`;
        scope.declare(name, id);
        if (list !== null) block(`${par}for ${mark}${name}#${id}${itemType(litOf(b, "name"), mark)} in ${list}`); else body(b, "body0", ind, scope);
        scope.pop();
        return;
      }
      case "for_each_kv": {
        const k = litOf(b, "key"), v = litOf(b, "name"), d = slot(b, "dict", scope, "辞書");
        if (!goodIdent(b, k, "キーの変数") || !goodIdent(b, v, "値の変数")) return;
        scope.push();
        scope.declare(k, `${b.id}_k`);
        scope.declare(v, `${b.id}_i`);
        if (d !== null) block(`for [${k}#${b.id}_k, ${v}#${b.id}_i] in ${d}`); else body(b, "body0", ind, scope);
        scope.pop();
        return;
      }
      case "for": case "cpu_for": case "gpu_for": {
        const par = b.def === "gpu_for" ? "gpu " : b.def === "cpu_for" ? "cpu " : "";
        const name = litOf(b, "name"), auto = litOf(b, "type") === "auto", type = auto ? "auto" : typeOk(b, litOf(b, "type"), "for の変数");
        if (!goodIdent(b, name, "for の変数") || !type) return;
        // 最初の値の欄に「0, j = 9」と書くと、変数を2つ以上作れる
        const [first, ...more] = splitTop(litOf(b, "start"));
        const start = more.length ? rewrite(first, scope, b.id) : slot(b, "start", scope, "最初の値");
        scope.push();
        const id = `${b.id}_i`;
        const head = [auto ? `auto ${name}#${id} = ${start ?? "0"}` : `var ${name}#${id}: ${type} = ${start ?? "0"}`];
        scope.declare(name, id);
        more.forEach((t, i) => {
          const m = /^\s*([*]?)\s*([\p{L}_][\p{L}\p{N}_]*)\s*=(?!=)\s*(.+)$/u.exec(t);
          if (!m) { err(b.id, `for の「,」の後ろは「j = 9」のように、もう1つの変数を書いてください (「${t.trim()}」は読めません)`); return; }
          const v = rewrite(m[3], scope, b.id), id2 = `${b.id}_j${i}`;
          scope.declare(m[2], id2);
          head.push(auto ? `auto ${m[2]}#${id2} = ${v}` : `var ${m[2]}#${id2}: ${type} = ${v}`);
        });
        const steps = splitTop(litOf(b, "step"));
        const cond = condSlot(b, "cond", scope, "続ける条件"), step = steps.length > 1 ? steps.map((t) => rewrite(t.trim(), scope, b.id)).join(", ") : slot(b, "step", scope, "1回ごとの変化");
        block(`${par}for ${head.join(", ")}; ${cond ?? "true"}; ${step ?? `${name}#${id} += 0`}`);
        scope.pop();
        return;
      }
      case "lambda_def": {
        const name = litOf(b, "name");
        if (!goodIdent(b, name, "ラムダ")) return;
        const pr = parseParams(litOf(b, "params"), structs);
        if (pr.error) { err(b.id, pr.error); scope.declare(name, b.id); return; }
        const rt = litOf(b, "ret"), ret = !rt || rt === "auto" ? "" : rt === "void" ? " -> void" : ` -> ${typeOk(b, rt, "返す値") ?? "void"}`;
        const inits: { name: string; id: string; ir: string }[] = [], cap = captureList(litOf(b, "capture"), scope, b.id, inits);
        scope.push();
        const ci = capInit(inits, scope);
        const ps = paramList(b, pr.params, scope);
        emit(`lambda ${name}#${b.id} ${JSON.stringify(cap)}${ci} (${ps.join(", ")})${ret} {`, b.id, ind);
        stmts(b.bodies?.body0 ?? [], ind + 1, scope);
        emit("}", b.id, ind);
        scope.pop();
        scope.declare(name, b.id); // 自分自身は、中からは呼べない (C++ と同じ)
        return;
      }
      case "raw_cpp": emit(`raw_cpp(${JSON.stringify(rawOf(b, "code"))})`, b.id, ind); return;
      case "inc": case "dec": {
        const t = slot(b, "target", scope, "対象");
        if (t !== null) emit(`${t}${b.def === "inc" ? "++" : "--"}`, b.id, ind);
        return;
      }
      case "delete_obj": {
        const t = slot(b, "ptr", scope, "ポインタ");
        if (t !== null) emit(`delete(${t})`, b.id, ind);
        return;
      }
      case "delete_arr": {
        const t = slot(b, "ptr", scope, "ポインタ");
        if (t !== null) emit(`delete_arr(${t})`, b.id, ind);
        return;
      }
      case "try_catch": case "catch": case "catch_all": {
        const key = b.def === "try_catch" ? "body1" : "body0", id = `${b.id}_e`;
        let errName = litOf(b, "err"), head = "...";
        if (b.def !== "catch_all") {
          if (!goodIdent(b, errName, "catch の変数")) errName = "_e";
          head = `${errName}#${id}: ${typeOk(b, litOf(b, "type") || "string", "catch ") ?? "string"}`;
        }
        if (b.def === "try_catch") { emit("try {", b.id, ind); body(b, "body0", ind, scope); }
        scope.push();
        if (b.def !== "catch_all") scope.declare(errName, id);
        emit(`${b.def === "try_catch" ? "} " : ""}catch (${head}) {`, b.id, ind);
        stmts(b.bodies?.[key] ?? [], ind + 1, scope);
        scope.pop();
        emit("}", b.id, ind);
        return;
      }
      case "rethrow": emit("throw", b.id, ind); return;
      case "remove_if": {
        const l = slot(b, "list", scope, "リスト"), f = slot(b, "f", scope, "条件の関数");
        if (l !== null && f !== null) emit(`${paren(l)}.erase(remove_if(${paren(l)}.begin(), ${paren(l)}.end(), ${f}), ${paren(l)}.end())`, b.id, ind);
        return;
      }
      case "throw": {
        const v = slot(b, "value", scope, "throw の値");
        if (v !== null) emit(`throw ${asString(litOf(b, "value"))}${v}`, b.id, ind);
        return;
      }
      case "assert": case "static_assert": {
        const c = condSlot(b, "cond", scope, `${b.def} の条件`);
        const m = has(b, "msg") ? slot(b, "msg", scope, "メッセージ") : null;
        if (c !== null) emit(m ? `${b.def} ${c}, ${m}` : `${b.def} ${c}`, b.id, ind);
        return;
      }
      case "wait_frame": emit("wait_frame", b.id, ind); return;
      case "sound_wait": {
        const n = slot(b, "name", scope, "音の名前");
        if (n === null) return;
        emit(`sound_play(${n})`, b.id, ind);
        emit(`while sound_playing(${n}) {`, b.id, ind);
        emit("wait_frame", b.id, ind + 1);
        emit("}", b.id, ind);
        return;
      }
      case "break": case "continue": emit(b.def, b.id, ind); return;
      case "goto": case "label_def": {
        const n = litOf(b, "label").replace(/\s*[:;]$/, "");
        if (goodIdent(b, n, "goto の飛び先")) emit(`${b.def === "goto" ? "goto" : "label"} ${JSON.stringify(n)}`, b.id, ind);
        return;
      }
      case "return": {
        if (!has(b, "value")) { emit("return", b.id, ind); return; }
        const v = slot(b, "value", scope, "返す値");
        if (v !== null) emit(`return ${v}`, b.id, ind);
        return;
      }
      case "print": case "print2": case "print3": case "print_inline": {
        const keys = b.def === "print2" ? ["a", "b"] : b.def === "print3" ? ["a", "b", "c"] : ["value"];
        const vs = keys.map((k) => slot(b, k, scope, "表示する値"));
        if (!vs.includes(null)) emit(`${b.def === "print_inline" ? "print_inline" : "print"}(${vs.join(", ")})`, b.id, ind);
        return;
      }
      case "method_call": { const t = methodText(b, scope); if (t !== null) emit(t, b.id, ind); return; }
      case "call": { const t = callText(b, scope); if (t !== null) emit(t, b.id, ind); return; }
      case "call_var": { const t = callVarText(b, scope); if (t !== null) emit(t, b.id, ind); return; }
      default: {
        if (BUILTINS[b.def] && !BUILTINS[b.def].ret) {
          const args = inSlots(b, scope);
          if (!args.includes(null)) emit(`${b.def}(${args.join(", ")})`, b.id, ind);
          return;
        }
        if (METHOD_DEFS.has(b.def) || INNER_DEFS.has(b.def) || b.def.startsWith("class_")) { err(b.id, "このブロックは、class の中に置いてください"); return; }
        const d = defs[b.def];
        err(b.id, d?.shape === "reporter" || d?.shape === "bool" ? "値のブロックだけでは何も起きません。ほかのブロックの欄に入れてください" : "このブロックは文としては使えません");
      }
    }
  }

  // ================ 4. 全体を出す ================
  for (const b of topsOf("cpp_include")) emit(`cpp_include(${JSON.stringify(litOf(b, "header").replace(/^[<"]|[>"]$/g, ""))})`, b.id, 0);
  for (const b of topsOf("raw_cpp_top")) emit(`raw_cpp_top(${JSON.stringify(rawOf(b, "code"))})`, b.id, 0);
  const inText = (x: Inner) => ` in ${x.outer}#${structs.get(x.outer)}${x.access ? ` ${x.access.trim()}` : ""}`;
  for (const { e, key, where } of [...enumBlocks.map((e) => ({ e, key: litOf(e, "name"), where: "" })), ...innerEnums.map((x) => ({ e: x.b, key: x.key, where: inText(x) }))]) {
    const ms = litOf(e, "members").replace(/,\s*$/, "").split(",").map((x) => x.trim()).map((x) => { // A, B = 5
      const m = /^(\S+)\s*=\s*(.+)$/.exec(x), v = m && IDENT.test(m[1]) ? constValue(m[2], structs) : null;
      return m && v !== null ? `${m[1]} = ${v}` : x;
    });
    const bad = ms.find((x) => !IDENT.test(x.replace(/ = -?\d+$/, "")));
    if (bad !== undefined) { err(e.id, `enum の値「${bad}」が不正です (名前を , で区切って並べます。番号を決めるときは A = 1 と書きます)`); continue; }
    emit(`enum ${key}#${e.id}${where} { ${ms.join(", ")} }`, e.id, 0);
  }
  for (const u of usingBlocks) { const t = typeOk(u, litOf(u, "type"), "別名の元"); if (t) emit(`using ${litOf(u, "name")}#${u.id} = ${t}`, u.id, 0); }
  for (const u of innerUsings) inClass(u.outer, () => { const t = typeOk(u.b, litOf(u.b, "type"), "別名の元"); if (t) emit(`using ${u.key}#${u.b.id} = ${t}${inText(u)}`, u.b.id, 0); });

  // ---- 構造体・クラス (親を先に) ----
  const globals = new Scope();
  function legacyFields(text: string, owner: Blk): { name: string; type: string; init?: string }[] {
    if (!text.trim()) return [];
    const pr = parseParams(text, structs);
    if (pr.error) err(owner.id, pr.error);
    return pr.params.map((p) => ({ name: p.name, type: p.type, init: p.def }));
  }
  const doneClass = new Set<string>();
  function emitClass(name: string): void {
    if (doneClass.has(name)) return;
    doneClass.add(name);
    const info = classes.get(name)!, b = info.block;
    for (const x of info.bases) if (classes.has(x.name)) emitClass(x.name);
    inClass(name, () => {
    const bases: string[] = [];
    for (const x of info.bases) {
      const t = x.name ? resolveType(x.text, structs) : null;
      if (!x.name) err(b.id, "継承元のクラスの名前が空です");
      else if (!t || !/^[^<]+#/.test(t) || enumNames.has(x.name)) { const g = closest(x.name, classes.keys()); err(b.id, `継承元のクラス「${x.name}」がありません${g ? `。もしかして「${g}」?` : ""}`); }
      else bases.push(`${x.virtual ? "virtual " : ""}${t}`);
    }
    classBody(name, info, bases);
    });
  }
  function classBody(name: string, info: ClassInfo, bases: string[]): void {
    const b = info.block;
    emit(`${tparamText(b, info.tparams)}${kindOf(b) === "union" ? "union" : STRUCT_DEFS.has(b.def) ? "struct" : "class"} ${name}#${b.id}${info.outer ? inText({ b, key: name, outer: info.outer, access: info.access }) : ""}${bases.length ? ` : ${bases.join(", ")}` : ""} {`, b.id, 0);
    for (const f of info.friends) { // friend: クラス・関数・operator の名前
      const n = litOf(f, "name").replace(/^(class|struct)\s+/, "").replace(/\s*\(.*$/, ""), op = /^operator\s*(\S+)$/.exec(n)?.[1];
      const ids = op ? topsOf(...OPERATOR_DEFS).filter((u) => litOf(u, "op").replace(/^operator\s*/, "").replace(/\s+/g, "") === op).map((u) => `op_${u.id}#${u.id}`)
        : classes.has(n) ? [`${n}#${structs.get(n)}`] : [...irName].filter(([, ir]) => ir === n).map(([id, ir]) => `${ir}#${id}`);
      if (!ids.length) { const g = closest(n, [...classes.keys(), ...funcs.keys()]); err(f.id, `friend にする「${n}」という名前のクラス・関数がありません${g ? `。もしかして「${g}」?` : ""}`); }
      for (const id of ids) emit(`  friend ${id}`, f.id, 0);
    }
    const fields = info.members.filter((m) => FIELD_DEFS.has(m.x.def));
    if (!info.members.length) legacyFields(litOf(b, "fields"), b).forEach((f, i) => emit(`  ${f.name}#${b.id}_f${i}: ${f.type}${f.init ? ` = ${rewrite(f.init, globals, b.id)}` : ""}`, b.id, 0));
    fields.forEach(({ x, access, un }, i) => {
      if (un && fields[i - 1]?.un !== un) emit("  union {", un, 0);
      fieldLine(x, access, i);
      if (un && fields[i + 1]?.un !== un) emit("  }", un, 0);
    });
    emit("}", b.id, 0);
    function fieldLine(x: Blk, access: string, i: number): void {
      const { name: fname, dims } = splitDims(x.def === "decl_array" ? `${litOf(x, "name")}[${litOf(x, "size")}]` : litOf(x, "name"));
      if (!goodIdent(x, fname, "項目")) return;
      let tt = declType(x), cst = x.def === "decl_const" ? "const " : "";
      const mut = /^mutable\s+/.exec(tt)?.[0]; // const のメソッドの中でも変えられる変数
      if (mut) { tt = tt.slice(mut.length); if (cst || x.def === "decl_static" || /^const\s|&$/.test(tt)) { err(x.id, `項目「${fname}」: mutable は、const・static・参照の変数には付けられません`); return; } }
      if (/^const\s/.test(tt) && !resolveType(tt, structs)) { tt = tt.slice(5).trim(); cst = "const "; }
      let type = declTypeOk(x, tt, `項目「${fname}」`, structs);
      if (type && dims.length) { type = arrayType(type, dims, structs, arrayCount(litOf(x, "value"))); if (!type) err(x.id, `配列「${fname}」の大きさは、決まった整数 (または const の定数) にしてください`); }
      if (!type) return;
      const near = new Scope(); // 最初の値の中で使えるもの: グローバル変数と、クラスの static の変数・関数
      for (const g of globals.names()) near.declare(g, globals.lookup(g)!);
      near.push();
      bindMembers(near, name, null);
      const later = x.def === "decl_static" ? fields.slice(i).find((f) => f.x.def === "decl_static" && litOf(x, "value").split(QUOTED).some((p, k) => k % 2 === 0 && new RegExp(`(?<![\\p{L}\\p{N}_.:>])${litOf(f.x, "name").replace(/[^\p{L}\p{N}_].*$/u, "")}(?![\\p{L}\\p{N}_])`, "u").test(p))) : undefined;
      if (later) { err(x.id, `項目「${fname}」の最初の値には、それより上にある static の変数だけ使えます (「${litOf(later.x, "name")}」は、まだ作られていません)`); return; }
      const v = x.def !== "decl_uninit" && has(x, "value") ? slot(x, "value", near, "最初の値") : null;
      emit(`  ${access}${x.def === "decl_static" ? "static " : ""}${mut ? "mutable " : ""}${cst}${fname}#${b.id}_f${i}: ${type}${v ? ` = ${v}` : ""}`, x.id, 0);
    }
  }
  for (const n of classes.keys()) emitClass(n);

  // ---- グローバルの定数と変数 (上にあるものから順に使える) ----

  for (const b of topsOf("global_const")) {
    const name = litOf(b, "name"), type = typeOk(b, litOf(b, "type"), "定数");
    if (!goodIdent(b, name, "定数")) continue;
    const v = slot(b, "value", globals, "値");
    globals.declare(name, b.id);
    if (type && v !== null) emit(`const ${name}#${b.id}: ${type} = ${v}`, b.id, 0);
  }
  for (const b of topsOf("namespace_def")) {
    const ns = litOf(b, "name");
    if (!nsNames.has(ns)) continue;
    const scope = nsScope(ns);
    for (const x of b.bodies?.body0 ?? []) {
      if (x.def === "cpp_comment" || NS_FUNCS.includes(x.def)) continue;
      if (GLOBAL_DEFS.has(x.def)) declare(x, 0, scope, `namespace ${ns} `);
      else err(x.id, "namespace の中には、変数の宣言と「void 名前 ( )」の関数のブロックだけを置けます");
    }
  }
  function nsScope(ns: string): Scope { // namespace の中からは、中の名前をそのまま使える
    const s = new Scope();
    for (const g of globals.names()) s.declare(g, globals.lookup(g)!);
    s.push();
    for (const [k, id] of [...nsVars, ...funcs]) if (k.startsWith(`${ns}::`)) s.declare(k.slice(ns.length + 2), id);
    return s;
  }
  for (const s of ws.scripts) if (isGlobalScript(s.blocks)) for (const b of s.blocks) if (b.def !== "cpp_comment") declare(b, 0, globals, "");
  let lastScope: Scope | undefined;
  const newScope = (): Scope => {
    lastScope?.close(); // 前の関数の中で作った型を、片付ける
    const s = lastScope = new Scope();
    for (const g of globals.names()) s.declare(g, globals.lookup(g)!);
    s.push();
    return s;
  };

  // クラスの中から見える、クラスの変数と関数 (親クラスの分も)
  function bindMembers(scope: Scope, owner: string, thisId: string | null): void {
    const out = classes.get(owner)!.outer;
    if (out) bindMembers(scope, out, null); // 外側のクラスの static のものは、そのまま使える
    if (thisId) for (const c of chainOf(owner)) for (const { name } of classes.get(c)!.bases) { // 標準のクラスを継承したときは、what() なども使える
      if (classes.has(name)) continue;
      for (let q = [name]; q.length; q = q.flatMap((n) => STD_CLASSES[n]?.base ?? [])) for (const n of q) for (const m of Object.keys(STD_CLASSES[n]?.methods ?? {})) scope.declare(`()${m}`, `@this:${thisId}`);
    }
    for (const c of chainOf(owner)) {
      const info = classes.get(c)!;
      const legacy = info.members.length ? [] : legacyFields(litOf(info.block, "fields"), info.block).map((f) => ({ name: f.name, isStatic: false }));
      for (const f of [...info.fields, ...legacy]) if (f.isStatic) scope.declare(f.name, `@static:${c}`); else if (thisId) scope.declare(f.name, `@this:${thisId}`);
      for (const m of info.methods) if (isStaticDef(m.m)) scope.declare(`()${m.name}`, m.m.id); else if (thisId && !CTOR_DEFS.has(m.m.def)) scope.declare(`()${m.name}`, `@this:${thisId}`);
    }
    // 「クラス名::名前」の形でクラスの外に書いた関数
    for (const [id, n] of irName) if (thisId && tops.some((t) => t.id === id && [...FUNC_DEFS, ...TEMPLATE_FUNCS].includes(t.def)) && n.startsWith(`${owner}__`)) scope.declare(`()${n.slice(owner.length + 2)}`, `@this:${thisId}`);
    if (thisId) scope.declare("this", thisId);
  }

  // override するメソッドの親が const なら、こちらも const にする (what() など)
  const constOverride = (info: ClassInfo, name: string): boolean => {
    for (let q = info.bases.map((x) => x.name); q.length; q = q.flatMap((n) => classes.get(n)?.bases.map((x) => x.name) ?? STD_CLASSES[n]?.base ?? [])) for (const n of q) { const m = STD_CLASSES[n]?.methods?.[name]; if (m && !classes.has(n)) return ![m].flat()[0].const === false; }
    return false;
  };
  const retOf = (b: Blk, text: string): string | null | undefined => (/^decltype\s*\(\s*auto\s*\)$/.test(text) && !OPERATOR_DEFS.includes(b.def) ? "dauto" : text === "auto" && !OPERATOR_DEFS.includes(b.def) ? "auto" : !text || text === "void" ? null : typeOk(b, text, "戻り値") ?? undefined); // undefined = エラー

  // ---- クラスの関数 ----
  for (const [owner, info] of classes) for (const { m, access, name, op } of info.methods) inClass(owner, () => {
    const [ptext, autos] = autoParams(litOf(m, "params")), tps = [...tparamsOf(m), ...autos];
    if (tps.length && (/virtual|override/.test(m.def) || /\boverride\b/.test(litOf(m, "mods")))) { err(m.id, `virtual や override の関数は、template にできません${autos.length ? "。引数の auto を、型に変えてください" : ""}`); return; }
    withTParams(m, tps, () => classMethod(owner, info, m, access, name, op, ptext, tps));
  });
  function classMethod(owner: string, info: ClassInfo, m: Blk, access: string, name: string, op: string | undefined, ptext: string, tps: TParam[]): void {
    const sid = info.block.id;
    const isDtor = name === "dtor" && CTOR_DEFS.has(m.def), isConv = m.def.endsWith("conv_def"), short = lastName(owner);
    const expl = !isDtor && CTOR_DEFS.has(m.def) && /^explicit\s/.test(litOf(m, "name")) ? "explicit " : "";
    if (CTOR_DEFS.has(m.def) && litOf(m, "name").replace(/^~\s*|^explicit\s+/, "") !== short) { err(m.id, `${isDtor ? "デストラクタ" : "コンストラクタ"}の名前は、クラスの名前「${short}」と同じにしてください`); return; }
    if (/^(explicit\s+)?operator\s+[\p{L}_]/u.test(litOf(m, "name"))) { err(m.id, `「${litOf(m, "name")}」のような型変換の演算子は、「operator 型 ( ) const」のブロックで作ってください`); return; }
    if (op && !OPERATORS.test(op)) { err(m.id, `演算子「${op}」は使えません`); return; }
    if (!op && !CTOR_DEFS.has(m.def) && !goodIdent(m, name, "メソッド")) return;
    if (!CTOR_DEFS.has(m.def) && name === short) { err(m.id, `クラスと同じ名前「${short}」の関数は作れません。コンストラクタなら、戻り値の型がないブロックを使ってください`); return; }
    const after = (op === "++" || op === "--") && /^\s*int\s*$/.test(ptext); // operator++(int): 後ろに付ける ++
    const pr = parseParams(isDtor || isConv ? "" : after ? "int after" : ptext, structs, m.def.endsWith("_auto_def") || m.def.startsWith("pure_virtual"));
    if (pr.error) { err(m.id, pr.error); return; }
    const ret = CTOR_DEFS.has(m.def) ? null : isConv ? typeOk(m, litOf(m, "type"), "変える先") ?? undefined : retOf(m, litOf(m, "ret"));
    if (ret === undefined) return;
    if ((op === "++" || op === "--") && (pr.params.length > 1 || (pr.params[0] && pr.params[0].type !== "int"))) { err(m.id, `operator${op} の引数は、なし (${op}x) か int 1つ (x${op}) です`); return; }
    // template のメソッドでは、いちばん後ろに requires (条件) も書ける
    const auto = m.def.endsWith("_auto_def"), all = "mods" in m.args ? litOf(m, "mods") : "", rq = m.def === "method_tmpl_def" ? /(?:^|\s)requires\b([\s\S]*)$/.exec(all) : null, mt = rq ? all.slice(0, rq.index).trim() : all;
    const mods = MODS.exec(mt);
    if (!mods) { err(m.id, `( ) の後ろの「${mt}」が不正です。${auto ? "「= default」か「= delete」" : "const、& か &&、noexcept、override を、この順番に"}書いてください`); return; }
    if (mods[5] === "0") { err(m.id, "「= 0」の関数は、「virtual … = 0」のブロックで作ってください"); return; }
    if (auto !== !!mods[5]) { err(m.id, auto ? "( ) の後ろに「= default」か「= delete」を書いてください" : `「= ${mods[5]}」の関数には中身を書けません。{ } のない「= ${mods[5]}」のブロックを使ってください`); return; }
    const badMod = mods[1] ?? mods[2] ?? mods[4];
    if (CTOR_DEFS.has(m.def) && badMod) { err(m.id, `${isDtor ? "デストラクタ" : "コンストラクタ"}に ${badMod} は付けられません`); return; }
    const isStatic = isStaticDef(m);
    const scope = newScope();
    const thisId = `${m.id}_this`;
    bindMembers(scope, owner, isStatic ? null : thisId);
    declareN(info.tb, info.tps, scope);
    declareN(m, tps, scope);
    const req = rq ? rewrite(rq[1].trim(), scope, m.id) : undefined;
    scope.push();
    const ps = paramList(m, pr.params, scope);
    const self = `${owner}#${sid}${info.tps.length ? `<${info.tps.map((t, i) => `${t.name}#${info.tb.id}_t${i}${t.pack ? "..." : ""}`).join(", ")}>` : ""}`;
    if (!isStatic) ps.unshift(`this#${thisId}: ${isConv || mods[1] || /_const_def$/.test(m.def) || (m.def === "override_method_def" && constOverride(info, name)) ? "cref" : "ref"}<${self}>`);
    let sup = "";
    if (m.def === "ctor_base_def") {
      const base = info.bases.find((x) => x.text === litOf(m, "base") || x.name === litOf(m, "base"));
      if (!base) { err(m.id, info.bases.length ? `「:」の後ろは、親クラスの名前「${info.bases.map((x) => x.name).join("」か「")}」にしてください` : `「${owner}」は何も継承していません。「class ${owner} : public 親クラス」のブロックを使ってください`); return; }
      const a = argList(m, "superArgs", scope), t = resolveType(base.text, structs);
      if (a === null || !t) return;
      sup = ` init [${t}(${a})]`;
    }
    if (["ctor_init_def", "ctor_move_def", "ctor_tmpl_def"].includes(m.def)) { // : hp(hp), Base(1)
      const list = splitTop(litOf(m, "inits").replace(/^:\s*/, "")).filter((x) => x.trim()).map((t) => {
        const x = /^\s*([^({]+?)\s*([({])([\s\S]*)[)}]\s*$/.exec(t);
        if (!x) { err(m.id, `「: 」の後ろは「名前(値)」の形で書いてください (「${t.trim()}」は読めません)`); return null; }
        const base = info.bases.find((q) => q.name === x[1].replace(/^std::/, "").replace(/\s*<.*$/, "")) ?? (x[1] === short ? { text: owner } : undefined);
        const a = rewrite(x[3], scope, m.id);
        return base ? `${x[1] === short ? self : resolveType(base.text, structs)}(${a})` : x[2] === "{" ? `${x[1]}{${a}}` : `${x[1]}(${a})`;
      });
      if (list.includes(null)) return;
      if (list.length) sup = ` init [${list.join(", ")}]`;
    }
    const mod = { virtual_method_def: "virtual ", override_method_def: "override ", pure_virtual_def: "virtual ", virtual_const_def: "virtual ", override_const_def: "override ", pure_virtual_const_def: "virtual ", method_static_def: "static ", method_tmpl_static_def: "static " }[m.def] ?? `${mods[4] ? "override " : ""}${mods[2] ? (mods[2] === "&" ? "onlv " : "onrv ") : ""}${mods[3] || m.def === "ctor_move_def" ? "noexcept " : ""}`;
    const head = `${tparamText(m, tps, req)}${op ? `operator ${JSON.stringify(op)} ` : ""}${access}${isConv ? `${m.def === "explicit_conv_def" ? "explicit " : ""}conv ` : expl + mod}func ${owner}__${name}#${m.id}(${ps.join(", ")})${sup}${ret ? ` -> ${ret}` : ""}`;
    if (auto) { emit(`${head} ${mods[5]}`, m.id, 0); return; }
    if (m.def.startsWith("pure_virtual")) { emit(`${head} abstract`, m.id, 0); return; }
    emit(`${head} {`, m.id, 0);
    body(m, "body0", 0, scope);
    emit("}", m.id, 0);
  }

  // ---- namespace の中の関数 ----
  for (const b of topsOf("namespace_def")) {
    const ns = litOf(b, "name");
    if (!nsNames.has(ns)) continue;
    for (const x of b.bodies?.body0 ?? []) {
      if (!NS_FUNCS.includes(x.def) || !goodIdent(x, litOf(x, "name"), "関数")) continue;
      const [ptext, autos] = autoParams(litOf(x, "params")), tps = [...tparamsOf(x), ...autos];
      const mt = "mods" in x.args ? litOf(x, "mods") : "", mods = MODS.exec(mt);
      if (!mods || mods[1] || mods[2] || mods[4] || mods[5]) { err(x.id, `namespace の中の関数の ( ) の後ろに書けるのは、noexcept だけです (「${mt}」と書かれています)`); continue; }
      withTParams(x, tps, () => {
        const pr = parseParams(ptext, structs), ret = retOf(x, litOf(x, "ret"));
        if (pr.error) { err(x.id, pr.error); return; }
        if (ret === undefined) return;
        const scope = nsScope(ns);
        declareN(x, tps, scope);
        scope.push();
        emit(`${tparamText(x, tps)}namespace ${ns} ${mods[3] ? "noexcept " : ""}func ${litOf(x, "name")}#${x.id}(${paramList(x, pr.params, scope).join(", ")})${ret ? ` -> ${ret}` : ""} {`, x.id, 0);
        body(x, "body0", 0, scope);
        emit("}", x.id, 0);
      });
    }
  }

  // ---- 演算子 ----
  for (const u of topsOf(...OPERATOR_DEFS)) {
    const op = litOf(u, "op").replace(/^operator\s*/, "").replace(/\s+/g, "");
    if (!OPERATORS.test(op)) { err(u.id, `演算子「${op}」は使えません (+ - * / % == != < <= > >= += -= *= /= [ ] ( ) などが使えます)`); continue; }
    const tps = tparamsOf(u);
    if (tps.length && ["[]", "()", "=", "->"].includes(op)) { err(u.id, `template の operator ${op} は、クラスの中に「template < > … operator ${op}」のメソッドとして作ってください`); continue; }
    withTParams(u, tps, () => {
    const pr = parseParams(litOf(u, "params"), structs), ret = retOf(u, litOf(u, "ret"));
    if (pr.error) { err(u.id, pr.error); return; }
    if (ret === undefined) return;
    const scope = newScope();
    declareN(u, tps, scope);
    let ps: string[];
    const unary = ["!", "~", "++", "--", "->"].includes(op) || (["-", "*"].includes(op) && pr.params.length === 1);
    if (["[]", "()", "=", "->"].includes(op)) { // C++ では、これらはクラスの中の関数でないといけない。左の引数を this にする
      const first = pr.params[0], m = /^c?ref<(.+)>$/.exec(first?.type ?? "");
      if (!m) { err(u.id, `operator ${op} の1つ目の引数は「型& 名前」の形にしてください (例: Vec2& v, int i)`); return; }
      const thisId = `${u.id}_this`;
      scope.declare(first.name, thisId);
      ps = [`this#${thisId}: ${first.type}`, ...paramList(u, pr.params.slice(1), scope)];
    } else {
      if (!unary && pr.params.length !== 2) { err(u.id, `operator ${op} の引数は「左, 右」の2つを書いてください (例: const Vec2& a, const Vec2& b)`); return; }
      ps = paramList(u, pr.params, scope);
    }
    emit(`${tparamText(u, tps)}operator ${JSON.stringify(op)} ${u.def === "operator_noexcept_def" ? "noexcept " : ""}func op_${u.id}#${u.id}(${ps.join(", ")})${ret ? ` -> ${ret}` : ""} {`, u.id, 0);
    body(u, "body0", 0, scope);
    emit("}", u.id, 0);
    });
  }

  // ---- concept ----
  for (const b of topsOf("concept_def", "concept_req_def")) {
    const name = litOf(b, "name");
    if (conceptIds.get(name) !== b.id) continue;
    const tps = parseTParams(litOf(b, "tparam"));
    withTParams(b, tps, () => {
      const scope = newScope();
      declareN(b, tps, scope);
      let e: string | null;
      if (b.def === "concept_def") e = slot(b, "cond", scope, "条件");
      else {
        scope.push();
        const ps = reqParams(litOf(b, "params"), scope, b.id), lines: string[] = [];
        for (const x of b.bodies?.body0 ?? []) {
          const put = (t: string) => { const l = reqLine(t, scope, x.id); if (l) lines.push(l); };
          if (x.def === "cpp_comment") continue;
          if (x.def === "cpp_line") splitSemi(litOf(x, "line")).forEach(put);
          else if (x.def === "req_type") put(`typename ${litOf(x, "type")}`);
          else if (x.def === "req_ret") { const v = slot(x, "value", scope, "式"), c = conceptIr(litOf(x, "con"), x.id); if (v !== null && c) lines.push(`ret ${v} : ${c};`); }
          else err(x.id, "concept の中には、「 ; 」と「{ } -> 」と「typename」のブロックだけを置けます");
        }
        e = `req (${ps.join(", ")}) { ${lines.join(" ")} }`;
      }
      if (e !== null) emit(`concept ${name}#${b.id} <${tparamList(b, tps)}> = ${e}`, b.id, 0);
    });
  }

  // ---- 関数と main() ----
  for (const s of ws.scripts) {
    const first = s.blocks[0];
    if (!first) continue;
    if (FUNC_DEFS.includes(first.def) || TEMPLATE_FUNCS.includes(first.def)) {
      const full = irName.get(first.id);
      if (!full) continue;
      const [ptext, autos] = autoParams(litOf(first, "params")), tps = [...tparamsOf(first), ...autos];
      const owner = /::|\./.test(litOf(first, "name")) ? full.slice(0, full.lastIndexOf("__")) : undefined;
      const inOwner = (f: () => void) => (owner !== undefined && classes.has(owner) ? inClass(owner, () => withTParams(first, tps, f)) : withTParams(first, tps, f));
      inOwner(() => {
      const pr = parseParams(ptext, structs), ret = retOf(first, litOf(first, "ret"));
      if (pr.error) err(first.id, pr.error);
      else if (owner !== undefined && !classes.has(owner)) err(first.id, `「${owner}」という構造体・クラスがありません`);
      else if (ret !== undefined) {
        const scope = newScope();
        const thisId = `${first.id}_this`;
        declareN(first, tps, scope);
        if (owner !== undefined) { bindMembers(scope, owner, thisId); scope.push(); }
        const ps = paramList(first, pr.params, scope);
        if (owner !== undefined) ps.unshift(`this#${thisId}: ref<${owner}#${structs.get(owner)}>`);
        const req = first.def === "template_req_func" ? slot(first, "req", scope, "requires の条件") : undefined;
        emit(`${tparamText(first, tps, req)}${/noexcept/.test(first.def) ? "noexcept " : ""}func ${full}#${first.id}(${ps.join(", ")})${ret ? ` -> ${ret}` : ""} {`, first.id, 0);
        stmts(FUNC_DEFS.includes(first.def) ? s.blocks.slice(1) : first.bodies?.body0 ?? [], 1, scope);
        emit("}", first.id, 0);
      }
      });
    } else if (first.def === "main") {
      emit("main {", first.id, 0);
      stmts(s.blocks.slice(1), 1, newScope());
      emit("}", first.id, 0);
    }
    if (TOP_DEFS.has(first.def)) {
      if (s.blocks.length > 1) warn(s.blocks[1].id, TEMPLATE_FUNCS.includes(first.def) ? "関数の中身は、このブロックの内側に置いてください (下につなげたブロックは実行されません)" : "ここにつなげたブロックは実行されません");
    } else if (first.def !== "main" && !FUNC_DEFS.includes(first.def) && !isGlobalScript(s.blocks)) {
      const d = defs[first.def];
      if (d.shape !== "reporter" && d.shape !== "bool") warn(first.id, METHOD_DEFS.has(first.def) || INNER_DEFS.has(first.def) || first.def.startsWith("class_") ? "class の中に入っていないので、使われません" : "「int main()」や関数の定義につながっていないので、実行されません");
    }
  }
  return { text: out.join("\n") + (out.length ? "\n" : ""), lineMap: map, diags, uses };
}
