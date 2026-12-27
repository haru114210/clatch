// GPU for の中身を、GPU で動く GLSL 4.30 の Compute Shader に変える。変えられないときは、その理由を日本語で返す (そのときは CPU で動かす)。
// CPU と答えがずれないように: 範囲外の番号・整数の 0 での割り算・計算できない値 (負の数の log など) を見つけたら rt_bad に印を付ける (1 範囲外 / 2 0 での割り算 / 3 終わらないくり返し / 4 計算できない値。文は rt_gpu.hpp)。
// ランタイム (rt_gpu.hpp) は、印があれば GPU の結果を捨てて、CPU でやり直す。いつものエラー文も、そこで出る。
import type { Expr, FuncDef, Id, Stmt, Type } from "./ir.ts";
import { isIntegral, strip, typeStr } from "./types.ts";

type Kind = "bool" | "int" | "uint" | "float" | "double";
interface Val { s: string; t: Kind; f?: string } // f: float だけで計算した形 (double の値を、すぐ float や int に変えるとき。答えは同じで、ずっと速い)
interface Buf { n: number; elem: Kind; cpp: string; write: boolean }
export interface GpuKernel { glsl: string; bufs: { cpp: string; write: boolean }[]; vals: string[] }
export interface GpuHost { ty: (e: Expr) => Type; ex: (e: Expr) => string; fn: (id: Id) => FuncDef | undefined }
// i: 番号で回すときの変数 / each: リストの中身を回すとき (ref は &x)
export type GpuLoop = { i: Id; t: Type } | { each: Id; list: Expr; ref: boolean };

class CannotGpu extends Error {}
const no = (why: string): never => { throw new CannotGpu(why); };

const RANK: Kind[] = ["bool", "int", "uint", "float", "double"];
const wider = (a: Kind, b: Kind): Kind => RANK[Math.max(1, RANK.indexOf(a), RANK.indexOf(b))];
const isReal = (t: Kind) => t === "float" || t === "double";
const COMPARE: Record<string, string> = { eq: "==", ne: "!=", lt: "<", le: "<=", gt: ">", ge: ">=" };
const PLAIN: Record<string, string> = { add: "+", sub: "-", mul: "*", bitAnd: "&", bitOr: "|", bitXor: "^" };

