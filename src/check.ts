// 型検査と意味検査 (設計書 第3〜5章)。
import { canSplit } from "./gpu.ts";
import type { CapInit, ConceptDef, Con, Expr, FieldDef, FuncDef, Id, Param, Program, Stmt, StructDef, TParam, Type } from "./ir.ts";
import { conceptArity, evalStd, isConceptName } from "./concepts.ts";
import type { TypeFacts } from "./concepts.ts";
import { OPS } from "./ir.ts";
import { BUILTINS } from "./builtins.ts";
import { GENERICS } from "./generics.ts";
import { ALGOS } from "./algos.ts";
import { STD_NAMES } from "./stdlib.ts";
import { methodsOf } from "./methods.ts";
import type { Method } from "./methods.ts";
import { T, aggFields, comparable, constValue, decay, elemOf, isArithmetic, isIntegral, isIter, isNullopt, isRandom, itemOf, pointee, promotedArithmetic, std, strip, typeEq, typeStr } from "./types.ts";
export { typeEq, typeStr };

export interface Diag {
  sev: "error" | "warning";
  msg: string;
  bid?: string;
}
export interface CheckResult {
  diags: Diag[];
  coroutines: Id[]; // 「待つ」を(間接的にでも)使う関数 = コルーチン化する関数
  usesStage: boolean; // 実行ウィンドウ(ステージ)を使うか。使うときだけ開く
  members: [at: number, id: Id][]; // 「p.x」の x が、どの項目・メソッドのことか (エディタで名前を変えるため)
  kin: [Id, Id][]; // 同じ名前でないといけないメソッドの組 (virtual と、その override)
}

// ---- 走査 ----
function walkExpr(e: Expr, fe: (e: Expr) => void, fs: (s: Stmt) => void = () => {}): void {
  fe(e);
  const we = (x: Expr) => walkExpr(x, fe, fs);
  switch (e.k) {
    case "field": case "tget": we(e.of); break;
    case "index": we(e.of); we(e.at); break;
    case "structInit": e.fields.forEach(we); break;
    case "op": case "call": case "builtin": case "generic": case "make": case "ctorx": e.args.forEach(we); break;
    case "rawx": e.args?.forEach(we); break;
    case "list": case "brace": case "arr": e.items.forEach(we); break;
    case "cm": we(e.of); e.args.forEach(we); break;
    case "callv": we(e.fn); e.args.forEach(we); break;
    case "asg": we(e.target); we(e.value); break;
    case "lam": e.capInit?.forEach((c) => we(c.e)); walk(e.body, fs, fe); break;
    case "deref": case "addr": case "cast": case "incdec": we(e.of); break;
    case "sizeof": case "rawCppExpr": case "con": case "req": case "packsize": break;
    case "packE": we(e.pat); break;
    case "fold": if (e.x) we(e.x); else if (e.items) e.items.forEach(we); else { we(e.pat); if (e.init) we(e.init); } break;
    case "nullptr": case "enumVal": case "fnref": case "sfield": case "lit": case "var": break;
  }
}
function walk(ss: Stmt[], fs: (s: Stmt) => void, fe: (e: Expr) => void): void {
  const we = (e: Expr): void => walkExpr(e, fe, fs);
  const ws = (s: Stmt): void => {
    fs(s);
    switch (s.k) {
      case "decl": if (s.init) we(s.init); s.ctorArgs?.forEach(we); break;
      case "assign": we(s.target); we(s.value); break;
      case "if": we(s.cond); s.then.forEach(ws); s.else?.forEach(ws); break;
      case "switch":
        we(s.value);
        s.cases.forEach((c) => { if (c.value) we(c.value); c.body.forEach(ws); });
        break;
      case "while": case "doWhile": we(s.cond); s.body.forEach(ws); break;
      case "try": s.body.forEach(ws); s.catches.forEach((c) => c.body.forEach(ws)); break;
      case "throw": if (s.value) we(s.value); break;
      case "defer": case "scope": s.body.forEach(ws); break;
      case "bind": we(s.value); break;
      case "assert": we(s.cond); if (s.msg) we(s.msg); break;
      case "rawCpp": case "comment": case "goto": case "label": break;
      case "lambda": s.capInit?.forEach((c) => we(c.e)); s.body.forEach(ws); break;
      case "expr": we(s.e); break;
      case "delete": we(s.ptr); break;
      case "forEachKV": we(s.list); s.body.forEach(ws); break;
      case "repeat": we(s.count); s.body.forEach(ws); break;
      case "forEach": we(s.list); s.body.forEach(ws); break;
      case "for": ws(s.init); s.more?.forEach(ws); we(s.cond); ws(s.step); s.steps?.forEach(ws); s.body.forEach(ws); break;
      case "forever": s.body.forEach(ws); break;
      case "return": if (s.value) we(s.value); break;
      case "callStmt": case "builtinStmt": s.args.forEach(we); break;
      case "append": we(s.list); we(s.value); break;
      case "erase": we(s.list); we(s.index); break;
      case "resize": we(s.list); we(s.size); break;
      case "clear": we(s.list); break;
      case "print": we(s.value); s.more?.forEach(we); break;
    }
  };
  ss.forEach(ws);
}

// ループ自身を抜ける break を含むか (入れ子ループの break は数えない)
function hasBreak(ss: Stmt[]): boolean {
  return ss.some((s) => s.k === "break" || (s.k === "if" && (hasBreak(s.then) || hasBreak(s.else ?? []))) || (s.k === "scope" && hasBreak(s.body)) || (s.k === "try" && (hasBreak(s.body) || s.catches.some((c) => hasBreak(c.body)))));
}
function alwaysTrue(e: Expr): boolean {
  return e.k === "lit" && e.type.k === "bool" && e.value === true;
}
function isIntegralConstant(e: Expr): boolean {
  if (e.k === "lit") return isIntegral(e.type);
  if (e.k !== "op") return false;
  if (e.op === "neg") return isIntegralConstant(e.args[0]);
  return ["add", "sub", "mul", "mod"].includes(e.op) && e.args.every(isIntegralConstant);
}
const hasLabel = (ss: Stmt[]): boolean => { let r = false; walk(ss, (s) => { if (s.k === "label") r = true; }, () => {}); return r; };
function alwaysReturns(ss: Stmt[]): boolean {
  const ends = (s: Stmt): boolean =>
    s.k === "return" || s.k === "throw" || s.k === "goto" ||
    (s.k === "scope" && alwaysReturns(s.body)) ||
    (s.k === "try" && alwaysReturns(s.body) && s.catches.every((c) => alwaysReturns(c.body))) ||
    (s.k === "switch" && s.cases.some((c) => !c.value) && s.cases.every((c) => alwaysReturns(c.body))) ||
    (s.k === "if" && s.gone !== undefined && alwaysReturns(s.gone === "then" ? s.else ?? [] : s.then)) ||
    (s.k === "if" && s.else !== undefined && alwaysReturns(s.then) && alwaysReturns(s.else)) ||
    ((s.k === "forever" || ((s.k === "while" || s.k === "for") && alwaysTrue(s.cond))) && !hasBreak(s.body));
  let dead = false; // ここへは来ない
  for (const s of ss) {
    if (dead && hasLabel([s])) dead = false; // goto で入ってこられる
    if (!dead && ends(s)) dead = true;
  }
  return dead;
}
const isTerm = (s: Stmt) => s.k === "return" || s.k === "break" || s.k === "continue" || s.k === "throw" || s.k === "goto";