// 使ったものだけをシェーダーに入れる
const both = (f: (t: Kind) => string) => `${f("float")}\n${f("double")}`;
const HELPERS: Record<string, string> = {
  rt_ix: "int rt_ix(int i, int n) { if (i < 0 || i >= n) { rt_bad = 1u; return 0; } return i; }",
  rt_div: "int rt_div(int a, int b) { if (b == 0) { rt_bad = 2u; return 0; } return a / b; }\nuint rt_div(uint a, uint b) { if (b == 0u) { rt_bad = 2u; return 0u; } return a / b; }",
  // GLSL の % は、負の数の答えが決まっていないので使わない
  rt_mod: "int rt_mod(int a, int b) { if (b == 0) { rt_bad = 2u; return 0; } return a - b * (a / b); }\nuint rt_mod(uint a, uint b) { if (b == 0u) { rt_bad = 2u; return 0u; } return a % b; }",
  rt_ok: both((t) => `${t} rt_ok(${t} x) { if (isnan(x) || isinf(x)) rt_bad = 4u; return x; }`),
  rt_clamp: ["int", "uint", "float", "double"].map((t) => `${t} rt_clamp(${t} x, ${t} lo, ${t} hi) { if (lo > hi) rt_bad = 4u; return clamp(x, lo, hi); }`).join("\n"),
  rt_round: both((t) => `${t} rt_round(${t} x) { return sign(x) * floor(abs(x) + ${t}(0.5)); }`),
  rt_fmod: both((t) => `${t} rt_fmod(${t} a, ${t} b) { return a - b * trunc(a / b); }`),
  // GLSL の pow は、負の数と 0 の 0 乗の答えが決まっていない。2乗と3乗は、かけ算のほうが正確
  rt_pow: both((t) => `${t} rt_pow(${t} x, ${t} y) {
  if (y == ${t}(0)) return ${t}(1);
  if (y == ${t}(1)) return x;
  if (y == ${t}(2)) return x * x;
  if (y == ${t}(3)) return x * x * x;
  if (x == ${t}(0)) { if (y < ${t}(0)) rt_bad = 4u; return ${t}(0); }
  if (x > ${t}(0)) return ${t}(pow(float(x), float(y)));
  if (floor(y) != y) { rt_bad = 4u; return ${t}(0); }
  ${t} r = ${t}(pow(float(-x), float(y)));
  return floor(y / ${t}(2)) * ${t}(2) == y ? r : -r;
}`),
  // GLSL の sin などは float だけで、GPU によっては粗い。double は、0 の近くに寄せてから多項式で計算する
  rt_sincos: `double rt_sincos(double x, int shift) {
  double q = floor(x * 0.6366197723675814lf + 0.5lf);
  double r = (x - q * 1.5707963267341256lf) - q * 6.077100506506192e-11lf, z = r * r;
  int k = (int(q - 4.0lf * floor(q * 0.25lf)) + shift) & 3;
  double v = (k & 1) == 0
    ? r + r * z * (-1.66666666666666324348e-01lf + z * (8.33333333332248946124e-03lf + z * (-1.98412698298579493134e-04lf + z * (2.75573137070700676789e-06lf + z * (-2.50507602534068634195e-08lf + z * 1.58969099521155010221e-10lf)))))
    : 1.0lf - 0.5lf * z + z * z * (4.16666666666666019037e-02lf + z * (-1.38888888888741095749e-03lf + z * (2.48015872894767294178e-05lf + z * (-2.75573143513906633035e-07lf + z * (2.08757232129817482790e-09lf + z * -1.13596475577881948265e-11lf)))));
  return (k & 2) == 0 ? v : -v;
}`,
  // float の sin と cos。GLSL のものは 5 けたほどしか合わない GPU があるので、これも多項式で計算する (float だけなので速い)。大きすぎる角度だけ double で
  rt_sincosf: `float rt_sincosf(float x, int shift) {
  float a = abs(x);
  if (!(a < 4000.0)) return float(rt_sincos(double(x), shift));
  float q = floor(x * 0.636619772 + 0.5);
  precise float r = ((x - q * 1.5703125) - q * 4.83751296997e-4) - q * 7.54978995489e-8;
  float z = r * r;
  int k = (int(q) + shift) & 3;
  float v = (k & 1) == 0
    ? r + r * z * (-1.6666654611e-1 + z * (8.3321608736e-3 + z * -1.9515295891e-4))
    : 1.0 - 0.5 * z + z * z * (4.166664568298827e-2 + z * (-1.388731625493765e-3 + z * 2.443315711809948e-5));
  return (k & 2) == 0 ? v : -v;
}`,
  // GLSL の atan や asin は、GPU によっては小数4けたほどしか合わない。float で求めた角度を、sin と cos で1回だけ直す
  rt_atan2: `double rt_atan2(double y, double x) {
  if (x == 0.0lf && y == 0.0lf) return 0.0lf;
  double m = max(abs(x), abs(y)); x /= m; y /= m;
  double t = double(atan(float(y), float(x))), s = rt_sincos(t, 0), c = rt_sincos(t, 1);
  return t + (y * c - x * s) / (x * c + y * s);
}
float rt_atan2(float y, float x) { return float(rt_atan2(double(y), double(x))); }`,
  rt_asin: `double rt_asin(double x) { if (!(abs(x) <= 1.0lf)) { rt_bad = 4u; return 0.0lf; } return rt_atan2(x, sqrt((1.0lf - x) * (1.0lf + x))); }
double rt_acos(double x) { if (!(abs(x) <= 1.0lf)) { rt_bad = 4u; return 0.0lf; } return rt_atan2(sqrt((1.0lf - x) * (1.0lf + x)), x); }`,
  rt_tan: "double rt_tan(double x) { return rt_sincos(x, 0) / rt_sincos(x, 1); }",
  rt_to_int: "int rt_to_int(double x) { if (!(x >= -2147483648.0lf && x < 2147483648.0lf)) { rt_bad = 4u; return 0; } return int(x); }",
  rt_rgba: "uint rt_rgba(int r, int g, int b, int a) { if (((r | g | b | a) & ~255) != 0) { rt_bad = 4u; return 0u; } return (uint(r) << 24) | (uint(g) << 16) | (uint(b) << 8) | uint(a); }",
};

// 小数1つの関数。float: GLSL の三角関数などは float でしか計算できない
const NATIVE = new Set(["sqrt", "floor", "ceil", "trunc", "sign"]);
const FLOAT1 = new Set(["sin", "cos", "tan", "sinh", "cosh", "tanh", "exp", "log", "log2"]);

// 番号で分けられる for か。for (int i = 0; i < n; i++) の形 (int のほか unsigned や size_t も。 < <= > >= と、+= -= ++ --)
// 終わりと増やす数は、始める前に1回だけ計算するので、整数で、i を使わないものだけ (i < 4.5 や i < n - i は、順番に回す)
export function canSplit(s: Stmt & { k: "for" }): boolean {
  const { init: d, cond: c, step: t } = s;
  const has = (x: unknown, id: Id): boolean => !!x && typeof x === "object" && ((x as Expr).k === "var" && (x as { id: Id }).id === id || Object.values(x).some((y) => has(y, id)));
  const whole = (e: Expr | undefined, id: Id) => !!e?.ty && isIntegral(strip(e.ty)) && !has(e, id);
  // 終わりの値が a[0] で、ループの中で a[i] に入れるときは、途中で終わりが変わるので、順番に回す
  const lists = new Set<Id>(), root = (e: any): Id | undefined => (e?.k === "var" ? e.id : ["index", "field", "deref"].includes(e?.k) ? root(e.of) : undefined);
  const reads = (x: unknown): void => { if (!x || typeof x !== "object") return; if ((x as Expr).k === "index") { const r = root(x); if (r) lists.add(r); } Object.values(x).forEach(reads); };
  if (c.k === "op") reads(c.args[1]);
  if (t.k === "assign") reads(t.value);
  const changes = (x: any): boolean => !!x && typeof x === "object" && ((["assign", "incdec"].includes(x.k) && lists.has(root(x.target ?? x.of)!)) || Object.values(x).some(changes));
  if (lists.size && changes(s.body)) return false;
  return d.k === "decl" && ["int", "uint", "long", "ulong"].includes(d.type.k) && !!d.init && c.k === "op" && ["lt", "le", "gt", "ge"].includes(c.op) &&
    c.args[0]?.k === "var" && c.args[0].id === d.id && t.k === "assign" && t.target.k === "var" && t.target.id === d.id && (t.op === "add" || t.op === "sub") &&
    whole(c.args[1], d.id) && whole(t.value, d.id);
}

// 手分けするループ自身の continue (中のふつうのくり返しのものは入れない)。1 回分が 1 つの関数になるので、return にする
export function ownContinues(body: Stmt[]): Set<Stmt> {
  const out = new Set<Stmt>();
  const walk = (x: unknown): void => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach(walk); return; }
    const k = (x as { k?: string }).k ?? "";
    if (k === "continue") out.add(x as Stmt);
    else if (!["for", "forEach", "forEachKV", "while", "doWhile", "repeat", "forever", "lambda", "lam"].includes(k)) Object.values(x).forEach(walk);
  };
  walk(body);
  return out;
}