export function check(prog: Program): CheckResult {
  const diags: Diag[] = [];
  let prefix = ""; // template を別の型で調べているときに「(T = string のとき) 」が付く
  let errN = 0; // 出したエラーの数 (同じ文のものも数える)
  const copyErrs = new Set<string>(); // コピー・ムーブができないというエラーの文
  const lazy = new Map<Id, Diag[]>(); // template のクラスのメソッドで、この型では使えないもの
  const usedFns = new Set<Id>(); // 呼ばれているメソッド
  const members: [number, Id][] = [], stdName = (at?: number) => { if (at !== undefined) members.push([at, "std"]); }; // "std": xs.size() など、標準のもの
  const push = (sev: "error" | "warning", msg: string, bid?: string) => {
    if (sev === "error") errN++;
    if (!diags.some((d) => d.bid === bid && d.msg === prefix + msg)) diags.push({ sev, msg: prefix + msg, bid }); // 同じエラーは1回だけ
  };
  const err = (msg: string, bid?: string) => push("error", msg, bid);
  const warn = (msg: string, bid?: string) => push("warning", msg, bid);

  const seenIds = new Map<Id, string>();
  let quietIds = false;
  const useId = (id: Id, what: string, bid?: string) => {
    if (quietIds) return;
    const prev = seenIds.get(id);
    if (prev) err(`ID「${id}」が重複しています (${prev} と ${what})`, bid);
    else seenIds.set(id, what);
  };

  const enums = new Map((prog.enums ?? []).map((n) => [n.id, n]));
  for (const n of enums.values()) {
    if (!n.members.length || new Set(n.members).size !== n.members.length) err(`enum「${n.nm}」の値は1つ以上、重複なしで書いてください`, n.bid);
  }
  const structs = new Map<Id, StructDef>();
  const basesOf = (id: Id): Id[] => (structs.get(id)?.bases ?? []).flatMap((b) => (b.type.k === "struct" ? [b.type.id] : []));
  // 自分と、親クラス・その親…を、近い順に並べる
  const lineage = (id: Id): Id[] => {
    const out = [id];
    for (let i = 0; i < out.length; i++) for (const b of basesOf(out[i])) if (!out.includes(b)) out.push(b);
    return out;
  };
  const isSubclass = (sub: Id, sup: Id): boolean => lineage(sub).includes(sup);
  const assignable = (from: Type, to: Type): boolean => {
    if (from.k === "ref") from = from.elem;
    if (isNullopt(from)) return to.k === "opt" || to.k === "raw";
    if (isNullopt(to)) return false;
    if (from.k === "iter" && to.k === "iter" && from.const && !to.const) return false;
    if (from.k === "func" && from.mo && to.k === "func" && !to.mo) return false; // コピーできないラムダは、std::function に入れられない
    if (typeEq(from, to) || from.k === "raw" || to.k === "raw") return true;
    if (isArithmetic(from) && isArithmetic(to)) return true;
    if (from.k === "struct" && to.k === "struct" && isSubclass(from.id, to.id)) return true;
    if (from.k === "array" && from.c && to.k === "ptr" && !to.smart) return typeEq(from.elem, to.elem); // 配列の名前は、先頭の要素へのポインタになる
    if (from.k === "ptr" && !from.smart && from.elem.k === "char" && to.k === "string") return true; // const char* -> string
    if (from.k === "array" && from.c && from.elem.k === "char" && to.k === "string") return true;
    if (from.k === "ptr" && to.k === "ptr") {
      if (from.const && !to.const) return false;
      const sm = `${from.smart ?? ""}>${to.smart ?? ""}`;
      if (from.smart !== to.smart && !["unique>", "shared>", "unique>shared", "shared>weak"].includes(sm)) return false; // 生のポインタ -> スマートポインタは不可
      return typeEq(from.elem, to.elem) || from.elem.k === "raw" || to.elem.k === "raw" || (from.elem.k === "struct" && to.elem.k === "struct" && isSubclass(from.elem.id, to.elem.id));
    }
    if (to.k === "opt") return assignable(from.k === "opt" ? from.elem : from, to.elem);
    if (to.k === "struct" && ctorConv(from, to)) return true;
    if (from.k === "struct") return !!convTo(from, to);
    if (from.k === "pair" && to.k === "pair") return assignable(from.a, to.a) && assignable(from.b, to.b);
    if (from.k === "tuple" && to.k === "tuple") return from.items.length === to.items.length && from.items.every((t, i) => assignable(t, to.items[i]));
    if (from.k === "func" && to.k === "func") { // 引数と戻り値が変換できればよい (std::function と同じ)

      return from.params.length === to.params.length && from.params.every((p, i) => {
        const g = to.params[i]; // 呼ぶ側が渡すもの
        if (p.k === "ref" && p.rv && !p.any) return !(g.k === "ref" && !g.rv) && assignable(strip(g), p.elem);
        return p.k === "ref" && !p.const && !p.any ? g.k === "ref" && !g.rv && !g.const && typeEq(p.elem, g.elem) : assignable(strip(g), strip(p));
      }) && (!to.ret || (!!from.ret && assignable(strip(from.ret), strip(to.ret))));
    }
    return false;
  };
  // 値 1 つで呼べるコンストラクタがあれば、その型の値も入れられる (Money a = 30; など)。explicit のものは、使われない。自分で作った変換を 2 回つなげることはない
  let converting = false;
  const ctorConv = (from: Type, to: Type & { k: "struct" }, all = false): FuncDef | undefined => {
    if (converting || typeEq(from, to) || (from.k === "struct" && isSubclass(from.id, to.id))) return undefined;
    converting = true;
    try {
      const cs = ctorsOf(to.id).filter((f) => !f.tparams && (all || !f.explicit) && f.params.length > 1 && f.params.slice(2).every(optional) && canAccess(f, to.id) && (typeEq(from, bare(f.params[1].type)) || (!(f.params[1].type.k === "ref" && !f.params[1].type.const && !f.params[1].type.rv) && assignable(from, bare(f.params[1].type)))));
      return cs.find((f) => typeEq(from, bare(f.params[1].type))) ?? cs[0];
    } finally { converting = false; }
  };
  const viaCtor = (from: Type, to: Type): boolean => to.k === "struct" && !!ctorConv(from, to);
  // 型変換の演算子 (operator bool など)。explicit のものは、if の条件と cast でだけ使われる
  const convsOf = (t: Type, all: boolean): Type[] => (t.k === "struct" ? prog.funcs.filter((f) => f.conv && f.ret && (all || !f.explicit) && lineage(t.id).includes(f.owner!)).map((f) => strip(f.ret!)) : []);
  const convTo = (from: Type, to: Type, all = false): Type | undefined => {
    if (converting) return undefined;
    const cs = convsOf(from, all), num = cs.filter(isArithmetic);
    return cs.find((r) => typeEq(r, to)) ?? (isArithmetic(to) ? (num.length === 1 ? num[0] : undefined) : cs.find((r) => r.k === "ptr" && to.k === "ptr" && assignable(r, to)));
  };
  // 計算や表示で、数として使えるときの型
  const arithConv = (t: Type): Type | undefined => { const r = convsOf(t, false).filter(isArithmetic); return r.length === 1 ? r[0] : undefined; };
  const OP_SYM: Record<string, string> = {
    add: "+", sub: "-", mul: "*", div: "/", mod: "%", neg: "-", not: "!", bitNot: "~",
    eq: "==", ne: "!=", lt: "<", le: "<=", gt: ">", ge: ">=", cmp: "<=>",
    bitAnd: "&", bitOr: "|", bitXor: "^", shl: "<<", shr: ">>",
  };
  const bare = strip;
  const cmpStruct = (op: "<" | "==") => (t: Type) => !!findOperator(op, [t, t]) || !!findOperator("<=>", [t, t]);
  // 自分で定義した演算子を探す。sym は "+" や "[]"、ts は左から順の型
  // es は元の式。変数かどうかで選ぶもの (&、&&、T&&) のために使う
  const canOwn = (t: Type) => ["struct", "enum", "list", "array", "dict", "set", "queue", "pair", "tuple", "opt", "string"].includes(t.k) && !(t.k === "array" && t.c); // operator を作れる型 (C++ のクラスと enum)
  const findOperator = (sym: string, ts: Type[], es?: Expr[]): FuncDef | undefined => {
    if (!sym || !ts.some(canOwn)) return undefined;
    let fs = prog.funcs.filter((f) => f.op === sym && !f.tparams && f.params.length === ts.length && f.params.every((p, i) => assignable(ts[i], bare(p.type)) && !(viaCtor(ts[i], bare(p.type)) && ((!i && isMethod(f)) || (p.type.k === "ref" && !p.type.const && !p.type.rv)))) && (!es || refOk(f, es[0])));
    const plain = fs.filter((f) => !f.params.some((p, i) => viaCtor(ts[i], bare(p.type)))); // 型を変えずに使えるものを先に選ぶ
    if (plain.length) fs = plain;
    if (es && fs.some((f) => f.refq === "&&")) fs = fs.filter((f) => f.refq === "&&");
    return fs.find((f) => f.params.every((p, i) => typeEq(ts[i], bare(p.type)))) ?? templateOp(sym, ts, es) ?? fs[0];
  };
  const ownOps = new Set(prog.funcs.map((f) => f.op).filter(Boolean)); // 自分で作った演算子の記号
  // 型だけが分かっている値 (演算子があるか調べるとき)
  const fixedType = new WeakMap<Expr, Type>();
  const valueOf = (t: Type): Expr => { const e: Expr = { k: "deref", of: { k: "nullptr" } }; fixedType.set(e, t); return e; };
  // template のメソッドか、template の関数として作った演算子
  const templateOp = (sym: string, ts: Type[], es?: Expr[]): FuncDef | undefined => templateOpOf(true, sym, ts, es) ?? templateOpOf(false, sym, ts, es);
  function templateOpOf(member: boolean, sym: string, ts: Type[], es?: Expr[]): FuncDef | undefined {
    const skip = member ? 1 : 0, args = (es ?? ts.map(valueOf)).slice(skip);
    const fs = prog.funcs.filter((f) => {
      if (f.op !== sym || !f.tparams || isMethod(f) !== member || (member && !(ts[0].k === "struct" && isSubclass(ts[0].id, f.owner!))) || (es && !refOk(f, es[0]))) return false;
      const ps = f.params.slice(skip), pk = ps.at(-1)?.type.k === "packT";
      if (pk ? args.length < ps.length - 1 : args.length !== ps.length) return false;
      let ok = false;
      trial(() => { const raw = rawTemplates.get(f.id) ?? f, b = bindOf(raw, args); ok = !!b && !unmet(raw, b) && ps.every((p, i) => p.type.k === "packT" || hasTparam(p.type) || assignable(ts[i + skip], bare(p.type))); });
      return ok;
    });
    const f = pickOverload(fs, args, skip);
    return (f && instantiate(f, args, es?.[0]?.bid)) || undefined;
  }
  // ( ) の後ろに & や && の付いたメソッドを、e から呼べるか
  const refOk = (f: FuncDef, e: Expr): boolean => !f.refq || (f.refq === "&&" ? !isLvalue(e) : isLvalue(e) || constSelf(f));
  // コピーできない型 (unique_ptr と、それを中に持つもの)
  const copying = new Set<string>(); // 自分のリストを持つ構造体で、止まらなくなるのを防ぐ
  // cc: コピーして作る / mc: ムーブして作る / ca: コピーして代入 / ma: ムーブして代入
  type How = "cc" | "mc" | "ca" | "ma";
  // 自分で書いた、コピーとムーブの関数。c は const T&、m は T&&、v は T
  const selfParam = (f: FuncDef, id: Id): "c" | "m" | "v" | undefined => {
    const p = f.params[1]?.type;
    if (!p || f.tparams || !f.params.slice(2).every((q) => q.def)) return undefined;
    const e = bare(p);
    return e.k !== "struct" || e.id !== id ? undefined : p.k !== "ref" ? "v" : p.rv ? "m" : "c";
  };
  function specials(id: Id): Partial<Record<How, FuncDef>> & { dtor?: boolean } {
    const r: Partial<Record<How, FuncDef>> & { dtor?: boolean } = {};
    for (const f of prog.funcs) {
      const s = f.params[0]?.nm === "this" ? bare(f.params[0].type) : undefined;
      if (s?.k !== "struct" || s.id !== id) continue;
      if (f.nm.endsWith("__dtor") && !f.op) r.dtor = true;
      const w = selfParam(f, id);
      if (!w) continue;
      if (f.op === "=") { if (w !== "m") r.ca ??= f; if (w !== "c") r.ma ??= f; } else if (f.nm.endsWith("__ctor") && w !== "v") r[w === "m" ? "mc" : "cc"] ??= f;
    }
    return r;
  }
  const can = (t: Type, w: How): boolean => {
    const mv = w[0] === "m";
    switch (t.k) {
      case "ptr": return mv || t.smart !== "unique";
      case "func": return !t.mo || w === "mc";
      case "list": case "set": case "queue": return mv || can(t.elem, "cc");
      case "dict": return mv || can(t.value, "cc");
      case "array": case "opt": return can(t.elem, w);
      case "pair": return can(t.a, w) && can(t.b, w);
      case "tuple": return t.items.every((x) => can(x, w));
      case "struct": {
        const s = structs.get(t.id), key = `${w}${t.id}`;
        if (!s || copying.has(key)) return true;
        if (s.extern) return mv || !s.noCopy;
        const own = specials(t.id), f = own[w];
        if (f && f.auto !== "default") return f.auto !== "delete";
        if (!f && !mv && (own.mc || own.ma)) return false; // ムーブを書くと、コピーは自動では作られない
        if (!f && mv && (own.cc || own.ca || own.mc || own.ma || own.dtor)) return can(t, w === "mc" ? "cc" : "ca"); // ムーブが作られないので、コピーになる
        copying.add(key);
        const r = s.fields.every((x) => x.static || (x.type.k === "ref" ? w[1] === "c" : x.const ? w[1] === "c" && can(x.type, "cc") : can(x.type, w))) && basesOf(t.id).every((id) => can({ k: "struct", id }, w));
        copying.delete(key);
        return r;
      }
      default: return true;
    }
  };
  const copyable = (t: Type): boolean => can(t, "cc");
  const holdsUnique = (t: Type, seen = new Set<Id>()): boolean => {
    if (t.k === "ptr") return t.smart === "unique";
    if (t.k !== "struct") return [(t as { elem?: Type }).elem, (t as { value?: Type }).value, ...(t.k === "pair" ? [t.a, t.b] : t.k === "tuple" ? t.items : [])].some((x) => !!x && holdsUnique(x, seen));
    if (seen.has(t.id)) return false;
    seen.add(t.id);
    return !!structs.get(t.id)?.fields.some((f) => !f.static && holdsUnique(f.type, seen)) || basesOf(t.id).some((id) => holdsUnique({ k: "struct", id }, seen));
  };
  // nullptr を入れられない所に書いていないか
  const nullBad = (e: Expr, to: Type, where: string) => { if (e.k === "nullptr" && (!["ptr", "func", "raw"].includes(bare(to).k) || (bare(to) as { smart?: string }).smart === "weak")) err(`${where}は ${typeStr(to)} なので、nullptr は入れられません`, e.bid); };
  const noCopy = (e: Expr, t: Type | null, bid?: string, set = false) => { // set: 代入のとき
    if (!t || t.k === "raw") return;
    const err = (msg: string, b?: string) => { copyErrs.add(prefix + msg); push("error", msg, b); };
    const own = t.k === "struct" ? specials(t.id) : {}, name = t.k === "ptr" ? "unique_ptr" : t.k === "func" ? typeStr(t) : t.k === "struct" && (structs.get(t.id)?.noCopy || own.cc || own.mc || own.ca || own.ma) ? typeStr(t) : holdsUnique(t) ? `unique_ptr を持つ ${typeStr(t)}` : typeStr(t);
    if (isLvalue(e)) {
      const w = set ? "ca" : "cc";
      if (can(t, w)) return;
      const why = own[w]?.auto === "delete" ? " (= delete が付いています)" : !own[w] && (own.mc || own.ma) ? ` (ムーブを自分で作ったクラスは、コピーも要るなら「${set ? `${typeStr(t)}& operator=(const ${typeStr(t)}&)` : `${typeStr(t)}(const ${typeStr(t)}&)`}」も作ります)` : "";
      err(`${name} は${set ? "代入で" : ""}コピーできません${why}。${can(t, set ? "ma" : "mc") ? "std::move(変数) で移すか、" : ""}& (参照) で受け取ってください`, bid);
    } else if ((set || isXvalue(e)) && !can(t, set ? "ma" : "mc")) {
      const other = own.mc ?? own.ma ?? own.cc ?? own.ca;
      err(`${name} は${set ? "代入" : "ムーブ"}できません${other ? ` (${set ? `「${typeStr(t)}& operator=(${typeStr(t)}&&)」` : `「${typeStr(t)}(${typeStr(t)}&&)」`} がありません)` : ""}`, bid);
    }
  };
  // std::move(x) など、もう使わないので中身を移してよい値
  function isXvalue(e: Expr): boolean {
    if (e.k === "generic") return e.name === "move";
    if (e.k === "cast") return e.type.k === "ref" && !!e.type.rv;
    if (e.k === "call") { const r = funcs.get(e.fn)?.ret; return r?.k === "ref" && !!r.rv; }
    if (e.k === "field" || e.k === "tget") return isXvalue(e.of);
    if (e.k === "op" && e.op === "paren") return isXvalue(e.args[0]);
    return false;
  }
  const findField = (sid: Id, fid: Id, nm?: string) => {
    for (const cur of lineage(sid)) {
      const f = structs.get(cur)?.fields.find((x) => x.id === fid || (nm !== undefined && x.nm === nm));
      if (f) return { field: f, owner: cur };
    }
    return null;
  };

  // ---- クラスの中のクラス ----
  // template のクラスの中のクラスは、外側と同じ T を持つ template として扱う
  const allStructs = new Map(prog.structs.map((s) => [s.id, s]));
  const rootOf = (id: Id): Id => { const s = allStructs.get(id); return s?.outer ? rootOf(s.outer) : id; };
  for (const s of prog.structs) {
    if (s.outer && !allStructs.has(s.outer)) err(`「${s.nm}」の外側のクラスがありません`, s.bid);
    else if (s.outer) s.tparams = allStructs.get(rootOf(s.id))!.tparams;
  }
  // 自分と、外側のクラス、その外側…
  const enclosing = (id: Id | undefined): Id[] => (id ? [id, ...enclosing(structs.get(id)?.outer)] : []);

  // ---- クラスの template: 使われた型ごとに、その型を当てはめたクラスを作って調べる ----
  const isType = (x: unknown): x is Type => !!x && typeof x === "object" && (x as Type).k === "struct";
  const classTmpls = new Map(prog.structs.filter((s) => s.tparams).map((s) => [s.id, s]));
  prog.classTmpls = [...classTmpls.values()];
  const tmplFuncs = prog.funcs.filter((f) => f.owner && classTmpls.has(f.owner));
  const classInsts = new Map<string, StructDef>();
  const instCount = new Map<Id, number>();
  prog.structs = prog.structs.filter((s) => !s.tparams);
  prog.funcs = prog.funcs.filter((f) => !tmplFuncs.includes(f));
  // 可変長の引数「Ts... args」の args -> Ts
  const packOf = new Map<Id, Id>();
  {
    const packIds = new Set([...prog.funcs, ...tmplFuncs, ...classTmpls.values()].flatMap((f) => (f.tparams ?? []).filter((t) => t.pack).map((t) => t.id)));
    const inT = (t: unknown): Id | undefined => { if (!t || typeof t !== "object") return undefined; const o = t as { k?: string; id?: Id }; if (o.k === "tparam" && packIds.has(o.id!)) return o.id; for (const v of Object.values(t)) { const r = inT(v); if (r) return r; } return undefined; };
    for (const f of [...prog.funcs, ...tmplFuncs]) for (const p of f.params) if (p.type.k === "packT") { const t = inT(p.type.pat); if (t) packOf.set(p.id, t); }
  }
  const rawTemplates = new Map<Id, FuncDef>(); // 型検査で書きかわる前の、template の関数の定義
  let keep = new Set<Id>(); // メソッドの template の U。クラスの T だけを当てはめるときは、そのまま残す
  const keeps = (x: unknown): boolean => {
    if (!keep.size || !x || typeof x !== "object") return false;
    const o = x as { k?: string; id?: Id; sizeId?: string; sizeNm?: string };
    if (o.id && ["tparam", "var", "packsize"].includes(o.k ?? "") && (keep.has(o.id) || keep.has(packOf.get(o.id) ?? ""))) return true;
    if (o.sizeId && (keep.has(o.sizeId) || [...keep].some((id) => o.sizeNm?.includes(`#${id}`)))) return true;
    return Object.values(x).some(keeps);
  };
  const PLAIN_T = /^std::(decay_t|remove_reference_t|remove_cvref_t)$/;
  let packAt: number | undefined, subBid: string | undefined; // 「…」の何番目を作っているか
  const packItems = (bind: Map<Id, Type>, id: Id): Type[] | undefined => { const t = bind.get(packOf.get(id) ?? id); return t?.k === "pack" ? t.items : undefined; };
  const hasTparam = (x: unknown): boolean => !!x && typeof x === "object" && ((x as { k?: string }).k === "tparam" || !!(x as { sizeId?: string }).sizeId || Object.values(x).some(hasTparam));
  // 「Box<int>」の形の型を、当てはめ済みのクラスに置き換える。self は、template のクラスの中で「Box」とだけ書いたときの型
  function norm(x: unknown, self?: Type, bid?: string): void {
    if (!x || typeof x !== "object") return;
    const o = x as Record<string, unknown>;
    if (typeof o.bid === "string") bid = o.bid;
    for (const [k, v] of Object.entries(o)) {
      if (!v || typeof v !== "object") continue;
      norm(v, self, bid);
      if (isType(v)) o[k] = normType(v, self, bid);
    }
    // Box(5) のような、クラスの名前だけの式
    if (self?.k === "struct" && self.tmpl) {
      if ((o.k === "sfield" || o.k === "structInit") && classTmpls.has(o.id as Id)) o.id = mate(o.id as Id, self)?.id ?? o.id;
      if ((o.k === "call" || o.k === "callStmt") && !o.targs) {
        const f = tmplFuncs.find((x) => x.id === o.fn), m = f && mate(f.owner!, self);
        if (m) { o.fn = `${o.fn}_i${structs.get(m.id)!.inst!.n}`; o.nm = undefined; }
      }
    }
  }
  // template のクラスの中で「Box」や、中のクラス「Node」とだけ書いたときの、同じ T のクラス
  function mate(id: Id, self?: Type): (Type & { k: "struct" }) | undefined {
    if (self?.k !== "struct" || !self.tmpl || rootOf(self.tmpl) !== rootOf(id)) return undefined;
    return self.tmpl === id ? self : instClass(classTmpls.get(id)!, self.args!) as Type & { k: "struct" };
  }
  function normType(t: Type, self?: Type, bid?: string): Type {
    if (t.k !== "struct" || t.tmpl || !classTmpls.has(t.id)) {
      if (t.k === "struct" && t.args && !t.tmpl && structs.has(t.id)) err(`「${t.nm}」は template のクラスではないので、< > は付けられません`, bid);
      return t;
    }
    const c = classTmpls.get(t.id)!;
    if (!t.args) {
      const m = mate(t.id, self);
      if (m) return m;
      err(`「${c.nm}」は template のクラスなので、${c.nm}<${c.tparams!.map((p) => (p.int ? "10" : "int")).join(", ")}> のように < > を付けてください`, bid);
      return T.raw;
    }
    if (hasTparam(t.args)) return t; // まだ T が決まっていない
    const packed = !!c.tparams!.at(-1)?.pack, need = c.tparams!.length - (packed ? 1 : 0);
    if (packed ? t.args.length < need : t.args.length !== need) { err(`「${c.nm}」の < > の中は ${need} 個${packed ? "以上" : ""}です (${t.args.length} 個書かれています)`, bid); return T.raw; }
    for (const i of t.args.keys()) { const p = c.tparams![Math.min(i, c.tparams!.length - 1)]; if ((t.args[i].k === "num") !== !!p.int) { err(`「${c.nm}」の ${p.nm} には${p.int ? "整数" : "型"}を書いてください`, bid); return T.raw; } }
    return instClass(c, t.args, bid);
  }
  // < > の中を、T ごとに分ける。可変長の Ts には、残り全部
  const bindArgs = (ps: TParam[], args: Type[]) => new Map(ps.map((p, i): [Id, Type] => [p.id, p.pack ? { k: "pack", items: args.slice(i) } : args[i]]));
  let probing = false; // 使われていないクラスを、試しに調べている
  function instClass(c: StructDef, args: Type[], bid?: string): Type {
    const key = `${c.id}:${args.map((a) => JSON.stringify(typeKey(a))).join()}`;
    const out = c.outer && !classInsts.has(key) ? instClass(classTmpls.get(c.outer)!, args) as Type & { k: "struct" } : undefined;
    const old = classInsts.get(key);
    const nm = old?.nm ?? (out ? `${out.nm}::${c.nm.replace(/^.*::/, "")}` : `${c.nm}<${args.map(typeStr).join(", ")}>`);
    const mk = (id: Id): Type => ({ k: "struct", id, nm, args, tmpl: c.id });
    if (old) return mk(old.id);
    const n = (instCount.get(c.id) ?? 0) + 1;
    instCount.set(c.id, n);
    const id = `${c.id}_i${n}`, self = mk(id);
    if (n > 60) { err(`template「${c.nm}」が、際限なく新しい型を作っています`, c.bid); return self; }
    const bind = bindArgs(c.tparams!, args);
    if (!probing && (c.req || c.tparams!.some((p) => p.con))) lateCons.push(() => { const bad = unmet(c, bind); if (bad) err(`「${nm}」は使えません。${bad}`, bid); });
    const s: StructDef = { ...substitute({ ...c, tparams: undefined }, bind, true), id, nm, inst: { of: c.id, args, n }, ...(out ? { outer: out.id } : {}) };
    classInsts.set(key, s);
    structs.set(id, s);
    prog.structs.push(s);
    norm(s.fields, self, c.bid);
    norm(s.bases, self, c.bid);
    norm(s.usings, self, c.bid);
    for (const f of tmplFuncs) {
      if (f.owner !== c.id) continue;
      keep = new Set(f.tparams?.map((t) => t.id));
      const g: FuncDef = { ...substitute(f, bind, true), id: `${f.id}_i${n}`, srcId: f.id, owner: id, nm: `${nm}__${f.nm.slice(c.nm.length + 2)}` };
      norm(g.params, self, f.bid); norm({ body: g.body, inits: g.inits }, self, f.bid);
      keep = new Set();
      if (g.ret) { const h = { ret: g.ret }; norm(h, self, f.bid); g.ret = h.ret; }
      if (g.tparams) rawTemplates.set(g.id, structuredClone(g));
      funcs.set(g.id, g);
      prog.funcs.push(g);
    }
    if (n > 1) lateInsts.add(id);
    for (const x of classTmpls.values()) if (x.outer === c.id) instClass(x, args);
    return self;
  }
  const lateCons: (() => void)[] = []; // クラスの template の条件。型検査の準備ができてから調べる
  const lateInsts = new Set<Id>(); // 2つ目からの型。変数の ID は1つ目と同じなので、重複を調べない
  const typeKey = (t: Type): unknown => (Array.isArray(t) ? t.map(typeKey) : t && typeof t === "object" ? Object.fromEntries(Object.entries(t).filter(([k]) => !["alias", "nm", "sizeNm", "sizeId", "pk", "as"].includes(k)).map(([k, v]) => [k, typeKey(v as Type)])) : t);

  const funcs = new Map<Id, FuncDef>();
  for (const s of [...classTmpls.values(), ...prog.structs]) useId(s.id, `構造体「${s.nm}」`, s.bid);
  for (const s of prog.structs) structs.set(s.id, s);
  for (const f of [...prog.funcs, ...tmplFuncs]) {
    if (!f.extern) useId(f.id, `関数「${f.nm}」`, f.bid);
    if (!tmplFuncs.includes(f)) funcs.set(f.id, f);
  }
  for (const s of [...prog.structs]) norm(s, undefined, s.bid);
  for (const f of [...prog.funcs]) norm(f, undefined, f.bid);
  for (const x of [...prog.globals, ...prog.handlers, ...(prog.usings ?? [])]) norm(x, undefined, x.bid);
  // 一度も使われない template のクラスは、T = int として調べておく
  const neverUsed = [...classTmpls.values()].filter((c) => !instCount.has(c.id));
  probing = true;
  for (const c of neverUsed) if (!instCount.has(c.id)) instClass(c, c.tparams!.map((p): Type => guess(p)));
  probing = false;
  for (const s of prog.structs) for (const b of basesOf(s.id)) {
    if (!structs.has(b)) err(`継承元「${b}」は定義されていません`, s.bid);
    else if (isSubclass(b, s.id)) err(`クラス/構造体「${s.nm}」の継承が循環しています`, s.bid);
  }
  // コスチューム: 名前・IDは一意。ファイルはプロジェクトフォルダの中の PNG だけ (".." や絶対パスは不可)
  for (const c of prog.costumes) {
    useId(c.id, `コスチューム「${c.nm}」`, c.bid);
    const segs = c.path.split(/[\\/]/);
    if (!c.path || /^([\\/]|[A-Za-z]:)/.test(c.path) || segs.includes("..")) {
      err(`コスチューム「${c.nm}」のファイル「${c.path}」は、プロジェクトフォルダの中の相対パスで指定してください`, c.bid);
    } else if (!/\.png$/i.test(c.path)) {
      err(`コスチューム「${c.nm}」のファイル「${c.path}」は PNG (.png) だけ使えます`, c.bid);
    }
    for (const h of c.hits) {
      if (!h.group) err(`コスチューム「${c.nm}」のヒットボックスに、グループの名前がありません`, c.bid);
      if (h.v.slice(2).some((n) => !(n > 0))) err(`コスチューム「${c.nm}」のヒットボックスの大きさは、0 より大きくしてください`, c.bid);
    }
  }
  for (const c of prog.sounds) {
    useId(c.id, `音「${c.nm}」`, c.bid);
    if (!c.path || /^([\\/]|[A-Za-z]:)/.test(c.path) || c.path.split(/[\\/]/).includes("..")) err(`音「${c.nm}」のファイル「${c.path}」は、プロジェクトフォルダの中の相対パスで指定してください`, c.bid);
    else if (!/\.wav$/i.test(c.path)) err(`音「${c.nm}」のファイル「${c.path}」は WAV (.wav) だけ使えます`, c.bid);
  }
  const costumeNames = new Set(prog.costumes.map((c) => c.nm));
  const dupNames = (names: string[], what: string, bid?: string) => {
    const seen = new Set<string>();
    for (const n of names) {
      if (seen.has(n)) err(`${what}の名前「${n}」が重複しています`, bid);
      seen.add(n);
    }
  };
  dupNames([...classTmpls.values(), ...prog.structs.filter((s) => !s.extern && !s.inst)].map((s) => s.nm), "構造体");
  const plainFuncs = prog.funcs.filter((f) => !f.op && !f.extern);
  // 引数の型が違えば、同じ名前の関数を作れる (オーバーロード)
  const isMethod = (f: FuncDef) => f.params[0]?.nm === "this";
  const constSelf = (f: FuncDef) => isMethod(f) && f.params[0].type.k === "ref" && !!f.params[0].type.const;
  const consKey = (f: FuncDef) => JSON.stringify([f.req, f.tparams?.map((t) => [t.con?.name, t.con?.targs, t.pack])], (k, v) => (k === "bid" ? undefined : v)); // 条件が違えば、同じ引数でも別の関数
  const sameName = (f: FuncDef, g: FuncDef) => g.nm === f.nm && g.ns === f.ns && isMethod(g) === isMethod(f) && !g.op && !f.op;
  for (const [i, f] of plainFuncs.entries()) {
    const sameArgs = (g: FuncDef) => sameName(f, g) && !f.tparams && !g.tparams && g.params.length === f.params.length && g.params.slice(1).every((p, k) => typeEq(p.type, f.params[k + 1].type));
    if (isMethod(f) && plainFuncs.slice(0, i).some((g) => sameArgs(g) && !g.refq !== !f.refq)) err(`「${f.nm.replace(/^.*__/, "")}」には、( ) の後ろに & や && の付いたものと、付かないものがあります。引数が同じときは、全部に付けてください`, f.bid);
    if (plainFuncs.slice(0, i).some((g) => sameName(f, g) && g.refq === f.refq && !!g.tparams === !!f.tparams && consKey(f) === consKey(g) && constSelf(f) === constSelf(g) && g.params.length === f.params.length && g.params.every((p, k) => typeEq(p.type, f.params[k].type) || (!f.tparams && p.type.k !== "ref" && f.params[k].type.k !== "ref" && typeEq(p.type, f.params[k].type))))) {
      err(`${isMethod(f) ? "" : "関数"}「${(f.ns ? `${f.ns}::` : "") + f.nm.replace(/^.*__/, "").replace(/^ctor$/, "コンストラクタ").replace(/^dtor$/, "デストラクタ")}」が、同じ引数で2つ定義されています`, f.bid);
    }
  }
  dupNames(prog.costumes.map((c) => c.nm), "コスチューム");
  dupNames(prog.sounds.map((c) => c.nm), "音");
  dupNames((prog.concepts ?? []).map((c) => c.nm), "concept");
  for (const [i, c] of [...classTmpls.values()].entries()) { void i; if (c.tparams!.some((t, k) => t.pack && k < c.tparams!.length - 1)) err("typename... は、template < > の最後に書いてください", c.bid); }

  // allowRef: 参照を書けるのはローカル変数・引数・戻り値の一番外側だけ
  function validType(t: Type, bid?: string, allowRef = false, viaPtr = false): boolean {
    if (t.k === "packT") { err(`「${typeStr(t)}」の … は、template <typename... Ts> の Ts を使った引数や < > の中だけで使えます`, bid); return false; }
    if (t.k === "ref" && !allowRef) { err("ref はローカル変数と引数の型にだけ使えます (リストの要素や項目には、ポインタ * を使ってください)", bid); return false; }
    // set や map のキーは、並べる (hash なら同じかどうか調べる) ために条件がある
    const key = (k: Type, hash: boolean | undefined, what: string, by?: Type): boolean => {
      if (by) { // 自分で作った並べ方・ハッシュ
        if (!validType(k, bid) || !validType(by, bid)) return false;
        const f = by.k === "struct" ? findOperator("()", hash ? [by, k] : [by, k, k]) : undefined, form = `${hash ? "size_t" : "bool"} operator () ( ${hash ? `const ${typeStr(k)}& a` : `const ${typeStr(k)}& a, const ${typeStr(k)}& b`} ) const`;
        if (by.k === "raw") return true;
        if (!f || !f.ret || !isArithmetic(bare(f.ret)) || !(constSelf(f) || f.static)) { err(`${typeStr(by)} を${hash ? "ハッシュ" : "並べ方"}に使うには、「${form}」のメソッドが必要です${f && !constSelf(f) ? " (( ) の後ろの const を忘れずに)" : ""}`, bid); return false; }
        if (hash && !comparable(k, "==", cmpStruct("=="))) { err(`${typeStr(k)} をキーにするには、operator == も必要です`, bid); return false; }
        return true;
      }
      if (hash ? isArithmetic(k) || ["string", "enum", "ptr", "raw"].includes(k.k) : comparable(k, "<", cmpStruct("<"))) return validType(k, bid);
      err(`${what}に使えるのは、数・文字列・enum${hash ? "" : "・pair など、大小を比べられる型"} です (${typeStr(k)} は使えません${!hash && k.k === "struct" ? `。operator < を作ると使えます` : hash ? "。set や map なら使えることがあります" : ""})`, bid);
      return false;
    };
    // vector<int[3]> のような形は C++ にない
    const inner = t.k === "pair" ? [t.a, t.b] : t.k === "tuple" ? t.items : t.k === "dict" ? [t.key, t.value] : ["list", "set", "queue", "opt"].includes(t.k) || (t.k === "array" && !t.c) ? [(t as { elem: Type }).elem] : [];
    if (inner.some((x) => x.k === "array" && x.c)) { err(`${typeStr(t)} は使えません。中身には、C の配列の代わりに array<型, 大きさ> を使ってください`, bid); return false; }
    switch (t.k) {
      case "auto": err("ここでは auto を使えません。型を書いてください", bid); return false;
      case "list": case "array": case "opt": return validType(t.elem, bid);
      case "queue": if (t.kind === "pq" || t.kind === "pqmin") return key(t.elem, false, "priority_queue ", t.by); return validType(t.elem, bid);
      case "set": return key(t.elem, t.hash, `${typeStr(t).replace(/<.*/, "")} の中身`, t.by);
      case "pair": return validType(t.a, bid) && validType(t.b, bid);
      case "tuple": return t.items.every((x) => validType(x, bid));
      case "raw": return (t.args ?? []).every((x) => validType(x, bid, true));
      case "iter": return validType(t.of, bid);
      case "dict": return key(t.key, t.hash, "辞書のキー", t.by) && validType(t.value, bid);
      case "struct": {
        if (!structs.has(t.id)) { err(`構造体「${t.nm ?? t.id}」は定義されていません`, bid); return false; }
        if (!t.alias) seeable(structs.get(t.id)!, bid);
        const ab = viaPtr ? [] : abstractOf(t.id);
        if (ab.length) { err(`「${structs.get(t.id)!.nm}」は中身のない仮想関数 (${ab.join(", ")}) があるので、変数にできません。ポインタか参照で使ってください`, bid); return false; }
        return true;
      }
      case "enum": if (!t.alias && enums.has(t.id)) seeable(enums.get(t.id)!, bid); return true;
      case "ptr": case "ref": return validType(t.elem, bid, false, true);
      case "func": return t.params.every((p) => validType(p, bid, true)) && (!t.ret || validType(t.ret, bid, true));
      default: return true;
    }
  }
  // クラスの中の private の型を、外から使っていないか
  let autoType = false; // auto で受け取るときは、C++ でも調べない
  function seeable(d: { nm: string; outer?: Id; private?: boolean; protected?: boolean }, bid?: string) {
    if (d.outer && !autoType && !canAccess(d, d.outer) && !(classTmpls.has(d.outer) && curOwner && enclosing(curOwner).some((x) => structs.get(x)?.inst?.of === d.outer))) err(`「${d.nm}」は ${d.private ? "private" : "protected"} なので、クラスの外からは使えません`, bid);
  }
  // まだ中身のない純粋仮想関数の名前 (親から順に見て、上書きされたものを除く)
  function abstractOf(id: Id): string[] {
    const chain = lineage(id).reverse();
    const open = new Set<string>();
    for (const c of chain) for (const f of prog.funcs) {
      const nm = structs.get(c)?.nm;
      if (!nm || !isMethod(f) || !f.nm.startsWith(`${nm}__`) || ownerOfFunc(f) !== c) continue;
      const m = f.nm.slice(nm.length + 2);
      if (f.abstract) open.add(m); else open.delete(m);
    }
    return [...open];
  }
  const ownerOfFunc = (f: FuncDef): Id | undefined => f.owner;

  // ---- 変数スコープ (C++ と同じく、内側の { } では外側と同じ名前を使える。宣言前の使用は不可) ----
  interface VarInfo { name: string; type: Type; readonly?: boolean; lambda?: boolean; ref?: boolean; rv?: boolean } // rv は T&& の変数
  const globalsScope = new Map<Id, VarInfo>();
  let scopes: Map<Id, VarInfo>[] = [globalsScope];
  // ラムダの中を調べているとき。base より外の変数は、[ ] に書かれていないと使えない
  interface LambdaCtx { base: number; mut?: boolean; all?: "&" | "="; byRef: Set<Id>; byVal: Set<Id> }
  let lambdas: LambdaCtx[] = [];
  const lookupAt = (id: Id): { v: VarInfo; at: number } | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const v = scopes[i].get(id);
      if (v) return { v, at: i };
    }
    return undefined;
  };
  const lookup = (id: Id) => lookupAt(id)?.v;
  function declare(id: Id, name: string, type: Type, bid?: string, readonly = false, nth = 0) { // nth: 可変長の引数を展開したものの、何番目か
    useId(id, `変数「${name}」`, bid);
    // 同じ { } の中では、同じ名前を2回使えない。for や catch の ( ) の変数は、すぐ内側の { } とも重ねられない (C++ と同じ)
    const cur = scopes[scopes.length - 1], outer = scopes[scopes.length - 2];
    for (const s of outer && headers.has(outer) ? [cur, outer] : [cur]) {
      if (!nth && [...s.values()].some((v) => v.name === name)) { err(`名前「${name}」は既に使われています (同じ { } の中で、同じ名前を重ねて宣言できません)`, bid); break; }
    }
    // 参照は、使う側からは参照先の型の変数として見える
    scopes[scopes.length - 1].set(id, { name, type: bare(type), readonly: readonly || (type.k === "ref" && !!type.const), ref: type.k === "ref", rv: type.k === "ref" && !!type.rv });
  }

  const headers = new WeakSet<Map<Id, VarInfo>>(); // for ( ) や catch ( ) の変数が入るスコープ
  const pushHeader = () => { const m = new Map<Id, VarInfo>(); headers.add(m); scopes.push(m); };

  // ---- 構造体 ----
  // union に入れられる型 (コピーや片付けに、特別な処理の要らないもの)
  const trivial = (t: Type): boolean => {
    if (t.k === "ptr") return !t.smart;
    if (t.k === "array") return trivial(t.elem);
    if (t.k === "pair") return trivial(t.a) && trivial(t.b);
    if (t.k !== "struct") return isArithmetic(t) || t.k === "enum" || t.k === "raw";
    const s = structs.get(t.id);
    return !s || (!s.extern && s.fields.every((f) => f.static || trivial(f.type)) && basesOf(t.id).every((id) => trivial({ k: "struct", id })) &&
      !prog.funcs.some((f) => f.owner === t.id && (f.virtual || f.override || f.abstract || f.nm.endsWith("__dtor") || f.op === "=" || (f.nm.endsWith("__ctor") && f.params.length === 2 && typeEq(strip(f.params[1].type), t)))));
  };
  function checkUnion(fs: FieldDef[], name: string, bid?: string) {
    if (!fs.length) err(`${name}には、変数を1つ以上入れてください`, bid);
    if (fs.filter((f) => f.init && !f.static).length > 1) err(`${name}では、最初の値を付けられる変数は1つだけです (同じ場所を使うため)`, bid);
    for (const f of fs) if (!f.static) {
      if (f.type.k === "ref") err(`${name}の項目「${f.nm}」に、参照 (&) は使えません`, bid);
      else if (!trivial(f.type)) err(`${name}の項目「${f.nm}」に ${typeStr(f.type)} は使えません。数・enum・ポインタと、それだけでできた構造体・配列が使えます。いろいろな型を入れるなら、std::variant を使ってください`, bid);
    }
  }
  function checkStruct(s: StructDef) {
    if (s.extern) return;
    curOwner = s.id;
    checkStruct2(s);
    curOwner = undefined;
  }
  function checkStruct2(s: StructDef) {
    if (s.union) {
      checkUnion(s.fields, `union「${s.nm}」`, s.bid);
      if (s.bases?.length) err(`union「${s.nm}」は、クラスを受けつげません`, s.bid);
      const v = prog.funcs.find((f) => f.owner === s.id && (f.virtual || f.override || f.abstract));
      if (v) err("union の中では、virtual の関数は使えません", v.bid);
    } else {
      if (s.bases?.some((b) => b.type.k === "struct" && structs.get(b.type.id)?.union)) err("union は、受けつげません", s.bid);
      for (const u of new Set(s.fields.map((f) => f.un))) if (u) checkUnion(s.fields.filter((f) => f.un === u), "union { } ", s.bid);
    }
    const cv = prog.funcs.filter((f) => f.conv && f.owner === s.id && f.ret);
    cv.forEach((f, i) => { if (cv.slice(0, i).some((g) => typeEq(g.ret!, f.ret!))) err(`「operator ${typeStr(f.ret!)}」が、2つあります`, f.bid); });
    dupNames(s.fields.map((f) => f.nm), `構造体「${s.nm}」の項目`, s.bid);
    const ids = new Set<Id>();
    for (const f of s.fields) {
      if (ids.has(f.id)) err(`構造体「${s.nm}」の項目IDが重複しています: ${f.id}`, s.bid);
      ids.add(f.id);
      validType(f.type, s.bid, true);
      if (f.type.k === "ref" || (f.const && !f.init)) {
        const missing = ctorsOf(s.id).filter((c) => !c.auto && !c.inits?.some((i) => i.field === f.nm));
        if (!f.init && (!ctorsOf(s.id).length || missing.length)) err(`項目「${f.nm}」は ${f.type.k === "ref" ? "参照 (&)" : "const"} なので、コンストラクタの「: ${f.nm}(値)」で最初の値を入れてください`, missing[0]?.bid ?? s.bid);
      }
    }
    // 親クラスのコンストラクタに値が必要なのに、自分のコンストラクタがない
    if (!ctorsOf(s.id).length) for (const b of basesOf(s.id)) {
      const bc = ctorsOf(b);
      if (bc.length && !bc.some((c) => c.params.slice(1).every(optional))) err(`親クラス「${structs.get(b)!.nm}」のコンストラクタに値が必要です。「${s.nm}」にも「${s.nm} ( ) : ${structs.get(b)!.nm} ( 値 )」のコンストラクタを作ってください`, s.bid);
    }
    // 直接の自己再帰 (list / dict 越しは可)
    const visiting = new Set<Id>();
    const dfs = (id: Id): boolean => {
      if (id === s.id && visiting.size > 0) return true;
      if (visiting.has(id)) return false;
      visiting.add(id);
      const sd = structs.get(id);
      if (!sd) return false;
      const holds = (t: Type): boolean => (t.k === "struct" ? dfs(t.id) : t.k === "array" || t.k === "opt" ? holds(t.elem) : t.k === "pair" ? holds(t.a) || holds(t.b) : false);
      return sd.fields.some((f) => !f.static && holds(f.type));
    };
    if (dfs(s.id)) err(`構造体「${s.nm}」が直接自分自身を含んでいます (list かポインタを使ってください)`, s.bid);
    else for (const o of enclosing(s.outer)) if (visiting.has(o)) { err(`「${s.nm}」の中に、外側のクラス「${structs.get(o)!.nm}」をそのまま入れることはできません (ポインタを使ってください)`, s.bid); break; }
  }

  // ---- 式 ----
  const isStream = (t: Type) => t.k === "struct" && isSubclass(t.id, "std_ios");
  const boolish = (t: Type): boolean => (t.k === "struct" && (convsOf(t, true).some((r) => r.k === "bool") || (convsOf(t, false).length === 1 && boolish(convsOf(t, false)[0])))) || isArithmetic(t) || (t.k === "ptr" && t.smart !== "weak") || t.k === "raw" || t.k === "opt" || (t.k === "func" && !t.lam) || isStream(t); // if の条件にできる型 (ポインタは nullptr でなければ真)
  function opType(op: string, ts: Type[], bid?: string, es?: Expr[]): Type | null {
    const arity = OPS[op];
    if (arity === undefined) { err(`未知の演算です: ${op}`, bid); return null; }
    if (ts.length !== arity) { err(`演算「${op}」の引数は ${arity} 個です`, bid); return null; }
    const [a, b] = ts;
    if (op === "shl" && a.k === "struct" && isSubclass(a.id, "std_ostream")) { // cout << 値
      if (!printable(b) && !arithConv(b) && !(b.k === "ptr" && b.smart !== "weak") && !findOperator("<<", ts)) { err(`<< で出せるのは数・文字列・リストなどです (${typeStr(b)} が渡されています)${b.k === "struct" ? "。operator << を作るか、項目を1つずつ出してください" : ""}`, bid); return null; }
      return std("ostream");
    }
    if (op === "shr" && a.k === "struct" && isSubclass(a.id, "std_istream")) { // cin >> 変数
      if (!isArithmetic(b) && b.k !== "string" && b.k !== "raw" && !findOperator(">>", ts)) { err(`>> で読めるのは数か文字列の変数です (${typeStr(b)} が渡されています)`, bid); return null; }
      return std("istream");
    }
    if (ts.some(isNullopt)) {
      if ((op === "eq" || op === "ne") && ts.some((t) => t.k === "opt")) return T.bool;
      err(`nullopt は、optional の変数に入れるか、optional と == で比べるときに使います`, bid);
      return null;
    }
    if (ts.some((t) => t.k === "raw")) { // 片方が生の C++ の値なら、もう片方に合わせる
      if (["eq", "ne", "lt", "le", "gt", "ge", "and", "or", "not"].includes(op)) return T.bool;
      if (op === "bitOr" && ts.some((t) => !isArithmetic(t) && t.k !== "enum")) return T.raw; // v | views::filter(…)
      return op === "len" ? T.int : T.raw; // int か double か分からないので、決めつけない
    }
    const bad = (): Type | null => {
      const f = findOperator(OP_SYM[op], ts, es);
      if (f?.ret) return bare(f.ret);
      const cs = ts.map((t) => arithConv(t) ?? t); // operator int などで、数に変えて計算する
      if (OP_SYM[op] && cs.some((c, i) => c !== ts[i])) return opType(op, cs, bid);
      const strNum = op === "add" && ts.some((t) => t.k === "string") && ts.some(isArithmetic);
      const en = ts.find((t) => t.k === "enum");
      const hint = strNum ? "。数は to_string(数) で文字列にしてからつなげてください" : en ? "。cast<int>(値) で整数にしてください" : ts.some((t) => t.k === "struct") ? `。operator ${OP_SYM[op]} を定義すると使えます` : "";
      err(`演算「${op}」(${OP_SYM[op] ?? op}) は ${ts.map(typeStr).join(" と ")} には使えません${hint}`, bid);
      return null;
    };
    switch (op) {
      case "paren": return a;
      case "add":
        if (a.k === "string" && (b.k === "string" || b.k === "char")) return T.string;
        if (b.k === "string" && a.k === "char") return T.string;
        if ((a.k === "string" && isCstr(b)) || (b.k === "string" && isCstr(a))) return T.string;
        if (a.k === "array" && a.c && isIntegral(b)) return { k: "ptr", elem: a.elem };
        if (isIter(a) && isIntegral(b)) { if (isRandom(a)) return a; err(`${typeStr(a)} は + で進められません。next(it, n) を使ってください`, bid); return null; } // ポインタ・イテレータを進める
        if (isArithmetic(a) && isArithmetic(b)) return promotedArithmetic(a, b);
        return bad();
      case "sub": case "mul": case "div":
        if (op === "sub" && a.k === "array" && a.c && isIntegral(b)) return { k: "ptr", elem: a.elem };
        if (op === "sub" && isIter(a) && isIntegral(b) && isRandom(a)) return a;
        if (op === "sub" && isIter(a) && isIter(b) && isRandom(a) && typeEq(a, b)) return T.int;
        if (op === "sub" && a.k === "ptr" && !a.smart && b.k === "array" && b.c && typeEq(a.elem, b.elem)) return T.int;
        if (isArithmetic(a) && isArithmetic(b)) return promotedArithmetic(a, b);
        return bad();
      case "idiv": case "mod":
        return isIntegral(a) && isIntegral(b) ? promotedArithmetic(a, b) : bad();
      case "neg":
        return isArithmetic(a) ? promotedArithmetic(a) : bad();
      case "eq": case "ne": {
        const own = (t: Type) => !!findOperator(OP_SYM[op], [t, t]) || cmpStruct("==")(t);
        const prim = (t: Type) => (t.k === "struct" ? own(t) : comparable(t, "==", cmpStruct("==")));
        if ((a.k === "string" && isCstr(b)) || (b.k === "string" && isCstr(a))) return T.bool;
        if ((a.k === "opt" && assignable(b, a) && comparable(a, "==", cmpStruct("=="))) || (b.k === "opt" && assignable(a, b) && comparable(b, "==", cmpStruct("==")))) return T.bool;
        if (isArithmetic(a) && isArithmetic(b)) return T.bool;
        if ((a.k === "string" && b.k === "char") || (a.k === "char" && b.k === "string")) { err("string と char は比べられません。\"a\" と 'a' のどちらかにそろえてください", bid); return null; }
        if (a.k === "enum" && b.k === "enum" && typeEq(a, b)) return T.bool;
        if (a.k !== "ptr" && prim(a) && typeEq(a, b)) return T.bool;
        if (a.k === "ptr" && b.k === "ptr" && a.smart !== "weak" && b.smart !== "weak" && (assignable({ ...a, smart: undefined }, { ...b, smart: undefined }) || assignable({ ...b, smart: undefined }, { ...a, smart: undefined }))) return T.bool;
        return bad();
      }
      case "lt": case "le": case "gt": case "ge":
        if ((isArithmetic(a) && isArithmetic(b)) || (a.k === "string" && b.k === "string")) return T.bool;
        if (typeEq(a, b) && comparable(a, "<", (t) => !!findOperator(OP_SYM[op], [t, t]) || !!findOperator("<=>", [t, t]) || (a.k !== "struct" && cmpStruct("<")(t)))) return T.bool;
        return bad();
      case "cmp": { // a <=> b。0 と比べて使う
        const kind = (t: Type): string => t.k === "float" || t.k === "double" ? "partial" : t.k === "raw" ? /partial|weak/.exec(t.name ?? "")?.[0] ?? "strong" : ({ list: [(t as { elem?: Type }).elem], pair: [(t as { a?: Type }).a, (t as { b?: Type }).b], tuple: (t as { items?: Type[] }).items } as Record<string, (Type | undefined)[] | undefined>)[t.k]?.some((x) => x && kind(x) === "partial") ? "partial" : "strong";
        if ((isArithmetic(a) && isArithmetic(b)) || (a.k === "string" && (b.k === "string" || isCstr(b))) || (typeEq(a, b) && a.k !== "struct" && comparable(a, "<", cmpStruct("<")))) return { k: "raw", name: `std::${kind(a) === "partial" ? "partial" : kind(b)}_ordering` };
        return bad();
      }
      case "and": case "or":
        return boolish(a) && boolish(b) ? T.bool : bad();
      case "not":
        return boolish(a) ? T.bool : bad();
      case "bitAnd": case "bitOr": case "bitXor":
        return isIntegral(a) && isIntegral(b) ? promotedArithmetic(a, b) : bad();
      case "bitNot":
        return isIntegral(a) ? promotedArithmetic(a) : bad();
      case "shl": case "shr":
        return isIntegral(a) && isIntegral(b) ? promotedArithmetic(a) : bad();
      case "len":
        return itemOf(a) || a.k === "queue" ? T.int : bad();
    }
    return bad();
  }

  const isCstr = (t: Type) => t.k === "ptr" && !t.smart && t.elem.k === "char";
  function printable(t: Type): boolean {
    const st = (x: Type) => !!findOperator("<<", [std("ostream"), x]);
    switch (t.k) {
      case "string": case "enum": case "raw": return true;
      case "struct": return st(t);
      case "list": case "array": case "set": case "opt": case "queue": return printable(t.elem);
      case "dict": return printable(t.key) && printable(t.value);
      case "pair": return printable(t.a) && printable(t.b);
      case "tuple": return t.items.every(printable);
      default: return isArithmetic(t);
    }
  }
  let curOwner: Id | undefined; // 今調べているメソッドのクラス
  let curFunc: Id | undefined; // 今調べている関数 (friend か調べるため)
  const lamNeedsType = (e: Expr) => e.k === "lam" && e.params.some((p) => hasAuto(p.type));
  const hasAuto = (t: Type): boolean => t.k === "auto" || (t.k === "ref" && hasAuto(t.elem));
  const inferT = (e: Expr): Type | null => (e.k === "brace" || e.k === "nullptr" || lamNeedsType(e) ? null : ex(e));
  // 引数の数と型から、合う関数を1つ選ぶ (オーバーロード)。合うものがなければ最初の1つ (エラーは呼び出しの検査で出る)
  function pickOverload(cands: FuncDef[], args: Expr[], skip: number): FuncDef | undefined {
    if (cands.length <= 1) return cands[0];
    const arity = cands.filter((f) => { const ps = f.params.slice(skip), pk = ps.at(-1)?.type.k === "packT"; return (pk || args.length <= ps.length) && ps.slice(args.length).every((p) => p.def || p.type.k === "packT"); });
    if (arity.length <= 1) return arity[0] ?? cands[0];
    const ts = args.map(inferT);
    const has = (p: Type): boolean => hasTparam(p);
    const rank = (t: Type) => (t.k === "float" || t.k === "double" ? 1 : 0);
    // 同じ型なら、T& と T&& は、渡した値が変数かどうかで選ぶ
    const kind = (p: Type, e: Expr): number => (p.k !== "ref" ? 1.5 : p.rv ? (isLvalue(e) ? -1000 : 2) : p.const ? 0 : isLvalue(e) && !isConstPlace(e) ? 2 : -1000);
    const score = (f: FuncDef) => ts.reduce((s, t, i) => {
      const p0 = f.params[Math.min(skip + i, f.params.length - 1)].type, p1 = p0.k === "packT" ? p0.pat : p0, p = bare(p1), e = args[i];
      if (!t) return s + (e.k === "nullptr" ? (p.k === "ptr" ? 10 : -1000) : e.k === "lam" ? (p.k === "func" ? 10 : -1000) : 0);
      if (isForward(p1) && f.tparams) return s + (isLvalue(e) && isConstPlace(e) ? 4.9 : 12);
      if (p1.k === "ref" && p1.rv && has(p) && isLvalue(e)) return s - 1000;
      return s + (has(p) ? 5 : typeEq(t, p) ? 10 + (t.k === "raw" ? 0 : kind(p1, e)) : !assignable(t, p) ? -1000 : isArithmetic(t) && isArithmetic(p) ? (typeEq(promotedArithmetic(t), p) ? 4 : rank(t) === rank(p) ? 2 : 1) : viaCtor(t, p) ? 0.2 : t.k === "struct" && p.k === "struct" ? 3 : 1);
    }, f.tparams ? (conOf(f) ? -0.5 : -1) - (f.params.at(-1)?.type.k === "packT" ? 3 : 0) + (conOf(f) && !conOk(f, args) ? -5000 : 0) : 0);
    return [...arity].sort((a, b) => score(b) - score(a))[0];
  }
  // template <typename T> の T&& (転送参照)。変数も、計算した値も受け取れる
  const isForward = (p: Type) => p.k === "ref" && !!p.rv && !p.const && p.elem.k === "tparam";
  const deleted = (f: FuncDef, what: string, bid?: string) => { if (f.auto === "delete") err(`${what}は = delete なので使えません`, bid); };
  function optional(p: { def?: Expr; type: Type }) { return !!p.def || p.type.k === "packT"; }
  // { } の中身を全部受け取れる、initializer_list のコンストラクタ
  function listCtor(id: Id, items: Expr[]): { f: FuncDef; elem: Type } | undefined {
    for (const f of ctorsOf(id)) {
      const p = f.params[1] && bare(f.params[1].type);
      if (f.tparams || p?.k !== "raw" || p.name !== "std::initializer_list" || !p.args?.[0] || !f.params.slice(2).every(optional)) continue;
      const elem = p.args[0];
      if (items.every((x) => { const t = inferT(x); return t ? assignable(t, elem) : x.k === "brace" && !isArithmetic(elem); })) return { f, elem };
    }
    return undefined;
  }
  function ctorsOf(id: Id) { return prog.funcs.filter((f) => ownerOfFunc(f) === id && f.nm.endsWith("__ctor")); }
  const srcOf = (id: Id | undefined) => (id ? structs.get(id)?.inst?.of ?? id : undefined);
  const isFriend = (owner: Id) => { const fr = structs.get(owner)?.friends; return !!fr && (enclosing(curOwner).some((c) => fr.includes(srcOf(c)!)) || (!!curFunc && fr.includes(curFunc))); };
  const canAccess = (x: { private?: boolean; protected?: boolean }, owner: Id) =>
    !(x.private || x.protected) || isFriend(owner) || enclosing(curOwner).some((c) => (x.private ? c === owner : isSubclass(c, owner))); // 中のクラスからは、外側のクラスの private も使える
  // コンストラクタに渡す値を調べる。デフォルト値で足りない分は C++ 側に任せる
  function checkCtorArgs(id: Id, given: Expr[], bid?: string) {
    const nm = structs.get(id)?.nm ?? id;
    let cs = ctorsOf(id);
    // コピー・ムーブで作る形は、コンストラクタを書かなくても使える
    const t0 = given.length === 1 ? inferT(given[0]) : null;
    const same = t0?.k === "struct" && t0.id === id;
    // template の「U&& x」のコンストラクタは、const でない変数のコピーでも選ばれる (C++ と同じ)
    const grab = same && isLvalue(given[0]) && !isConstPlace(given[0]) ? cs.filter((c) => { const p = c.params[1]?.type; return !!p && !!c.tparams && c.params.slice(2).every(optional) && isForward(p.k === "packT" ? p.pat : p) && (!conOf(c) || conOk(c, given)); }) : [];
    if (grab.length) cs = grab;
    if (same && !grab.length) {
      const own = cs.filter((c) => /[cm]/.test(selfParam(c, id) ?? "")), c = own.length ? pickOverload(own, given, 1)! : undefined;
      if (c && !canAccess(c, id)) err(`「${nm}」のコンストラクタは ${c.private ? "private" : "protected"} なので、外からは作れません`, bid);
      else noCopy(given[0], t0, bid);
      return;
    }
    if (given.length === 1 && !grab.length && !cs.some((c) => c.params.length === 2 && !!inferT(given[0]) && typeEq(bare(c.params[1].type), given[0].ty!))) {
      const t = inferT(given[0]);
      if (t?.k === "struct" && isSubclass(t.id, id)) { noCopy(given[0], { k: "struct", id, nm }, bid); return; }
    }
    if (!cs.length) { if (given.length) err(`「${nm}」にはコンストラクタがありません`, bid); return; }
    const c = pickOverload(cs, given, 1)!;
    if (!canAccess(c, id)) err(`「${nm}」のコンストラクタは ${c.private ? "private" : "protected"} なので、外からは作れません`, bid);
    deleted(c, `「${nm}」のこのコンストラクタ`, bid);
    const ps = c.params.slice(1);
    const min = ps.filter((p) => !optional(p)).length, many = ps.at(-1)?.type.k === "packT";
    if (given.length < min || (!many && given.length > ps.length)) { err(`コンストラクタの引数は ${many ? `${min} 個以上` : min === ps.length ? min : `${min}〜${ps.length}`}${many ? "" : " 個"}です (${given.length} 個渡されています)`, bid); given.forEach(inferT); return; }
    if (c.tparams) { instantiate(c, given, bid); return; }
    given.forEach((g, i) => passArg(g, ps[i], "コンストラクタ", bid));
  }
  // 引数1つを渡せるか
  function passArg(e: Expr, p: { nm: string; type: Type }, what: string, bid?: string) {
    const to = bare(p.type);
    const t = exTo(e, to);
    if (p.type.k === "ref" && p.type.any) { if (t && !assignable(t, to)) err(`${what}の引数「${p.nm}」は ${typeStr(to)} ですが ${typeStr(t)} が渡されています`, bid); }
    else if (p.type.k === "ref" && p.type.rv) checkRvBind(e, t, p.type, `${what}の引数「${p.nm}」`, bid);
    else if (p.type.k === "ref" && !p.type.const) checkRefBind(e, t, to, bid);
    else if (e.k === "nullptr" && to.k === "ptr") return;
    else if (e.k === "nullptr") err(`${what}の引数「${p.nm}」は ${typeStr(p.type)} なので、nullptr は渡せません`, bid);
    else if (t && !assignable(t, to)) err(`${what}の引数「${p.nm}」は ${typeStr(p.type)} ですが ${typeStr(t)} が渡されています`, bid);
    else if (p.type.k !== "ref") noCopy(e, t, bid);
  }
  // メソッドは「最初の引数が this: ref<構造体> の関数」。名前は クラス名__メソッド名
  function resolveMethod(call: { fn: Id; nm?: string; args: Expr[]; targs?: Type[]; at?: number; base?: Id }, bid?: string): boolean {
    if (call.fn !== "." || !call.args.length || call.nm === "ctor" || call.nm === "dtor") return true;
    const t = ex(call.args[0]);
    if (!t) return false;
    if (t.k === "ptr") { err(`ポインタからメソッドを呼ぶときは . ではなく -> を使います (p->${call.nm}())`, bid); return false; }
    if (t.k !== "struct") { err(`メソッドは構造体の変数に対して呼びます (${typeStr(t)} が渡されています)`, bid); return false; }
    if (call.base && !isSubclass(t.id, call.base)) call.base = lineage(t.id).find((x) => structs.get(x)?.inst?.of === call.base) ?? call.base; // 親が template のときは、型を当てはめたもの
    if (call.base && !isSubclass(t.id, call.base)) { err(`「${structs.get(call.base)?.nm}」は「${structs.get(t.id)?.nm}」の親クラスではないので、「${structs.get(call.base)?.nm}::${call.nm}」は呼べません`, bid); return false; }
    const found = lineage(call.base ?? t.id).filter((cur) => methodsNamed(cur, call.nm!).length);
    if (found.length > 1 && !isSubclass(found[0], found[1])) { err(`「${call.nm}」は、親クラスの「${structs.get(found[0])!.nm}」と「${structs.get(found[1])!.nm}」の両方にあるので、どちらか決められません`, bid); return false; }
    for (const cur of found) {
      const all = methodsNamed(cur, call.nm!), cst = isConstPlace(call.args[0]);
      let cands = all.filter((c) => refOk(c, call.args[0]));
      if (!cands.length) {
        err(all[0].refq === "&&" ? `「${call.nm}」は、( ) の後ろに && の付いた関数なので、変数からは呼べません。中身を移してよければ std::move(変数).${call.nm}() と書いてください` : `「${call.nm}」は、( ) の後ろに & の付いた関数なので、計算した値からは呼べません。いったん変数に入れてください`, bid);
        return false;
      }
      // もう使わない値からは、&& の付いたほうを先に選ぶ
      const rvs = cands.filter((c) => c.refq === "&&" && (!cst || constSelf(c)));
      if (rvs.length) cands = cands.filter((c) => c.refq === "&&" || !rvs.some((r) => r.params.length === c.params.length && r.params.slice(1).every((p, i) => typeEq(p.type, c.params[i + 1].type))));
      if (call.targs && cands.some((c) => c.tparams)) cands = cands.filter((c) => c.tparams);
      // const の付いたものと付かないものがあるときは、相手が const かどうかで選ぶ
      const fit = cands.filter((c) => constSelf(c) === cst);
      if (fit.length && fit.length < cands.length && (cst || fit.some((f) => cands.some((c) => c !== f && c.params.length === f.params.length && constSelf(c) !== constSelf(f))))) cands = fit;
      const f = pickOverload(cands, call.args.slice(1), 1)!;
      deleted(f, `「${call.nm}」`, bid);
      if (call.base && f.abstract) err(`「${structs.get(cur)?.nm}::${call.nm}」は中身のない関数 (= 0) なので、呼べません`, bid);
      if (!canAccess(f, cur)) err(`「${call.nm}」は ${f.private ? "private" : "protected"} なので、クラスの外からは呼べません`, bid);
      if (call.at !== undefined) members.push([call.at, f.srcId ?? f.id]);
      call.fn = f.id;
      usedFns.add(f.id);
      call.nm = f.nm; // 名前も合わせる (「関数の名前が宣言と違います」の警告を出さない)
      return true;
    }
    // 関数の入った項目 (std::function) を呼ぶ形
    const fld = findField(t.id, call.nm ?? "", call.nm);
    if (fld && (fld.field.type.k === "func" || fld.field.type.k === "raw" || (fld.field.type.k === "struct" && prog.funcs.some((f) => f.op === "()" && lineage((fld.field.type as { id: Id }).id).includes(f.owner!))))) { // operator () のあるクラスの項目も
      const [of, ...args] = call.args;
      Object.assign(call as object, { k: "callv", fn: { k: "field", of, field: fld.field.id, nm: call.nm, bid, at: call.at }, args });
      return true;
    }
    err(`「${structs.get(t.id)?.nm}」に関数「${call.nm}」がありません`, bid);
    return false;
  }
  const methodsNamed = (owner: Id, m: string) => prog.funcs.filter((fn) => fn.owner === owner && isMethod(fn) && !fn.op && fn.nm === `${structs.get(owner)!.nm}__${m}`);
  // xs.size() などのメソッド。結果の型を返す (undefined = 値を返さない、null = エラー)
  function checkCm(e: Expr & { k: "cm" }, bid?: string): Type | null | undefined {
    const t = ex(e.of);
    if (!t) return null;
    if (t.k === "raw") { e.args.forEach(argRaw); return t.name || e.of.k === "rawx" || e.of.k === "cm" ? T.raw : t; }
    const ms = methodsOf(t);
    const m = ms && Object.hasOwn(ms, e.name) ? pickMethod(ms[e.name], e.args) : undefined;
    if (m) e.mi = [ms![e.name]].flat().indexOf(m);
    if (!m) { err(`${typeStr(t)} に .${e.name}() はありません${ms ? ` (使えるもの: ${Object.keys(ms).join(", ")})` : ""}`, bid); e.args.forEach(inferT); return null; }
    if (m.make) { // emplace_back(1, 2): 中身の型を作る値を並べる
      e.make = m.make;
      const one = e.args.length === 1 ? inferT(e.args[0]) : null;
      stay(t, bid);
      if (one && assignable(one, m.make)) noCopy(e.args[0], one, bid);
      else if (m.make.k === "struct" && (ctorsOf(m.make.id).length || !e.args.length)) checkCtorArgs(m.make.id, e.args, bid);
      else if (["struct", "pair", "tuple"].includes(m.make.k)) { const tmp: Expr = { k: "brace", items: e.args, bid }; exTo(tmp, m.make); }
      else if (e.args.length === 1) passArg(e.args[0], { nm: "1番目", type: m.make }, `.${e.name}() `, bid);
      else if (e.args.length) { const tmp: Expr = { k: "ctorx", type: m.make, args: e.args, bid }; ex(tmp); }
      if (isConstPlace(e.of)) err(`const なので .${e.name}() で変えられません`, bid);
      return m.ret;
    }
    const min = m.args.length - (m.opt ?? 0);
    if (e.args.length < min || e.args.length > m.args.length) { err(`.${e.name}() の引数は ${min === m.args.length ? min : `${min}〜${m.args.length}`} 個です (${e.args.length} 個渡されています)`, bid); return null; }
    e.args.forEach((a, i) => passArg(a, { nm: `${i + 1}番目`, type: m.args[i] }, `.${e.name}() `, bid));
    if (/^(push_back|insert|resize|reserve)$/.test(e.name)) stay(t, bid);
    if (m.range !== undefined) {
      const [a, b] = [inferT(e.args[m.range]), inferT(e.args[m.range + 1])], item = itemOf(t);
      if (a?.k !== "raw" && !(a && b && item && isIter(a) && typeEq(a, b) && assignable(pointee(a)!, item))) err(`.${e.name}() の ${m.range + 1}・${m.range + 2} 番目には、${item ? typeStr(item) : "同じ型"} の入った入れ物の begin() と end() を渡してください`, bid);
    }
    if (m.mut) {
      if (isConstPlace(e.of)) err(`const なので .${e.name}() で変えられません`, bid);
      else if (!isLvalue(e.of) && !isXvalue(e.of) && !(e.of.k === "cm" && e.of.name === "append")) err(`.${e.name}() は変数に対して使ってください`, bid);
    }
    return m.ret?.k === "iter" && (isConstPlace(e.of) || /^c(begin|end)$/.test(e.name)) ? { ...m.ret, const: true } : m.ret; // const の入れ物からは、読むだけのイテレータになる
  }
  // vector は、増えたときに中身を移すので、ムーブもコピーもできないものは入れられない
  function stay(t: Type, bid?: string) { if (t.k === "list" && !t.deque && !can(t.elem, "mc")) err(`${typeStr(t.elem)} はムーブもコピーもできないので、vector には足せません。「${typeStr(t.elem)}(${typeStr(t.elem)}&&)」を作るか、unique_ptr<${typeStr(t.elem)}> を入れてください`, bid); }
  const rawBraces = new WeakSet<Expr>();
  // 引数に合うものを選ぶ (erase(番号) と erase(イテレータ) など)
  function pickMethod(m: Method | Method[], args: Expr[]): Method {
    if (!Array.isArray(m)) return m;
    const ok = m.filter((x) => args.length <= x.args.length && args.length >= x.args.length - (x.opt ?? 0));
    if (ok.length <= 1) return ok[0] ?? m[0];
    const ts = args.map(inferT);
    const score = (x: Method) => ts.reduce((s, t, i) => s + (!t ? (args[i].k === "brace" && (isArithmetic(x.args[i]) || x.args[i].k === "string") ? -100 : 0) : typeEq(t, x.args[i]) ? 2 : assignable(t, x.args[i]) && !(x.args[i].k === "raw" && !isIter(t) && t.k !== "raw") ? 1 : -100), 0);
    return [...ok].sort((a, b) => score(b) - score(a))[0];
  }
  // 中身を調べない C++ に渡す引数
  function argRaw(e: Expr) { if (e.k === "brace") { rawBraces.add(e); e.items.forEach(argRaw); } else if (e.k !== "nullptr") ex(e); }
  // 標準関数に渡す関数の、受け取る型と返す型を調べる
  function checkFnArg(e: Expr, t: Type, want: Type[], what: string, bid?: string) {
    if (t.k !== "func") { if (t.k !== "raw" && t.k !== "struct") err(`${what}には関数を渡してください (${typeStr(t)} が渡されています)`, bid); return; }
    if (t.params.length !== want.length || !t.params.every((p, i) => (p.k === "ref" && p.rv && !p.any ? false : p.k === "ref" && !p.const && !p.any ? typeEq(p.elem, strip(want[i])) : assignable(want[i], strip(p))))) err(`${what}に渡す関数は、引数が (${want.map(typeStr).join(", ")}) のものにしてください (${typeStr(t)} が渡されています)`, bid);
    void e;
  }
  function checkGeneric(e: Expr & { k: "generic" }, bid?: string): Type | null | undefined {
    // 同じ名前の、リスト用とイテレータ用 (sort(xs) と sort(b, e)) を分ける
    const both = Object.hasOwn(ALGOS, e.name) && Object.hasOwn(GENERICS, e.name);
    const t0 = both && e.args[0] ? ex(e.args[0]) : null;
    if (both && e.args[0] && !t0) return null;
    const t1 = both && t0?.k === "array" && t0.c && e.args[1] ? inferT(e.args[1]) : null;
    e.it = !Object.hasOwn(GENERICS, e.name) || (both && (isIter(t0) || (t0?.k === "raw" && e.args.length > 1) || (isIter(t1) && t1?.k === "ptr")));
    const g = e.it ? ALGOS[e.name] : GENERICS[e.name];
    if ((e.name === "min" || e.name === "max") && e.args.length === 1 && e.args[0].k === "brace") e.args = e.args[0].items; // max({1, 2, 3})
    if (e.args.length < g.n[0] || e.args.length > g.n[1]) { err(`${e.name}() の引数は ${g.n[0] === g.n[1] ? g.n[0] : `${g.n[0]}〜${g.n[1]}`} 個です (${e.args.length} 個渡されています)`, bid); e.args.forEach(inferT); return null; }
    const ts: (Type | null)[] = [];
    for (const [i, a] of e.args.entries()) {
      const prev = ts.map((t) => t ?? T.raw), f0 = prev[0];
      if (e.name === "exchange" && i && a.k === "nullptr") { nullBad(a, f0, "exchange() の2番目"); ts.push(f0); continue; } // exchange(p, nullptr)
      const want = i && f0.k !== "raw" ? g.fnp?.(i, prev) : undefined;
      if (want && a.k === "lam") typeLambda(a, want, itConst(e.args[0]));
      // { } は、相手の型に合わせる
      const to = !i || a.k !== "brace" ? undefined : e.name === "exchange" ? f0 : ["contains", "index_of", "count_of"].includes(e.name) ? (f0.k === "dict" ? f0.key : f0.k === "set" ? f0.elem : elemOf(f0)) : e.it ? (i > 1 ? pointee(f0) : undefined) : e.name === "fill" ? elemOf(f0) : decay(f0);
      const t = to ? exTo(a, to) : ex(a);
      if (t && want) checkFnArg(a, t, want, `${e.name}() の${i + 1}番目`, bid);
      ts.push(t);
    }
    if (ts.some((t) => !t)) return null;
    if (ts.some(isNullopt)) { err(`${e.name}() に nullopt は渡せません`, bid); return null; }
    if (/^make_|^accumulate$/.test(e.name)) e.args.forEach((a, i) => noCopy(a, ts[i], bid));
    if (e.name === "exchange") {
      if (!assignable(ts[1]!, ts[0]!)) { err(`exchange(): ${typeStr(ts[0]!)} の変数に ${typeStr(ts[1]!)} の値は入れられません`, bid); return null; }
      noCopy(e.args[1], ts[1], bid, true);
    }
    if (e.name === "swap" && e.args.length === 2 && ts[0]!.k === "struct" && !(can(ts[0]!, "mc") && can(ts[0]!, "ma"))) err(`${typeStr(ts[0]!)} はムーブもコピーもできないので、swap() で入れ替えられません`, bid);
    if (g.need && e.args.length < g.n[1]) {
      const el = e.it ? pointee(ts[0]!) : elemOf(ts[0]);
      if (el && !comparable(el, g.need, cmpStruct(g.need))) { err(g.need === "==" ? `${typeStr(el)} は == で比べられません。operator == を作ってください` : `${typeStr(el)} は大小を比べられません。並べ方の関数を付けるか、operator < を作ってください`, bid); return null; }
    }
    for (const i of g.writes ?? (e.name === "transform" ? [e.args.length - 2] : [])) {
      const t = ts[i]!;
      if (itConst(e.args[i]) || (t.k === "iter" && t.of.k === "dict")) err(`${typeStr(t)} の中身は変えられないので、${e.name}() では使えません`, bid);
    }
    for (const i of g.mut ?? []) {
      if (!e.args[i]) continue;
      if (e.name !== "tie" && isConstPlace(e.args[i])) err(`const の変数は ${e.name}() で変えられません`, bid); // tie は、比べるだけなら const でもよい
      else if (!isLvalue(e.args[i]) && e.name !== "move") err(`${e.name}() には変数を渡してください`, bid);
    }
    const known = (ts as Type[]).find((t) => t.k !== "raw") ?? T.double;
    const r = g.type((ts as Type[]).map((t) => (t.k === "raw" && !e.it && !t.name ? known : t))); // 生の C++ の値は、ほかの引数と同じ型だと考える
    if (typeof r === "string") { err(`${e.name}(): ${r}`, bid); return null; }
    if ((e.name === "begin" || e.name === "end") && r && isConstPlace(e.args[0])) return { ...r, const: true } as Type;
    return r;
  }
  // 入れる先の型 to が分かっている場所の式。{ 1, 2 } を、その型の値に置き換えてから調べる
  function exTo(e: Expr, to: Type): Type | null {
    if (e.k === "nullptr") return null; // ポインタかどうかは、呼び出し側で調べる
    if (e.k === "op" && e.op === "cond") { for (const x of e.args.slice(1)) if (x.k === "brace") exTo(x, to); }
    if (e.k === "brace") {
      const items = e.items;
      const o = e as unknown as Record<string, unknown>;
      const bt = bare(to);
      if (bt.k === "list" && !bt.deque) Object.assign(o, { k: "list", elem: bt.elem });
      else if (["list", "array", "dict", "set", "pair", "tuple"].includes(bt.k) || (["opt", "ptr", "iter", "queue"].includes(bt.k) && !items.length) || bt.k === "raw") Object.assign(o, { k: "arr", type: bt });
      else if (bt.k === "struct") Object.assign(o, { k: "structInit", id: bt.id, nm: structs.get(bt.id)?.nm, fields: items });
      else if (items.length === 1) { Object.assign(o, { k: "op", op: "paren", args: items }); return exTo(items[0], to); }
      else if (!items.length) Object.assign(o, { k: "ctorx", type: bt, args: [] }); // { } は、その型の空の値
      else { err(`{ } の値は ${typeStr(to)} には入れられません`, e.bid); return null; }
    }
    if (e.k === "lit" && e.type.k === "string" && isCstr(bare(to)) && (bare(to) as { const?: boolean }).const) return (e.ty = T.cstr); // const char* に "abc" を渡す
    if (e.k === "lit" && e.type.k === "string" && bare(to).k === "struct" && ctorConv(T.cstr, bare(to) as Type & { k: "struct" })?.params[1].type.k === "ptr") return (e.ty = T.cstr); // const char* を受け取るコンストラクタ
    if (e.k === "lam" && bare(to).k === "func") typeLambda(e, (bare(to) as Type & { k: "func" }).params);
    if (e.k === "lam" && bare(to).k === "opt") return exTo(e, (bare(to) as Type & { k: "opt" }).elem);
    return ex(e);
  }
  // 無名ラムダの auto の引数を、渡す先が呼ぶときの型にする
  function typeLambda(e: Expr & { k: "lam" }, want: Type[], ro = false) {
    e.params.forEach((p, i) => { if (want[i] && hasAuto(p.type)) { p.type = fillAuto(p.type, want[i]); if (ro && p.type.k === "ref") p.type = { ...p.type, const: true }; } }); // const の中身なら auto& も const になる
  }
  const fillAuto = (t: Type, w: Type): Type => (t.k === "auto" ? { ...bare(w), alias: "auto" } : t.k === "ref" ? { ...t, elem: fillAuto(t.elem, w), ...(t.rv ? { any: true, as: { t: "auto", s: `${t.const ? "const " : ""}auto&&` } } : {}) } : t);
  function lamType(e: Expr & { k: "lam" }): Type | null {
    const p = e.params.find((x) => hasAuto(x.type));
    if (p) e.params.forEach((x) => { if (hasAuto(x.type)) x.type = fillAuto(x.type, T.raw); }); // 呼ぶたびに型が変わるので、中の計算は g++ に任せる
    return inLambda(e, e.bid);
  }

  // 並列ループ (cpu for / gpu for) の中で使えないものを、文字列の名前で返す (なければ null)
  function parForbidden(body: Stmt[], own?: Id, fn?: { f: FuncDef; seen: Set<string>; self: boolean }, par?: Id): string | null { // self: メソッドの this の中身を変えてもよいか
    const names: Record<string, string> = {
      forEachKV: "辞書の for", lambda: "ラムダ", new: "new", make: "new / make_unique", delete: "delete", expr: "値を使わない関数の呼び出し", callv: "関数の呼び出し", fnref: "関数の値", builtinStmt: "表示などの組み込み関数",
      lam: "無名ラムダ", asg: "値としての代入", rawx: "標準ライブラリの関数", ctorx: "新しい値を作る式", bind: "auto [ ]", cm: "メソッドの呼び出し", generic: "標準関数",
      print: "print（表示）", append: "追加", erase: "削除", clear: "全消去", resize: "resize", callStmt: "関数の呼び出し", call: "関数の呼び出し",
      addr: "&（アドレス）", deref: "*（ポインタ）", nullptr: "nullptr", return: "return", break: "break", continue: "continue", waitFrame: "次のフレームまで待つ", throw: "throw", goto: "goto", label: "goto の飛び先",
    };
    let found: string | null = null;
    // 数だけの計算は、手分けしても安全
    const pure = new Set(["min", "max", "abs", "clamp", "gcd", "lcm"]);
    type Place = { k: string; id?: string; field?: string; of?: Place };
    // 自分で作った関数は、中身も調べて、手分けしても壊れないものだけ使える (同じ名前の関数が複数あれば、全部を調べる)
    const seen = fn?.seen ?? new Set<string>();
    const badCall = (id: Id, args?: Place[]): string | null => {
      const f = funcs.get(id);
      if (!f || f.op || f.extern) return names.call;
      if (isMethod(f)) return badFuncs(prog.funcs.filter((x) => x.nm === f.nm && isMethod(x)), args ?? [], mine(args?.[0]));
      return badFuncs(prog.funcs.filter((x) => x === f || (x.nm === f.nm && !f.owner && !x.owner)), args ?? []);
    };
    const badFuncs = (fs: FuncDef[], args: Place[], self = true): string | null => {
      for (const g of fs) {
        if (g.extern) return names.call;
        // & の引数は、1回ごとに別のもの (中で作った変数や a[i]) を渡すときだけ
        const p = g.params.find((x, i) => !(i === 0 && isMethod(g)) && (x.type.k === "ptr" || (x.type.k === "ref" && !x.type.const && !mine(args[i]))));
        const key = `${g.id} ${self}`;
        if (!p && seen.has(key)) continue;
        seen.add(key);
        const bad = p ? (p.type.k === "ptr" ? `* の引数「${p.nm}」` : `& の引数「${p.nm}」（外側の変数を渡しているため）`) : g.ret?.k === "ptr" || g.ret?.k === "ref" ? "参照やポインタを返すこと" : parForbidden(g.body, undefined, { f: g, seen, self });
        if (bad) return `関数 ${g.nm.replace("__", "::")}() の中の${bad.startsWith("関数 ") ? ` ${bad}` : bad}`;
      }
      return null;
    };
    // ループの中で作った変数。ループ自身の変数 (&x の x など) も内側扱い
    const inner = new Set<string>(own ? [own] : fn ? fn.f.params.slice(isMethod(fn.f) && !fn.self ? 1 : 0).map((p) => p.id) : []);
    const collect = (x: unknown): void => {
      if (!x || typeof x !== "object") return;
      if (Array.isArray(x)) { x.forEach(collect); return; }
      const o = x as Record<string, unknown>;
      if ((o.k === "decl" || o.k === "forEach") && typeof o.id === "string") inner.add(o.id);
      for (const v of Object.values(o)) collect(v);
    };
    collect(body);
    // 1回ごとに別のもの (中で作った変数か、a[i] のようなリストの中身) なら、変えてもよい
    const mine = (e: Place | undefined): boolean => (e?.k === "index" ? true : e?.k === "field" ? mine(e.of) : e?.k === "var" && inner.has(e.id!));
    const outerType = (e: Place | undefined): Type | undefined => { // 外側の変数と、その項目の型 (この検査は型を調べる前なので、宣言から読む)
      if (e?.k === "var") { const t = inner.has(e.id!) ? undefined : fn?.f.params.find((p) => p.id === e.id)?.type ?? lookup(e.id!)?.type; return t && strip(t.k === "ref" ? t.elem : t); }
      const t = e?.k === "field" ? outerType(e.of) : undefined;
      const f = t?.k === "struct" ? structs.get(t.id)?.fields.find((x) => x.id === e!.field) : undefined;
      return f && strip(f.type);
    };
    const deepType = (e: Place | undefined): Type | undefined => {
      if (e?.k === "field") { const t = deepType(e.of), f = t?.k === "struct" ? structs.get(t.id)?.fields.find((x) => x.id === e.field) : undefined; return f && strip(f.type); }
      if (e?.k !== "index") return outerType(e);
      const t = deepType(e.of);
      return t?.k === "list" || t?.k === "array" ? strip(t.elem) : undefined;
    };
    // 手分けする番号 i だけで決まる番号 (i, i + 1, i - k など) で、選んだものの中か
    const usesInner = (x: unknown): boolean => !!x && typeof x === "object" && ((x as Place).k === "var" && (inner.has((x as Place).id!) || (x as Place).id === par) || Object.values(x).some(usesInner));
    const only = (x: unknown): boolean => { const e = x as Place & { op?: string; args?: unknown[] }; return e?.k === "var" ? !!par && e.id === par : e?.k === "op" && (e.op === "add" || e.op === "sub") && e.args?.length === 2 && ((only(e.args[0]) && !usesInner(e.args[1])) || (only(e.args[1]) && !usesInner(e.args[0]))); };
    const apart = (e: Place | undefined): boolean => !!e && ((e.k === "index" && only((e as Place & { at?: unknown }).at)) || (["index", "field"].includes(e.k) && apart(e.of)));
    const CHANGES = "外側の変数への代入";
    const READS = new Set(["size", "at", "empty", "front", "back", "length", "count", "contains", "find", "substr"]);
    const WRITES = new Set(["push_back", "emplace_back", "pop_back", "push_front", "pop_front", "push", "pop", "insert", "erase", "clear", "resize", "reserve", "append", "assign"]);
    // x.f() の形。x の型はまだ分からないので、同じ名前のメソッドを全部調べる。中身を変えるものは、1回ごとに別のものにだけ使える
    const badMethod = (nm: string, args: Place[]): string | null => {
      const of = args[0] as Place | undefined;
      const ms = prog.funcs.filter((f) => isMethod(f) && !f.op && f.nm.endsWith(`__${nm}`));
      if (!ms.length) return READS.has(nm) || (WRITES.has(nm) && mine(of)) ? null : WRITES.has(nm) ? `外側の変数への .${nm}()` : names.call;
      const bad = badFuncs(ms, args, mine(of));
      return bad?.includes(CHANGES) && !mine(of) ? `外側の変数への .${nm}()（中身を変えるメソッドのため）` : bad;
    };
    // 作るときに動く関数 (コンストラクタとデストラクタ)
    const badMake = (t: Type | undefined): string | null => (t?.k === "struct" ? badFuncs(prog.funcs.filter((f) => f.owner === t.id && /__(ctor|dtor)$/.test(f.nm)), []) : null);
    // continue は「この番号の計算を終わりにする」なので使える。break は、中にあるふつうのくり返しのものだけ使える (手分けしているループは途中で止められない)
    const scan = (x: unknown, brk = false, cont = false): void => {
      if (found || !x || typeof x !== "object") return;
      if (Array.isArray(x)) { x.forEach((v) => scan(v, brk, cont)); return; }
      const o = x as Record<string, unknown>;
      const each = () => { for (const v of Object.values(o)) scan(v, brk, cont); };
      if (o.k === "generic" && pure.has(String(o.name))) { each(); return; }
      if ((o.k === "break" && brk) || (o.k === "continue" && cont)) return;
      if (o.k === "return" && fn) { each(); return; }
      if (["for", "forEach", "while", "doWhile", "repeat", "forever"].includes(String(o.k))) { brk = true; cont = true; }
      else if (o.k === "switch") brk = true;
      if ((o.k === "call" || o.k === "callStmt") && o.fn === ".") { found = badMethod(String(o.nm), o.args as Place[]); if (!found) each(); return; }
      if (o.k === "cm") { const nm = String(o.name); found = READS.has(nm) || (WRITES.has(nm) && mine(o.of as Place)) ? null : WRITES.has(nm) ? `外側の変数への .${nm}()` : names.cm; if (!found) each(); return; } // 型を調べ終わった関数の中の、リストなどのメソッド
      if (["append", "erase", "clear", "resize"].includes(String(o.k)) && mine(o.list as Place)) { each(); return; }
      if (o.k === "decl" || o.k === "ctorx") { found = badMake(o.type as Type); if (found) return; if (o.k === "ctorx") { each(); return; } }
      if (o.k === "index" && outerType(o.of as Place)?.k === "dict") { found = "辞書の [ ]（ない番号を読んだだけでも中身が増えるため。読むだけなら .at( ) が使えます）"; return; }
      if ((o.k === "call" || o.k === "callStmt") && o.fn !== ".") { found = badCall(String(o.fn), o.args as Place[]); if (!found) each(); return; }
      if (o.k === "forEach" && o.mode) { found = "& や * の範囲 for"; return; }
      if (o.k === "decl" && o.static) { found = "static の変数"; return; }
      if (typeof o.k === "string" && names[o.k]) { found = names[o.k]; return; }
      if (o.k === "decl" && (o.type as Type)?.k && ["ptr", "ref"].includes((o.type as Type).k)) { found = "参照・ポインタの変数"; return; }
      each();
    };
    scan(body, false, !fn);
    if (found) return found;
    // 外側の変数への直接の代入は、並列に書き込むと壊れるので禁止 (配列の要素 a[i] への代入は許す)
    const assigns = (x: unknown): void => {
      if (found || !x || typeof x !== "object") return;
      if (Array.isArray(x)) { x.forEach(assigns); return; }
      const o = x as Record<string, unknown>;
      if (o.k === "assign" || o.k === "incdec") {
        let tg = (o.target ?? o.of) as { k: string; id?: string; of?: any } | undefined;
        while (tg?.k === "field") tg = tg.of; // p.x = … も、p への代入
        let bits = false; // bool のリストの中身か。g[i][x] のように、その外側の番号が1回ごとに別のものなら、ちがうリストなのでよい
        for (let p = tg as Place | undefined; p && !bits; p = p.of) { const t = p.k === "index" ? deepType(p.of) : undefined; bits = t?.k === "list" && t.elem.k === "bool" && !apart(p.of); }
        if (bits) { found = "bool のリストへの代入（vector<bool> は、となりの値とまとめて入っていて、同時に書くと壊れるため。vector<char> か vector<int> にしてください）"; return; }
        if (tg?.k === "var" && tg.id && !inner.has(tg.id)) { found = CHANGES + "（並列で壊れるため。配列の要素 a[i] への代入は使えます）"; return; }
      }
      for (const v of Object.values(o)) assigns(v);
    };
    assigns(body);
    return found;
  }

  function checkCall(fnId: Id, nm: string | undefined, args: Expr[], bid?: string, call?: { fn: Id; targs?: Type[]; mtargs?: Type[] }, targs?: Type[]): FuncDef | null {
    let f = funcs.get(fnId);
    const tf = !f && tmplFuncs.find((g) => g.id === fnId);
    if (tf) { // Box<int>::make() / template のクラスの中からの make()
      const c = classTmpls.get(tf.owner!)!;
      const t = targs ? normType({ k: "struct", id: c.id, nm: c.nm, args: targs }, undefined, bid) : undefined;
      if (t?.k !== "struct") { args.forEach(inferT); if (!targs) err(`「${c.nm}」は template のクラスなので、${c.nm}<int>::${tf.nm.slice(c.nm.length + 2)}() のように < > を付けてください`, bid); return null; }
      const n = structs.get(t.id)!.inst!.n;
      f = funcs.get(`${fnId}_i${n}`);
      if (call && f) { call.fn = f.id; call.targs = undefined; }
      nm = f?.nm;
      targs = undefined;
    }
    targs ??= call?.mtargs;
    if (f && !f.op && !isMethod(f)) { // 同じ名前の関数があれば、渡した値で選ぶ
      const same = prog.funcs.filter((g) => g === f || (sameName(f!, g) && g.owner === f!.owner));
      if (same.length > 1) { f = pickOverload(same, args, 0)!; if (call) call.fn = f.id; nm = f.nm; }
    }
    if (!f) { args.forEach(inferT); err(`関数「${(nm ?? fnId).replace("__", ".")}」は定義されていません`, bid); return null; }
    if (nm && nm !== f.nm) warn(`関数の名前が宣言と違います (宣言: ${f.nm} / 参照: ${nm})。IDを正とします`, bid);
    if (!isMethod(f)) { const o = ownerOfFunc(f); if (o && !canAccess(f, o)) err(`「${f.nm.replace("__", "::")}」は ${f.private ? "private" : "protected"} なので、クラスの外からは呼べません`, bid); }
    if (f.retAuto && !f.ret && !f.tparams) { // 戻り値が auto の関数は、中身を先に調べて型を決める
      if (openAuto.has(f.id)) { args.forEach(inferT); err(`「${f.nm.replace("__", "::")}」の戻り値は auto なので、自分の中から呼ぶには、先に return で型を決めるか、戻り値の型を書いてください`, bid); return null; }
      isolated(() => checkFunc(f!));
    }
    usedFns.add(f.id);
    // メソッドの引数の数は、this を除いて数える
    const skip = isMethod(f) ? 1 : 0;
    const shown = f.nm.replace("__", "::");
    const many = f.params.at(-1)?.type.k === "packT";
    const min = f.params.filter((p) => !p.def && p.type.k !== "packT").length - skip, max = many ? Infinity : f.params.length - skip, n = args.length - skip;
    if (n < min || n > max) {
      args.forEach(inferT);
      err(`関数「${shown}」の引数は ${min === max ? max : many ? `${min} 個以上` : `${min}〜${max}`}${many ? "" : " 個"}です (${n} 個渡されています)`, bid);
      return f;
    }
    if (f.tparams) {
      deleted(f, `「${shown}」`, bid);
      if (skip) checkSelf(args[0], f, shown, bid);
      return instantiate(f, args.slice(skip), bid, targs);
    }
    if (targs) err(`「${shown}」は template ではないので、< > は付けられません`, bid);
    deleted(f, `「${shown}」`, bid);
    args.forEach((a, i) => {
      if (i === 0 && skip) checkSelf(a, f, shown, bid);
      else passArg(a, f.params[i], `関数「${shown}」`, bid);
    });
    return f;
  }

  // メソッドを呼ぶ相手
  function checkSelf(a: Expr, f: FuncDef, shown: string, bid?: string) {
    const t = ex(a);
    if (t && isConstPlace(a) && !constSelf(f)) err(`const なので「${shown}」は呼べません (中身を変えないメソッドなら、const 付きのメソッドにしてください)`, bid);
    else if (t && !isLvalue(a) && a.k === "nullptr") err("nullptr からは呼べません", bid);
  }

  // ---- template: 渡された型を T に当てはめて、その型の関数として調べる ----
  const instances = new Map<Id, Map<string, Type | undefined>>(); // 関数ID -> 型の組 -> 戻り値の型
  // 「…」の前の部分を、数だけ作る
  function expand<X>(pat: X, bind: Map<Id, Type>, named: boolean): X[] {
    const sizes = new Set<number>();
    const find = (x: unknown): void => {
      if (!x || typeof x !== "object") return;
      const o = x as { k?: string; id?: Id };
      if (o.k === "packE" || o.k === "packT" || o.k === "packsize") return;
      if (o.k === "tparam" || o.k === "var") { const n = packItems(bind, o.id!)?.length; if (n !== undefined) sizes.add(n); return; }
      Object.values(x).forEach(find);
    };
    find(pat);
    if (sizes.size !== 1) { err(sizes.size ? "「…」の中の Ts の数が、そろっていません" : "「…」の前には、typename... Ts の Ts か、その引数を書いてください", subBid); return []; }
    const old = packAt;
    const r = Array.from({ length: [...sizes][0] }, (_v, i) => { packAt = i; return { ...substitute(pat, bind, named), pk: i }; });
    packAt = old;
    return r;
  }
  function substitute<X>(x: X, bind: Map<Id, Type>, named: boolean): X {
    if (Array.isArray(x)) return x.flatMap((v) => {
      if ((v?.k === "packE" || v?.k === "packT") && keeps(v.pat)) return [{ ...v, pat: substitute(v.pat, bind, named) }];
      if (v?.type?.k === "packT" && v.nm && keeps(v.type.pat)) return [{ ...v, type: { ...v.type, pat: substitute(v.type.pat, bind, named) } }];
      if (v?.k === "packE" || v?.k === "packT") { if (v.bid) subBid = v.bid; return expand(v.pat, bind, named); }
      if (v?.type?.k === "packT" && v.nm) return expand(v.type.pat as Type, bind, named).map(({ pk, ...type }) => ({ ...v, id: `${v.id}_${pk}`, type, pk })); // 引数 Ts... args
      return [substitute(v, bind, named)];
    }) as X;
    if (!x || typeof x !== "object") return x;
    const o = x as Record<string, unknown>;
    if (typeof o.bid === "string") subBid = o.bid;
    if (o.k === "packE") { err("「…」は、関数に渡す値や { } の中だけで使えます", subBid); return { k: "lit", type: T.int, value: 0 } as X; }
    if ((o.k === "packsize" || o.k === "tparam") && keeps(o)) return x;
    if (o.k === "fold" && keeps(o.pat)) return { ...o, pat: substitute(o.pat, bind, named), init: substitute(o.init, bind, named) } as X;
    if (o.k === "packsize") { const n = packItems(bind, o.id as Id); if (!n) err("sizeof...( ) の中には、typename... Ts の Ts か、その引数を書いてください", subBid); return { k: "lit", type: { k: "ulong" }, value: n?.length ?? 0, as: `sizeof...(${o.nm ?? "Ts"})`, bid: o.bid } as X; }
    if (o.k === "fold") {
      const items = expand(o.pat as Expr, bind, named).map(({ pk: _p, ...e }) => e as Expr), init = o.init && substitute(o.init as Expr, bind, named);
      return { ...o, items, init } as X;
    }
    if ((o.k === "tparam" || o.k === "var") && packItems(bind, o.id as Id)) {
      const items = packItems(bind, o.id as Id)!;
      if (packAt === undefined) { err(`「${String(o.nm)}」は数が決まっていないので、「${String(o.nm)}...」のように … を付けて使います`, subBid); return (o.k === "tparam" ? T.int : { k: "lit", type: T.int, value: 0 }) as X; }
      if (o.k === "var" && packOf.has(o.id as Id)) return { ...o, id: `${String(o.id)}_${packAt}` } as X;
      const c = items[packAt] ?? T.int;
      if (o.k === "var") return { k: "lit", type: T.int, value: (c as { value?: number }).value ?? 0, as: o.nm, bid: o.bid } as X;
      return (named ? { ...c, alias: o.nm } : c) as X;
    }
    // T が int& のときの T&& は int& になる。書き出すときは T&& のまま
    if (o.k === "ref" && o.elem) {
      const r = o as Type & { k: "ref" }, el = substitute(r.elem, bind, named);
      if (el.k !== "ref") return { ...r, elem: el } as X;
      const { alias, pk: _p, as: _a, ...x } = el;
      return { ...x, rv: (r.rv && el.rv) || undefined, ...(alias ? { as: { t: alias, s: `${r.const ? "const " : ""}${alias}${r.rv ? "&&" : "&"}` } } : {}) } as X;
    }
    if (o.k === "raw" && PLAIN_T.test(String(o.name)) && (o.args as Type[] | undefined)?.length === 1) { // std::decay_t<T>
      const { pk: _p, as: _a, alias, ...x } = substitute((o.args as Type[])[0], bind, named) as Type & { as?: unknown };
      if (!hasTparam(x)) { const b = bare(x as Type); return { ...(o.name === "std::remove_reference_t" ? b : decay(b)), ...(named && alias ? { alias: `${String(o.name)}<${alias}>` } : {}) } as X; }
    }
    if (o.k === "tparam") { const c = bind.get(o.id as Id) ?? T.int; return (named ? { ...c, alias: o.nm } : c) as X; }
    if (o.k === "var" && bind.get(o.id as Id)?.k === "num") return { k: "lit", type: T.int, value: (bind.get(o.id as Id) as { value: number }).value, as: o.nm, bid: o.bid } as X; // template <int N> の N
    if (o.k === "array" && o.sizeId === "*") { // R * C のような大きさ
      const { sizeId: _s, sizeNm, elem, ...r } = o;
      if (keeps({ sizeId: "*", sizeNm })) return { ...o, elem: substitute(elem, bind, named), sizeNm: String(sizeNm).replace(/[\p{L}_][\p{L}\p{N}_]*#(\w+)/gu, (m, id: string) => String((bind.get(id) as { value?: number } | undefined)?.value ?? m)) } as X;
      const v = constValue(String(sizeNm).replace(/[\p{L}_][\p{L}\p{N}_]*#(\w+)/gu, (_m, id: string) => String((bind.get(id) as { value?: number } | undefined)?.value ?? 1)), new Map());
      if (v === null || v < 1) err(`配列の大きさ「${String(sizeNm).replace(/#\w+/g, "")}」が、1 以上の整数になりません`);
      return { ...r, elem: substitute(elem, bind, named), size: v ?? 1, ...(named ? { sizeNm: String(sizeNm).replace(/#\w+/g, "") } : {}) } as X;
    }
    if (o.k === "array" && typeof o.sizeId === "string" && bind.get(o.sizeId)?.k === "num") { const { sizeId, sizeNm, elem, ...r } = o; return { ...r, elem: substitute(elem, bind, named), size: (bind.get(sizeId) as { value: number }).value, ...(named ? { sizeNm } : {}) } as X; }
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, substitute(v, bind, named)])) as X;
  }
  // 途中で別の関数の中身を調べるとき、今の状態を取っておく
  function isolated<X>(f: () => X): X {
    const saved = { scopes, curRet, inferRet, loopDepth, switchDepth, noWait, curOwner, curFunc, lambdas, prefix, quietIds, inDefer, inTmpl };
    const r = f();
    ({ scopes, curRet, inferRet, loopDepth, switchDepth, noWait, curOwner, curFunc, lambdas, prefix, quietIds, inDefer, inTmpl } = saved);
    return r;
  }
  let inTmpl = false; // template に型を当てはめた中身を調べている
  let doneN = 0;
  const openAuto = new Set<Id>();

  // ---- concept ----
  const concepts = new Map<Id, ConceptDef>((prog.concepts ?? []).map((c) => [c.id, c]));
  const conMemo = new Map<string, boolean | null>(), conOpen = new Set<string>();
  const VOID: Type = { k: "raw", name: "void" };
  function facts(): TypeFacts { return {
    assignable: (a, b) => assignable(a, b),
    subclass: (a, b) => a.k === "struct" && b.k === "struct" && isSubclass(a.id, b.id),
    copyable: (t) => copyable(t),
    movable: (t) => can(t, "mc"),
    makeable: (t) => t.k !== "struct" || (!abstractOf(t.id).length && (!ctorsOf(t.id).length || ctorsOf(t.id).some((c) => c.params.slice(1).every(optional)))),
    has: (t, op) => t.k === "struct" && !!findOperator(op, [t, t]),
    kind: (t) => { const s = t.k === "struct" ? structs.get(t.id) : undefined; return !s ? null : s.union ? "union" : "class"; },
    abstract: (t) => t.k === "struct" && abstractOf(t.id).length > 0,
    call: (f, a) => (f.k === "func" ? f.params.length === a.length && a.every((x, i) => assignable(x, bare(f.params[i]))) : f.k === "struct" ? !!findOperator("()", [f, ...a]) : f.k === "raw" ? null : false),
  }; }
  // エラーを出さずに試す
  function trial(f: () => void): boolean {
    const n = diags.length, e = errN, insts = prog.funcs.filter((g) => g.insts).map((g) => [g, g.insts!.length] as const), known = new Map([...instances].map(([k, v]) => [k, new Set(v.keys())]));
    isolated(() => { quietIds = true; f(); });
    const ok = errN === e;
    diags.length = n;
    errN = e;
    if (!ok) { // 途中まで作った template の中身は、なかったことにする
      const had = new Map(insts);
      for (const g of prog.funcs) if (g.insts) { const k = had.get(g) ?? 0; if (g.insts.length > k) { g.insts.length = k; const m = instances.get(g.id)!; for (const key of [...m.keys()]) if (!known.get(g.id)?.has(key)) m.delete(key); if (!m.size) { instances.delete(g.id); g.insts = undefined; } } }
    }
    return ok;
  }
  function evalCon(c: Con, first?: Type, bid?: string): boolean | null {
    const ts = [...(first ? [first] : []), ...c.targs];
    if (c.id === undefined) {
      if (!isConceptName(c.name)) { err(`「${c.name}」という concept はありません`, bid); return null; }
      const n = conceptArity(c.name);
      if (n >= 0 && ts.length !== n) { err(`「${c.name}」の < > の中は ${n} 個です (${ts.length} 個書かれています)`, bid); return null; }
      return evalStd(c.name, ts, facts());
    }
    const d = concepts.get(c.id)!, pack = !!d.tparams.at(-1)?.pack;
    if (pack ? ts.length < d.tparams.length - 1 : ts.length !== d.tparams.length) { err(`concept「${d.nm}」の < > の中は ${d.tparams.length} 個です (${ts.length} 個書かれています)`, bid); return null; }
    const key = `${d.id}:${JSON.stringify(ts.map(typeKey))}`;
    if (conMemo.has(key)) return conMemo.get(key)!;
    if (conOpen.has(key)) { err(`concept「${d.nm}」の条件の中で、自分自身を使っています`, d.bid); return null; }
    conOpen.add(key);
    const e = substitute(d.e, bindArgs(d.tparams, ts), true);
    const o = { e };
    norm(o, undefined, d.bid);
    const v = cval(o.e), r = v === null ? null : !!v;
    if (r && !d.typed) d.typed = o.e;
    conOpen.delete(key);
    conMemo.set(key, r);
    return r;
  }
  const SIZES: Record<string, number> = { bool: 1, char: 1, schar: 1, uchar: 1, short: 2, ushort: 2, int: 4, uint: 4, float: 4, enum: 4, long: 8, ulong: 8, double: 8, ptr: 8 };
  // 実行する前に決まる値。分からなければ null
  function cval(e: Expr): number | boolean | null {
    switch (e.k) {
      case "lit": return typeof e.value === "string" || e.big ? null : e.value;
      case "con": return evalCon(e, undefined, e.bid);
      case "req": return evalReq(e);
      case "sizeof": return e.type.k === "ptr" && e.type.smart === "shared" ? 16 : SIZES[e.type.k] ?? null;
      case "op": {
        const a = e.args.map(cval);
        if (e.op === "and") return a.includes(false) ? false : a.includes(null) ? null : !!a[0] && !!a[1];
        if (e.op === "or") return a.some((x) => x !== null && !!x) ? true : a.includes(null) ? null : false;
        if (a.includes(null)) return null;
        const [x, y] = a.map(Number);
        switch (e.op) {
          case "paren": return a[0]; case "not": return !x; case "neg": return -x;
          case "add": return x + y; case "sub": return x - y; case "mul": return x * y; case "mod": return y ? x % y : null;
          case "eq": return x === y; case "ne": return x !== y; case "lt": return x < y; case "le": return x <= y; case "gt": return x > y; case "ge": return x >= y;
        }
        return null;
      }
      case "fold": { const x = foldTree(e); return x ? cval(x) : null; }
    }
    return null;
  }
  let voidOk: Expr | undefined; // 値を返さない関数でもよい式
  function evalReq(e: Expr & { k: "req" }): boolean | null {
    let r = true as boolean | null;
    const and = (v: boolean | null) => { if (v === false) r = false; else if (v === null && r) r = null; };
    const inside = (f: () => void) => { scopes = [globalsScope, new Map()]; lambdas = []; curOwner = curFunc = undefined; for (const p of e.params) if (validType(p.type, e.bid, true)) declare(p.id, p.nm, p.type, e.bid, p.const); f(); };
    for (const q of e.reqs) {
      if ("need" in q) { const v = cval(q.need); and(v === null ? null : !!v); }
      else if ("member" in q) {
        const t = q.of, s = t.k === "struct" ? structs.get(t.id) : undefined;
        and(t.k === "raw" || s?.extern ? null : s ? !!s.usings?.some((u) => u.nm === q.member) || prog.structs.some((x) => x.outer === s.id && x.nm.endsWith(`::${q.member}`)) || !!prog.enums?.some((x) => x.outer === s.id && x.nm.endsWith(`::${q.member}`))
          : ["list", "array", "set", "dict", "string", "bytes"].includes(t.k) ? ["value_type", "iterator", "const_iterator", "size_type", "reference"].includes(q.member) || (t.k === "dict" && ["key_type", "mapped_type"].includes(q.member)) : ["opt", "queue"].includes(t.k) && q.member === "value_type");
      } else {
        let t: Type | null = null;
        const ok = trial(() => inside(() => { voidOk = q.e; t = ex(q.e); voidOk = undefined; if (t && isLvalue(q.e)) t = { k: "ref", elem: t }; }));
        voidOk = undefined;
        and(ok);
        if (ok && q.ret) and(t ? evalCon(q.ret, t, e.bid) : null);
      }
      if (r === false) return false;
    }
    return r;
  }
  // template の条件に合わないときの説明。合っていれば null
  function unmet(f: { tparams?: TParam[]; req?: Expr }, bind: Map<Id, Type>): string | null {
    for (const p of f.tparams ?? []) {
      if (!p.con) continue;
      const b = bind.get(p.id)!, con = substitute(p.con, bind, false);
      for (const t of b.k === "pack" ? b.items : [b]) if (evalCon(con, t, subBid) === false) return `${p.nm} = ${typeStr(t)} は、concept「${con.name}」の条件に合いません`;
    }
    if (f.req) { const o = { e: substitute(f.req, bind, true) }; norm(o); if (cval(o.e) === false) return `requires の条件に合いません (${f.tparams!.map((p) => `${p.nm} = ${typeStr(bind.get(p.id)!)}`).join(", ")})`; }
    return null;
  }
  const conOf = (f: FuncDef) => !!f.req || !!f.tparams?.some((p) => p.con);
  const conOk = (f: FuncDef, args: Expr[]): boolean => { let ok = false; trial(() => { const b = bindOf(rawTemplates.get(f.id) ?? f, args); ok = !!b && !unmet(rawTemplates.get(f.id) ?? f, b); }); return ok; };
  // 一度も使われない template を調べるときの型。条件があれば、合うものを探す
  function guess(p: TParam): Type { return p.int ? { k: "num", value: 1 } : (p.con?.id === undefined && p.con && [T.int, T.double, T.string].find((t) => conceptArity(p.con!.name) === 1 + p.con!.targs.length && !hasTparam(p.con!.targs) && evalStd(p.con!.name, [t, ...p.con!.targs], facts()))) || T.int; }

  // (args + ...) を、普通の計算に直す
  const FOLD_OPS: Record<string, string> = { "+": "add", "-": "sub", "*": "mul", "/": "div", "%": "mod", "&&": "and", "||": "or", "&": "bitAnd", "|": "bitOr", "^": "bitXor", "<<": "shl", ">>": "shr", "==": "eq", "!=": "ne", "<": "lt", ">": "gt", "<=": "le", ">=": "ge" };
  function foldTree(e: Expr & { k: "fold" }): Expr | null {
    if (e.x) return e.x;
    if (!e.items) { err("「...」のまとめ計算は、template <typename... Ts> の中だけで使えます", e.bid); return null; }
    if (e.op === ",") return null;
    const op = FOLD_OPS[e.op];
    if (!op) { err(`「... ${e.op}」というまとめ計算はできません`, e.bid); return null; }
    const xs = e.left ? [...(e.init ? [e.init] : []), ...e.items] : [...e.items, ...(e.init ? [e.init] : [])];
    if (!xs.length) {
      if (op !== "and" && op !== "or") { err(`(args ${e.op} ...) に渡す値が1つもありません。(args ${e.op} ... ${e.op} 0) のように、最初の値を付けてください`, e.bid); return null; }
      return (e.x = { k: "lit", type: T.bool, value: op === "and" });
    }
    const mk = (a: Expr, b: Expr): Expr => ({ k: "op", op, args: [a, b], bid: e.bid });
    return (e.x = e.left ? xs.reduce(mk) : xs.reduceRight((r, x) => mk(x, r)));
  }

  // args に this は入れない
  function bindOf(raw: FuncDef, args: Expr[], bid?: string, targs?: Type[]): Map<Id, Type> | null {
    const f = raw, ps = raw.params.slice(isMethod(raw) ? 1 : 0);
    const bind = new Map<Id, Type>(), last = raw.tparams!.at(-1)!;
    if (targs && targs.length > raw.tparams!.length && !last.pack) { err(`「${f.nm}」の < > の中は ${raw.tparams!.length} 個までです`, bid); return null; }
    targs?.forEach((t, i) => { if (i < raw.tparams!.length && !raw.tparams![i].pack) bind.set(raw.tparams![i].id, t); });
    const given = last.pack && targs ? targs.slice(raw.tparams!.length - 1) : []; // f<int, string>(…) の、Ts に入る分
    const packs = new Set(raw.tparams!.filter((t) => t.pack).map((t) => t.id));
    const fixed = new Set(bind.keys());
    let bad = false;
    // 「Ts...」に、残りの型を当てはめる
    const inferPack = (pat: Type, ts: Type[], es: Expr[]): void => {
      const ids = [...packs].filter((id) => JSON.stringify(pat).includes(`"id":"${id}"`)), got = new Map(ids.map((id): [Id, Type[]] => [id, []])), before = new Map(ids.map((id) => [id, bind.get(id)]));
      ts.forEach((t, i) => { ids.forEach((id) => bind.delete(id)); if (given[i]) bind.set(ids[0], given[i]); else infer(pat, t, es[i]); ids.forEach((id) => got.get(id)!.push(bind.get(id) ?? T.int)); });
      for (const id of ids) {
        const old = before.get(id), now: Type = { k: "pack", items: got.get(id)! };
        if (old?.k === "pack" && !typeEq(old, now)) { bad = true; err(`template の ${raw.tparams!.find((t) => t.id === id)!.nm} が、(${typeStr(old)}) と (${typeStr(now)}) の両方になっています`, bid); }
        bind.set(id, now);
      }
    };
    const inferAll = (ps: Type[], ts: Type[]): void => { for (const [i, p] of ps.entries()) { if (p.k === "packT") { inferPack(p.pat, ts.slice(i), []); return; } if (ts[i]) infer(p, ts[i]); } };
    const infer = (p: Type, a: Type, e?: Expr): void => {
      if (e && isForward(p) && isLvalue(e) && a.k !== "raw") a = { k: "ref", elem: plainT(a), ...(isConstPlace(e) ? { const: true } : {}) }; // 変数を渡したときの T は int& になる
      if (p.k === "tparam") {
        const old = bind.get(p.id);
        if (fixed.has(p.id)) return;
        if (old && !typeEq(old, a)) { bad = true; err(`template の ${p.nm} が ${typeStr(old)} と ${typeStr(a)} の両方になっています。同じ型の値を渡してください`, bid); }
        else { const { alias: _drop, pk: _pk, ...plain } = a; bind.set(p.id, plain as Type); }
      } else if (p.k === "ref") infer(p.elem, a);
      else if ((p.k === "list" && a.k === "list") || (p.k === "array" && a.k === "array") || (p.k === "ptr" && a.k === "ptr")) infer(p.elem, a.elem);
      else if (p.k === "ptr" && a.k === "array" && a.c) infer(p.elem, a.elem);
      else if (p.k === "dict" && a.k === "dict") { infer(p.key, a.key); infer(p.value, a.value); }
      else if ((p.k === "set" && a.k === "set") || (p.k === "opt" && a.k === "opt") || (p.k === "queue" && a.k === "queue")) infer(p.elem, a.elem);
      else if (p.k === "pair" && a.k === "pair") { infer(p.a, a.a); infer(p.b, a.b); }
      else if (p.k === "tuple" && a.k === "tuple") inferAll(p.items, a.items);
      else if (p.k === "struct" && p.args && a.k === "struct") { // Box<T> に Box<int> を渡す
        const hit = lineage(a.id).map((id) => structs.get(id)).find((s) => s?.inst?.of === p.id);
        if (hit) inferAll(p.args, hit.inst!.args);
      }
      else if (p.k === "func" && a.k === "func") { inferAll(p.params, a.params.map(bare)); if (p.ret && a.ret) infer(p.ret, a.ret); }
    };
    const pi = ps.findIndex((p) => p.type.k === "packT");
    if (pi >= 0 && pi < ps.length - 1) { err(`「${ps[pi].nm}」は数が決まっていないので、最後の引数にしてください`, raw.bid); return null; }
    if (raw.tparams!.some((t, i) => t.pack && i < raw.tparams!.length - 1)) { err("typename... は、template < > の最後に書いてください", raw.bid); return null; }
    const ats = args.map(inferT);
    ats.forEach((t, i) => { if (t && (pi < 0 || i < pi)) infer(ps[i].type, t, args[i]); });
    if (pi >= 0) { if (ats.slice(pi).includes(null)) return null; inferPack((ps[pi].type as { pat: Type }).pat, ats.slice(pi) as Type[], args.slice(pi)); }
    else if (last.pack && !bind.has(last.id)) bind.set(last.id, { k: "pack", items: given });
    if (bad) return null;
    for (const tp of raw.tparams!) if (!bind.has(tp.id)) { err(`template の ${tp.nm} がどの型か、渡した値から決められません`, bid); return null; }
    for (const tp of raw.tparams!) { const b = bind.get(tp.id)!; if ((b.k === "pack" ? b.items : [b]).some((t) => (t.k === "num") !== !!tp.int)) { err(`template の ${tp.nm} には${tp.int ? "整数" : "型"}を書いてください`, bid); return null; } }
    return bind;
  }
  const labelOf = (f: FuncDef) => (f.op ? `operator ${f.op}` : f.nm.endsWith("__ctor") ? "コンストラクタ" : `関数「${f.nm.replace("__", "::")}」`);
  function instantiate(f: FuncDef, args: Expr[], bid?: string, targs?: Type[]): FuncDef | null {
    const raw = rawTemplates.get(f.id) ?? f, label = labelOf(f);
    const bind = bindOf(raw, args, bid, targs);
    if (!bind) return null;
    if (conOf(raw)) { const bad = unmet(raw, bind); if (bad) { err(`${label}は呼べません。${bad}`, bid); return null; } }
    const targTypes = raw.tparams!.map((tp) => bind.get(tp.id)!);
    const key = targTypes.map((t) => JSON.stringify(typeKey(t))).join(", ");
    const inst = instances.get(f.id) ?? new Map<string, Type | undefined>();
    instances.set(f.id, inst);
    const conc = substitute({ ...raw, body: [] as Stmt[] }, bind, false);
    norm(conc, undefined, bid);
    if (!inst.has(key)) {
      inst.set(key, conc.ret);
      const first = inst.size === 1;
      const c = substitute(raw, bind, true);
      norm(c, undefined, bid);
      if (inst.size > 60) { err(`template「${f.nm}」が、際限なく新しい型を作っています`, bid); return null; }
      (f.insts ??= []).push({ args: targTypes, f: c });
      c.inst = true;
      f.raw = raw;
      f.skip = undefined;
      isolated(() => {
      if (!first || (f.owner && lateInsts.has(f.owner))) quietIds = true;
      inTmpl = true;
      const cls = f.owner ? structs.get(f.owner) : undefined;
      prefix = first && targTypes.every((t) => t.k === "int") && !cls?.inst ? prefix : `(${cls?.inst ? `${cls.nm}、` : ""}${raw.tparams!.map((tp) => `${tp.nm} = ${typeStr(bind.get(tp.id)!)}`).join(", ")} のとき) `;
      checkFunc(c);
      });
      inst.set(key, c.ret);
      if (first) { f.ret = c.ret; f.body = c.body; } // 生成には、最初に使われた型の結果を使う (型の名前は T のまま出る)
    }
    if (raw.retAuto) {
      conc.ret = inst.get(key);
      if (!conc.ret && openAuto.has(`${f.id}:${key}`)) err(`「${f.nm}」の戻り値は auto なので、自分の中から同じ型で呼ぶには、先に return で型を決めるか、戻り値の型を書いてください`, bid);
    }
    const skip = isMethod(f) ? 1 : 0;
    args.forEach((a, i) => passArg(a, conc.params[i + skip], label, bid));
    return { ...f, params: conc.params, ret: conc.ret };
  }

  // const 変数そのもの、またはその項目・添字か
  function isConstPlace(e: Expr): boolean {
    if (!e.ty && e.k !== "var") return false;
    if (e.k === "var") {
      const l = lookupAt(e.id);
      if (l?.v.readonly) return true;
      return !!l && l.at > 0 && lambdas.some((c) => !c.mut && l.at < c.base && !c.byRef.has(e.id) && (c.byVal.has(e.id) || c.all === "=")); // [=] で写した変数は変えられない
    }
    if (e.k === "field") {
      if (e.of.ty?.k === "struct" && findField(e.of.ty.id, e.field, e.nm)?.field.const) return true;
      if (e.of.ty?.k === "pair" && e.of.ty.mapEl && e.field === "first") return true; // map のキーは変えられない
      const fd = e.of.ty?.k === "struct" ? findField(e.of.ty.id, e.field, e.nm)?.field : undefined;
      if (fd && (fd.type.k === "ref" || fd.mut)) return false; // mutable は、const のメソッドの中でも変えられる
      return isConstPlace(e.of);
    }
    if (e.k === "index") return e.of.ty?.k === "ptr" ? !!e.of.ty.const : isConstPlace(e.of);
    if (e.k === "deref") { const t = e.of.ty; return (!!e.ro && t?.k === "struct") || (t?.k === "ptr" && !!t.const) || (t?.k === "iter" && (t.of.k === "set" || !!t.const)) || (t?.k === "opt" && isConstPlace(e.of)); }
    if (e.k === "tget") return isConstPlace(e.of);
    if (e.k === "op" && e.op === "cond") return isConstPlace(e.args[1]) || isConstPlace(e.args[2]);
    if (e.k === "cm") return ["at", "front", "back", "top", "value"].includes(e.name) && (isConstPlace(e.of) || e.name === "top" && e.of.ty?.k === "queue" && e.of.ty.kind !== "stack");
    if (e.k === "call") { const r = funcs.get(e.fn)?.ret; return r?.k === "ref" && !!r.const; }
    if (e.k === "callv") { const r = e.fn.ty?.k === "func" ? e.fn.ty.ret : undefined; return r?.k === "ref" && !!r.const; }
    if (e.k === "cast") return e.type.k === "ref" && !!e.type.const;
    if (e.k === "op" && e.op === "paren") return isConstPlace(e.args[0]);
    return false;
  }
  // const の入れ物から直接取ったイテレータか
  function itConst(e: Expr): boolean {
    const t = e.ty;
    return t?.k === "iter" ? !!t.const || t.of.k === "set" : t?.k === "ptr" ? !!t.const : t?.k === "array" && isConstPlace(e);
  }

  // T&& で受け取れるか。変数はそのままでは渡せない
  function checkRvBind(e: Expr, t: Type | null, p: Type & { k: "ref" }, what: string, bid?: string) {
    if (e.k === "nullptr") { nullBad(e, p.elem, what); return; }
    if (!t || t.k === "raw") return;
    if (!assignable(t, p.elem)) err(`${what}は ${typeStr(p)} ですが ${typeStr(t)} が渡されています`, bid);
    else if (isLvalue(e) && (typeEq(t, p.elem) || (t.k === "struct" && p.elem.k === "struct"))) err(`${what}は ${typeStr(p)} なので、変数はそのままでは渡せません。中身を移してよければ std::move(${e.k === "var" && e.nm ? e.nm : "変数"}) と書いてください`, bid);
  }
  function checkRefBind(e: Expr, t: Type | null, elem: Type, bid?: string) {
    if (!t) { if (e.k === "nullptr") err("ref には nullptr を結び付けられません", bid); return; }
    if (t.k === "raw") return;
    if (isXvalue(e)) { err(`std::move(…) した値は ${typeStr(elem)}& では受け取れません。${typeStr(elem)}&& か const ${typeStr(elem)}& にしてください`, bid); return; }
    if (!isLvalue(e)) err("ref には変数・項目・添字・*ポインタ だけを結び付けられます (計算した値を渡すなら const 型& にしてください)", bid);
    else if (isConstPlace(e)) err("const 変数は ref に結び付けられません", bid);
    else if (elem.k === "raw") return; // auto& の引数など。型は g++ に任せる
    else {
      const subOk = t.k === "struct" && elem.k === "struct" && isSubclass(t.id, elem.id);
      if ((e.k === "index" && e.of.ty?.k === "bytes") || (!typeEq(t, elem) && !subOk)) {
        err(`${typeStr(elem)}& には ${typeStr(elem)} の変数が必要です (${typeStr(t)} が渡されています)`, bid);
      }
    }
  }

  function checkBuiltin(name: string, args: Expr[], bid?: string) {
    const b = BUILTINS[name];
    const ts = args.map((a, i) => (b?.params[i] && !(b.show && i === 0) ? exTo(a, b.params[i]) : ex(a)));
    if (!b) { err(`組み込み関数「${name}」はありません`, bid); return null; }
    if (args.length !== b.params.length) {
      err(`組み込み関数「${name}」の引数は ${b.params.length} 個です (${args.length} 個渡されています)`, bid);
      return b;
    }
    if (b.costume) {
      if (prog.costumes.length === 0) err(`画像 (コスチューム) が1枚もありません。costumes タブで画像を追加してください (IR ではコスチュームの宣言が必要です)`, bid);
      const a0 = args[0];
      const nameArgs = b.hits ? b.hits.map(([i]) => args[i]) : [a0];
      if (prog.costumes.length) for (const [ni, gi] of b.hits ?? []) {
        const n = args[ni], g = gi >= 0 ? args[gi] : undefined;
        const c = n.k === "lit" ? prog.costumes.find((x) => x.nm === n.value) : undefined;
        if (!c) continue;
        const groups = [...new Set(c.hits.map((h) => h.group))];
        if (!groups.length) err(`画像「${c.nm}」には、まだヒットボックスがありません。costumes タブの「ヒットボックス」で作ってください`, bid);
        else if (g?.k === "lit" && typeof g.value === "string" && g.value !== "" && !groups.includes(g.value)) err(`画像「${c.nm}」に、ヒットボックスのグループ「${g.value}」はありません。あるのは ${groups.map((x) => `「${x}」`).join("")} です`, bid);
      }
      for (const a0 of nameArgs) if (a0 && a0.k === "lit" && typeof a0.value === "string" && !costumeNames.has(a0.value)) {
        err(`コスチューム「${a0.value}」は宣言されていません (costumes タブに、この名前の画像がありません${costumeNames.size ? `。あるのは ${[...costumeNames].map((n) => `「${n}」`).join("")}` : ""})`, bid);
      }
      if (a0 && a0.k === "lit" && a0.type.k === "int" && typeof a0.value === "number" && (a0.value < 0 || a0.value >= prog.costumes.length)) {
        err(`コスチュームの番号 ${a0.value} は範囲外です (0〜${prog.costumes.length - 1})`, bid);
      }
    }
    if (b.sound) {
      const a0 = args[0], names = prog.sounds.map((c) => c.nm);
      if (!names.length) err("音が 1 つもありません。sounds タブで音を追加してください (IR では sound の宣言が必要です)", bid);
      else if (a0?.k === "lit" && typeof a0.value === "string" && !names.includes(a0.value)) err(`音「${a0.value}」はありません。sounds タブにあるのは ${names.map((n) => `「${n}」`).join("")} です`, bid);
    }
    b.params.forEach((p, i) => {
      const t = ts[i];
      if (args[i].k === "nullptr") err(`「${name}」に nullptr は渡せません`, bid);
      if (b.show && i === 0) { if (t && !printable(t) && !isCstr(t)) err(`文字としてかけるのは、文字列・数・リストなど、表示できる値だけです (${typeStr(t)} が渡されています)`, bid); return; }
      if (t && !assignable(t, p)) err(`組み込み関数「${name}」の ${i + 1} 番目の引数は ${typeStr(p)} ですが ${typeStr(t)} が渡されています`, bid);
    });
    return b;
  }

  function ex(e: Expr): Type | null {
    const t = fixedType.get(e) ?? exInner(e);
    if (t) e.ty = t;
    return t;
  }
  // Box<U>& o の o.v の型。Box の中では T だが、ここでは U と書く (T と書くと、自分のクラスの T になってしまう)
  function relabel(t: Type, of: Type | undefined, owner: Id): Type {
    const inst = structs.get(owner)?.inst;
    if (!inTmpl || !inst || of?.k !== "struct") return t;
    const args = of.id === owner ? of.args ?? [] : [];
    if (enclosing(curOwner).includes(owner) && !args.some((a) => a.alias)) return t;
    const now = new Map((classTmpls.get(inst.of)?.tparams ?? []).map((p, i) => [p.nm, args[i]?.alias]));
    if ([...now].every(([nm, a]) => nm === a)) return t;
    const go = (x: unknown): unknown => {
      if (!x || typeof x !== "object") return x;
      if (Array.isArray(x)) return x.map(go);
      const o = Object.fromEntries(Object.entries(x).map(([k, v]) => [k, go(v)])) as { alias?: string; as?: { t: string }; sizeNm?: string };
      const w = o.alias && (/^std::\w+<(\w+)>$/.exec(o.alias)?.[1] ?? o.alias);
      if (w && now.has(w)) { const a = now.get(w); if (a) o.alias = o.alias!.replace(w, a); else delete o.alias; }
      if (o.as && now.has(o.as.t)) delete o.as;
      if (o.sizeNm && now.has(o.sizeNm)) { const a = now.get(o.sizeNm); if (a) o.sizeNm = a; else delete o.sizeNm; }
      return o;
    };
    return go(t) as Type;
  }
  function exInner(e: Expr): Type | null {
    switch (e.k) {
      case "lit": return e.type;
      case "con": evalCon(e, undefined, e.bid); return T.bool;
      case "req": evalReq(e); return T.bool;
      case "packE": case "packsize": err("「...」は、template <typename... Ts> の中だけで使えます", e.bid); return null;
      case "fold": {
        if (e.op === "," && e.items) { // 左から順に実行する
          for (const x of [...(e.left && e.init ? [e.init] : []), ...e.items, ...(!e.left && e.init ? [e.init] : [])]) { voidOk = x; ex(x); voidOk = undefined; }
          return VOID;
        }
        const x = foldTree(e);
        return x && ex(x);
      }
      case "var": {
        const l = lookupAt(e.id), v = l?.v;
        if (l && l.at > 0) for (const c of lambdas) if (l.at < c.base && !c.all && !c.byRef.has(e.id) && !c.byVal.has(e.id)) err(`外の変数「${l.v.name}」をラムダの中で使うには、[ ] の中に & か ${l.v.name} を書いてください`, e.bid);
        if (!v && funcs.has(e.id)) { Object.assign(e as object, { k: "fnref" }); return exInner(e); } // 関数の名前を値として使う
        if (!v && unknownVars.has(e.id)) return null;
        if (!v) { err(`変数「${e.nm ?? e.id}」は未宣言か、宣言より前で使われています`, e.bid); return null; }
        if (e.nm && e.nm !== v.name.replace(/^.*::/, "")) warn(`変数の名前が宣言と違います (宣言: ${v.name} / 参照: ${e.nm})。IDを正とします`, e.bid);
        return v.type;
      }
      case "enumVal": {
        const n = enums.get(e.id);
        if (!n?.members.includes(e.member)) { err(`enum「${e.nm ?? e.id}」に「${e.member}」はありません`, e.bid); return null; }
        seeable(n, e.bid);
        return { k: "enum", id: e.id, nm: n.nm };
      }
      case "field": {
        const t = ex(e.of);
        if (!t) return null;
        if (t.k === "ptr") { err(`ポインタの項目は . ではなく -> で書きます (p->${e.nm ?? "x"})`, e.bid); return null; }
        if (t.k === "raw") return T.raw;
        if (t.k === "pair" && (e.nm === "first" || e.nm === "second")) { stdName(e.at); return e.nm === "first" ? t.a : t.b; }
        if (t.k !== "struct") { err(`${typeStr(t)} には項目${e.nm ? `「${e.nm}」` : ""}がありません${t.k === "pair" ? " (first と second があります)" : t.k === "iter" ? "。イテレータの中身は it->名前 と書きます" : ""}`, e.bid); return null; }
        const found = findField(t.id, e.field, e.nm);
        if (found) {
          const two = basesOf(t.id).filter((b) => findField(b, e.field, e.nm));
          const owners = new Set(two.map((b) => findField(b, e.field, e.nm)!.owner));
          if (found.owner !== t.id && owners.size > 1) { err(`「${e.nm ?? e.field}」は、2つの親クラスの両方にあるので、どちらか決められません`, e.bid); return null; }
        }
        if (!found) { err(`構造体「${t.nm ?? t.id}」に項目「${e.nm ?? e.field}」がありません`, e.bid); return null; }
        const f = found.field;
        if (e.at !== undefined) members.push([e.at, f.id]);
        if (!canAccess(f, found.owner)) { err(`「${f.nm}」は ${f.private ? "private" : "protected"} なので、クラスの外からは使えません`, e.bid); return null; }
        return relabel(bare(f.type), t, found.owner);
      }
      case "structInit": {
        if (classTmpls.has(e.id)) { const c = classTmpls.get(e.id)!; err(`「${c.nm}」は template のクラスなので、${c.nm}<int>(値) のように < > を付けてください`, e.bid); e.fields.forEach(inferT); return null; }
        const s = structs.get(e.id);
        if (!s) { err(`構造体「${e.nm ?? e.id}」は定義されていません`, e.bid); e.fields.forEach(inferT); return null; }
        const t: Type = { k: "struct", id: e.id, nm: s.nm };
        validType(t, e.bid);
        const il = e.br || (e.ctor === undefined && e.fields.length) ? listCtor(e.id, e.fields) : undefined;
        if (il) { // Poly{1, 2, 3} は、initializer_list を受け取るコンストラクタを先に使う
          if (!canAccess(il.f, e.id)) err(`「${s.nm}」のコンストラクタは ${il.f.private ? "private" : "protected"} なので、外からは作れません`, e.bid);
          Object.assign(e, { br: true, ctor: true, il: il.elem });
          checkItems(e.fields, il.elem, `「${s.nm}」の { }`);
          return t;
        }
        if (ctorsOf(e.id).length || (e.fields.length === 1 && e.fields[0].k !== "brace" && !lamNeedsType(e.fields[0]) && typeEq(inferT(e.fields[0]) ?? T.raw, t))) { if (e.ctor === undefined) e.br = true; e.ctor = true; checkCtorArgs(e.id, e.fields, e.bid); return t; }
        if (e.ctor && !e.fields.length) { e.ctor = false; return t; } // 「P()」は何も指定しない初期化
        e.ctor = false; // コンストラクタがなくても P(1, 2) と書ける (C++20)。{ } で出す
        const own = aggFields(s);
        if (e.fields.length && (s.bases?.length || own.some((f) => f.private || f.protected))) err(`「${s.nm}」は private の項目か親クラスがあるので、値を並べて作れません。コンストラクタを作ってください`, e.bid);
        if (e.fields.length > own.length) err(`構造体「${s.nm}」の初期化項目が多すぎます (項目は ${own.length} 個です)`, e.bid);
        e.fields.forEach((value, i) => {
          const field = own[i];
          const valueType = field ? exTo(value, bare(field.type)) : inferT(value);
          if (field) nullBad(value, field.type, `項目「${field.nm}」`);
          if (field?.type.k === "array" && field.type.c && value.k === "lit" && field.type.elem.k === "char") return;
          if (field && valueType && !assignable(valueType, bare(field.type))) {
            err(`${typeStr(valueType)} の値は項目「${field.nm}」の型 ${typeStr(field.type)} に変換できません`, value.bid);
          }
          if (field) noCopy(value, valueType, value.bid);
        });
        return t;
      }
      case "index": {
        const t = ex(e.of);
        const a0 = t?.k === "dict" ? exTo(e.at, t.key) : ex(e.at), a = (t?.k !== "dict" && a0 && arithConv(a0)) || a0;
        if (!t) return null;
        const needInt = () => {
          if (a && a.k !== "raw" && !isIntegral(a)) err(`添字は int が必要です (${typeStr(a)} が渡されています)`, e.bid);
        };
        switch (t.k) {
          case "list": case "array": needInt(); return t.elem;
          case "string": needInt(); return T.char;
          case "bytes": needInt(); return T.int;
          case "dict":
            if (e.at.k === "brace") exTo(e.at, t.key);
            if (a && !assignable(a, t.key)) err(`辞書のキーは ${typeStr(t.key)} です (${typeStr(a)} が渡されています)`, e.bid);
            if (isConstPlace(e.of) || inPar) e.ro = true; // const の map では [ ] が使えないので at() にする
            return t.value;
        }
        if (t.k === "raw") return t;
        if ((t.k === "ptr" && !t.smart) || (t.k === "iter" && isRandom(t))) { needInt(); return pointee(t)!; }
        const of = a && findOperator("[]", [t, a], [e.of, e.at]);
        if (of && of.ret) return bare(of.ret);
        err(`${typeStr(t)} は [ ] で取り出せません`, e.bid);
        return null;
      }
      case "op": {
        if (e.op === "cond") {
          needBool(e.args[0], "三項演算子の条件");
          const cs = e.args.slice(1).findIndex((x) => x.k === "rawx" && x.name === "std::nullopt");
          if (cs >= 0) {
            const o = inferT(e.args[2 - cs]), r: Type | null = !o ? null : o.k === "opt" ? o : { k: "opt", elem: decay(o) };
            ex(e.args[cs + 1]);
            if (!r || isNullopt(o)) { err("? : の nullopt は、もう片方が値のときだけ使えます", e.bid); return null; }
            validType(r, e.bid);
            if (!copyable(r)) { err("? : では、コピーできない値を選べません", e.bid); return null; }
            return r;
          }
          let a = inferT(e.args[1]), b = inferT(e.args[2]);
          if (e.args[1].k === "brace") a = b ? exTo(e.args[1], decay(b)) : ex(e.args[1]); // { } は、もう片方の型に合わせる
          if (e.args[2].k === "brace") b = a ? exTo(e.args[2], decay(a)) : ex(e.args[2]);
          const np = (x: Expr, t: Type | null) => (x.k === "nullptr" && t?.k === "ptr" && t.smart !== "weak" ? t : null);
          if ((np(e.args[1], b) || np(e.args[2], a)) && copyable((b ?? a)!)) return b ?? a;
          const lit = (i: number) => e.args[i].k === "lit" && (e.args[i] as { type?: Type }).type?.k === "string";
          if (a && b && (isCstr(a) && lit(2) || isCstr(b) && lit(1))) return T.cstr; // p ? p : "なし"
          if (!a || !b) { if ([1, 2].some((i) => e.args[i].k === "nullptr")) err("? : の nullptr は、もう片方が普通のポインタのときだけ使えます", e.bid); return null; }
          if (isArithmetic(a) && isArithmetic(b) && !typeEq(a, b)) return promotedArithmetic(a, b);
          if (typeEq(a, b) && isLvalue(e.args[1]) && isLvalue(e.args[2])) return a; // どちらかの変数そのもの
          if (!copyable(a) || !copyable(b)) { err("? : では、コピーできない値 (unique_ptr など) を選べません。if を使ってください", e.bid); return null; }
          if (typeEq(a, b) || assignable(b, a)) return a;
          if (assignable(a, b)) return b;
          err(`三項演算子の2つの値の型が合いません (${typeStr(a)} と ${typeStr(b)})`, e.bid);
          return null;
        }
        if ((e.op === "eq" || e.op === "ne") && (e.args[0].k === "nullptr" || e.args[1].k === "nullptr")) {
          const t0 = e.args[0].k === "nullptr" ? null : ex(e.args[0]);
          const t1 = e.args[1].k === "nullptr" ? null : ex(e.args[1]);
          const pt = t0 ?? t1;
          if ((e.args[0].k === "nullptr" && e.args[1].k === "nullptr") || (pt && ((pt.k === "ptr" && pt.smart !== "weak") || pt.k === "raw" || (pt.k === "func" && !pt.lam)))) return T.bool;
          err(`nullptr とはポインタだけ比較できます`, e.bid);
          return null;
        }
        const ts = e.args.map(ex);
        if (ts.some((t) => t === null)) return null;
        if (e.op === "shr" && ts[0]!.k === "struct" && isStream(ts[0]!)) {
          if (!isLvalue(e.args[1]) && ts[1]!.k !== "raw") err(">> の右には変数を書いてください", e.bid);
          else if (isConstPlace(e.args[1])) err("const の変数には読み込めません", e.bid);
        }
        if (ownOps.has(OP_SYM[e.op]) && ts.length === 2) for (const i of [0, 1]) { // a == "abc" で、a のクラスが const char* を受け取るとき
          const x = e.args[i], as = ts.map((t, j) => (j === i ? T.cstr : t)) as Type[];
          if (x.k === "lit" && x.type.k === "string" && ts[1 - i]!.k === "struct" && !findOperator(OP_SYM[e.op], ts as Type[], e.args) && findOperator(OP_SYM[e.op], as, e.args)) ts[i] = x.ty = T.cstr;
        }
        if (ownOps.has(OP_SYM[e.op]) && ts.some((t) => canOwn(t!) && t!.k !== "struct")) e.own = !!findOperator(OP_SYM[e.op], ts as Type[], e.args);
        return opType(e.op, ts as Type[], e.bid, e.args);
      }
      case "call": {
        if (e.fn === ".") {
          const t0 = ex(e.args[0]);
          if (!t0) return null;
          if (t0.k === "raw" || (t0.k !== "struct" && methodsOf(t0))) {
            const [of, ...args] = e.args;
            if (t0.k !== "raw") stdName(e.at);
            Object.assign(e as object, { k: "cm", name: e.nm, of, args });
            return exInner(e);
          }
          if (!resolveMethod(e, e.bid)) { e.args.slice(1).forEach(inferT); return null; }
          if ((e as Expr).k === "callv") return exInner(e);
        }
        const v = lookup(e.fn);
        if (v) { // 変数に入った関数 (ラムダなど)
          Object.assign(e as object, { k: "callv", fn: { k: "var", id: e.fn, nm: e.nm, bid: e.bid } });
          return exInner(e);
        }
        const f = checkCall(e.fn, e.nm, e.args, e.bid, e, e.targs);
        if (!f) return null;
        if (!f.ret && voidOk === e) return VOID;
        if (!f.ret) { err(`戻り値のない関数「${f.nm.replace("__", "::")}」は式の中で使えません`, e.bid); return null; }
        return isMethod(f) && f.owner ? relabel(bare(f.ret), e.args[0]?.ty, f.owner) : bare(f.ret);
      }
      case "callv": {
        const r = checkCallv(e, e.bid);
        if (r === undefined && voidOk === e) return VOID;
        if (r === undefined) err("値を返さない関数は、式の中で使えません", e.bid);
        return r ?? null;
      }
      case "cm": {
        const r = checkCm(e, e.bid);
        if (r === undefined && voidOk === e) return VOID;
        if (r === undefined) err(`.${e.name}() は値を返さないので、式の中では使えません`, e.bid);
        return r ?? null;
      }
      case "generic": {
        const r = checkGeneric(e, e.bid);
        if (r === undefined && voidOk === e) return VOID;
        if (r === undefined) err(`${e.name}() は値を返さないので、式の中では使えません`, e.bid);
        return r ?? null;
      }
      case "incdec": {
        const t = ex(e.of);
        if (!t) return null;
        if (!isLvalue(e.of)) err(`${e.op} は変数・項目・添字にだけ使えます`, e.bid);
        else if (isConstPlace(e.of)) err(`const 変数には ${e.op} を使えません`, e.bid);
        const after = e.prefix ? undefined : findOperator(e.op, [t, T.int], [e.of, valueOf(T.int)]); // 後ろに付ける operator++(int)
        if (after) e.post = true; else delete e.post;
        const own = after ?? findOperator(e.op, [t], [e.of]);
        if (own?.ret) return bare(own.ret);
        if (!((isArithmetic(t) && t.k !== "bool") || isIter(t) || t.k === "raw")) { err(`${e.op} は ${typeStr(t)} には使えません`, e.bid); return null; }
        return t;
      }
      case "brace": { // 型の決まっていない { 1, 2 } は、中身の型からリストにする
        const ts = e.items.map(inferT);
        if (ts.length && ts.every((t) => t && (typeEq(t, ts[0]!) || (isArithmetic(t) && isArithmetic(ts[0]!))))) {
          Object.assign(e as object, { k: "list", elem: ts.reduce((a, b) => (typeEq(a!, b!) ? a : promotedArithmetic(a!, b!))) });
          return ex(e);
        }
        err("ここでは { } がどの型の値か決められません。「型{ 値 }」の形で書いてください", e.bid);
        return null;
      }
      case "arr": {
        const at = e.type, what = typeStr(at);
        if (at.k === "struct") { Object.assign(e as object, { k: "structInit", id: at.id, nm: at.nm, fields: e.items }); return exInner(e); }
        if (at.k === "list" && !at.deque) { Object.assign(e as object, { k: "list", elem: at.elem }); return exInner(e); }
        validType(at, e.bid);
        switch (at.k) {
          case "array":
            if (!at.c && e.items.length === 1 && e.items[0].k === "brace") { // array<array<int, 2>, 2> の {{{1, 2}, {3, 4}}} は、{ } が1つ多い
              const inner = e.items[0].items, can = (t?: Type) => !!t && ["list", "array", "struct", "pair", "tuple", "set", "dict"].includes(t.k);
              const first = (t: Type): Type | undefined => (t.k === "pair" ? t.a : t.k === "tuple" ? t.items[0] : t.k === "struct" ? structs.get(t.id)?.fields[0]?.type : itemOf(t));
              if (!can(at.elem) || (inner.length && inner.every((x) => x.k === "brace") && !can(first(at.elem)))) e.items = inner;
            }
            // int a[2][3] = {1, 2, 3, 4, 5, 6} は、中の配列ごとに分ける (C++ と同じ)
            if (at.c && at.elem.k === "array" && at.elem.c && e.items.length && e.items.every((x) => x.k !== "arr" && x.k !== "brace")) {
              let n = 1, leaf: Type = at.elem;
              for (; leaf.k === "array" && leaf.c; leaf = leaf.elem) n *= leaf.size;
              const rows: Expr[] = [];
              const words = leaf.k === "char" && e.items.some((x) => x.k === "lit" && x.type.k === "string"); // char w[2][4] = {"abc", "de"} は、そのまま
              for (let i = 0; !words && i < e.items.length; i += n) rows.push({ k: "arr", type: at.elem, items: e.items.slice(i, i + n), bid: e.bid });
              if (!words) e.items = rows;
            }
            if (e.items.length > at.size) err(`${what} に ${e.items.length} 個の値は入りません`, e.bid);
            checkItems(e.items, at.elem, what);
            break;
          case "list": case "set": checkItems(e.items, at.elem, what); break;
          case "dict": checkItems(e.items, itemOf(at)!, what); break;
          case "pair": case "tuple": {
            const ts = at.k === "pair" ? [at.a, at.b] : at.items;
            if (e.items.length && e.items.length !== ts.length) err(`${what} の値は ${ts.length} 個書いてください (${e.items.length} 個書かれています)`, e.bid);
            e.items.forEach((x, i) => { if (ts[i]) { const t = exTo(x, ts[i]); if (x.k === "nullptr") { nullBad(x, ts[i], `${what} の ${i + 1} 番目`); return; } if (t && !assignable(t, ts[i])) err(`${what} の ${i + 1} 番目に ${typeStr(t)} は入れられません`, x.bid); else noCopy(x, t, x.bid); } });
            break;
          }
          case "raw": e.items.forEach(argRaw); break;
          default:
            if (e.items.length > 1) err(`${what} の値は1つだけ書けます`, e.bid);
            else for (const x of e.items) { const t = exTo(x, at); if (t && !assignable(t, at)) err(`${typeStr(t)} の値は ${what} に入れられません`, e.bid); }
        }
        return at;
      }
      case "ctorx": {
        const t = e.type;
        if (t.k === "struct") { Object.assign(e as object, { k: "structInit", id: t.id, nm: t.nm, fields: e.args, ctor: true }); return exInner(e); }
        validType(t, e.bid);
        checkMake(t, e.args, e.bid);
        return t;
      }
      case "lam": return e.ty ?? lamType(e); // 2回目は調べ直さない (中の変数を2回宣言してしまう)
      case "asg": {
        const s: Stmt = { k: "assign", target: e.target, value: e.value, op: e.op, bid: e.bid };
        st(s);
        e.own = (s as { own?: boolean }).own;
        return e.target.ty ?? null;
      }
      case "tget": {
        const t = ex(e.of);
        if (!t || t.k === "raw") return t;
        const ts = t.k === "tuple" ? t.items : t.k === "pair" ? [t.a, t.b] : t.k === "array" && !t.c ? Array<Type>(t.size).fill(t.elem) : null;
        if (!ts) { err(`get<${e.i}>( ) は tuple か pair に使います (${typeStr(t)} が渡されています)`, e.bid); return null; }
        if (!ts[e.i]) { err(`${typeStr(t)} の番号は 0〜${ts.length - 1} です`, e.bid); return null; }
        return ts[e.i];
      }
      case "rawx": {
        e.args?.forEach(argRaw);
        const n = STD_NAMES[e.name.replace(/^std::/, "")];
        if (n && e.args && n.n && (e.args.length < n.n[0] || e.args.length > n.n[1])) err(`${e.name.replace(/^std::/, "")}() の引数の数が違います (${n.n[0]} 個必要です)`, e.bid);
        return e.type ?? T.raw;
      }
      case "make": {
        validType(e.type, e.bid);
        if (e.how === "arr") {
          if (!e.args.length) err("new 型[ ] の [ ] の中には、個数を1つ書いてください", e.bid);
          else passArg(e.args[0], { nm: "個数", type: T.int }, "new ", e.bid);
          e.args.slice(1).forEach((x) => passArg(x, { nm: "中身", type: e.type }, "new ", e.bid)); // new int[3]{1, 2, 3}
          if (e.type.k === "struct" && ctorsOf(e.type.id).length) checkCtorArgs(e.type.id, [], e.bid);
          return { k: "ptr", elem: e.type };
        }
        if (e.type.k === "struct") {
          if (ctorsOf(e.type.id).length || (e.args.length === 1 && typeEq(inferT(e.args[0]) ?? T.raw, e.type))) checkCtorArgs(e.type.id, e.args, e.bid);
          else if (e.args.length) { const tmp: Expr = { k: "structInit", id: e.type.id, nm: e.type.nm, fields: e.args, bid: e.bid }; ex(tmp); e.type = { ...e.type }; } // 値を順に入れる (C++20)
        } else checkMake(e.type, e.args, e.bid);
        return { k: "ptr", elem: e.type, ...(e.how === "unique" || e.how === "shared" ? { smart: e.how } : {}) };
      }
      case "fnref": {
        const f = funcs.get(e.id);
        if (!f) return null;
        if (prog.funcs.some((g) => g !== f && sameName(f, g) && g.owner === f.owner)) { err(`「${f.nm}」は同じ名前の関数が2つ以上あるので、どれか決められません。ラムダの中で呼んでください`, e.bid); return null; }
        if (f.tparams || isMethod(f)) { err(`「${f.nm}」は、値としては使えません (template とメソッドは不可)`, e.bid); return null; }
        return { k: "func", params: f.params.map((p) => p.type), ret: f.ret, lam: true };
      }
      case "sfield": {
        const found = findField(e.id, e.field, e.field);
        if (!found) { err(`「${structs.get(e.id)?.nm ?? e.nm}」に項目「${e.field}」がありません`, e.bid); return null; }
        if (e.at !== undefined) members.push([e.at, found.field.id]);
        if (!found.field.static) { err(`「${e.field}」は static ではないので、変数.${e.field} の形で使ってください`, e.bid); return null; }
        if (!canAccess(found.field, found.owner)) { err(`「${e.field}」は ${found.field.private ? "private" : "protected"} なので、クラスの外からは使えません`, e.bid); return null; }
        return bare(found.field.type);
      }
      case "builtin": {
        const b = checkBuiltin(e.name, e.args, e.bid);
        if (!b) return null;
        if (!b.ret) { err(`値を返さない組み込み関数「${e.name}」は式の中で使えません`, e.bid); return null; }
        // std::sqrt(float) などの答えは、C++ では float (double ではない)
        if (["sin", "cos", "sqrt", "atan2"].includes(e.name) && e.args.every((a) => a.ty && bare(a.ty).k === "float")) return { k: "float" };
        return b.ret;
      }
      case "list": {
        validType(e.elem, e.bid);
        checkItems(e.items, e.elem, `${typeStr(e.elem)} のリスト`);
        return { k: "list", elem: e.elem };
      }
      case "nullptr": err("ここでは nullptr を使えません (ポインタの変数に入れるか、ポインタと比べるときに使います)", e.bid); return null; // 入れる先が分かる所では exTo が先に扱う
      case "cast": {
        if (e.fwd) { // std::forward<T>(x)
          const t = ex(e.of), v = e.of.k === "var" ? lookup(e.of.id) : undefined;
          if (!v || (e.dt && !v.ref)) { err(`std::forward には、${e.dt ? "auto&& の引数" : "T&& の引数"}を渡してください`, e.bid); return t; }
          if (e.dt) e.type = { k: "ref", elem: v.type, ...(v.rv ? { rv: true } : {}), ...(v.readonly ? { const: true } : {}) };
          if (t && t.k !== "raw" && !typeEq(bare(e.type), t)) { err(`std::forward< > の中の型 (${typeStr(bare(e.type))}) が、「${v.name}」の型 (${typeStr(t)}) と違います`, e.bid); return null; }
          return t;
        }
        validType(e.type, e.bid, true);
        if (e.type.k === "ref" && e.type.rv) { // static_cast<Foo&&>(x)
          const t = ex(e.of);
          if (t && t.k !== "raw" && !assignable(t, e.type.elem)) err(`${typeStr(t)} から ${typeStr(e.type)} への cast はできません`, e.bid);
          return e.type.elem;
        }
        const ft = e.of.k === "brace" ? exTo(e.of, e.type) : ex(e.of);
        if (e.how) { // dynamic_cast<Dog*>(p) など
          const a = ft && (ft.k === "ptr" ? ft : null), b = e.type.k === "ptr" ? e.type : null;
          if (e.how === "dynamic" && ft && ft.k !== "raw") {
            const x = a ? a.elem : ft, y = b ? b.elem : bare(e.type);
            if ((x.k !== "struct" || y.k !== "struct" || !!a !== !!b) && !(x.k === "raw" && y.k === "raw")) err(`dynamic_cast は、クラスのポインタ (または参照) どうしで使います (${typeStr(ft)} から ${typeStr(e.type)})`, e.bid);
            else if (x.k === "struct" && !lineage(x.id).some((id) => structs.get(id)?.extern || prog.funcs.some((f) => f.owner === id && (f.virtual || f.override || f.abstract)))) err(`dynamic_cast を使うには、「${typeStr(x)}」に virtual の関数が必要です`, e.bid);
          }
          return bare(e.type);
        }
        const rel = (x: Type, y: Type): boolean => (x.k === "ptr" && y.k === "ptr" && !x.smart && !y.smart && (!x.const || !!y.const) && x.elem.k === "struct" && y.elem.k === "struct" && (isSubclass(x.elem.id, y.elem.id) || isSubclass(y.elem.id, x.elem.id))) || (y.k === "ref" && x.k === "struct" && y.elem.k === "struct" && (isSubclass(x.id, y.elem.id) || isSubclass(y.elem.id, x.id)));
        if (ft && e.type.k === "bool" && boolish(ft)) return T.bool;
        if (ft && convTo(ft, bare(e.type), true)) return bare(e.type);
        if (ft && bare(e.type).k === "struct" && ctorConv(ft, bare(e.type) as Type & { k: "struct" }, true)) return bare(e.type);
        if (ft && (rel(ft, e.type) || (e.type.k !== "ptr" && !isArithmetic(e.type) && assignable(ft, e.type)))) return bare(e.type);
        if (ft && ft.k !== "raw" && e.type.k !== "raw" && !(typeEq(ft, e.type) || (isArithmetic(ft) && isArithmetic(e.type)) || (ft.k === "enum" && isIntegral(e.type)) || (isIntegral(ft) && e.type.k === "enum"))) {
          err(`${typeStr(ft)} から ${typeStr(e.type)} への cast はできません`, e.bid);
        }
        return e.type;
      }
      case "sizeof": {
        validType(e.type, e.bid);
        return T.int;
      }
      case "rawCppExpr": return { k: "raw" };
      case "deref": {
        const t = ex(e.of);
        if (!t) return null;
        if (t.k === "ptr" && t.smart === "weak") { err("weak_ptr の中身は、p.lock() で shared_ptr にしてから使います", e.bid); return null; }
        if (t.k === "opt") return t.elem;
        if (e.arrow && t.k === "struct") { // 自分で作った operator ->
          let r: Type | undefined = t;
          for (let i = 0; i < 9 && r?.k === "struct"; i++) r = findOperator("->", [r], [e.of])?.ret;
          const p = r && bare(r);
          if (p?.k === "ptr" && p.smart !== "weak") { e.ro = !!p.const; return p.elem; }
          err(p ? `operator -> は、ポインタを返すようにしてください (${typeStr(p)} を返しています)` : `「${typeStr(t)}」はポインタではないので、-> ではなく . を使います (operator -> を作ると使えます)`, e.bid);
          return null;
        }
        const own = findOperator("*", [t], [e.of]);
        if (own?.ret) { if (t.k === "struct") e.ro = own.ret.k === "ref" && !!own.ret.const; return bare(own.ret); }
        const to = t.k === "array" && !t.c ? undefined : pointee(t);
        if (!to) { err(`* はポインタにだけ使えます (${typeStr(t)} が渡されています)`, e.bid); return null; }
        return to;
      }
      case "addr": {
        const t = ex(e.of);
        if (!t) return null;
        if (e.of.k === "fnref") { const f = e.of as Expr & { k: "fnref" }; Object.assign(e as object, { k: "fnref", id: f.id }); return ex(e); } // &関数 は、関数の名前だけと同じ
        if (!isLvalue(e.of)) { err(`& は変数・項目・添字にだけ使えます`, e.bid); return null; }
        return { k: "ptr", elem: t, ...(isConstPlace(e.of) ? { const: true } : {}) };
      }
    }
  }

  // 「型(値, 値)」の形で作れるか (構造体以外)
  function checkMake(t: Type, args: Expr[], bid?: string) {
    const n = args.length;
    if (t.k === "raw") { args.forEach(argRaw); return; }
    if (!n) return;
    if (t.k === "list" || (t.k === "string" && n === 2)) {
      const elem = t.k === "list" ? t.elem : T.char;
      const a = args[0].k === "brace" ? null : inferT(args[0]);
      if (n === 2 && a && (isIter(a) || (a.k === "raw" && !isNullopt(a)))) { const b = inferT(args[1]); if (a.k !== "raw" && !(b && isIter(b) && typeEq(a, b) && assignable(pointee(a)!, elem))) err("始まりと終わりは、同じ入れ物のイテレータにしてください", bid); return; }
      if (n === 2) { passArg(args[0], { nm: "個数", type: T.int }, typeStr(t), bid); passArg(args[1], { nm: "値", type: elem }, typeStr(t), bid); return; }
      if (n === 1 && a && isIntegral(a)) return;
    }
    if (t.k === "set" || t.k === "queue" || t.k === "dict") {
      const a = inferT(args[0]);
      if (n === 2 && a && (isIter(a) || (a.k === "raw" && !isNullopt(a)))) {
        const b = inferT(args[1]), item = t.k === "dict" ? itemOf(t)! : t.elem;
        if (a.k !== "raw" && !(b && isIter(b) && typeEq(a, b) && assignable(pointee(a)!, item))) err(`始まりと終わりは、${typeStr(item)} の入った入れ物のイテレータにしてください`, bid);
        return;
      }
      if (t.k === "queue" && n === 1 && a?.k === "raw") return;
      if (n === 1 && a && t.by && typeEq(a, t.by)) return; // set<P, 並べ方> s(並べ方(…))
    }
    if ((t.k === "pair" || t.k === "tuple") && n > 1) { const tmp: Expr = { k: "arr", type: t, items: args, bid }; ex(tmp); return; }
    if (n > 1) { err(`${typeStr(t)} の最初の値は1つだけ書けます`, bid); args.forEach(inferT); return; }
    if (t.k === "ptr" && t.smart && args[0].k !== "nullptr") { const a = inferT(args[0]); if (a?.k === "ptr" && !a.smart && assignable(a, { ...t, smart: undefined })) return; } // unique_ptr<T>(new T)
    const v = exTo(args[0], t);
    if (args[0].k === "nullptr") { if (t.k !== "ptr") err(`nullptr は ${typeStr(t)} に入れられません`, bid); } else if (v && !assignable(v, t)) err(`${typeStr(v)} の値は ${typeStr(t)} に入れられません`, bid);
    else noCopy(args[0], v, bid);
  }
  function checkItems(items: Expr[], elem: Type, what: string) {
    for (const it of items) {
      const t = exTo(it, elem);
      if (it.k === "nullptr") { nullBad(it, elem, what); continue; }
      if (elem.k === "array" && elem.c && elem.elem.k === "char" && it.k === "lit" && t?.k === "string") { // char w[2][4] = {"abc", "de"}
        if (new TextEncoder().encode(String(it.value)).length >= elem.size) err(`"${it.value}" は ${typeStr(elem)} に入りません (文字数より1つ多く要ります)`, it.bid);
        continue;
      }
      if (elem.k === "array" && elem.c && it.k !== "arr") { err(`${what}の中の配列は、{ } で書いてください`, it.bid); continue; }
      if (t && !assignable(t, elem)) err(`${what}に ${typeStr(t)} は入れられません`, it.bid);
      if (!copyable(elem)) err(`${typeStr(elem)} は { } に並べて作れません。push_back(...) で1つずつ入れてください`, it.bid);
    }
  }
  function checkCallv(e: Expr & { k: "callv" }, bid?: string): Type | null | undefined {
    const t = ex(e.fn);
    if (!t) { e.args.forEach(inferT); return null; }
    if (t.k === "struct") {
      const ts = e.args.map(ex);
      if (ts.some((x) => !x)) return null;
      const f = findOperator("()", [t, ...(ts as Type[])], [e.fn, ...e.args]);
      if (f) return f.ret ? bare(f.ret) : undefined;
      err(`「${typeStr(t)}」に、引数 (${ts.map((x) => typeStr(x!)).join(", ")}) の operator ( ) がありません`, bid);
      return null;
    }
    if (t.k === "raw") { e.args.forEach(argRaw); return T.raw; }
    if (t.k !== "func") { err(`「${e.fn.nm ?? "この値"}」は関数ではないので、( ) で呼べません (${typeStr(t)} です)`, bid); e.args.forEach(inferT); return null; }
    if (e.args.length !== t.params.length) { err(`「${e.fn.nm ?? "関数"}」の引数は ${t.params.length} 個です (${e.args.length} 個渡されています)`, bid); return null; }
    e.args.forEach((a, i) => passArg(a, { nm: `${i + 1}番目`, type: t.params[i] }, `「${e.fn.nm ?? "関数"}」`, bid));
    return t.ret && bare(t.ret);
  }

  function isLvalue(e: Expr): boolean {
    if (isNullopt(e.ty)) return false;
    if (e.ty?.k === "raw" && ["rawx", "rawCppExpr", "callv", "cm"].includes(e.k)) return true; // 生の C++ の値は、g++ に任せる
    if (e.k === "sfield" || e.k === "asg") return true;
    if (e.k === "rawx") return e.ty?.k === "struct"; // cout など
    if (e.k === "op" && e.op === "cond") return !!e.args[1].ty && !!e.args[2].ty && typeEq(e.args[1].ty, e.args[2].ty) && isLvalue(e.args[1]) && isLvalue(e.args[2]);
    if (e.k === "op") return !!e.ty && isStream(e.ty); // cout << x の結果
    if (e.k === "generic") return e.name === "tie" || e.name === "getline";
    const lref = (r: Type | undefined) => r?.k === "ref" && !r.rv;
    if (e.k === "call") return lref(funcs.get(e.fn)?.ret); // 参照を返す関数
    if (e.k === "callv") return e.fn.ty?.k === "func" ? lref(e.fn.ty.ret) : e.fn.ty?.k === "struct" && prog.funcs.some((f) => f.op === "()" && f.owner === (e.fn.ty as { id: Id }).id && f.ret?.k === "ref");
    if (e.k === "cm") return ["at", "front", "back", "top", "value"].includes(e.name) ? isLvalue(e.of) : false;
    if (e.k === "cast") return lref(e.type);
    if (e.k === "tget") return isLvalue(e.of);
    if (e.k === "incdec") return e.prefix;
    if (e.k === "var") return true;
    if (e.k === "field") return isLvalue(e.of);
    if (e.k === "index") return e.of.ty?.k === "ptr" || e.of.ty?.k === "iter" || isLvalue(e.of) || (e.of.ty?.k === "struct" && prog.funcs.some((f) => f.op === "[]" && f.owner === (e.of.ty as { id: Id }).id && f.ret?.k === "ref"));
    if (e.k === "deref") return true;
    return false;
  }

  // ---- 文 ----
  let curRet: Type | undefined;
  let inferRet: { set: boolean; t?: Type; dt?: boolean } | null = null; // 戻り値の型を書いていないラムダ。最初の return で決める
  let noWait: string | null = null; // 「次のフレームまで待つ」を使えない場所の名前
  let loopDepth = 0;
  let switchDepth = 0;

  function block(ss: Stmt[], newScope = true) {
    if (newScope) scopes.push(new Map());
    ss.forEach((s, i) => {
      if (i > 0 && isTerm(ss[i - 1]) && !(i > 1 && isTerm(ss[i - 2])) && !hasLabel([s])) warn("ここには到達できません (直前で return / break / continue / throw / goto しています)", s.bid);
      st(s);
    });
    if (newScope) scopes.pop();
  }

  // 実行する前に決まりそうな式か (答えは g++ に任せる)
  const constish = (e: Expr): boolean => e.k === "op" ? e.args.every(constish) : ["lit", "con", "req", "sizeof", "rawCppExpr", "fold", "enumVal", "sfield"].includes(e.k) || (e.k === "var" && !!lookup(e.id)?.readonly) || (e.k === "rawx" && !e.args);
  function needBool(e: Expr, what: string) {
    const t = ex(e);
    if (t && !boolish(t)) err(`${what}は bool に変換できる型が必要です (${typeStr(t)} が渡されています)`, e.bid);
  }

  // goto と、飛び先の「名前:」を調べる。C++ と同じく、変数の宣言を飛び越したり、くり返しや try の中へ外から入ったりはできない
  function checkGotos(body: Stmt[]) {
    interface Wall { msg: string }
    const labels = new Map<string, { walls: Wall[]; s: Stmt & { k: "label" } }>(), gotos: { walls: Wall[]; s: Stmt & { k: "goto" } }[] = [];
    const run = (ss: Stmt[], start: Wall[]) => {
      let walls = start;
      const into = (b: Stmt[], what: string) => run(b, [...walls, { msg: `${what}の中へは、外から入れません` }]);
      for (const s of ss) switch (s.k) {
        case "label":
          if (labels.has(s.nm)) err(`goto の飛び先「${s.nm}:」が、同じ関数の中に2つあります`, s.bid);
          else labels.set(s.nm, { walls, s });
          break;
        case "goto": gotos.push({ walls, s }); break;
        case "decl": if (!s.static && !(s.uninit && trivial(s.type) && s.type.k !== "struct")) walls = [...walls, { msg: `変数「${s.nm}」の宣言を飛び越してしまいます。変数を先に作っておくか、{ } で囲んでください` }]; break;
        case "lambda": walls = [...walls, { msg: `ラムダ「${s.nm}」を作る所を飛び越してしまいます` }]; break;
        case "bind": walls = [...walls, { msg: `変数「${s.ids[0]?.nm}」の宣言を飛び越してしまいます。変数を先に作っておくか、{ } で囲んでください` }]; break;
        case "defer": walls = [...walls, { msg: "defer を飛び越してしまいます" }]; checkGotos(s.body); break;
        case "if": run(s.then, walls); run(s.else ?? [], walls); break;
        case "switch": s.cases.forEach((c) => run(c.body, walls)); break;
        case "while": case "doWhile": case "forever": case "scope": run(s.body, walls); break;
        case "repeat": case "for": case "forEach": case "forEachKV": into(s.body, "くり返し"); break;
        case "try": into(s.body, "try "); s.catches.forEach((c) => into(c.body, "catch ")); break;
      }
    };
    run(body, []);
    const used = new Set<string>();
    for (const g of gotos) {
      const l = labels.get(g.s.to);
      if (!l) { err(`goto の飛び先「${g.s.to}:」が、この関数の中にありません${labels.size ? `。あるのは ${[...labels.keys()].map((n) => `「${n}」`).join("")} です` : ""}`, g.s.bid); continue; }
      used.add(g.s.to);
      const w = l.walls.find((x) => !g.walls.includes(x));
      if (w) err(`goto で「${g.s.to}:」へは飛べません。${w.msg}`, g.s.bid);
    }
    for (const [n, l] of labels) if (!used.has(n)) { l.s.unused = true; warn(`「${n}:」へ飛ぶ goto がありません`, l.s.bid); }
  }

  let inDefer = 0, catching = 0;
  const tries: { type?: Type }[][] = []; // 今いる try の catch
  let everyTry: { type?: Type }[][] | undefined; // プログラムの中の、全部の try の catch
  const allTries = () => {
    if (everyTry) return everyTry;
    const out: { type?: Type }[][] = [], walk = (x: unknown): void => {
      if (Array.isArray(x)) { x.forEach(walk); return; }
      if (!x || typeof x !== "object") return;
      if ((x as Stmt).k === "try") out.push((x as Stmt & { k: "try" }).catches);
      for (const [k, v] of Object.entries(x)) if (k !== "ty" && k !== "type") walk(v);
    };
    walk(prog.funcs); walk(prog.handlers); walk(prog.globals);
    return (everyTry = out);
  };
  // 構造体の項目を ( ) で作る。コンストラクタがなければ、値を順に入れる
  function checkCtorArgs2(id: Id, args: Expr[], bid?: string) {
    if (ctorsOf(id).length || !args.length || (args.length === 1 && isSubStruct(inferT(args[0]), id))) checkCtorArgs(id, args, bid);
    else { const tmp: Expr = { k: "structInit", id, fields: args, bid }; ex(tmp); }
  }
  const isSubStruct = (t: Type | null, id: Id) => t?.k === "struct" && isSubclass(t.id, id);
  // この関数 (ラムダ) の中で作った変数か。return すると、コピーではなく移される
  const ownLocal = (id: Id) => { const l = lookupAt(id); return !!l && (!l.v.ref || !!l.v.rv) && !l.v.readonly && l.at >= Math.max(1, lambdas[lambdas.length - 1]?.base ?? 1); };
  // auto [a, b] で分けたときの、それぞれの型
  function partsOf(t: Type): Type[] | null {
    if (t.k === "raw") return [];
    if (t.k === "pair") return [t.a, t.b];
    if (t.k === "tuple") return t.items;
    if (t.k === "array") return Array<Type>(t.size).fill(t.elem);
    if (t.k === "struct") { const s = structs.get(t.id); return s && !s.extern && !s.union && !s.fields.some((f) => f.un) && !s.bases?.length && s.fields.every((f) => f.static || canAccess(f, t.id)) ? s.fields.filter((f) => !f.static).map((f) => bare(f.type)) : null; }
    return null;
  }
  const withNoWait = (where: string, f: () => void) => { const old = noWait; noWait = where; f(); noWait = old; };
  // 型の分からない変数。使われても「未宣言」のエラーを重ねて出さないために登録する
  // begin() と end() を自分で作ったクラスの範囲 for。取り出す中身の型を返す
  function ownRange(s: Stmt & { k: "forEach" }, t: Type & { k: "struct" }): { elem: Type; ref: boolean; ro: boolean } | null | undefined {
    if (!["begin", "end"].every((n) => lineage(t.id).some((c) => methodsNamed(c, n).length))) return undefined;
    const calls = ["begin", "end"].map((nm): Expr => ({ k: "call", fn: ".", nm, args: [s.list], bid: s.bid } as Expr));
    const [from, to] = calls.map((c) => ex(c));
    if (!from || !to) return null;
    s.own = calls;
    if (from.k === "raw") return { elem: T.raw, ref: true, ro: false };
    const bad = (m: string) => { err(`「${typeStr(t)}」の範囲 for: begin() が返す ${typeStr(from)} ${m}`, s.bid); return null; };
    const at: Expr = { k: "var", id: `${s.id}_at`, nm: "begin()", bid: s.bid };
    pushHeader();
    declare(at.id, "begin()", from, s.bid);
    try {
      ex(at);
      if (isIter(from)) {
        if (!isIter(to)) return bad(`と、end() が返す ${typeStr(to)} は、比べられません`);
        const d: Expr = { k: "deref", of: at, bid: s.bid }, elem = ex(d);
        return elem && { elem, ref: true, ro: isConstPlace(d) };
      }
      if (from.k !== "struct") return bad("は、* と ++ で 1 つずつ進められません");
      if (!findOperator("!=", [from, to]) && !findOperator("==", [from, to]) && !findOperator("==", [to, from])) return bad("に、end() と比べる operator != がありません");
      if (!findOperator("++", [from], [at])) return bad("に、次へ進む operator ++ がありません");
      const r = findOperator("*", [from], [at])?.ret;
      return r ? { elem: bare(r), ref: r.k === "ref", ro: r.k !== "ref" || !!r.const } : bad("に、中身を取り出す operator * がありません");
    } finally { scopes.pop(); }
  }
  function quietDeclare(id: Id, name: string) { useId(id, `変数「${name}」`); unknownVars.add(id); }
  const unknownVars = new Set<Id>();
  const plainT = (t: Type): Type => { const { alias: _a, pk: _p, ...p } = t; return p as Type; };
  let inPar = false; // 並列の for の中

  // ラムダの中身を調べて、関数としての型を返す
  function inLambda(s: { capture: string; capInit?: CapInit[]; params: Param[]; ret?: Type; inferRet?: boolean; mut?: boolean; body: Stmt[] }, bid?: string): Type {
    const ctx: LambdaCtx = { base: scopes.length, mut: s.mut, byRef: new Set(), byVal: new Set() };
    for (const raw of s.capture.split(",").map((x) => x.trim()).filter(Boolean)) {
      if (raw === "&" || raw === "=") { ctx.all = raw; continue; }
      const m = /^([&*]?)\s*(.*)#(\w+)$/.exec(raw);
      if (!m || !lookup(m[3])) { err(`[ ] の中の「${raw.replace(/#\w+/, "")}」は使えません (&、=、変数名、&変数名 を , で区切って書きます)`, bid); continue; }
      (m[1] === "&" ? ctx.byRef : ctx.byVal).add(m[3]);
    }
    const saved = { curRet, inferRet, loopDepth, switchDepth, inDefer };
    const oldNoWait = noWait;
    loopDepth = switchDepth = inDefer = 0;
    curRet = s.ret;
    inferRet = s.inferRet ? { set: false } : null;
    if (s.ret) validType(s.ret, bid, true);
    const inits = (s.capInit ?? []).map((c) => { // [p = std::move(p)]
      const t = ex(c.e);
      if (c.e.k === "nullptr" || c.e.k === "brace") err(`[ ] の「${c.nm} =」の値から、型が決まりません`, bid);
      if (t && c.ref) { if (!isLvalue(c.e)) err(`[ ] の「&${c.nm} =」には、変数を書いてください`, bid); } else noCopy(c.e, t, bid);
      return { c, t: t ? decay(plainT(t)) : null, ro: c.ref ? isConstPlace(c.e) : !s.mut };
    });
    scopes.push(new Map());
    lambdas.push(ctx);
    for (const { c, t, ro } of inits) if (t) declare(c.id, c.nm, c.ref ? { k: "ref", elem: t } : t, bid, ro); else quietDeclare(c.id, c.nm);
    for (const p of s.params) {
      validType(p.type, bid, true);
      if (p.def) err("ラムダの引数には、デフォルト値を付けられません", bid);
      declare(p.id, p.nm, p.type, bid, p.const);
    }
    withNoWait("ラムダ", () => block(s.body, false));
    checkGotos(s.body);
    lambdas.pop();
    scopes.pop();
    if (inferRet) s.ret = (inferRet as { t?: Type }).t;
    if (s.ret && !alwaysReturns(s.body)) err("このラムダは、戻り値を返さずに終わる経路があります", bid);
    ({ curRet, inferRet, loopDepth, switchDepth, inDefer } = saved);
    noWait = oldNoWait;
    return { k: "func", params: s.params.map((p) => p.type), ret: s.ret, lam: true, ...(inits.some(({ c, t }) => t && !c.ref && !copyable(t)) ? { mo: true } : {}) };
  }
  // decltype(auto) で返すときの型。参照は参照のまま
  function exactT(e: Expr, t: Type): Type {
    const v = e.k === "var" ? lookup(e.id) : undefined;
    if (t.k === "raw" || (v && !v.ref)) return t;
    if (isLvalue(e) && !v?.rv) return { k: "ref", elem: t, ...(isConstPlace(e) ? { const: true } : {}) };
    return v?.rv || isXvalue(e) ? { k: "ref", elem: t, rv: true } : t;
  }
  // 型に auto が入っている変数 (auto& x = y) の型を、最初の値から決める
  function resolveAuto(t: Type, init: Expr | undefined, bid?: string): Type | null {
    if (!hasAuto(t)) return t;
    if (!init) { err("auto 変数には初期値が必要です", bid); return null; }
    const it = init.k === "nullptr" ? null : ex(init);
    if (it && t.k === "ref" && t.rv) { // auto&& x = 値。変数なら & に、計算した値なら && になる
      const elem = fillAuto(t.elem, plainT(it));
      return isLvalue(init) && !t.const ? { k: "ref", elem, ...(isConstPlace(init) ? { const: true } : {}), as: { t: "auto", s: "auto&&" } } : { ...t, elem };
    }
    return it ? fillAuto(t, plainT(it)) : null;
  }

  function st(s: Stmt): void {
    switch (s.k) {
      case "scope": block(s.body); break;
      case "bind": {
        const t = ex(s.value);
        const bad = () => s.ids.forEach((v) => quietDeclare(v.id, v.nm));
        if (!t) { bad(); break; }
        const parts = partsOf(t);
        if (!parts) { err(`auto [ ] で分けられるのは、pair・tuple・配列・構造体です (${typeStr(t)} が渡されています)`, s.bid); bad(); break; }
        if (t.k !== "raw" && parts.length !== s.ids.length) { err(`${typeStr(t)} の中身は ${parts.length} 個なので、名前も ${parts.length} 個にしてください`, s.bid); bad(); break; }
        if (s.ref && !s.rv && !isLvalue(s.value)) err("auto& [ ] には、変数を渡してください", s.bid);
        if (!s.ref) noCopy(s.value, t, s.bid);
        s.ids.forEach((v, i) => declare(v.id, v.nm, parts[i] ?? T.raw, s.bid, s.ref && isConstPlace(s.value)));
        break;
      }
      case "decl": {
        if (!s.auto && hasAuto(s.type)) {
          const rt = resolveAuto(s.type, s.init, s.bid);
          if (!rt) { if (s.init?.k === "nullptr") err("nullptr だけでは auto の型が決まりません。「型* 名前 = nullptr」と書いてください", s.bid); quietDeclare(s.id, s.nm ?? s.id); break; }
          s.type = rt;
          if (s.type.k === "ref" && !s.type.const && s.init && isConstPlace(s.init)) s.type = { ...s.type, const: true }; // auto& は const も引きつぐ
          if (s.type.k !== "ref") s.type = plainT(s.type);
        }
        if (s.auto) {
          if (!s.init) { err("auto 変数には初期値が必要です", s.bid); break; }
          if (s.init.k === "nullptr") { err("nullptr だけでは auto の型が決まりません。「型* 名前 = nullptr」と書いてください", s.bid); quietDeclare(s.id, s.nm ?? s.id); break; }
          const it = ex(s.init);
          if (!it) { quietDeclare(s.id, s.nm ?? s.id); break; }
          s.type = plainT(it);
          if (s.init.k === "generic" && s.init.name === "tie") s.type = plainT(it);
          if (it.k === "array" && it.c) s.type = { k: "ptr", elem: it.elem };
        }
        autoType = !!s.auto || !!(s.type as Type).alias;
        if ((s.type as Type).k !== "raw" || !s.auto) validType(s.type, s.bid, true);
        autoType = false;
        if (s.const && s.type.k === "ref") s.type = { ...s.type, const: true };
        if (s.init && bare(s.type).k === "ptr" && !s.auto) nullBad(s.init, s.type, `変数「${s.nm}」`);
        const early = s.type.k === "func" && !s.auto && s.init?.k === "lam"; // 再帰するラムダは、自分の名前を中で使える
        if (early) declare(s.id, s.nm ?? s.id, s.type, s.bid, s.const);
        const hasCtor = s.type.k === "struct" && ctorsOf(s.type.id).length > 0;
        if (s.const && !s.init && !s.ctorArgs && !hasCtor && (s.type as Type).k !== "raw" && !(s.type.k === "struct" && structs.get(s.type.id)?.fields.every((f) => f.init || f.static))) err(`const 変数「${s.nm ?? s.id}」は宣言時に初期化が必要です`, s.bid);
        if (s.type.k === "ref" && !s.init) err(`参照「${s.nm ?? s.id}」は、宣言するときに相手の変数が必要です (ref は宣言時に初期化が必要です)`, s.bid);
        if (s.init && s.type.k === "ref" && s.type.rv) checkRvBind(s.init, exTo(s.init, s.type.elem), s.type, `「${s.nm}」`, s.bid);
        else if (s.init && s.type.k === "ref" && !s.type.const) checkRefBind(s.init, exTo(s.init, s.type.elem), s.type.elem, s.bid);
        else if (s.init) {
          const to = bare(s.type);
          const t = s.auto || (to.alias === "auto" && s.init.ty) ? s.init.ty ?? null : exTo(s.init, to);
          if (to.k === "array" && to.c && t && s.init.k !== "arr" && !s.auto) { // int b[3] = a は書けない。char s[] = "abc" だけは書ける
            if (!(to.elem.k === "char" && s.init.k === "lit" && t.k === "string")) err("C の配列は、{ 1, 2, 3 } の形でだけ最初の値を入れられます (コピーしたいときは array<型, 大きさ> か vector を使ってください)", s.bid);
            else if (new TextEncoder().encode(String(s.init.value)).length + 1 > to.size) err(`"${s.init.value}" を入れるには、大きさが ${new TextEncoder().encode(String(s.init.value)).length + 1} 以上必要です (最後に終わりの印が1つ入ります)`, s.bid);
          } else if (to.k === "ptr" && isCstr(to) && to.const && s.init.k === "lit" && t?.k === "string") { /* const char* s = "abc" */ }
          else if (!t && s.init.k === "nullptr" && to.k !== "ptr") err(`nullptr は ${typeStr(to)} の変数「${s.nm}」に入れられません (ポインタだけです)`, s.bid);
          else if (t && !assignable(t, to)) err(`${typeStr(t)} の値は ${typeStr(s.type)} の変数「${s.nm}」に入れられません${s.init.k === "addr" || to.k !== "ptr" ? "" : t.k !== "ptr" && isLvalue(s.init) ? " (ポインタには &変数 を入れます)" : ""}`, s.bid);
          if (s.type.k !== "ref") noCopy(s.init, t, s.bid);
        } else if (s.ctorArgs || hasCtor) {
          // コンストラクタ: 「クラス名__ctor」という this 付きの関数
          if (s.type.k === "struct") {
            checkCtorArgs(s.type.id, s.ctorArgs ?? [], s.bid);
            if (!hasCtor && !s.ctorArgs?.length) s.ctorArgs = undefined;
          } else if (!s.ctorArgs!.length) s.ctorArgs = undefined;
          else if (s.ctorArgs!.length === 1 && (isArithmetic(s.type) || ["string", "enum"].includes(s.type.k) || (s.type.k === "ptr" && !s.type.smart))) { s.init = s.ctorArgs![0]; s.ctorArgs = undefined; const t = exTo(s.init, s.type); if (t && !assignable(t, s.type)) err(`${typeStr(t)} の値は ${typeStr(s.type)} の変数「${s.nm}」に入れられません`, s.bid); }
          else if (s.type.k === "array") err(`${typeStr(s.type)} は ( ) で作れません。{ } で値を並べてください`, s.bid);
          else checkMake(s.type, s.ctorArgs!, s.bid);
        }
        if (!early) declare(s.id, s.nm ?? s.id, s.type, s.bid, s.const);
        if (s.auto && s.type.k === "func" && s.type.lam && s.init?.k !== "fnref") lookup(s.id)!.lambda = true;
        break;
      }
      case "assign": {
        const tt = ex(s.target);
        if (s.target.k === "generic" && s.target.name === "tie") { // tie(a, b) = f()
          const vt = tt && exTo(s.value, tt);
          if (s.target.args.some(isConstPlace)) err("const の変数は tie() で変えられません", s.bid);
          const two = tt?.k === "pair" && vt?.k === "tuple" && vt.items.length === 2 && assignable(vt.items[0], tt.a) && assignable(vt.items[1], tt.b); // 2 つの tuple も受け取れる
          if (tt && vt && !two && !assignable(vt, tt)) err(`${typeStr(vt)} の値は、この tie に入れられません`, s.bid);
          break;
        }
        const own0 = tt && !s.op ? findOperator("=", [tt, inferT(s.value) ?? T.raw], [s.target, s.value]) : undefined;
        const own1 = own0?.tparams && typeEq(inferT(s.value) ?? T.raw, tt!) ? undefined : own0; // 同じ型どうしは、template ではなく、いつもの代入になる
        if (own1?.tparams && s.value.k !== "brace") { if (isConstPlace(s.target)) err("const 変数には代入できません", s.bid); break; }
        if (own1 && tt && s.value.k !== "brace") {
          const vt = inferT(s.value), fs = prog.funcs.filter((f) => f.op === "=" && !f.tparams && refOk(f, s.target) && f.params.length === 2 && typeEq(bare(f.params[0].type), bare(own1.params[0].type)) && (!vt || assignable(vt, bare(f.params[1].type))));
          const f = pickOverload(fs, [s.target, s.value], 0) ?? own1;
          if (isConstPlace(s.target)) err("const 変数には代入できません", s.bid);
          else if (vt && typeEq(vt, tt) && selfParam(f, (tt as { id: Id }).id)) noCopy(s.value, vt, s.bid, true);
          else { deleted(f, "この operator = ", s.bid); passArg(s.value, f.params[1], "operator = ", s.bid); }
          break;
        }
        if (s.op && tt && s.value.k === "brace" && canOwn(tt)) { // bag += {1, 2}。演算子の右の引数の型にする
          const sym = `${OP_SYM[s.op]}=`, to = prog.funcs.filter((f) => f.op === sym && !f.tparams && f.params.length === 2 && f.params[0].type.k === "ref" && assignable(tt, bare(f.params[0].type)));
          if (to.length === 1) exTo(s.value, bare(to[0].params[1].type));
        }
        const vt = tt && !s.op ? exTo(s.value, tt) : inferT(s.value) ?? null;
        if (tt?.k === "pair" && tt.mapEl) { err("辞書の中身は、まとめて代入できません (キーは変えられないため)。値だけを ->second に入れてください", s.bid); break; }
        if (tt?.k === "array" && tt.c) { err("C の配列には、まとめて代入できません (1つずつ入れるか、array<型, 大きさ> か vector を使ってください)", s.bid); break; }
        if (tt?.k === "raw") { if (isNullopt(tt)) err("nullopt には代入できません", s.bid); break; }
        if (tt?.k === "opt" && s.value.k === "brace") break;
        if (!isLvalue(s.target)) err("代入先にできない式です (変数・項目・添字・*ポインタ だけが代入先になれます)", s.bid);
        if (s.target.k === "var" && lookup(s.target.id)?.lambda) err("ラムダの変数には、別の関数を入れ直せません。型が function<…> の変数を使ってください", s.bid);
        else if (isConstPlace(s.target)) err("const 変数には代入できません", s.bid);
        if (s.target.k === "index") {
          const ot = s.target.of.ty;
          if (ot && ot.k === "bytes") err(`${typeStr(ot)} の要素には代入できません`, s.bid);
        }
        if (s.target.k === "deref") {
          const dt = s.target.of.ty;
          if (dt && !["ptr", "iter", "opt", "raw", "array", "struct"].includes(dt.k)) err(`* はポインタにだけ代入できます (${typeStr(dt)} が渡されています)`, s.bid);
        }
        if (s.value.k === "nullptr") {
          if (!tt || tt.k !== "ptr" || tt.smart === "weak") err(`nullptr はポインタ型にしか代入できません${tt?.k === "ptr" ? ` (weak_ptr は .reset() で空にします)` : ""}`, s.bid);
        } else if (tt && vt) {
          if (s.op && canOwn(tt)) {
            const own = findOperator(`${OP_SYM[s.op]}=`, [tt, vt], [s.target, s.value]);
            if (own && (tt.k !== "string" || typeEq(bare(own.params[1].type), vt))) { // string には、もとからの += がある
              s.own = true; if (!isMethod(own) && own.params[0].type.k !== "ref") err(`operator ${own.op} の左の引数は & (参照) にしてください`, own.bid); break; }
          }
          if (s.post && findOperator(s.op === "add" ? "++" : "--", [tt, T.int])) break;
          delete s.post;
          if (s.incdec && findOperator(s.op === "add" ? "++" : "--", [tt])) break;
          if (s.incdec && isIter(tt)) break;
          if (s.op && isStream(tt)) break;
          if (s.incdec && !(isArithmetic(tt) && tt.k !== "bool")) { err(`${s.op === "add" ? "++" : "--"} は ${typeStr(tt)} には使えません`, s.bid); break; }
          if (s.op === "add" && tt.k === "string" && s.value.k === "rawx" && /^std::to(upper|lower)$/.test(s.value.name)) break; // t += toupper(c) は、1 文字を足す
          const rt = s.op ? opType(s.op, [tt, vt], s.bid) : vt;
          if (!s.op) noCopy(s.value, vt, s.bid, true);
          if (!s.op && tt.k === "ptr" && isCstr(tt) && tt.const && s.value.k === "lit" && vt.k === "string") break;
          if (rt && !assignable(rt, tt)) {
            const hint = rt.k === "double" && tt.k === "int" ? " (暗黙の型変換は int → double だけです)" : "";
            err(`${typeStr(rt)} の値は ${typeStr(tt)} の代入先に入れられません${hint}`, s.bid);
          }
        }
        break;
      }
      case "if":
        needBool(s.cond, "if の条件");
        if (s.ct && !s.gone) {
          const v = cval(s.cond);
          if (v === null && s.cond.k !== "rawx" && !constish(s.cond)) err("if constexpr の条件には、実行する前に決まる値 (sizeof... や concept、template の N など) を書いてください", s.cond.bid ?? s.bid);
          if (v !== null && inTmpl) { s.gone = v ? "else" : "then"; if (v) { if (s.else) s.else = []; } else s.then = []; } // 当てはまらないほうは、C++ でも調べない
        }
        block(s.then);
        if (s.else) block(s.else);
        break;
      case "switch": {
        const st0 = ex(s.value), switchType = (st0 && arithConv(st0)) ?? st0;
        if (switchType && switchType.k !== "raw" && !isIntegral(switchType) && switchType.k !== "enum") err(`switch の値は整数型が必要です (${typeStr(switchType)} が渡されています)`, s.bid);
        let hasDefault = false;
        const literalCases = new Set<string>();
        switchDepth++;
        for (const c of s.cases) {
          if (!c.value) {
            if (hasDefault) err("switch に default は1つだけ置けます", c.bid);
            hasDefault = true;
          } else {
            const caseType = ex(c.value);
            if (switchType?.k === "enum" || caseType?.k === "enum") {
              if (!caseType || !switchType || !typeEq(caseType, switchType) || c.value.k !== "enumVal") err("case には switch と同じ enum の値を書いてください", c.bid);
              else if (literalCases.has(c.value.member)) err(`case の値 ${c.value.member} が重複しています`, c.bid);
              else literalCases.add(c.value.member);
            }
            else if (caseType && caseType.k !== "raw" && !isIntegral(caseType)) err(`case の値は整数型が必要です (${typeStr(caseType)} が渡されています)`, c.bid);
            else if (caseType?.k !== "raw" && !isIntegralConstant(c.value)) err("case の値には整数の定数式が必要です", c.bid);
            if (c.value.k === "lit" && isIntegral(c.value.type)) {
              const key = String(c.value.value);
              if (literalCases.has(key)) err(`case の値 ${key} が重複しています`, c.bid);
              literalCases.add(key);
            }
          }
          block(c.body);
          const last = c.body[c.body.length - 1];
          if (c !== s.cases[s.cases.length - 1] && last && !isTerm(last) && !alwaysReturns(c.body)) warn("この case は break で終わっていないので、次の case も続けて実行されます (C++ の動き)", c.bid);
        }
        switchDepth--;
        break;
      }
      case "while":
        needBool(s.cond, "while の条件");
        loopDepth++;
        block(s.body);
        loopDepth--;
        break;
      case "doWhile":
        loopDepth++;
        block(s.body);
        loopDepth--;
        needBool(s.cond, "do ... while の条件");
        break;
      case "try":
        tries.push(s.catches);
        block(s.body);
        tries.pop();
        for (const [i, c] of s.catches.entries()) {
          if (!c.type && i < s.catches.length - 1) err("catch (...) は、最後に置いてください", s.catches[i + 1].bid);
          pushHeader();
          if (c.type) {
            validType(c.type, c.bid, true);
            const ct = bare(c.type);
            const up = s.catches.slice(0, i).find((d) => d.type && ct.k === "struct" && bare(d.type).k === "struct" && isSubclass(ct.id, (bare(d.type) as { id: Id }).id));
            if (up) warn(`この catch には来ません (上の catch (${typeStr(up.type!)}) が先に受け取ります)。上下を入れかえてください`, c.bid);
            declare(c.id!, c.nm ?? c.id!, c.type, c.bid);
          }
          catching++;
          withNoWait("catch", () => block(c.body));
          catching--;
          scopes.pop();
        }
        break;
      case "throw": {
        if (!s.value) { if (!catching) err("値のない throw (投げ直し) は、catch の中だけで使えます", s.bid); break; }
        const t = ex(s.value);
        // throw "文字" は、catch (string e) で受けられるように string で投げる。catch (const char* e) で受けているなら、本物と同じ const char* にする
        if (s.value.k === "lit" && t?.k === "string" && s.raw === undefined) {
          const has = (cs: { type?: Type }[], f: (x: Type) => boolean) => cs.some((c) => c.type && f(bare(c.type)));
          const only = (cs: { type?: Type }[]) => has(cs, (x) => x.k === "string") && !has(cs, isCstr); // string でだけ受ける try
          const near = [...tries].reverse().find((cs) => has(cs, isCstr) || only(cs)); // ここを囲む try。なければ、どこで受けるか分からないので、全部の try から決める
          s.raw = near ? !only(near) : allTries().some((cs) => has(cs, isCstr)) && !allTries().some(only);
        }
        if (t && !copyable(t)) err(`throw では、コピーできる値を投げてください (${typeStr(t)} が渡されています)`, s.bid);
        break;
      }
      case "defer": {
        const saved = { curRet, inferRet, loopDepth, switchDepth };
        loopDepth = switchDepth = 0;
        inDefer++;
        withNoWait("defer", () => block(s.body));
        inDefer--;
        ({ curRet, inferRet, loopDepth, switchDepth } = saved);
        break;
      }
      case "rawCpp": case "comment": case "goto": case "label": break;
      case "lambda": {
        declare(s.id, s.nm ?? s.id, inLambda(s, s.bid), s.bid, true);
        lookup(s.id)!.lambda = true;
        break;
      }
      case "expr": {
        if (s.e.k === "generic") {
          const r = checkGeneric(s.e, s.bid);
          if (r && !(s.e.it ? ALGOS : GENERICS)[s.e.name].loose) warn(`${s.e.name}() の結果が使われていません (元の値は変わりません)`, s.bid);
        } else if (s.e.k === "cm") checkCm(s.e, s.bid);
        else if (s.e.k === "callv") checkCallv(s.e, s.bid);
        else {
          voidOk = s.e; // f<int>(x); のように、値を返さない関数を呼ぶ文
          ex(s.e);
          voidOk = undefined;
          if (s.e.k === "builtin" && BUILTINS[s.e.name]?.ret) warn(`${s.e.name}() の結果が使われていません`, s.bid);
        }
        break;
      }
      case "delete": {
        const t = ex(s.ptr);
        if (t && (t.k !== "ptr" || t.smart)) err(t.k === "ptr" ? "unique_ptr / shared_ptr は自動で消えるので、delete しません" : `delete できるのは、new で作ったポインタです (${typeStr(t)} が渡されています)`, s.bid);
        break;
      }
      case "forEachKV": {
        const t = ex(s.list);
        const el = itemOf(t), parts = el && partsOf(el);
        if (t && t.k !== "raw" && el?.k !== "raw" && parts?.length !== 2) err(`この for は、辞書か、pair のリストに使います (${typeStr(t)} が渡されています)`, s.bid);
        pushHeader();
        if (t && el && (parts?.length === 2 || t.k === "raw" || el.k === "raw")) {
          if (s.copy && el.k !== "raw" && !copyable(el)) err(`${typeStr(el)} はコピーできないので、auto& [ ] と書いてください`, s.bid);
          const ro = !s.copy && (isConstPlace(s.list) || !isLvalue(s.list) || t.k === "set");
          declare(s.keyId, s.keyNm ?? s.keyId, parts?.[0] ?? T.raw, s.bid, ro || t.k === "dict"); // キーは、いつも変えられない
          declare(s.id, s.nm ?? s.id, parts?.[1] ?? T.raw, s.bid, ro);
        } else { quietDeclare(s.keyId, s.keyNm ?? s.keyId); quietDeclare(s.id, s.nm ?? s.id); }
        loopDepth++;
        block(s.body);
        loopDepth--;
        scopes.pop();
        break;
      }
      case "assert": {
        needBool(s.cond, `${s.st ? "static_" : ""}assert の条件`);
        if (s.st) {
          const v = cval(s.cond);
          if (s.msg && !(s.msg.k === "lit" && typeof s.msg.value === "string")) err("static_assert のメッセージは \"...\" の文字だけです", s.bid);
          if (v === null && s.cond.k !== "rawx" && !constish(s.cond)) err("static_assert の条件には、実行する前に決まる値 (sizeof や concept、template の N など) を書いてください", s.bid);
          if (v !== null && !v) err(`static_assert の条件が成り立ちません${s.msg?.k === "lit" && s.msg.value ? `: ${s.msg.value}` : ""}`, s.bid);
          break;
        }
        if (s.msg) {
          const mt = ex(s.msg);
          if (mt && mt.k !== "string") err(`assert のメッセージは string である必要があります (${typeStr(mt)} が渡されています)`, s.bid);
        }
        break;
      }
      case "repeat": {
        const t = ex(s.count);
        if (t && (!isIntegral(t) || t.k === "bool")) err(`繰り返す回数は int が必要です (${typeStr(t)} が渡されています)`, s.bid);
        loopDepth++;
        block(s.body);
        loopDepth--;
        break;
      }
      case "forEach": {
        if (s.vt && isCstr(s.vt) && s.list.k === "brace" && s.list.items.every((x) => x.k === "lit" && x.type.k === "string")) Object.assign(s.list as object, { k: "list", elem: T.cstr }); // for (const char* s : {"a", "b"})
        const t = ex(s.list), mine = t?.k === "struct" ? ownRange(s, t) : undefined, item = mine?.elem ?? itemOf(t);
        if (s.vt && !(t && item && validType(s.vt, s.bid, true))) s.vt = undefined;
        if (s.vt && t) { // 変数の前に書いた型
          const it = item!, vt = s.vt;
          if (it.k === "raw") s.mode = s.mode && !s.vc ? s.mode : undefined;
          else if (typeEq(bare(vt), bare(it)) || hasAuto(vt)) s.vt = undefined;
          else if (s.mode === "ref" && vt.k === "struct" && it.k === "struct" && isSubclass(it.id, vt.id)) s.vt = undefined; // 親クラスの参照
          else if (!assignable(it, vt)) { err(`取り出した ${typeStr(it)} は、${typeStr(vt)} の変数「${s.nm ?? "x"}」に入れられません`, s.bid); s.vt = undefined; }
          else if (s.mode === "ref" && !s.vc) { err(`中身は ${typeStr(it)} なので、${typeStr(vt)}& では受けられません。「auto& ${s.nm ?? "x"}」にするか、& を外してください`, s.bid); s.vt = undefined; }
          else {
            s.mode = undefined;
            if (s.par) { // 手分けするときは、一度受けてから入れ直す
              const id = `${s.id}_e`, nm = `${s.nm ?? "x"}_e`;
              s.body.unshift({ k: "decl", id: s.id, nm: s.nm, type: vt, init: { k: "var", id, bid: s.bid }, bid: s.bid } as Stmt);
              s.id = id;
              s.nm = nm;
              s.vt = undefined;
            }
          }
        }
        if (s.par) {
          const lb = s.par === "gpu" ? "GPU for" : "CPU for";
          if (s.mode === "ptr") err(`${lb} ではポインタ (*) の範囲 for は使えません（参照 & を使ってください）`, s.bid);
          const bad = parForbidden(s.body, s.id); if (bad) err(`${lb} の中では「${bad}」は使えません`, s.bid);
          if (t && t.k !== "list" && t.k !== "array") { err(`${lb} で回せるのは、リストと配列だけです (${typeStr(t)} が渡されています)`, s.bid); break; }
        }
        const seq = t?.k === "list" || t?.k === "array"; // 範囲 for はリストと固定長配列に使える
        if (t && !item && mine !== null) err(`範囲 for は、リスト・配列・文字列・set・辞書と、begin() と end() のあるクラスに使えます (${typeStr(t)} が渡されています)${t.k === "queue" ? "。queue や stack は、while で empty() になるまで取り出します" : ""}`, s.bid);
        if (mine) {
          if (s.mode === "ptr") err(`${typeStr(t!)} の範囲 for では、* は使えません`, s.bid);
          if (!s.mode && mine.ref && !copyable(mine.elem)) err(`${typeStr(t!)} の中身はコピーできないので、変数の前に & を付けてください (&${s.nm ?? "x"})`, s.bid);
          s.elem = mine.elem;
          s.ro = (s.mode === "ref" && !s.rv && mine.ro) || undefined;
          pushHeader();
          declare(s.id, s.nm ?? s.id, s.vt ?? mine.elem, s.bid, !!s.mode && mine.ref && mine.ro || !!s.ro);
          loopDepth++;
          block(s.body);
          loopDepth--;
          scopes.pop();
          break;
        }
        if (t && (t.k === "set" || t.k === "dict" || t.k === "raw")) { // set の中身と、辞書のキーは変えられない
          if (s.mode === "ptr") err(`${typeStr(t)} の範囲 for では、* は使えません`, s.bid);
          if (!s.mode && !copyable(itemOf(t)!)) err(`${typeStr(t)} の中身はコピーできないので、変数の前に & を付けてください (&${s.nm ?? "x"})`, s.bid);
          s.elem = itemOf(t);
          pushHeader();
          declare(s.id, s.nm ?? s.id, s.vt ?? itemOf(t)!, s.bid, !!s.mode && (t.k === "set" || isConstPlace(s.list) || (!s.rv && !isLvalue(s.list))));
          loopDepth++;
          block(s.body);
          loopDepth--;
          scopes.pop();
          break;
        }
        if (t?.k === "string") {
          if (s.mode === "ptr" || s.par) err("文字列の範囲 for では、* と並列は使えません", s.bid);
          s.elem = T.char;
          pushHeader();
          declare(s.id, s.nm ?? s.id, s.vt ?? T.char, s.bid);
          loopDepth++;
          block(s.body);
          loopDepth--;
          scopes.pop();
          break;
        }
        if (seq && t && s.mode === "ptr" && t.elem.k === "ptr" && !t.elem.smart) s.mode = undefined; // ポインタのリストで for (auto* p : v) と書いたら、中のポインタを 1 つずつ
        if (seq && t && !s.mode && !copyable(t)) err(`${typeStr(t)} はコピーできないので、変数の前に & を付けてください (&${s.nm ?? "x"})`, s.bid);
        pushHeader();
        const roRef = seq && s.mode === "ref" && !s.par && (isConstPlace(s.list) || (!s.rv && !isLvalue(s.list))); // const のリストを & で回すと、中身は読むだけ
        if (roRef) s.ro = true;
        if (seq && t) { s.elem = t.elem; declare(s.id, s.nm ?? s.id, s.vt ?? (s.mode === "ptr" ? { k: "ptr", elem: t.elem } : t.elem), s.bid, roRef); }
        if (s.mode && seq) {
          // 元の要素を指すので、リストは書き換えられる変数である必要がある
          if (!roRef && !s.rv && (!isLvalue(s.list) || isConstPlace(s.list))) err("& や * で取り出せるのは、const でないリストの変数だけです", s.bid);
          if (t.elem.k === "bool" && !s.rv) err("bool のリストは & や * で取り出せません", s.bid);
          const root = (e: Expr): string | undefined => e.k === "var" ? e.id : e.k === "field" || e.k === "index" ? root(e.of) : undefined;
          const target = root(s.list);
          const scan = (body: Stmt[]) => body.forEach((x) => {
            if ((x.k === "append" || x.k === "erase" || x.k === "clear" || x.k === "resize") && root(x.list) === target) err("& や * で回しているリストは、ループの中で追加・削除できません", x.bid);
            for (const v of Object.values(x)) if (Array.isArray(v)) scan(v.flatMap((c: any) => c?.k ? [c] : c?.body ?? []));
          });
          scan(s.body);
        }
        loopDepth++;
        { const o = inPar; if (s.par) inPar = true; block(s.body); inPar = o; }
        loopDepth--;
        scopes.pop();
        break;
      }
      case "for":
        // ループ変数 i への代入も禁止 (各スレッドが同じ i を書いて壊れるため)
        if (s.par) { const lb = s.par === "gpu" ? "GPU for" : "CPU for"; const bad = parForbidden(s.body, undefined, undefined, s.init.k === "decl" ? s.init.id : undefined); if (bad) err(`${lb} の中では「${bad}」は使えません`, s.bid); }
        pushHeader();
        if (s.init.k !== "decl") err("for の定義には変数宣言だけ書けます", s.bid);
        else st(s.init);
        if (s.par && (s.more || s.steps)) err(`${s.par === "gpu" ? "GPU" : "CPU"} for の変数は1つだけです`, s.bid);
        s.more?.forEach((d) => { if (s.init.k === "decl" && d.k === "decl" && !typeEq(s.init.type, d.type)) err("for の ( ) で作る変数は、全部同じ型にしてください", s.bid); st(d); });
        needBool(s.cond, "for の条件");
        if (s.step.k === "assign") st(s.step);
        else if (s.step.k !== "comment") err("for の増分には代入だけ書けます", s.bid);
        s.steps?.forEach(st);
        if (s.par && !s.more && !s.steps && !canSplit(s)) warn(`この形の ${s.par === "gpu" ? "GPU" : "CPU"} for は手分けできないので、ふつうの for と同じように順番に回します。int i = 0; i < 個数; i++ の形 (個数は整数) にすると、手分けします`, s.bid);
        loopDepth++;
        { const o = inPar; if (s.par) inPar = true; block(s.body); inPar = o; }
        loopDepth--;
        scopes.pop();
        break;
      case "forever":
        loopDepth++;
        block(s.body);
        loopDepth--;
        break;
      case "break":
        if (loopDepth === 0 && switchDepth === 0) err("break はループまたは switch の中でだけ使えます", s.bid);
        break;
      case "continue":
        if (loopDepth === 0) err("continue はループの中でだけ使えます", s.bid);
        break;
      case "return": {
        if (inDefer) { err("defer の中では return できません", s.bid); break; }
        if (inferRet && !inferRet.set) { inferRet.set = true; const t = s.value ? ex(s.value) : null; inferRet.t = curRet = t ? (inferRet.dt ? exactT(s.value!, plainT(t)) : plainT(t)) : undefined; if (s.value && !t) break; }
        else if (inferRet && s.value) { const t = ex(s.value); if (t && curRet && !typeEq(inferRet.dt ? exactT(s.value, t) : t, curRet) && t.k !== "raw" && curRet.k !== "raw") { err(`return する値の型が、前の return と違います (${typeStr(curRet)} と ${typeStr(t)})。戻り値の型を書くか、型をそろえてください`, s.bid); break; } }
        if (curRet) {
          if (!s.value) err(`この関数は ${typeStr(curRet)} を返す必要があります`, s.bid);
          else {
            const t = exTo(s.value, bare(curRet));
            if (s.value.k === "nullptr" && bare(curRet).k !== "ptr") err(`nullptr は戻り値の型 ${typeStr(curRet)} に合いません`, s.bid);
            if (curRet.k === "ref" && curRet.rv) checkRvBind(s.value, t, curRet, "戻り値", s.bid);
            else if (curRet.k === "ref" && !curRet.const) {
              checkRefBind(s.value, t, curRet.elem, s.bid);
              const v = s.value.k === "var" ? lookupAt(s.value.id) : undefined;
              if (v && v.at > 1) err(`この中で作った変数「${v.v.name}」は、関数が終わると消えるので、参照では返せません`, s.bid);
            } else if (t && curRet.k !== "ref" && !copyable(t) && s.value.k !== "nullptr" && isLvalue(s.value) && !(s.value.k === "var" && ownLocal(s.value.id))) noCopy(s.value, t, s.bid);
            else if (t && !assignable(t, bare(curRet))) err(`${typeStr(t)} の値は戻り値の型 ${typeStr(curRet)} に合いません`, s.bid);
          }
        } else if (s.value) {
          err("戻り値のない関数・main() では値を返せません", s.bid);
        }
        break;
      }
      case "waitFrame": if (noWait) err(`${noWait} の中では「次のフレームまで待つ」を使えません`, s.bid); break;
      case "print": {

        for (const v of [s.value, ...(s.more ?? [])]) {
          const t = ex(v);
          if (t && !printable(t) && !arithConv(t) && !(t.k === "ptr" && t.smart !== "weak")) err(`表示できるのは数・文字列・リストなどです (${typeStr(t)} が渡されています)${t.k === "struct" ? "。項目を1つずつ表示してください" : ""}`, s.bid);
        }
        break;
      }
      case "callStmt": {
        const toExpr = (e: Record<string, unknown>) => { Object.assign(s as object, { k: "expr", e: { ...e, bid: s.bid } }); st(s); };
        if (s.fn === ".") {
          const t = ex(s.args[0]);
          if (!t) break;
          if (t.k === "raw" || (t.k !== "struct" && methodsOf(t))) { if (t.k !== "raw") stdName(s.at); toExpr({ k: "cm", name: s.nm, of: s.args[0], args: s.args.slice(1) }); break; }
          if (!resolveMethod(s, s.bid)) { s.args.slice(1).forEach(inferT); break; }
          if ((s as { k: string }).k === "callv") { toExpr({ k: "callv", fn: s.fn, args: s.args }); break; }
        }
        if (lookup(s.fn)) { toExpr({ k: "callv", fn: { k: "var", id: s.fn, nm: s.nm, bid: s.bid }, args: s.args }); break; }
        checkCall(s.fn, s.nm, s.args, s.bid, s);
        break;
      }
      case "builtinStmt": checkBuiltin(s.name, s.args, s.bid); break;
      case "resize": {
        const lt = ex(s.list);
        if (lt && lt.k !== "list") err(`resize できるのは list です (${typeStr(lt)} が渡されています)`, s.bid);
        if (isConstPlace(s.list)) err("const 変数は resize できません", s.bid);
        if (!isLvalue(s.list)) err("resize の対象は変数・項目・添字にしてください", s.bid);
        const st = ex(s.size);
        if (st && !isIntegral(st)) err(`大きさは整数にしてください (${typeStr(st)} が渡されています)`, s.bid);
        break;
      }
      case "erase": case "clear": {
        const lt = ex(s.list);
        if (lt && lt.k !== "list") err(`削除できるのは list です (${typeStr(lt)} が渡されています)`, s.bid);
        if (isConstPlace(s.list)) err("const 変数からは削除できません", s.bid);
        if (!isLvalue(s.list)) err("削除の対象は変数・項目・添字にしてください", s.bid);
        if (s.k === "erase") {
          const it = ex(s.index);
          if (it && !isIntegral(it)) err(`番号は整数にしてください (${typeStr(it)} が渡されています)`, s.bid);
        }
        break;
      }
      case "append": {
        const lt = ex(s.list);
        const vt = lt?.k === "list" ? exTo(s.value, lt.elem) : ex(s.value);
        if (lt?.k === "list") noCopy(s.value, vt, s.bid);
        if (s.value.k === "nullptr" && lt?.k === "list" && lt.elem.k !== "ptr") err(`${typeStr(lt)} に nullptr は追加できません`, s.bid);
        if (lt && lt.k !== "list") err(`append の対象は list です (${typeStr(lt)} が渡されています)`, s.bid);
        else if (lt && vt && !assignable(vt, lt.elem)) err(`${typeStr(lt)} に ${typeStr(vt)} は追加できません`, s.bid);
        if (isConstPlace(s.list)) err("const 変数には追加できません", s.bid);
        if (!isLvalue(s.list)) err("append の対象は変数・項目・添字にしてください", s.bid);
        break;
      }
    }
  }

  for (const f of prog.funcs) if (f.tparams) rawTemplates.set(f.id, structuredClone(f));

  // ---- グローバル変数 (宣言順に見える) ----
  const s_nullBad = (e: Expr, to: Type) => e.k === "nullptr" && to.k !== "ptr";
  for (const g of prog.globals) {
    if (g.auto && g.init) { const t = ex(g.init); if (t) g.type = plainT(t); }
    if (!g.auto) validType(g.type, g.bid);
    if (g.init) {
      const t = exTo(g.init, g.type);
      if (s_nullBad(g.init, g.type)) err(`nullptr は ${typeStr(g.type)} の変数「${g.nm}」に入れられません`, g.bid);
      if (t && !(g.type.k === "ptr" && isCstr(g.type) && g.type.const && g.init.k === "lit") && !(g.type.k === "array" && g.type.c && g.type.elem.k === "char" && g.init.k === "lit") && !assignable(t, g.type)) err(`${typeStr(t)} の値は ${typeStr(g.type)} の変数「${g.nm}」に入れられません`, g.bid);
    }
    if (!g.init && g.type.k === "struct" && ctorsOf(g.type.id).length) checkCtorArgs(g.type.id, [], g.bid);
    declare(g.id, `${g.ns ? `${g.ns}::` : ""}${g.nm}`, g.type, g.bid, !!g.const);
  }
  // 構造体の項目の初期値 (グローバル変数だけ使える)
  function checkFieldInits(s: StructDef) {
    for (const f of s.fields) {
      if (!f.init) continue;
      const saved = scopes;
      scopes = [globalsScope];
      curOwner = s.id;
      const t = exTo(f.init, f.type);
      curOwner = undefined;
      scopes = saved;
      if (t && !assignable(t, f.type)) err(`構造体「${s.nm}」の項目「${f.nm}」の初期値の型が合いません`, s.bid);
    }
  }

  // ---- 関数 ----
  function checkFunc(f: FuncDef) {
    if (f.done) return; // 戻り値が auto で、先に調べた
    openAuto.add(f.id);
    checkFunc2(f);
    openAuto.delete(f.id);
    f.done = ++doneN;
  }
  // 「= default;」「= delete;」の関数
  function checkAuto(f: FuncDef, label: string) {
    const id = curOwner ?? "", w = selfParam(f, id), cmp = /^(==|!=|<|>|<=|>=|<=>)$/.test(f.op ?? "");
    if (f.auto === "delete") return;
    const ctor = f.nm.endsWith("__ctor") && !f.op, ok = f.op ? cmp || (f.op === "=" && (w === "c" || w === "m")) : f.nm.endsWith("__dtor") || (ctor && (f.params.length === 1 || w === "c" || w === "m"));
    if (!ok) { err(`= default を付けられるのは、引数なし・コピー・ムーブのコンストラクタ、デストラクタ、コピーとムーブの operator =、比較の演算子だけです。${label}には { } の中身を書いてください`, f.bid); return; }
    if (cmp) {
      if (!constSelf(f) && isMethod(f)) err(`${label}には const を付けてください (「const = default」)`, f.bid);
      if (f.op === "==" || f.op === "<=>") for (const x of structs.get(id)?.fields ?? []) if (!x.static && !comparable(x.type, f.op === "==" ? "==" : "<", cmpStruct(f.op === "==" ? "==" : "<"))) err(`「${x.nm}」(${typeStr(x.type)}) が比べられないので、${label}は = default にできません`, f.bid);
    }
  }
  function checkFunc2(f: FuncDef) {
    scopes = [globalsScope, new Map()];
    lambdas = [];
    curRet = f.ret;
    inferRet = f.retAuto ? { set: false, dt: f.dauto } : null;
    loopDepth = switchDepth = 0;
    const self = f.params[0]?.nm === "this" ? f.params[0].type : undefined;
    curFunc = f.srcId ?? f.id;
    inDefer = 0;
    noWait = null;
    curOwner = self?.k === "ref" && self.elem.k === "struct" ? self.elem.id : f.static ? ownerOfFunc(f) : undefined;
    const isCtor = !!self && f.nm.endsWith("__ctor"), isDtor = !!self && f.nm.endsWith("__dtor");
    const label = f.conv ? `operator ${f.ret ? typeStr(f.ret) : ""}` : f.op ? `operator ${f.op}` : isCtor ? "コンストラクタ" : isDtor ? "デストラクタ" : `関数「${f.nm.replace("__", "::")}」`;
    if (f.ret) validType(f.ret, f.bid, true);
    if ((isCtor || isDtor) && f.ret) err(`${label}には戻り値の型を付けられません`, f.bid);
    if (isDtor && f.params.length > 1) err("デストラクタに引数は付けられません", f.bid);
    let sawDef = false;
    for (const p of f.params) {
      validType(p.type, f.bid, true, p.nm === "this");
      if (p.def) {
        sawDef = true;
        const dt = exTo(p.def, bare(p.type));
        if (p.type.k === "ref" && !p.type.const) err(`引数「${p.nm}」: 参照 (&) の引数には、デフォルト値を付けられません`, f.bid);
        else if (dt && !assignable(dt, bare(p.type))) err(`引数「${p.nm}」のデフォルト値は ${typeStr(p.type)} にしてください (${typeStr(dt)} です)`, f.bid);
      } else if (sawDef) err(`引数「${p.nm}」: デフォルト値のある引数の後ろには、デフォルト値のない引数を置けません`, f.bid);
      declare(p.id, p.nm, p.type, f.bid, p.const, p.pk);
    }
    if (f.auto) { checkAuto(f, label); curOwner = curFunc = undefined; inferRet = null; return; }
    // 親クラスのコンストラクタ
    const bases = isCtor && curOwner ? basesOf(curOwner) : [];
    if (f.inits && !isCtor) err("「: 名前(値)」を書けるのは、コンストラクタだけです", f.bid);
    const inited = new Set<Id>();
    for (const i of (isCtor && f.inits) || []) {
      const b = i.base ?? (i.field === undefined && bases[0] ? { k: "struct" as const, id: bases[0] } : undefined);
      if (b) {
        i.base = b;
        if (b.k !== "struct" || !bases.includes(b.id)) {
          if (b.k === "struct" && b.id === curOwner) { checkCtorArgs(b.id, i.args, f.bid); inited.add(b.id); bases.forEach((x) => inited.add(x)); } // 自分の別のコンストラクタに任せる
          else err(`「: 親クラス(値)」に書けるのは、継承しているクラスだけです (${typeStr(b)})`, f.bid);
        } else { if (inited.has(b.id)) err(`「${typeStr(b)}」が2回書かれています`, f.bid); inited.add(b.id); checkCtorArgs(b.id, i.args, f.bid); }
      } else if (i.field === undefined) err("「: 親クラス(値)」を書けるのは、継承しているクラスのコンストラクタだけです", f.bid);
      else {
        const fd = structs.get(curOwner!)?.fields.find((x) => x.nm === i.field && !x.static);
        if (!fd) { err(`「: ${i.field}(値)」の「${i.field}」という項目はありません`, f.bid); i.args.forEach(inferT); continue; }
        if (inited.has(`.${i.field}`)) err(`「${i.field}」が2回書かれています`, f.bid);
        inited.add(`.${i.field}`);
        if (i.br) { // v{1, 2} は中身を並べたもの。v{ほかのリスト} や、数・クラスの { } は、( ) と同じ
          i.br = false;
          const one = i.args.length === 1 && i.args[0].k !== "brace" ? inferT(i.args[0]) : null, first = i.args[0] && i.args[0].k !== "brace" ? inferT(i.args[0]) : null;
          if (i.args.length && ["list", "array", "set", "dict"].includes(fd.type.k) && !(one && typeEq(strip(one), fd.type)) && !(i.args.length === 2 && first && isIter(first))) i.args = [{ k: "brace", items: i.args, bid: f.bid } as Expr];
        }
        if (fd.type.k === "ref") { if (i.args.length !== 1) err(`「${i.field}」には、相手の変数を1つ書いてください`, f.bid); else passArg(i.args[0], { nm: i.field, type: fd.type }, "項目 ", f.bid); }
        else if (fd.type.k === "struct") checkCtorArgs2(fd.type.id, i.args, f.bid);
        else checkMake(fd.type, i.args, f.bid);
      }
    }
    for (const b of bases) if (!inited.has(b) && ctorsOf(b).length && !ctorsOf(b).some((c) => c.params.slice(1).every(optional))) err(`親クラス「${structs.get(b)!.nm}」のコンストラクタに値が必要です。「: ${structs.get(b)!.nm} ( 値 )」の付いたコンストラクタを使ってください`, f.bid);
    // virtual / override
    if (curOwner && self && (f.override || f.virtual)) {
      const m = f.nm.slice(f.nm.indexOf("__") + 2);
      let found: FuncDef | undefined;
      for (const c of lineage(curOwner).slice(1)) {
        const all = methodsNamed(c, m).filter((g) => g.virtual || g.override || g.abstract);
        found ??= all.find((g) => g.params.length === f.params.length && g.params.slice(1).every((p, i) => typeEq(p.type, f.params[i + 1].type))) ?? all[0];
      }
      if (f.override && !found) err(`override する相手がありません。親クラスに「virtual ${m}」を作ってください`, f.bid);
      if (found && !(found.params.length === f.params.length && found.params.slice(1).every((p, i) => typeEq(p.type, f.params[i + 1].type)) && (found.ret && f.ret ? typeEq(found.ret, f.ret) || (found.ret.k === "ptr" && f.ret.k === "ptr" && assignable(f.ret, found.ret)) : !found.ret && !f.ret))) {
        err(`親クラスの「${m}」と、引数か戻り値の型が違います`, f.bid);
      }
      if (found && found.refq !== f.refq) err(`親クラスの「${m}」と、( ) の後ろの & が合っていません`, f.bid);
      if (found && !!(found.params[0].type as { const?: boolean }).const !== !!(f.params[0].type as { const?: boolean }).const) err(`親クラスの「${m}」と、const が合っていません`, f.bid);
    }
    if (f.op && !f.params.some((p) => canOwn(bare(p.type)))) err("operator の引数には、自分で作った型 (構造体・クラス) か、vector や string などの型が1つ以上必要です", f.bid);
    if (isCtor || isDtor || f.op || f.conv) withNoWait(label, () => block(f.body, false));
    else { noWait = null; block(f.body, false); }
    checkGotos(f.body);
    if (inferRet) { f.ret = (inferRet as { t?: Type }).t; if (f.ret) { const { pk: _p, ...t } = plainT(f.ret); f.ret = t as Type; } inferRet = null; }
    if (f.retAuto && (f.virtual || f.override)) err("virtual の関数の戻り値は、auto にできません", f.bid);
    curOwner = curFunc = undefined;
    if (f.ret && !f.abstract && !alwaysReturns(f.body)) err(`${label}は、戻り値を返さずに終わる経路があります`, f.bid);
  }
  // 調べている間に、template のクラスの新しい型が増えることがあるので、増えなくなるまで続ける
  let doneS = 0, doneF = 0;
  function drain() {
    while (doneS < prog.structs.length || doneF < prog.funcs.length || lateCons.length) {
      if (lateCons.length) { lateCons.shift()!(); continue; }
      if (doneS < prog.structs.length) {
        const s = prog.structs[doneS++], p = prefix;
        if (s.inst) prefix = `(${s.nm} のとき) `;
        inTmpl = !!s.inst;
        checkStruct(s);
        checkFieldInits(s);
        inTmpl = false;
        prefix = p;
        continue;
      }
      const f = prog.funcs[doneF++], p = prefix, o = f.owner ? structs.get(f.owner) : undefined;
      if (f.tparams || f.extern) continue;
      if (o?.inst && !neverUsed.some((c) => c.id === o.inst!.of)) prefix = `(${o.nm} のとき) `;
      quietIds = !!f.owner && lateInsts.has(f.owner);
      inTmpl = !!o?.inst;
      const n0 = diags.length;
      checkFunc(f);
      // template のクラスでは、使わないメソッドがその型に合わなくてもよい (C++ と同じ)
      if (o?.inst && f.srcId && !f.op && !f.conv && !f.virtual && !f.override && !/__[cd]tor$/.test(f.nm) && diags.slice(n0).some((d) => d.sev === "error")) lazy.set(f.id, diags.splice(n0));
      inTmpl = quietIds = false;
      prefix = p;
    }
    lambdas = [];
    noWait = null;
    curOwner = curFunc = undefined;
  }
  drain();

  // ---- main() / 旧イベントハンドラ ----
  const mains = prog.handlers.filter((h) => h.event === "main");
  if (mains.length > 1) err("main() は1つだけ定義できます", mains[1].bid);
  for (const h of prog.handlers) {
    scopes = [globalsScope, new Map()];
    curRet = undefined;
    loopDepth = switchDepth = 0;
    block(h.body, false);
    checkGotos(h.body);
  }
  // 一度も呼ばれない template は、T = int として調べておく
  for (const f of prog.funcs) {
    if (!f.tparams || instances.has(f.id)) continue;
    // template のクラスのメソッドは、ほかの型で調べていれば、もう調べない
    if (f.srcId && prog.funcs.some((g) => g !== f && g.srcId === f.srcId && (g.insts?.length || instances.has(g.id)))) { f.raw = rawTemplates.get(f.id); f.skip = true; f.insts = []; f.body = []; continue; }
    if (f.auto) { f.raw = rawTemplates.get(f.id); f.insts = []; continue; }
    const raw = rawTemplates.get(f.id)!, items = f.tparams.map((t): Type => (t.pack ? { k: "pack", items: [guess(t)] } : guess(t))), bind = new Map(f.tparams.map((t, i): [Id, Type] => [t.id, items[i]]));
    f.raw = raw;
    if (conOf(raw) && unmet(raw, bind)) { // 条件に合う型が分からないので、中身は調べられない。C++ には宣言だけを出す
      warn(`template「${f.nm}」は一度も呼ばれていないので、中身を調べていません`, f.bid);
      f.insts = [];
      f.body = [];
      continue;
    }
    const c = substitute(raw, bind, true);
    norm(c, undefined, f.bid);
    c.inst = inTmpl = true;
    checkFunc(c);
    inTmpl = false;
    (f.insts ??= []).push({ args: items, f: c });
    f.params = c.params; f.ret = c.ret; f.body = c.body;
  }
  drain();
  // 一度も使われない concept も、T = int などとして調べておく
  for (const d of concepts.values()) if (!d.typed) for (const t of [T.int, T.string, { k: "list", elem: T.int } as Type]) { trial(() => evalCon({ k: "con", name: d.nm, id: d.id, targs: d.tparams.map((p) => (p.int ? { k: "num", value: 1 } : t)) })); if (d.typed) break; }

  for (const [id, ds] of lazy) {
    const f = funcs.get(id)!, others = prog.funcs.some((g) => g !== f && g.srcId === f.srcId && !lazy.has(g.id));
    if (!usedFns.has(id) && (others || ds.every((d) => d.sev !== "error" || copyErrs.has(d.msg)))) { f.skip = true; f.body = []; } else diags.push(...ds);
  }

  // 型の決まらない { } が残っていないか (ここまでの検査で見つからなかった分)
  if (!diags.some((d) => d.sev === "error")) {
    const left = (e: Expr) => { if (e.k === "brace" && !rawBraces.has(e)) err("ここでは { } を使えません。「型{ 値 }」の形で書いてください", e.bid); };
    for (const f of prog.funcs) if (!f.extern) walk(f.body, () => {}, left);
    for (const h of prog.handlers) walk(h.body, () => {}, left);
  }

  // ---- コルーチン判定 (「待つ」を使う関数だけコルーチン化) ----
  const info = new Map<Id, { calls: Set<Id>; wait: boolean }>();
  for (const f of prog.funcs) {
    const rec = { calls: new Set<Id>(), wait: false };
    walk(
      [...f.body, ...(f.insts ?? []).flatMap((x) => x.f.body)],
      (s) => { if (s.k === "waitFrame") rec.wait = true; if (s.k === "callStmt") rec.calls.add(s.fn); },
      (e) => { if (e.k === "call") rec.calls.add(e.fn); },
    );
    info.set(f.id, rec);
  }
  const waits = new Set<Id>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const [id, rec] of info) {
      if (!waits.has(id) && (rec.wait || [...rec.calls].some((c) => waits.has(c)))) {
        waits.add(id);
        changed = true;
      }
    }
    // virtual と override は同じ形にする (どれか1つが待つなら、全部が「待てる関数」になる)
    for (const f of prog.funcs) {
      if (!waits.has(f.id) || !(f.virtual || f.override || f.abstract)) continue;
      const o = ownerOfFunc(f), m = f.nm.slice(f.nm.indexOf("__") + 2);
      for (const g of prog.funcs) {
        const go = ownerOfFunc(g);
        if (o && go && !waits.has(g.id) && isMethod(g) && g.nm.slice(g.nm.indexOf("__") + 2) === m && (isSubclass(go, o) || isSubclass(o, go))) { waits.add(g.id); changed = true; }
      }
    }
  }

  // 「待つ」関数はコルーチンの中でしか呼べない (グローバル・構造体の初期値は不可)
  const noWaitInit = (e: Expr | undefined, where: string, bid?: string) => {
    if (!e) return;
    walkExpr(e, (x) => {
      if (x.k === "call" && waits.has(x.fn)) err(`${where}では「待つ」を使う関数「${x.nm ?? x.fn}」を呼べません`, x.bid ?? bid);
    });
  };
  prog.globals.forEach((g) => noWaitInit(g.init, "グローバル変数の初期値", g.bid));
  prog.structs.forEach((s) => s.fields.forEach((f) => noWaitInit(f.init, "構造体の項目の初期値", s.bid)));

  // 待てない場所からの呼び出し
  const inNoWait = (ss: Stmt[], where: string | null) => {
    for (const s of ss) {
      const w = s.k === "lambda" ? "ラムダ" : s.k === "defer" ? "defer" : null;
      if (w) { inNoWait((s as { body: Stmt[] }).body, w); continue; }
      const bodies: [Stmt[], string | null][] = s.k === "if" ? [[s.then, where], [s.else ?? [], where]] : s.k === "switch" ? s.cases.map((c) => [c.body, where] as [Stmt[], string | null]) : s.k === "try" ? [[s.body, where], ...s.catches.map((c) => [c.body, "catch"] as [Stmt[], string | null])] : "body" in s ? [[s.body, where]] : [];
      if (where && !bodies.length) walk([s], (x) => { if (x.k === "callStmt" && waits.has(x.fn)) err(`${where} の中では、「待つ」を使う関数「${x.nm}」を呼べません`, x.bid); }, (e) => noWaitCall(e, where));
      for (const [b, wh] of bodies) inNoWait(b, wh);
    }
  };
  const noWaitCall = (e: Expr, where: string) => { if (e.k === "call" && waits.has(e.fn)) err(`${where} の中では、「待つ」を使う関数「${e.nm ?? e.fn}」を呼べません`, e.bid); };
  prog.funcs.forEach((f) => inNoWait(f.body, f.op || f.conv ? "operator" : f.nm.endsWith("__ctor") ? "コンストラクタ" : f.nm.endsWith("__dtor") ? "デストラクタ" : null));
  prog.handlers.forEach((h) => inNoWait(h.body, null));
  for (const f of prog.funcs) if (waits.has(f.id) && f.ret?.k === "ref") err("参照を返す関数の中では「待つ」を使えません", f.bid);

  // 中断点のない無限ループは警告
  const checkForever = (ss: Stmt[]) => {
    walk(
      ss,
      (s) => {
        if (s.k !== "forever" && !((s.k === "while" || s.k === "for") && alwaysTrue(s.cond))) return;
        let yields = false;
        const inside = new Set<string>();
        walk(s.body, (x) => { if (x.k === "label") inside.add(x.nm); }, () => {});
        walk(
          s.body,
          (x) => { if (x.k === "waitFrame" || (x.k === "goto" && !inside.has(x.to)) || x.k === "return" || x.k === "throw" || (x.k === "expr" && x.e.k === "generic" && x.e.name === "exit") || (x.k === "callStmt" && waits.has(x.fn))) yields = true; },
          (e) => { if (e.k === "call" && waits.has(e.fn)) yields = true; },
        );
        if (!yields && !hasBreak(s.body)) warn("このループには「次のフレームまで待つ」がなく、抜け道もありません (止まらなくなります)", s.bid);
      },
      () => {},
    );
  };
  prog.funcs.forEach((f) => checkForever(f.body));
  prog.handlers.forEach((h) => checkForever(h.body));

  // ステージを使うか (使うプログラムだけ実行ウィンドウを開く)
  let usesStage = false;
  const isStage = (name: string) => !!BUILTINS[name]?.stage;
  const scanStage = (ss: Stmt[]) =>
    walk(
      ss,
      (s) => { if (s.k === "builtinStmt" && isStage(s.name)) usesStage = true; },
      (e) => { if (e.k === "builtin" && isStage(e.name)) usesStage = true; },
    );
  prog.funcs.forEach((f) => scanStage(f.body));
  prog.handlers.forEach((h) => scanStage(h.body));
  const scanExpr = (e?: Expr) => e && walkExpr(e, (x) => { if (x.k === "builtin" && isStage(x.name)) usesStage = true; });
  prog.globals.forEach((g) => scanExpr(g.init));
  prog.structs.forEach((s) => s.fields.forEach((f) => scanExpr(f.init)));

  const kin: [Id, Id][] = [];
  for (const f of prog.funcs) if (f.owner && isMethod(f) && !f.op) {
    const m = f.nm.slice(structs.get(f.owner)!.nm.length + 2);
    if (m !== "ctor" && m !== "dtor") for (const o of lineage(f.owner).slice(1)) for (const g of methodsNamed(o, m)) kin.push([f.srcId ?? f.id, g.srcId ?? g.id]);
  }
  return { diags, coroutines: [...waits], usesStage, members, kin };
}