export function gpuKernel(body: Stmt[], loop: GpuLoop, host: GpuHost): GpuKernel | { why: string } {
  const bufs = new Map<string, Buf>(), vals = new Map<string, { n: number; t: Kind }>(), used = new Set<string>();
  let locals = new Map<Id, Val & { buf?: Buf; fixed?: boolean }>();
  let count = 0;
  const use = (name: string) => { used.add(name); return name; };
  const typeOf = (e: Expr): Type => strip(host.ty(e));

  const kind = (t: Type, what = "値"): Kind => {
    if (t.k === "int" || t.k === "uint" || t.k === "float" || t.k === "double" || t.k === "bool") return t.k;
    return no(`GPU で使える${what}は int・unsigned int・float・double・bool だけです (${typeStr(t)} が使われています)`);
  };
  const to = (v: Val, t: Kind): string => (v.t === t ? v.s : v.f && (t === "float" || t === "int") ? (t === "float" ? v.f : `int(${v.f})`) : `${t}(${v.s})`);

  // ループの外で決まっている場所か (ループの間は変わらないので、始める前に1回だけ読んで GPU に渡せる)
  const outside = (e: Expr): boolean => {
    switch (e.k) {
      case "var": return !locals.has(e.id);
      case "sfield": return true;
      case "field": case "deref": return outside(e.of);
      case "cm": return ["size", "length", "empty"].includes(e.name) && !e.args.length && outside(e.of);
      case "op": return (e.op === "len" || e.op === "paren") && outside(e.args[0]);
      default: return false;
    }
  };
  const outer = (e: Expr): Val => {
    const t = kind(typeOf(e)), cpp = host.ex(e);
    let v = vals.get(cpp);
    if (!v) vals.set(cpp, (v = { n: vals.size, t }));
    return { s: `rt_u${v.n}`, t: v.t };
  };

  const buffer = (of: Expr, elem: Type, write: boolean): Buf => {
    if (elem.k === "bool") no("bool のリストは GPU に送れません。int のリストにして、0 と 1 を入れてください");
    const k = kind(elem, "リストの中身"), cpp = host.ex(of);
    let b = bufs.get(cpp);
    if (!b) bufs.set(cpp, (b = { n: bufs.size, elem: k, cpp, write: false }));
    if (write) b.write = true;
    return b;
  };
  // a[i] と a.at(i)。配列の配列 array<array<T, 幅>, 高さ> は、1列に並んでいるので、番号を計算して読める
  const item = (e: Expr, write: boolean): (Val & { buf: Buf }) | null => {
    const at: Expr[] = [];
    let of: Expr = e;
    for (;;) {
      if (of.k === "index") { at.unshift(of.at); of = of.of; }
      else if (of.k === "cm" && of.name === "at" && of.args.length === 1) { at.unshift(of.args[0]); of = of.of; }
      else break;
    }
    if (!at.length) return null;
    if (!outside(of)) no("リストの中身を取り出せるのは、ループの外で作ったリストや配列だけです");
    let t = typeOf(of);
    const sizes: number[] = [];
    at.forEach((_, i) => {
      if (t.k !== "list" && t.k !== "array") return no(`${typeStr(t)} の中身は GPU で読めません`);
      if (t.k === "list" && t.deque) return no("deque は GPU に送れません。vector にしてください");
      if (i && t.k === "list") return no("2次元のリスト (vector の中の vector) は GPU に送れません。1次元のリストにして a[y * w + x] と書いてください");
      if (i) sizes.push((t as Type & { k: "array" }).size);
      t = strip(t.elem);
    });
    if (t.k === "list" || t.k === "array") no("GPU では、リストや配列を丸ごとは使えません。中身を1つずつ使ってください");
    const b = buffer(of, t, write); // rt_len は、いちばん外側の個数
    use("rt_ix");
    let s = `rt_ix(${to(expr(at[0]), "int")}, rt_len${b.n})`;
    sizes.forEach((n, i) => { s = `${i ? `(${s})` : s} * ${n} + rt_ix(${to(expr(at[i + 1]), "int")}, ${n})`; });
    return { s: `rt_buf${b.n}[${s}]`, t: b.elem, buf: b };
  };


  // 小数の関数。k は答えの型 (float か double)
  const mathCall = (name: string, args: Val[], k: Kind): Val => {
    const a = args.map((x) => to(x, k)), fl = args.map((x) => to(x, "float"));
    const wrap = (s: string) => (k === "float" ? s : `${k}(${s})`);
    const ok = (s: string): Val => ({ s: `${use("rt_ok")}(${s})`, t: k });
    // 元が float なら、切り捨てなどは float で計算しても同じ値。exp や pow は、もともと float でしか計算できない
    const small = k === "double" && args.every((x) => x.t === "float");
    if (small && NATIVE.has(name) && name !== "sqrt") return { s: `double(${name}(${fl[0]}))`, t: k, f: `${name}(${fl[0]})` };
    if (small && ["exp", "log", "log2", "log10", "pow", "sinh", "cosh", "tanh"].includes(name)) return mathCall(name, args, "float");
    if (small && name === "fabs") return { s: `double(abs(${fl[0]}))`, t: k, f: `abs(${fl[0]})` };
    if (NATIVE.has(name)) return name === "sqrt" ? ok(`sqrt(${a[0]})`) : { s: `${name}(${a[0]})`, t: k };
    if (k === "double" && (name === "sin" || name === "cos")) return ok(`${use("rt_sincos")}(${a[0]}, ${name === "sin" ? 0 : 1})`);
    if (k === "float" && (name === "sin" || name === "cos")) { use("rt_sincos"); return ok(`${use("rt_sincosf")}(${a[0]}, ${name === "sin" ? 0 : 1})`); }
    if (k === "double" && name === "tan") { use("rt_sincos"); return ok(`${use("rt_tan")}(${a[0]})`); }
    if (name === "asin" || name === "acos" || name === "atan") {
      use("rt_sincos"); use("rt_atan2");
      const x = `double(${a[0]})`;
      if (name !== "atan") use("rt_asin");
      return ok(`${k}(${name === "atan" ? `rt_atan2(${x}, 1.0lf)` : `rt_${name}(${x})`})`);
    }
    if (FLOAT1.has(name)) return ok(wrap(`${name}(${fl[0]})`));
    switch (name) {
      case "fabs": return { s: `abs(${a[0]})`, t: k };
      case "round": return { s: `${use("rt_round")}(${a[0]})`, t: k };
      case "log10": return ok(wrap(`(log(${fl[0]}) * 0.4342944819f)`));
      case "pow": return ok(`${use("rt_pow")}(${a[0]}, ${a[1]})`);
      case "atan2": use("rt_sincos"); return ok(`${use("rt_atan2")}(${a[0]}, ${a[1]})`);
      case "hypot": return ok(`length(${k === "float" ? "vec2" : "dvec2"}(${a[0]}, ${a[1]}))`);
      case "fmod": return ok(`${use("rt_fmod")}(${a[0]}, ${a[1]})`);
      case "lerp": return { s: `mix(${a.join(", ")})`, t: k };
      case "to_rad": return { s: `(${a[0]} * ${k}(0.017453292519943295lf))`, t: k };
      case "to_deg": return { s: `(${a[0]} * ${k}(57.29577951308232lf))`, t: k };
    }
    return no(`関数 ${name}() は GPU で使えません`);
  };
  const minMax = (name: "min" | "max", args: Val[], k: Kind): Val => ({ s: args.slice(1).reduce((s, x) => `${name}(${s}, ${to(x, k)})`, to(args[0], k)), t: k });
  const clamp = (args: Val[], k: Kind): Val => ({ s: `${use("rt_clamp")}(${args.map((x) => to(x, k)).join(", ")})`, t: k });

  const builtin = (e: Expr & { k: "builtin" }): Val => {
    switch (e.name) {
      case "pi": return { s: "3.14159265358979323846lf", t: "double" };
      case "euler": return { s: "2.71828182845904523536lf", t: "double" };
      case "tau": return { s: "6.28318530717958647692lf", t: "double" };
    }
    const a = e.args.map((x) => (typeOf(x).k === "string" || typeOf(x).k === "list" ? no(`関数 ${e.name}() は GPU で使えません`) : expr(x)));
    switch (e.name) {
      case "min_d": case "max_d": return minMax(e.name.slice(0, 3) as "min" | "max", a, "double");
      case "min_i": case "max_i": return minMax(e.name.slice(0, 3) as "min" | "max", a, "int");
      case "clamp_d": return clamp(a, "double");
      case "clamp_i": return clamp(a, "int");
      case "iabs": return { s: `abs(${to(a[0], "int")})`, t: "int" };
      case "to_int": return { s: `${use("rt_to_int")}(${to(a[0], "double")})`, t: "int" };
      case "to_double": return { s: to(a[0], "double"), t: "double" };
      case "to_uint": return { s: to(a[0], "uint"), t: "uint" };
      case "is_nan": return { s: `isnan(${to(a[0], "double")})`, t: "bool" };
      case "is_inf": return { s: `isinf(${to(a[0], "double")})`, t: "bool" };
      case "rgba": return { s: `${use("rt_rgba")}(${a.map((x) => to(x, "int")).join(", ")})`, t: "uint" };
    }
    const k = typeOf(e).k;
    return mathCall(e.name, a, k === "float" ? "float" : "double");
  };

  // 2つの値の計算 (+= などでも使う)
  const binary = (op: string, x: Val, y: Val): Val => {
    if (op === "shl" || op === "shr") { const k = wider(x.t, "int"); return { s: `(${to(x, k)} ${op === "shl" ? "<<" : ">>"} ${to(y, "int")})`, t: k }; }
    const k = wider(x.t, y.t), a = to(x, k), b = to(y, k);
    if (op === "div" || op === "idiv") return { s: isReal(k) ? `(${a} / ${b})` : `${use("rt_div")}(${a}, ${b})`, t: k };
    if (op === "mod") return isReal(k) ? no("% は整数だけに使えます") : { s: `${use("rt_mod")}(${a}, ${b})`, t: k };
    const sym = PLAIN[op];
    return sym ? { s: `(${a} ${sym} ${b})`, t: k } : no("この計算は GPU で使えません");
  };

  function expr(e: Expr): Val {
    if (outside(e)) return outer(e);
    switch (e.k) {
      case "lit": {
        if (e.big) no("GPU では、2^53 以上の整数は使えません");
        const k = kind(e.type), v = Number(e.value);
        if (k === "bool") return { s: e.value ? "true" : "false", t: k };
        if (k === "int") return { s: v === -2147483648 ? "int(0x80000000u)" : v < 0 ? `(${Math.trunc(v)})` : `${Math.trunc(v)}`, t: k };
        if (k === "uint") return { s: `${Math.trunc(v)}u`, t: k };
        const s = `${v}`, d = `${/[.e]/.test(s) ? s : `${s}.0`}${k === "float" ? "f" : "lf"}`;
        return { s: v < 0 ? `(${d})` : d, t: k };
      }
      case "var": return locals.get(e.id)!;
      case "index": return item(e, false)!;
      case "cm":
        if (e.name === "at") return item(e, false)!;
        return no(`メソッド .${e.name}() は GPU で使えません`);
      case "cast": {
        if (e.how || e.fwd) return no("この型の変換は GPU で使えません");
        const k = kind(strip(e.type));
        return { s: to(expr(e.of), k), t: k };
      }
      case "op": {
        const a = e.args;
        if (e.op === "paren") { const v = expr(a[0]); return { ...v, s: `(${v.s})` }; }
        if (e.op === "cond") {
          const k = kind(typeOf(e));
          return { s: `(${to(expr(a[0]), "bool")} ? ${to(expr(a[1]), k)} : ${to(expr(a[2]), k)})`, t: k };
        }
        if (e.op === "and" || e.op === "or") return { s: `(${to(expr(a[0]), "bool")} ${e.op === "and" ? "&&" : "||"} ${to(expr(a[1]), "bool")})`, t: "bool" };
        if (e.op === "not") return { s: `(!${to(expr(a[0]), "bool")})`, t: "bool" };
        if (e.op === "neg" || e.op === "bitNot") { const v = expr(a[0]), k = wider(v.t, "int"); return { s: `(${e.op === "neg" ? "-" : "~"}${to(v, k)})`, t: k }; }
        if (a.length !== 2) return no("この計算は GPU で使えません");
        const x = expr(a[0]), y = expr(a[1]);
        if (COMPARE[e.op]) { const k = wider(x.t, y.t); return { s: `(${to(x, k)} ${COMPARE[e.op]} ${to(y, k)})`, t: "bool" }; }
        return binary(e.op, x, y);
      }
      case "generic": {
        const k = kind(typeOf(e)), a = e.args.map(expr);
        if (e.name === "min" || e.name === "max") return minMax(e.name, a, k);
        if (e.name === "clamp") return clamp(a, k);
        if (e.name === "abs") return { s: k === "uint" ? to(a[0], k) : `abs(${to(a[0], k)})`, t: k };
        return no(`関数 ${e.name}() は GPU で使えません`);
      }
      case "builtin": return builtin(e);
      case "call": {
        const v = callFn(e.fn, e.args);
        return v.t === "void" ? no("値を返さない関数は、計算の中で使えません") : { s: v.s, t: v.t };
      }
      case "field": return no("構造体のリストは GPU に送れません。x だけのリスト、y だけのリストのように分けてください");
      case "enumVal": return no("enum は GPU で使えません");
      case "incdec": return no("値として使う ++ と -- は GPU で使えません。1行に分けてください");
    }
    return no("この書き方は GPU で使えません");
  }

  // 自分で作った関数。数を受け取って数を返すものだけ、GLSL の関数にする
  const fns = new Map<Id, { name: string; want: Kind[]; ret: Kind | "void" }>(), fnText: string[] = [], making: Id[] = [];
  let ret: Kind | "void" = "void";
  function callFn(id: Id, args: Expr[]): { s: string; t: Kind | "void" } {
    const f = host.fn(id) ?? no("この関数は GPU で使えません"), shown = f.nm.replace("__", "::");
    if (making.includes(id)) no(`関数 ${shown}() は自分を呼ぶので (再帰)、GPU で使えません`);
    let g = fns.get(id);
    if (!g) {
      const want = f.params.map((p) => kind(strip(p.type), "引数"));
      g = { name: `fn_${fns.size + making.length}`, want, ret: f.ret ? kind(strip(f.ret), "戻り値") : "void" };
      const keep = locals, keepRet = ret;
      locals = new Map();
      ret = g.ret;
      making.push(id);
      const ps = f.params.map((p, i) => `${want[i]} ${newLocal(p.id, want[i])}`).join(", ");
      const text = block(f.body, "  ");
      making.pop();
      fnText.push(`${g.ret} ${g.name}(${ps}) {`, ...text, "}"); // 中で呼ぶ関数が先に並ぶ
      fns.set(id, g);
      locals = keep;
      ret = keepRet;
    }
    const vs = f.params.map((p, i) => to(expr(args[i] ?? p.def ?? no("関数の引数が足りません")), g!.want[i]));
    return { s: `${g.name}(${vs.join(", ")})`, t: g.ret };
  }

  const newLocal = (id: Id, t: Kind): string => { const s = `lv_${count++}`; locals.set(id, { s, t }); return s; };
  const declText = (s: Stmt & { k: "decl" }): { t: Kind; s: string } => {
    if (s.static) no("static の変数は GPU で使えません");
    if (s.ctorArgs) no(`${typeStr(s.type)} の変数は GPU で使えません`);
    const t = kind(strip(s.type), "変数");
    const init = s.init ? to(expr(s.init), t) : s.uninit ? null : `${t}(0)`; // 右側を先に作る (まだ新しい変数は見えない)
    const name = newLocal(s.id, t);
    return { t, s: init === null ? name : `${name} = ${init}` };
  };
  const assignText = (s: Stmt & { k: "assign" }): string => {
    let lhs: Val;
    const v = s.target.k === "var" ? locals.get(s.target.id) : undefined;
    if (v) {
      if (v.fixed) no("ループの変数は、中で変えられません");
      if (v.buf) v.buf.write = true;
      lhs = v;
    } else {
      if (s.target.k === "field") no("構造体のリストは GPU に送れません。x だけのリスト、y だけのリストのように分けてください");
      lhs = item(s.target, true) ?? no("GPU で代入できるのは、中で作った変数と、リストの中身だけです");
    }
    const rhs = expr(s.value);
    return `${lhs.s} = ${to(s.op ? binary(s.op, lhs, rhs) : rhs, lhs.t)}`;
  };
  const mine = ownContinues(body);
  const stmt = (s: Stmt, ind: string): string[] => {
    switch (s.k) {
      case "comment": return [];
      case "decl": { const d = declText(s); return [`${ind}${d.t} ${d.s};`]; }
      case "assign": return [`${ind}${assignText(s)};`];
      case "if": {
        const out = [`${ind}if (${to(expr(s.cond), "bool")}) {`, ...block(s.then, `${ind}  `)];
        if (s.else?.length) out.push(`${ind}} else {`, ...block(s.else, `${ind}  `));
        return [...out, `${ind}}`];
      }
      case "for": {
        if (s.par) return no("GPU for の中では、CPU for と GPU for は使えません。中はふつうの for にしてください");
        const ds = [s.init, ...(s.more ?? [])].map((d) => (d.k === "decl" ? declText(d) : no("この形の for は GPU で使えません")));
        const steps = [s.step, ...(s.steps ?? [])].filter((x) => x.k !== "comment").map((x) => (x.k === "assign" ? assignText(x) : no("この形の for は GPU で使えません")));
        return [`${ind}for (${ds[0].t} ${ds.map((d) => d.s).join(", ")}; ${to(expr(s.cond), "bool")}; ${steps.join(", ")}) {`, ...block(s.body, `${ind}  `), `${ind}}`];
      }
      case "break": return [`${ind}break;`];
      case "continue": return [`${ind}${mine.has(s) ? "return" : "continue"};`];
      case "switch": return no("switch は GPU で使えません。if と else if で書いてください");
      case "while": case "forever": case "doWhile": { // 止まらないと画面ごと固まるので、回数に限りを付ける。超えたら CPU でやり直す
        const w = `rt_w${count++}`, cond = s.k === "forever" ? "true" : to(expr(s.cond), "bool");
        const inside = [`${ind}  if (++${w} > 100000) { rt_bad = 3u; break; }`, ...block(s.body, `${ind}  `)];
        return [`${ind}int ${w} = 0;`, ...(s.k === "doWhile" ? [`${ind}do {`, ...inside, `${ind}} while (${cond});`] : [`${ind}while (${cond}) {`, ...inside, `${ind}}`])];
      }
      case "repeat": { const r = `rt_r${count++}`; return [`${ind}for (int ${r} = ${to(expr(s.count), "int")}; ${r} > 0; ${r}--) {`, ...block(s.body, `${ind}  `), `${ind}}`]; }
      case "scope": return [`${ind}{`, ...block(s.body, `${ind}  `), `${ind}}`];
      case "callStmt": return [`${ind}${callFn(s.fn, s.args).s};`];
      case "return": return [s.value && ret !== "void" ? `${ind}return ${to(expr(s.value), ret)};` : `${ind}return;`];
      case "rawCpp": return no("「C++ { }」の中身は GPU に変えられません");
    }
    return no("この書き方は GPU で使えません");
  };
  const block = (ss: Stmt[], ind: string): string[] => ss.flatMap((s) => stmt(s, ind));

  try {
    const head: string[] = [];
    if ("i" in loop) {
      const k = strip(loop.t).k;
      if (k === "long" || k === "ulong") no("GPU for の番号は int にしてください (size_t や long long は GPU で使えません)");
      locals.set(loop.i, k === "uint" ? { s: "uint(rt_i)", t: "uint", fixed: true } : { s: "rt_i", t: "int", fixed: true });
      head.push("  int rt_i = rt_start + int(rt_gid) * rt_step;");
    } else {
      if (!outside(loop.list)) no("GPU で回せるのは、変数に入ったリストだけです");
      const t = typeOf(loop.list);
      if ((t.k !== "list" && t.k !== "array") || (t.k === "list" && t.deque)) return { why: `${typeStr(t)} は GPU に送れません` };
      const b = buffer(loop.list, strip(t.elem), false), at = `rt_buf${b.n}[rt_gid]`;
      if (loop.ref) locals.set(loop.each, { s: at, t: b.elem, buf: b });
      else head.push(`  ${b.elem} ${newLocal(loop.each, b.elem)} = ${at};`);
    }
    const code = block(body, "  ");
    const list = [...bufs.values()];
    if (!list.some((b) => b.write)) no("リストの中身に代入していないので、GPU で計算する意味がありません");
    if (list.length > 7) no("GPU で使えるリストは、1つのループで7個までです");
    return {
      glsl: [
        "#version 430 core",
        "layout(local_size_x = 256) in;",
        "uniform uint rt_n;",
        "uniform uint rt_base;",
        "uniform int rt_start;",
        "uniform int rt_step;",
        ...[...vals.values()].map((v) => `uniform ${v.t} rt_u${v.n};`),
        ...list.map((b) => `uniform int rt_len${b.n};`), // .length() は、double のリストで正しくない値を返すドライバーがある (Intel UHD 620)
        ...list.map((b) => `layout(std430, binding = ${b.n}) buffer RtBuf${b.n} { ${b.elem} rt_buf${b.n}[]; };`),
        `layout(std430, binding = ${list.length}) buffer RtBad { uint rt_bad; };`,
        ...Object.keys(HELPERS).filter((h) => used.has(h)).map((h) => HELPERS[h]),
        ...fnText,
        "void main() {",
        "  uint rt_gid = rt_base + gl_GlobalInvocationID.x;",
        "  if (rt_gid >= rt_n) return;",
        ...head,
        ...code,
        "}",
      ].join("\n"),
      bufs: list.map((b) => ({ cpp: b.cpp, write: b.write })),
      vals: [...vals.keys()],
    };
  } catch (e) {
    if (e instanceof CannotGpu) return { why: e.message };
    throw e;
  }
}
