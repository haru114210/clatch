// 型検査済みIR -> C++20。意味規則は設計書 第3〜5章のとおり。
// 前提: check() がエラーなしで通っていること (式に ty が付いている)。
import type { CapInit, Con, Expr, FuncDef, Id, Param, Program, Stmt, StructDef, TParam, Type } from "./ir.ts";
import type { CheckResult } from "./check.ts";
import { BUILTINS } from "./builtins.ts";
import { GENERICS } from "./generics.ts";
import { ALGOS } from "./algos.ts";
import { headersFor } from "./stdlib.ts";
import { canSplit, gpuKernel, ownContinues } from "./gpu.ts";
import type { GpuLoop } from "./gpu.ts";
import { methodsOf } from "./methods.ts";
import { aggFields, isArithmetic, isIntegral, typeEq } from "./types.ts";

const RESERVED = new Set<string>(
  (
    "alignas alignof and and_eq asm auto bitand bitor bool break case catch char char8_t char16_t char32_t class " +
    "compl concept const consteval constexpr constinit const_cast continue co_await co_return co_yield decltype " +
    "default delete do double dynamic_cast else enum explicit export extern false final float for friend goto if " +
    "inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq override private " +
    "protected public register reinterpret_cast requires return short signed sizeof static static_assert " +
    "static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned " +
    "using virtual void volatile wchar_t while xor xor_eq " +
    "main std u at NULL EOF stdin stdout stderr errno assert min max NAN INFINITY unix linux " +
    "INT_MAX INT_MIN UINT_MAX LLONG_MAX LLONG_MIN DBL_MAX DBL_MIN RAND_MAX"
  ).split(" "),
);

const SHORT = new WeakMap<Expr, boolean>(); // 1 行で書くラムダか。codes に出す C++ (先に作る) で決めて、仕掛けを足したものや速く書きかえたものは、それに合わせる (行の数を変えないため)
export function generate(prog: Program, chk: CheckResult, opt: { watch?: boolean; fast?: boolean; still?: boolean | "each" } = {}): string {
  const rapid = !!opt.fast || (!!opt.watch && !opt.still); // codes には出さずに、速く計算する形へ書きかえるか
  const coro = new Set(chk.coroutines);
  const structs = new Map(prog.structs.map((s) => [s.id, s]));
  const funcs = new Map(prog.funcs.map((f) => [f.id, f]));
  const basesOf = (id: Id): Id[] => (structs.get(id)?.bases ?? []).flatMap((b) => (b.type.k === "struct" ? [b.type.id] : []));
  const lineage = (id: Id): Id[] => { // 自分と、親クラス・その親… (近い順)
    const r = [id];
    for (let i = 0; i < r.length; i++) for (const b of basesOf(r[i])) if (!r.includes(b)) r.push(b);
    return r;
  };
  let out: string[] = [];

  // ---------- 名前 ----------
  // 使える名前はそのまま、予約語・重複・使えない文字は「接頭辞_ID」にして元の名前をコメントに残す。
  const names = new Map<string, string>();
  const topUsed = new Set<string>(["main"]);
  const scopeStack: Set<string>[] = [];
  const globalVars = new Set<string>();
  const varNm = new Map<string, string>(); // 宣言済みの変数の ID -> 名前
  const reuse = new Set<string>(); // 外側の変数と同じ名前のままにしてよい変数 (内側の { } で隠しても、外側をもう使わないもの)
  const goodName = (n: string) =>
    /^\p{L}[\p{L}\p{Nd}_]*$/u.test(n) && n === n.normalize("NFC") && // 日本語の名前も、そのまま C++ の名前にできる (g++ 10 以降)
    !n.includes("__") && !n.startsWith("rt_") && !RESERVED.has(n);
  const innerUsed = new Map<Id, Set<string>>(); // クラス -> その中の型の名前
  const innerNames = new Set<string>();
  const taken = (n: string) => topUsed.has(n) || innerNames.has(n) || scopeStack.some((s) => s.has(n));
  function nameFor(key: string, nm: string, prefix: string, id: string, into: Set<string>): string {
    let c = names.get(key);
    if (!c) {
      c = goodName(nm) && (!taken(nm) || (reuse.has(key) && (!topUsed.has(nm) || globalVars.has(nm)) && !scopeStack[scopeStack.length - 1].has(nm))) ? nm : `${prefix}_${id}`;
      names.set(key, c);
    }
    into.add(c);
    return c;
  }
  const note = (c: string, nm?: string) => (nm && c !== nm ? ` ${nm}` : "");
  const curScope = () => scopeStack[scopeStack.length - 1];
  const pushScope = () => void scopeStack.push(new Set());
  const popScope = () => void scopeStack.pop();

  const handlerNames = prog.handlers.map((h, i) => h.event === "main" ? `main_body_${i + 1}` : `on_flag_${i + 1}`);
  handlerNames.forEach((n) => topUsed.add(n));
  for (const s of prog.structs) {
    if (s.outer) continue;
    if (s.extern) names.set(`s:${s.id}`, s.extern);
    else if (s.inst) nameFor(`s:${s.inst.of}`, s.nm.slice(0, s.nm.indexOf("<")), "s", s.inst.of, topUsed); // template のクラス。< > は型を出すときに付ける
    else nameFor(`s:${s.id}`, s.nm, "s", s.id, topUsed);
  }
  // クラスの中のクラス・enum。外側が違えば、同じ名前でもよい
  const srcId = (id: Id) => structs.get(id)?.inst?.of ?? id;
  const innerName = (key: string, outer: Id, nm: string, prefix: string, id: Id) => {
    if (names.has(key)) return;
    const used = innerUsed.get(srcId(outer)) ?? new Set<string>(), short = nm.replace(/^.*::/, "");
    innerUsed.set(srcId(outer), used);
    const c = goodName(short) && !topUsed.has(short) && !used.has(short) ? short : `${prefix}_${id}`;
    names.set(key, c); used.add(c); innerNames.add(c);
  };
  for (const s of prog.structs) if (s.outer) innerName(`s:${srcId(s.id)}`, s.outer, s.nm, "s", srcId(s.id));
  for (const n of prog.enums ?? []) {
    if (n.outer && structs.has(n.outer)) innerName(`en:${n.id}`, n.outer, n.nm, "e", n.id);
    else nameFor(`en:${n.id}`, n.nm.replace(/::/g, "_"), "e", n.id, topUsed); // template のクラスの中の enum は、外に出す
    const used = new Set<string>();
    n.members.forEach((m, i) => nameFor(`ev:${n.id}:${m}`, m, "v", `${n.id}_${i}`, used));
  }
  // this を最初の引数に持つ関数は、その構造体のメンバー関数として出力する。static は this なし
  const hasThis = (f: FuncDef) => f.params[0]?.nm === "this";
  const ownerOf = (f: FuncDef): Id | undefined => f.owner;
  const isCtor = (f: FuncDef) => hasThis(f) && f.nm.endsWith("__ctor");
  const isDtor = (f: FuncDef) => hasThis(f) && f.nm.endsWith("__dtor");
  // namespace の名前と、その中の名前の衝突
  const nsNames = new Map<string, string>();
  const nsUsed = new Map<string, Set<string>>();
  const nsOf = (ns: string) => {
    let c = nsNames.get(ns);
    if (!c) { c = goodName(ns) && !taken(ns) ? ns : `ns_${nsNames.size + 1}`; nsNames.set(ns, c); topUsed.add(c); nsUsed.set(ns, new Set()); }
    return c;
  };
  const plain = new Map<string, string>(); // namespace や クラス名:: の付かない名前
  const overloads = new Map<string, string>(); // namespace::関数名 -> C++ の名前 (同じ名前の関数は、C++ でも同じ名前にする)
  const topName = (key: string, nm: string, prefix: string, id: string, ns?: string) => {
    const same = prefix === "f" ? overloads.get(`${ns ?? ""}::${nm}`) : undefined;
    if (same) { plain.set(key, same); names.set(key, ns ? `${nsOf(ns)}::${same}` : same); return; }
    if (!ns) { const c = nameFor(key, nm, prefix, id, topUsed); plain.set(key, c); if (prefix === "f") overloads.set(`::${nm}`, c); return; }
    const q = nsOf(ns), used = nsUsed.get(ns)!;
    const c = goodName(nm) && !used.has(nm) ? nm : `${prefix}_${id}`;
    if (prefix === "f") overloads.set(`${ns}::${nm}`, c);
    used.add(c);
    plain.set(key, c);
    names.set(key, `${q}::${c}`);
  };
  const memberNames = new Map<string, string>(); // クラスID:メソッド名 -> C++ の名前 (オーバーロードは同じ名前にする)
  for (const f of prog.funcs) {
    const key = `f:${f.id}`;
    const o = ownerOf(f);
    if (f.op) { plain.set(key, `operator${f.op}`); names.set(key, `operator${f.op}`); continue; }
    if (f.conv) { plain.set(key, "operator"); names.set(key, "operator"); continue; } // 型は、出すときに付ける
    if (!o) { topName(key, f.nm, "f", f.id, f.ns); continue; }
    const m = f.nm.slice(structs.get(o)!.nm.length + 2);
    if (f.extern) { names.set(key, m); plain.set(key, m); memberNames.set(`${o}:${m}`, m); continue; }
    // 親クラスと同じ名前のメソッドは、C++ でも同じ名前でないと override にならない
    let c: string | undefined;
    for (const q of lineage(o)) c ??= memberNames.get(`${q}:${m}`);
    c ??= goodName(m) && !topUsed.has(m) && !innerUsed.get(srcId(o))?.has(m) && !["ctor", "dtor"].includes(m) ? m : `f_${f.srcId ?? f.id}`;
    memberNames.set(`${o}:${m}`, c);
    names.set(key, c);
    plain.set(key, c);
  }
  for (const g of prog.globals) { topName(`v:${g.id}`, g.nm, "v", g.id, g.ns); if (!g.ns) { globalVars.add(names.get(`v:${g.id}`)!); varNm.set(g.id, g.nm); } }

  const need = (key: string): string => {
    const n = names.get(key);
    if (!n) throw new Error(`内部エラー: 名前が決まっていません (${key})`);
    return n;
  };
  // クラスの名前。template のクラスは Box<int> (template の定義の中では Box<T>)
  let curCls: Id | undefined; // 今、中身を出しているクラス。この中では、中のクラスの名前をそのまま使える
  const enclosing = (id: Id | undefined): Id[] => (id ? [id, ...enclosing(structs.get(id)?.outer)] : []);
  const outermost = (id: Id): Id => enclosing(id).at(-1)!;
  const qualIn = (outer: Id) => (enclosing(curCls).includes(outer) ? "" : `${structName(outer)}::`);
  const enumName = (id: Id) => { const o = prog.enums?.find((n) => n.id === id)?.outer; return `${o && structs.has(o) ? qualIn(o) : ""}${need(`en:${id}`)}`; };
  const structName = (id: string): string => { const o = structs.get(id)?.outer; if (o) return `${qualIn(o)}${need(`s:${srcId(id)}`)}`; const i = structs.get(id)?.inst; return i ? `${need(`s:${i.of}`)}<${inTemplate === id ? tmplParams(i.of).map((p) => `${p.nm}${p.pack ? "..." : ""}`).join(", ") : typeList(i.args)}>` : need(`s:${id}`); };
  const bareName = (id: string) => need(`s:${structs.get(id)?.inst?.of ?? id}`); // コンストラクタの名前 (< > なし)
  let inTemplate: Id | undefined; // 今 template として出しているクラス
  const tmplParams = (of: Id): TParam[] => prog.classTmpls?.find((c) => c.id === of)?.tparams ?? [];
  // ---- 可変長 template の「args...」。展開したものの1つ目を「args...」と書き、2つ目からは消す ----
  // 印: \u0001 空のときの形 \u0004 書く形 \u0002 / \u0003 は消す所 / \u0005番号 は、今の型では調べていない if constexpr の中身 / \u0006番号 … \u0007番号 は、調べたほう
  let mixed = false; // 展開したものの形が型ごとに違う (「args...」とは書けない)
  let packFirst = "";
  function packed<X extends { pk?: number }>(x: X, f: (x: X) => string): string {
    if (x.pk === undefined || !activeT.size) return f(x);
    const first = packFirst, r = f({ ...x, pk: undefined });
    if (x.pk === 0) { packFirst = r; return `\u0001\u0004${r}...\u0002`; }
    packFirst = first;
    if (r !== first) mixed = true;
    return "\u0003";
  }
  const typeList = (ts: Type[]): string => ts.map((t) => packed(t, targ)).join(", ");
  const targ = (t: Type): string => (t.k === "num" ? (t.alias && activeT.has(t.alias) ? t.alias : String(t.value)) : cppType(t));
  const fnName = (id: string) => need(`f:${id}`);
  // GPU for に渡す値を書くとき。グローバル変数は、同じ名前の変数に隠されないように、前に ::u:: を付ける
  let fromTop = false;
  const globalIds = new Set(prog.globals.map((g) => g.id));
  const varName = (id: string) => (fromTop && globalIds.has(id) ? "::u::" : "") + need(`v:${id}`);
  const fieldUsed = new Map<string, Set<string>>();
  function fieldName(sid: string, fid: string, nm?: string): string {
    let field: { id: string; nm: string } | undefined;
    for (const cur of lineage(sid)) {
      field = structs.get(cur)?.fields.find((f) => f.id === fid || (nm !== undefined && f.nm === nm));
      if (field) { sid = cur; break; } // 名前は、項目を持っているクラスで決める
    }
    const resolvedId = field?.id ?? fid;
    const resolvedName = nm ?? field?.nm;
    let used = fieldUsed.get(sid);
    if (!used) { used = new Set([bareName(sid), ...(innerUsed.get(srcId(sid)) ?? [])]); fieldUsed.set(sid, used); }
    const key = `m:${sid}.${resolvedId}`;
    let c = names.get(key);
    if (!c) {
      c = resolvedName !== undefined && goodName(resolvedName) && !used.has(resolvedName) ? resolvedName : `m_${resolvedId}`;
      names.set(key, c);
      used.add(c);
    }
    return c;
  }

  // ---------- 型 ----------
  const aliases = new Set((prog.usings ?? []).map((x) => x.nm).filter((n) => goodName(n) && !taken(n)));
  aliases.forEach((n) => topUsed.add(n));
  const activeT = new Set<string>(); // 今出している template の型引数の名前 (T など)
  function cppType(t: Type): string {
    if (t.alias && (aliases.has(t.alias) || activeT.has(t.alias) || t.alias === "auto" || activeT.has(/^std::\w+<(\w+)>$/.exec(t.alias)?.[1] ?? ""))) return t.alias;
    if (t.k === "ref" && refAs(t)) return refAs(t)!;
    switch (t.k) {
      case "short": return "short";
      case "ushort": return "unsigned short";
      case "uchar": return "std::uint8_t";
      case "schar": return "std::int8_t";
      case "set": return `std::${t.multi ? "multiset" : t.hash ? "unordered_set" : "set"}<${cppType(t.elem)}${t.desc ? `, std::greater<${cppType(t.elem)}>` : t.by ? `, ${cppType(t.by)}` : ""}>`;
      case "queue": return t.kind === "pq" ? `std::priority_queue<${cppType(t.elem)}${t.by ? `, std::vector<${cppType(t.elem)}>, ${cppType(t.by)}` : ""}>` : t.kind === "pqmin" ? `std::priority_queue<${cppType(t.elem)}, std::vector<${cppType(t.elem)}>, std::greater<${cppType(t.elem)}>>` : `std::${t.kind}<${cppType(t.elem)}>`;
      case "pair": return `std::pair<${t.mapEl ? "const " : ""}${cppType(t.a)}, ${cppType(t.b)}>`;
      case "tuple": return `std::tuple<${typeList(t.items)}>`;
      case "pack": return t.items.map(targ).join(", ");
      case "packT": return `${cppType(t.pat)}...`;
      case "opt": return `std::optional<${cppType(t.elem)}>`;
      case "iter": return `${cppType(t.of)}::${t.const ? "const_" : ""}${t.rev ? "reverse_" : ""}iterator`;
      case "num": return targ(t);
      case "auto": return "auto";
      case "nullopt": return "std::nullopt_t";
      case "int": return "int";
      case "uint": return "unsigned int";
      case "long": return "long long";
      case "ulong": return "unsigned long long";
      case "float": return "float";
      case "double": return "double";
      case "bool": return "bool";
      case "char": return "char";
      case "string": return "std::string";
      case "bytes": return "std::vector<std::uint8_t>";
      case "list": return `std::${t.deque ? "deque" : "vector"}<${cppType(t.elem)}>`;
      case "array": { const n = sizeText(t); return t.c ? `${cppType(t.elem)}[${n}]` : `std::array<${cppType(t.elem)}, ${n}>`; }
      case "dict": return `std::${t.hash ? "unordered_map" : "map"}<${cppType(t.key)}, ${cppType(t.value)}${t.desc ? `, std::greater<${cppType(t.key)}>` : t.by ? `, ${cppType(t.by)}` : ""}>`;
      case "struct": if (t.args && !t.tmpl && !structs.has(t.id)) return `${need(`s:${t.id}`)}<${typeList(t.args)}>`; // T の決まっていない Box<T>
        if (structs.get(t.id)?.outer) return activeT.size && !inTemplate && t.tmpl && t.args?.some((a) => a.alias && activeT.has(a.alias)) ? innerOfT(t) : structName(t.id); return t.tmpl && t.args && (t.id !== inTemplate || otherT(t)) ? `${need(`s:${t.tmpl}`)}<${t.args.map(targ).join(", ")}>` : structName(t.id);
      case "enum": return enumName(t.id);
      case "ptr": if (!t.smart && t.elem.k === "array" && t.elem.c) return declText(t, "").replace("(*)", "(*)"); return t.smart ? `std::${t.smart}_ptr<${cppType(t.elem)}>` : `${t.const ? "const " : ""}${cppType(t.elem)}*`;
      case "ref": return `${t.const ? "const " : ""}${cppType(t.elem)}${t.rv ? "&&" : "&"}`;
      case "func": return `std::function<${t.ret ? cppType(t.ret) : "void"}(${typeList(t.params)})>`;
      case "tparam": return t.nm ?? "int";
      case "raw": return t.name ? `${t.name}${t.args ? `<${typeList(t.args)}>` : ""}` : "auto";
    }
  }
  // T が int& のときの「T&&」。template の中では T&& と書く
  // 今出している template のクラスと同じ型でも、< > の中がメソッドの U なら Box<U> と書く
  const otherT = (t: Type & { k: "struct" }) => t.args!.some((a, i) => !!a.alias && activeT.has(a.alias) && a.alias !== tmplParams(t.tmpl!)[i]?.nm);
  const refAs = (t: Type): string | undefined => (t.k === "ref" && t.as && (t.as.t === "auto" || activeT.has(t.as.t)) ? t.as.s : undefined);
  // template の関数の中の、typename List<T>::Node
  function innerOfT(t: Type & { k: "struct" }): string {
    const path = enclosing(t.id).reverse().map((id) => need(`s:${srcId(id)}`));
    return `typename ${path[0]}<${typeList(t.args!)}>::${path.slice(1).join("::")}`;
  }
  const sizeText = (t: Type & { k: "array" }) => (t.sizeNm && activeT.size && (t.sizeNm.match(/[\p{L}_][\p{L}\p{N}_]*/gu) ?? []).every((n) => activeT.has(n)) ? t.sizeNm : String(t.size));
  // 変数の宣言「型 名前」。C の配列は 型 名前[大きさ]
  function declText(t: Type, n: string, isConst?: boolean): string {
    let dims = "", x = t;
    if (refAs(t)) return `${refAs(t)} ${n}`;
    if (t.k === "ptr" && !t.smart && t.elem.k === "array" && t.elem.c && !t.alias) { while (x.k === "ptr" || (x.k === "array" && x.c)) { if (x.k === "array") dims += `[${sizeText(x)}]`; x = x.elem; } return `${isConst ? "const " : ""}${cppType(x)} (*${n})${dims}`; }
    if (t.k === "ref" && t.elem.k === "array" && t.elem.c) { x = t.elem; while (x.k === "array" && x.c) { dims += `[${sizeText(x)}]`; x = x.elem; } return `${t.const ? "const " : ""}${cppType(x)} (${t.rv ? "&&" : "&"}${n})${dims}`; }
    while (x.k === "array" && x.c && !x.alias) { dims += `[${sizeText(x)}]`; x = x.elem; }
    return `${constT(x, isConst)} ${n}${dims}`;
  }
  // const の付け方: 普通は const int、ポインタは変数そのものを const にするため int* const
  const constT = (t: Type, isConst?: boolean) => (!isConst || t.k === "ref" ? cppType(t) : t.k === "ptr" && !t.smart ? `${cppType(t)} const` : `const ${cppType(t)}`);
  const ty = (e: Expr): Type => {
    if (!e.ty) throw new Error(`内部エラー: 型情報がありません (${e.bid})。先に check() を通してください`);
    return e.ty;
  };
  const q = (s?: string) => JSON.stringify(s ?? ""); // C文字列リテラル (ブロックIDはASCII)

  // ---------- リテラル ----------
  function dbl(v: number): string {
    let s = String(v);
    if (!/[.e]/i.test(s)) s += ".0";
    return v < 0 ? `(${s})` : s;
  }
  function narrowString(s: string): string {
    let r = "";
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      if (ch === '"') r += '\\"';
      else if (ch === "\\") r += "\\\\";
      else if (c === 10) r += "\\n";
      else if (c === 9) r += "\\t";
      else if (c === 13) r += "\\r";
      else if (c >= 0x20 && c < 0x7f) r += ch === "?" ? "\\?" : ch;
      else {
        const bytes = c <= 0x7f ? [c] :
          c <= 0x7ff ? [0xc0 | (c >> 6), 0x80 | (c & 0x3f)] :
          c <= 0xffff ? [0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)] :
          [0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)];
        r += bytes.map((b) => "\\" + b.toString(8).padStart(3, "0")).join("");
      }
    }
    return `std::string("${r}")`;
  }
  const charLiteral = (s: string) => {
    const c = s.charCodeAt(0);
    const escaped = c === 10 ? "\\n" : c === 9 ? "\\t" : c === 13 ? "\\r" : c === 0 ? "\\0" :
      s === "'" ? "\\'" : s === "\\" ? "\\\\" : c < 0x20 || c === 0x7f ? "\\" + c.toString(8).padStart(3, "0") : s;
    return `'${escaped}'`;
  };

  // ---------- 式 ----------
  // 2 回書いても同じ意味になる式 (変数・項目・その添字)
  const pure = (e: Expr): boolean => e.k === "var" || (e.k === "field" && pure(e.of)) || (e.k === "deref" && pure(e.of)) || (e.k === "index" && pure(e.of) && (e.at.k === "lit" || pure(e.at)) && (e.of.ty ? strip(e.of.ty).k !== "dict" && strip(e.of.ty).k !== "struct" : false));
  // 入れる先の型に合わせる。スマートポインタを普通のポインタとして使うときは .get() を付ける
  const conv = (e: Expr, to: Type): string => packed(e, (x) => conv1(x, to));
  function conv1(e: Expr, to: Type): string {
    const t = e.ty;
    if (t?.k === "ptr" && t.smart && to.k === "ptr" && !to.smart) return `${px(e)}.get()`;
    if (e.k === "lit" && e.type.k === "string" && (to.k === "ptr" || (to.k === "array" && to.c))) return cstr(e.value as string);
    if (e.k === "arr" && (to.k === "pair" || (to.k === "array" && to.c)) && typeEq(e.type, to)) return `{${arrItems(e)}}`; // map や配列の中の { } には、型の名前を付けない
    return ex(e);
  }
  // (*p).x を p->x と書いてよいか。自分で作った operator * のクラスは、-> と書いたときだけ
  const arrowed = (e: Expr): e is Expr & { k: "deref" } => e.k === "deref" && (!!e.arrow || e.of.ty?.k !== "struct");
  const cstr = (s: string) => narrowString(s).slice("std::string(".length, -1);
  function arrItems(e: Expr & { k: "arr" }): string {
    const t = e.type;
    const to = (i: number): Type | undefined => (t.k === "pair" ? (i ? t.b : t.a) : t.k === "tuple" ? t.items[i] : t.k === "dict" ? { k: "pair", a: t.key, b: t.value } : t.k === "list" || t.k === "array" || t.k === "set" || t.k === "queue" ? t.elem : t.k === "raw" ? undefined : t);
    return e.items.map((x, i) => { const y = to(i); return y ? braceItem(x, y) : rawArg(x); }).join(", ");
  }
  // 中身を調べない C++ に渡す引数。"abc" は文字の並びのまま渡す
  const rawArg = (x: Expr): string => packed(x, (e) => e.k === "lit" && e.type.k === "string" ? cstr(e.value as string) : e.k === "brace" ? `{${e.items.map(rawArg).join(", ")}}` : ex(e));
  // { } の中では、C++ は桁や小数が落ちる変換を許さないので、はっきり変換を書く
  const braceItem = (e: Expr, to: Type): string => packed(e, (x) => braceItem1(x, to));
  function braceItem1(e: Expr, to: Type): string {
    if (to.k === "array" && to.c && e.k === "lit" && e.type.k === "string") return cstr(e.value as string); // char w[2][4] = {"abc", "de"}
    const t = e.ty;
    if (t?.k === "struct" && isArithmetic(to)) return `static_cast<${cppType(to)}>(${ex(e)})`; // operator int など
    if (t && isArithmetic(t) && isArithmetic(to) && !typeEq(t, to) && !(e.k === "lit" && t.k === "int" && ["double", "float", "long", "short", "uchar", "schar", "ushort", "char"].includes(to.k) && fits(e.value as number, to.k))) return `static_cast<${cppType(to)}>(${ex(e)})`;
    return conv(e, to);
  }
  const fits = (v: number, k: string) => ({ short: [-32768, 32767], ushort: [0, 65535], uchar: [0, 255], schar: [-128, 127], char: [0, 127] }[k] ?? [-Infinity, Infinity]).every((b, i) => (i ? v <= b : v >= b));
  const argText = (args: Expr[], ps: Param[]) => args.map((a, i) => (ps[i].type.k === "ref" && !(a.k === "arr" || a.k === "lit") ? ex(a) : conv(a, strip(ps[i].type)))).join(", ");
  // コンストラクタの引数。型は C++ が選ぶ
  // 計算するだけでなく、何かを変えるかもしれない式か
  const acts = (x: unknown): boolean => !!x && typeof x === "object" && (Array.isArray(x) ? x.some(acts) : ["call", "callv", "incdec", "asg", "rawx", "cm", "generic", "rawCppExpr", "builtin"].includes((x as { k?: string }).k ?? "") || Object.entries(x).some(([k, v]) => k !== "ty" && k !== "type" && acts(v)));
  // t: 作るクラス。ifstream などのファイルの名前は、日本語でも開けるように rt_path を通す
  const fileOf = (id?: Id) => id === "std_ifstream" || id === "std_ofstream";
  // 前や後ろに ! - . -> [ ] などを付ける式。(++p)->v や !(cin >> x) のように、( ) がないと意味が変わるものを囲む
  const waits = (x: unknown): boolean => !!x && typeof x === "object" && (((x as { k?: string }).k === "call" && coro.has((x as { fn: Id }).fn)) || Object.entries(x).some(([k, v]) => k !== "ty" && k !== "type" && waits(v)));
  const px = (e: Expr): string => { const t = ex(e); return /^(\+\+|--|[&-]|new\b)/.test(t) || loose(e) ? `(${t})` : t; };
  const loose = (e: Expr) => e.k === "op" && (e.op === "shl" || e.op === "shr") && streamy(e.args[0]); // cout << a は、( ) なしで出す
  const ctorText = (args: Expr[], t?: Type) => args.map((a) => (t?.k === "struct" && fileOf(t.id) ? `rt_path(${ex(a)})` : ex(a))).join(", ");
  // 型(値, 値) の中。個数は size_t に直す
  function makeArgs(t: Type, args: Expr[]): string {
    if (t.k === "raw") return args.map(rawArg).join(", ");
    if (t.k === "pair" || t.k === "tuple") { const ts = t.k === "pair" ? [t.a, t.b] : t.items; return args.map((a, i) => (args.length === ts.length ? conv(a, ts[i]) : ex(a))).join(", "); }
    const elem = t.k === "list" ? t.elem : { k: "char" } as Type;
    if ((t.k === "list" || t.k === "string") && args.length <= 2 && args[0]?.ty && isArithmetic(args[0].ty)) return [`static_cast<std::size_t>(${ex(args[0])})`, ...args.slice(1).map((a) => braceItem(a, elem))].join(", ");
    return args.length === 1 ? conv(args[0], t) : args.map(ex).join(", ");
  }
  // 無名ラムダ・名前の付いたラムダの [ ]
  function captureText(capture: string, inits: string[] = []): string {
    const cap = capture.split(",").map((x) => x.trim()).filter(Boolean).map((x) => x.replace(/^([&*]?)\s*.*#(\w+)$/, (_m, a: string, id: string) => (id === thisId ? (a === "*" ? "*this" : "this") : `${a}${varName(id)}`)));
    if (cap.includes("=") && thisId) cap.push("this");
    return `[${[...new Set(cap), ...inits].join(", ")}]`;
  }
  // [p = std::move(p)]。右の値は外側の名前、左の名前はラムダの中のもの
  const capInits = (cs: CapInit[] | undefined, body: Stmt[]): (() => string[]) => {
    const vs = (cs ?? []).map((c) => ex(c.e));
    return () => (cs ?? []).map((c, i) => { hide(c.id, c.nm, body); return `${c.ref ? "&" : ""}${nameFor(`v:${c.id}`, c.nm, "v", c.id, curScope())} = ${vs[i]}`; });
  };
  let curInd = "  ";
  function lambdaText(e: Expr & { k: "lam" }): string {
    const inits = capInits(e.capInit, e.body);
    const saved = out, ind = curInd;
    out = [];
    pushScope();
    const cap = captureText(e.capture, inits());
    const head = `${cap}(${params({ params: e.params })})${e.mut ? " mutable" : ""}${e.ret && !e.inferRet ? ` -> ${cppType(e.ret)}` : e.ret && e.ret.k !== "raw" && !simpleRet(e.body) ? ` -> ${cppType(e.ret)}` : ""}`;
    const fn = seeFn("ラムダ", e.params);
    inPlain(e.ret, () => (opt.watch ? stmts(e.body, `${ind}  `) : e.body.forEach((x) => stmt(x, `${ind}  `))));
    popScope();
    const lines = out;
    out = saved;
    curInd = ind;
    if (!lines.length) return `${head} {}`;
    if (!opt.watch && !opt.fast) SHORT.set(e, lines.length === 1 && lines[0].length < 90);
    if (lines.length === 1 && (SHORT.get(e) ?? lines[0].length < 90)) return `${head} {${fn} ${lines[0].trim().replace(/\s*\/\/ L\d+$/, "")} }`;
    return `${head} {${fn}\n${lines.join("\n")}\n${ind}}`;
  }
  const simpleRet = (b: Stmt[]) => b.length === 1 && b[0].k === "return";

  const ex = (e: Expr): string => packed(e, ex1);
  function ex1(e: Expr): string {
    const bid = q(e.bid);
    switch (e.k) {
      case "con": return conText(e);
      case "req": return reqText(e);
      case "packE": return `${ex(e.pat)}...`;
      case "packsize": return `sizeof...(${e.nm})`;
      case "fold": return foldText(e);
      case "lit": {
        if (e.as && activeT.size && (activeT.has(e.as) || e.as.startsWith("sizeof..."))) return e.as; // template <int N> の N
        if (e.type.k === "string" && e.ty?.k === "ptr") return cstr(e.value as string); // const char* に渡す "abc"
        if (e.big) return e.big[0] === "-" ? `(${e.big}LL)` : `${e.hex ? `0x${BigInt(e.big).toString(16).toUpperCase()}` : e.big}${e.type.k === "ulong" ? "ULL" : "LL"}`;
        switch (e.type.k) {
          case "int": return e.hex ? `0x${(e.value as number).toString(16).toUpperCase()}` : String(e.value);
          case "uint": return `${e.hex ? `0x${(e.value as number).toString(16).toUpperCase().padStart(8, "0")}` : e.value}u`;
          case "long": return `${e.value}LL`;
          case "ulong": return `${e.value}ULL`;
          case "float": return `${dbl(e.value as number).replace(/\)$/, "")}f${(e.value as number) < 0 ? ")" : ""}`;
          case "double": return dbl(e.value as number);
          case "bool": return e.value ? "true" : "false";
          case "char": return charLiteral(e.value as string);
          case "string": return narrowString(e.value as string);
        }
        throw new Error("内部エラー: 未対応のリテラル");
      }
      case "var": return isThis(e) ? "(*this)" : varName(e.id);
      case "enumVal": return `${enumName(e.id)}::${need(`ev:${e.id}:${e.member}`)}`;
      case "field": {
        const st = ty(e.of);
        if (st.k === "pair" || st.k === "raw") return arrowed(e.of) ? `${px(e.of.of)}->${e.nm ?? e.field}` : `${px(e.of)}.${e.nm ?? e.field}`;
        if (st.k !== "struct") throw new Error("内部エラー: 項目アクセスの対象が構造体ではありません");
        if (arrowed(e.of)) return `${px(e.of.of)}->${fieldName(st.id, e.field, e.nm)}`;
        if (isThis(e.of)) return thisName(st.id, e.field, e.nm);
        return `${px(e.of)}.${fieldName(st.id, e.field, e.nm)}`;
      }
      case "structInit": {
        const s = structs.get(e.id);
        if (!s) throw new Error(`内部エラー: 構造体がありません (${e.id})`);
        if (e.il) return `${structName(e.id)}{${e.fields.map((v) => braceItem(v, e.il!)).join(", ")}}`;
        if (e.ctor && e.br && e.fields.filter(acts).length > 1) return `${structName(e.id)}{${ctorText(e.fields)}}`; // { } の中は、左から順に計算する。( ) は、順番が決まっていない
        if (e.ctor) return `${structName(e.id)}(${ctorText(e.fields, { k: "struct", id: e.id })})`;
        const own = aggFields(s);
        if (!e.fields.length) return `${structName(e.id)}{}`;
        return `${structName(e.id)}{${e.fields.map((v, i) => braceItem(v, own[i]?.type ?? ty(v))).join(", ")}}`;
      }
      case "index": {
        const t = ty(e.of);
        switch (t.k) {
          case "ptr": case "struct": case "raw": case "iter": return `${px(e.of)}[${t.k === "raw" ? rawArg(e.at) : ex(e.at)}]`;
          case "array": if (t.c) return `${px(e.of)}[${e.at.k === "lit" && Number(e.at.value) >= 0 && Number(e.at.value) < t.size && !activeT.size ? ex(e.at) : `rt_index(${ex(e.at)}, ${sizeText(t)})`}]`; // falls through
          case "string": if (pure(e.of)) return watching() ? `rt_sat(${seat(e.of)}, ${ex(e.at)}, __LINE__${hot?.cold ? `, ${hot.cold}` : ""})` : `${px(e.of)}[rt_upto(${ex(e.at)}, ${px(e.of)}.size())]`; // s[s.size()] は '\0' (while (s[i]) の形)。falls through
          case "list": case "bytes": if (watching() && pure(e.of)) return `rt_vat(${seat(e.of)}, ${ex(e.at)}, __LINE__${hot?.cold ? `, ${hot.cold}` : ""})`; return `${px(e.of)}.at(${ex(e.at)})`;
          case "dict": return e.ro ? `${px(e.of)}.at(${conv(e.at, t.key)})` : `${px(e.of)}[${conv(e.at, t.key)}]`; // C++ と同じで、ないキーは 0 や空で作られる
        }
        throw new Error("内部エラー: 添字アクセスの対象が不正です");
      }
      case "nullptr": return "nullptr";
      case "cast": if (e.fwd) {
          const t = e.type as Type & { k: "ref" }, x = ex(e.of);
          return `std::forward<${e.dt ? `decltype(${x})` : refAs(t) ? t.as!.t : t.rv && !t.const ? cppType(t.elem) : cppType(t)}>(${x})`;
        }
        return `${e.how ?? "static"}_cast<${cppType(e.type)}>(${e.how ? ex(e.of) : conv(e.of, e.type)})`;
      case "ctorx": if (!e.args.length && e.type.k === "ptr" && !e.type.smart) return `static_cast<${cppType(e.type)}>(nullptr)`; return e.args.length ? `${cppType(e.type)}(${makeArgs(e.type, e.args)})` : `${cppType(e.type)}{}`;
      case "lam": return lambdaText(e);
      case "asg": return `(${assignExpr({ k: "assign", target: e.target, value: e.value, op: e.op, own: e.own, bid: e.bid })})`;
      case "tget": return `std::get<${e.i}>(${ex(e.of)})`;
      case "rawx": return `${e.name}${e.targs ? `<${typeList(e.targs)}>` : ""}${e.args ? `(${e.args.map((a) => (/printf$|^std::(system|atoi|atof|strlen|strcmp|puts)$/.test(e.name) && a.ty?.k === "string" && a.k !== "lit" ? `${px(a)}.c_str()` : rawArg(a))).join(", ")})` : ""}`;
      case "sizeof": return `static_cast<int>(sizeof(${cppType(e.type)}))`;
      case "rawCppExpr": return `(${e.code})`;
      case "deref": return e.arrow && e.of.ty?.k === "struct" ? `(*${px(e.of)}.operator->())` : `(*${ex(e.of)})`;
      case "incdec": if (e.of.ty?.k === "struct" && !e.prefix && !e.post) return `${e.op}${ex(e.of)}`; return e.prefix ? `${e.op}${ex(e.of)}` : `${ex(e.of)}${e.op}`;
      case "arr": if (!e.items.length && e.type.k === "ptr" && !e.type.smart) return `static_cast<${cppType(e.type)}>(nullptr)`; return e.type.k === "array" && e.type.c ? `{${arrItems(e)}}` : `${cppType(e.type)}{${arrItems(e)}}`;
      case "make": {
        const T = cppType(e.type), a = e.type.k === "struct" ? ctorText(e.args, e.type) : makeArgs(e.type, e.args);
        if (e.how === "arr") return `new ${T}[static_cast<std::size_t>(${ex(e.args[0])})]{${e.args.slice(1).map((x) => conv(x, strip(e.type))).join(", ")}}`;
        return e.how === "new" ? `new ${T}(${a})` : `std::make_${e.how}<${T}>(${a})`;
      }
      case "generic": return genericText(e, bid);
      case "cm": return cmText(e, bid);
      case "callv": return callvText(e);
      case "fnref": return fnName(e.id);
      case "sfield": return `${structName(e.id)}::${fieldName(e.id, e.field, e.field)}`;
      case "brace": throw new Error("内部エラー: 型の決まっていない { } が残っています");
      case "addr": return `&${ex(e.of)}`;
      case "op":
        if (e.op === "cond" && e.ty?.k === "func") return `(${ex(e.args[0])} ? ${cppType(e.ty)}(${ex(e.args[1])}) : ${cppType(e.ty)}(${ex(e.args[2])}))`; // ラムダどうしは型が違うので、そろえる
        if (e.op === "cond" && e.args.some((x) => x.k === "rawx" && x.name === "std::nullopt")) return `(${ex(e.args[0])} ? ${e.args.slice(1).map((x) => `${cppType(ty(e))}(${ex(x)})`).join(" : ")})`;
        if (e.op === "cond") return `(${ex(e.args[0])} ? ${e.args.slice(1).map((x) => (x.k === "arr" ? ex(x) : conv(x, ty(e)))).join(" : ")})`;
        return opExpr(e);
      case "call": {
        const f = funcs.get(e.fn);
        if (!f) return e.fn === "." ? `${px(e.args[0])}.${e.nm}(${e.args.slice(1).map(ex).join(", ")})` : `${e.nm}(${e.args.map(ex).join(", ")})`; // concept の条件の中で、T が決まらないと分からない呼び出し
        const call = callText(f, e.args, e.mtargs ?? e.targs, e.base);
        return coro.has(f.id) ? `(co_await ${call})` : call;
      }
      case "builtin": {
        const b = BUILTINS[e.name];
        const args = e.args.map((a, i) => (b.show && i === 0 ? ex(a) : conv(a, b.params[i])));
        if (e.name === "pi") return "std::numbers::pi_v<double>";
        if (e.name === "euler") return "std::numbers::e_v<double>";
        if (e.name === "tau") return "(2.0 * std::numbers::pi_v<double>)";
        if (e.name === "to_int") return `static_cast<int>(rt_to_int(${args[0]}, ${bid}))`;
        if (e.name === "to_rad") return `((${args[0]}) * std::numbers::pi_v<double> / 180.0)`;
        if (e.name === "to_deg") return `((${args[0]}) * 180.0 / std::numbers::pi_v<double>)`;
        const about = e.name === "fmod" && rapid ? nearly(e.args[0], e.args[1]) : undefined;
        if (about) return `rt_fmod_near(${args[0]}, ${about}, ${args[1]}, ${bid})`;
        const call = `${b.cpp}(${[...args, ...(b.cpp.startsWith("std::") ? [] : [bid])].join(", ")})`;
        return b.ret?.k === "int" ? `static_cast<int>(${call})` : call;
      }
      case "list": {
        const items = e.items.map((a) => braceItem(a, e.elem)).join(", ");
        return `${cppType({ k: "list", elem: e.elem })}{${items}}`;
      }
    }
  }

  // ---- concept ----
  const conName = (c: Con) => (c.id ? need(`cn:${c.id}`) : `std::${c.name}`);
  const conText = (c: Con): string => `${conName(c)}<${typeList(c.targs)}>`;
  const conPrefix = (c: Con): string => `${conName(c)}${c.targs.length ? `<${typeList(c.targs)}>` : ""}`; // template <std::same_as<int> T> のように、1つ目の型を書かない形
  function reqText(e: Expr & { k: "req" }): string {
    pushScope();
    for (const p of e.params) names.delete(`v:${p.id}`);
    const ps = params({ params: e.params });
    const lines = e.reqs.map((r) => "need" in r ? `requires ${ex(r.need)};` : "member" in r ? `typename ${cppType(r.of)}::${r.member};` : r.ret ? `{ ${ex(r.e)} } -> ${conPrefix(r.ret)};` : `${ex(r.e)};`);
    popScope();
    return `requires${ps ? `(${ps})` : ""} { ${lines.join(" ")} }`;
  }
  function foldText(e: Expr & { k: "fold" }): string {
    const items = e.items ?? [], show = (x: Expr) => ex(x);
    if (!activeT.size) { // 展開した形で書く
      if (e.op !== ",") return `(${ex(e.x!)})`;
      const xs = [...(e.left && e.init ? [e.init] : []), ...items, ...(!e.left && e.init ? [e.init] : [])];
      return xs.length ? `(${xs.map((x) => `static_cast<void>(${show(x)})`).join(", ")})` : "static_cast<void>(0)";
    }
    const pats = items.map(show), pat = pats[0] ?? "", bin = e.op === "," ? null : items[0]?.ty && e.x?.k === "op" ? ex({ ...e.x, args: [{ k: "rawCppExpr", code: "A", ty: e.x.args[0].ty }, { k: "rawCppExpr", code: "B", ty: e.x.args[1].ty }] } as Expr).replace(/[()\s]/g, "") : null;
    if (new Set(pats).size > 1 || (bin && bin !== `A${e.op}B`)) mixed = true;
    const p = /^[\p{L}\p{N}_]+$/u.test(pat) || /^\((.*)\)$/s.test(pat) && balanced(pat) ? pat : `(${pat})`;
    const init = e.init ? ex(e.init) : "";
    const empty = e.op === "&&" ? "true" : e.op === "||" ? "false" : e.init ? `(${init})` : "static_cast<void>(0)";
    if (!items.length) return empty === "true" || empty === "false" || e.op === "," ? empty : `(${init})`;
    return `\u0001${empty}\u0004${e.left ? `(${init ? `${init} ${e.op} ` : ""}... ${e.op} ${p})` : `(${p} ${e.op} ...${init ? ` ${e.op} ${init}` : ""})`}\u0002`;
  }
  const balanced = (s: string) => { let d = 0; for (let i = 0; i < s.length; i++) { if (s[i] === "(") d++; else if (s[i] === ")" && --d === 0) return i === s.length - 1; } return false; };

  // メソッドの中の this。this.hp は hp、this.move() は move() と出す (引数や変数と同じ名前なら this->hp)
  let thisId: Id | undefined;
  const isThis = (e: Expr) => e.k === "var" && e.id === thisId;
  const thisName = (sid: Id, fid: Id, nm?: string) => { const n = fieldName(sid, fid, nm); return scopeStack.some((x) => x.has(n)) || (inTemplate && structs.get(sid)?.bases) ? `this->${n}` : n; };
  function callText(f: FuncDef, args: Expr[], targs?: Type[], base?: Id): string {
    // 標準ライブラリと同じ名前の関数は、自分のほうだとはっきり書く (std::vector などを渡すと、std のほうも候補に入るため)
    const mine = !f.static && !f.ns && (Object.hasOwn(ALGOS, f.nm) || Object.hasOwn(GENERICS, f.nm) || /^(apply|invoke|visit|data|size|empty|forward|get|exchange|ref|bind|hash|generate|search|includes|mismatch|exclusive_scan|to_chars|launder|destroy|construct_at)$/.test(f.nm));
    // クラスの関数に < > を付けて呼ぶとき、T の決まっていない所では template と書く (x.template get<int>())
    const word = targs && f.owner && activeT.size ? "template " : "", fn = `${fnName(f.id)}${targs ? `<${typeList(targs)}>` : ""}`;
    if (!hasThis(f)) return `${mine && fnName(f.id) === f.nm ? "u::" : ""}${f.static ? `${structName(ownerOf(f)!)}::${word}` : ""}${fn}(${f.tparams ? args.map(ex).join(", ") : argText(args, f.params)})`;
    const rest = fileOf(f.owner) && f.nm.endsWith("__open") ? ctorText(args.slice(1), { k: "struct", id: f.owner! }) : f.tparams ? args.slice(1).map(ex).join(", ") : argText(args.slice(1), f.params.slice(1));
    const o = args[0], up = base ? `${structName(base)}::` : "";
    if (up && isThis(o)) return `${up}${fn}(${rest})`;
    if (arrowed(o)) return `${px(o.of)}->${word}${fn}(${rest})`;
    if (isThis(o)) return `${inTemplate || scopeStack.some((x) => x.has(fnName(f.id))) ? `this->${word}` : ""}${fn}(${rest})`;
    return `${px(o)}.${word}${fn}(${rest})`;
  }
  function genericText(e: Expr & { k: "generic" }, bid: string): string {
    const g = e.it ? ALGOS[e.name] : GENERICS[e.name];
    const keep = g.mut || e.it || /^(begin|end|make_.*)$/.test(e.name);
    // C の配列は、読むだけなら std::array にして渡す
    const f = e.args[0]?.k === "var" && (e.name === "index_of" || e.name === "contains") ? finders.get(e.args[0].id) : undefined;
    if (f) return e.name === "index_of" ? `rt_f${f}.at(${ex(e.args[1])})` : `(rt_f${f}.at(${ex(e.args[1])}) >= 0)`;
    const args = e.args.map((a) => (!keep && a.ty?.k === "array" && a.ty.c ? `std::to_array(${ex(a)})` : ex(a)));
    const text = g.cpp(args, e.args.map((a) => a.ty ?? ({ k: "raw" } as Type)), e.ty ? cppType(e.ty) : "", bid);
    return rapid && e.name === "sort" && args.length === (e.it ? 2 : 1) ? text.replace(/^std::sort\(/, "rt_order(") : text; // 小さい順なら、if を使わない分け方 (rt_order)
  }
  function cmText(e: Expr & { k: "cm" }, bid: string): string {
    const t = ty(e.of);
    const o = e.of.k === "deref" ? ex(e.of) : px(e.of);
    if (t.k === "raw") return `${arrowed(e.of) ? `${px(e.of.of)}->` : `${o}.`}${e.name}(${e.args.map(rawArg).join(", ")})`;
    const m = [methodsOf(t)![e.name]].flat()[e.mi ?? 0];
    if (m.make) return m.cpp(o, [e.args.length === 1 && e.args[0].ty && !isArithmetic(e.args[0].ty) ? ex(e.args[0]) : e.args.map((a) => (m.make && e.args.length === 1 ? conv(a, m.make) : ex(a))).join(", ")], bid);
    const args = e.args.map((a, i) => conv(a, strip(m.args[i])));
    if (rapid && !activeT.size && e.name === "insert" && t.k === "list" && !(t as { deque?: boolean }).deque && args.length === 2 && ty(e.args[0]).k !== "int" && !m.range && m.args[1] === t.elem) return `rt_put(${o}, ${args.join(", ")})`; // 後ろをずらすのが速い
    const text = m.cpp(o, args, bid);
    return arrowed(e.of) && text.startsWith(`${o}.`) ? `${px(e.of.of)}->${text.slice(o.length + 1)}` : text; // (*p).size() は p->size()
  }
  function callvText(e: Expr & { k: "callv" }): string {
    const t = ty(e.fn);
    const f = e.fn.k === "lam" ? `(${ex(e.fn)})` : px(e.fn);
    return `${f}(${e.args.map((a, i) => (t.k === "raw" ? rawArg(a) : t.k === "func" && t.params[i].k !== "ref" ? conv(a, t.params[i]) : ex(a))).join(", ")})`;
  }

  // "abc" は、となりが文字列なら std::string にしない。書いたとおりの見た目になり、よけいな文字列を作らないので速い
  const plainText = (e: Expr): boolean => e.k === "lit" && e.type.k === "string" && !(e.value as string).includes("\0");
  const beside = (e: Expr, other: Expr): string => plainText(e) && other.k !== "lit" && other.ty && strip(other.ty).k === "string" ? cstr((e as Expr & { k: "lit" }).value as string) : ex(e);
  const bare = (e: Expr): Expr => (e.k === "op" && e.op === "paren" ? bare(e.args[0]) : e);
  // rapid: x * 0.5 + y や y - x / 2 を、かけ算と足し算を一度にする命令にする (rt_mad)。2 の何乗かをかけるときだけなので、答えは変わらない
  function mad(e: Expr & { k: "op" }): string | undefined {
    if (activeT.size || ty(e).k !== "double" || !e.args.every((x) => isArithmetic(ty(x)))) return undefined;
    for (const i of [0, 1]) {
      const m = bare(e.args[i]), y = e.args[1 - i];
      if (m.k !== "op" || ty(m).k !== "double" || !["mul", "div"].includes(m.op) || !m.args.every((x) => isArithmetic(ty(x)))) continue;
      for (const j of m.op === "div" ? [1] : [1, 0]) {
        const minus = e.op === "sub", inner = bare(m.args[j]);
        let by = scale(m.args[j], m.op === "div");
        if (!by && m.op === "mul" && inner.k === "op" && inner.op === "mul" && ty(inner).k === "double" && inner.args.every((x) => isArithmetic(ty(x)))) { // 2 * a * b + c → (a * b) * 2 + c
          const l = [0, 1].find((n) => scale(inner.args[n], false));
          if (l !== undefined) {
            by = scale(inner.args[l], false)!;
            return `rt_mad(${ex(inner.args[1 - l])} * ${ex(m.args[1 - j])}, ${minus && i === 1 ? "-" : ""}${dbl(by)}, ${minus && i === 0 ? `-static_cast<double>(${ex(y)})` : ex(y)})`;
          }
        }
        if (!by) continue;
        return `rt_mad(${ex(m.args[1 - j])}, ${minus && i === 1 ? "-" : ""}${dbl(by)}, ${minus && i === 0 ? `-static_cast<double>(${ex(y)})` : ex(y)})`;
      }
    }
    return undefined;
  }
  // 2 の何乗かをかける (割る) なら、かける数
  const scale = (e: Expr, div: boolean): number | undefined => {
    const c = bare(e);
    if (c.k !== "lit" || typeof c.value !== "number" || !(c.value > 0) || c.value === 1 || !Number.isInteger(Math.log2(c.value)) || Math.abs(Math.log2(c.value)) > 40) return undefined;
    return div ? 1 / c.value : c.value;
  };
  // rapid: (x * 3 + y) / 2 を x * 1.5 + y * 0.5 にする。2 の何乗かで割っても端数は出ないので、答えは同じ。y のほうは x を待たずに計算できる
  function spread(e: Expr & { k: "op" }): string | undefined {
    if (activeT.size || ty(e).k !== "double" || !e.args.every((x) => isArithmetic(ty(x)))) return undefined;
    for (const j of e.op === "div" ? [1] : [1, 0]) {
      const by = scale(e.args[j], e.op === "div"), m = bare(e.args[1 - j]);
      if (!by || m.k !== "op" || (m.op !== "add" && m.op !== "sub") || ty(m).k !== "double") continue;
      for (const i of [0, 1]) {
        const t = bare(m.args[i]), y = bare(m.args[1 - i]);
        if (t.k !== "op" || t.op !== "mul" || ty(t).k !== "double" || !["var", "lit"].includes(y.k) || !isArithmetic(ty(y)) || !t.args.every((x) => isArithmetic(ty(x)))) continue;
        for (const l of [1, 0]) {
          const c = bare(t.args[l]);
          if (c.k !== "lit" || typeof c.value !== "number" || !(Math.abs(c.value) > 1e-6 && Math.abs(c.value) < 1e6)) continue;
          return `rt_mad(${ex(y)}, ${dbl(m.op === "sub" && i === 0 ? -by : by)}, ${ex(t.args[1 - l])} * ${dbl((m.op === "sub" && i === 1 ? -by : by) * c.value)})`;
        }
      }
    }
    return undefined;
  }
  // rapid: a / b のだいたいの値を、a の答えを待たずに出す式。a は、変数 2 つまでの、数をかけて足すだけの式。b は正の数
  function nearly(a: Expr, b: Expr): string | undefined {
    const d = bare(b), by = d.k === "lit" && typeof d.value === "number" ? d.value : 0, terms = new Map<Id, { e: Expr; by: number }>();
    if (activeT.size || !(by > 1e-9 && by < 1e15) || bare(a).k !== "op") return undefined;
    let rest = 0;
    const walk = (x: Expr, k: number): boolean => {
      const e = bare(x);
      if (!e.ty || !isArithmetic(e.ty)) return false;
      if (e.k === "lit") { rest += k * Number(e.value); return typeof e.value === "number"; }
      if (e.k === "var") { const t = terms.get(e.id) ?? { e, by: 0 }; t.by += k; terms.set(e.id, t); return true; }
      if (e.k !== "op" || e.ty.k !== "double") return false; // 整数どうしの計算は、あふれや切り捨てがある
      if (e.op === "neg") return walk(e.args[0], -k);
      if (e.op === "add" || e.op === "sub") return walk(e.args[0], k) && walk(e.args[1], e.op === "sub" ? -k : k);
      const c = [1, 0].find((i) => bare(e.args[i]).k === "lit" && (i === 1 || e.op === "mul"));
      if (c === undefined || (e.op !== "mul" && e.op !== "div")) return false;
      const v = Number((bare(e.args[c]) as Expr & { k: "lit" }).value);
      return v !== 0 && walk(e.args[1 - c], e.op === "div" ? k / v : k * v);
    };
    if (!walk(a, 1 / by) || !terms.size || terms.size > 2 || ![rest, ...[...terms.values()].map((t) => t.by)].every(Number.isFinite)) return undefined;
    const [x, y] = [...terms.values()].sort((p, q) => Number(ty(q.e).k === "double") - Number(ty(p.e).k === "double")); // 小数のほうが、前の回の答えを待つことが多い
    return `rt_mad(${ex(x.e)}, ${dbl(x.by)}, ${[...(y ? [`${ex(y.e)} * ${dbl(y.by)}`] : []), ...(rest || !y ? [dbl(rest)] : [])].join(" + ")})`;
  }
  // rapid: (a * 73 + 41) % 100000 の形。何回分引くかを、かけ算の答えを待たずに a から出す (rt_lcg)。答えは同じ
  function lcg(e: Expr & { k: "op" }): string | undefined {
    const M = bare(e.args[1]), int = (x: Expr) => ty(x).k === "int";
    const num = (x: Expr) => { const b = bare(x); return b.k === "lit" && typeof b.value === "number" && Number.isInteger(b.value) && Math.abs(b.value) < 2 ** 31 && int(b) ? b.value : undefined; };
    const m = num(M);
    if (!rapid || activeT.size || !int(e) || !e.args.every(int) || !m || m < 3 || Number.isInteger(Math.log2(m))) return undefined;
    let a = bare(e.args[0]), c = 0;
    if (a.k === "op" && (a.op === "add" || a.op === "sub") && a.args.every(int)) {
      const r = num(a.args[1]), l = a.op === "add" ? num(a.args[0]) : undefined;
      if (r === undefined && l === undefined) return undefined;
      c = r !== undefined ? (a.op === "sub" ? -r : r) : l!;
      a = bare(a.args[r !== undefined ? 0 : 1]);
    }
    if (a.k !== "op" || a.op !== "mul" || !a.args.every(int)) return undefined;
    const i = [1, 0].find((j) => (num((a as Expr & { k: "op" }).args[j]) ?? 0) > 1);
    if (i === undefined || num(a.args[1 - i]) !== undefined) return undefined;
    return `rt_lcg<${num(a.args[i])}, ${c}, ${m}>(${ex(a.args[1 - i])})`;
  }
  // rapid: くり返しの間変わらない n を、いろいろな d で割った余り (割り切れるかを順に確かめる形)。小数の割り算で出す (rt_imod)
  function tries(e: Expr & { k: "op" }): string | undefined {
    const [n, d] = e.args, int = (x: Expr) => strip(ty(x)).k === "int";
    if (!rapid || !moving || activeT.size || !int(e) || !int(n) || !int(d) || bare(d).k === "lit") return undefined;
    let vars = 0, ok = true;
    nodes(n, (o) => { if (o.k === "var") { vars++; if (moving!.has(o.id)) ok = false; } else if (o.k !== "lit" && !(o.k === "op" && ["add", "sub", "mul"].includes(o.op))) ok = false; });
    return ok && vars ? `rt_imod(${ex(n)}, ${ex(d)})` : undefined;
  }
  // rapid: if (i % 3 == 0) のような if があるくり返しを、3 回分ずつまとめる (rt_by)。何回目かが先に分かるので、余りの計算も if もいらなくなる
  let phase: { id: Id; n: number } | undefined; // まとめているくり返しの変数と、rt_r番号
  const modOf = (o: unknown, id: Id): number | undefined => {
    const e = o as Expr;
    if (e.k !== "op" || e.op !== "mod") return undefined;
    const v = bare(e.args[0]), m = bare(e.args[1]);
    return v.k === "var" && v.id === id && ty(v).k === "int" && m.k === "lit" && ty(m).k === "int" && Number(m.value) >= 2 ? Number(m.value) : undefined;
  };
  function laps(s: Stmt & { k: "for" }): { by: number; from: number; to: Expr; le: boolean } | undefined {
    if (!rapid || phase || activeT.size || blind || (watching() && !hot) || s.par || s.more?.length || s.steps?.length || s.init.k !== "decl" || s.init.type.k !== "int" || s.step.k !== "assign" || s.step.op !== "add") return undefined;
    const id = s.init.id, a = s.init.init && bare(s.init.init), t = bare(s.step.target), by = bare(s.step.value), c = bare(s.cond);
    if (a?.k !== "lit" || ty(a).k !== "int" || !(Number(a.value) >= 0 && Number(a.value) < 1e6) || t.k !== "var" || t.id !== id || by.k !== "lit" || Number(by.value) !== 1 || c.k !== "op" || (c.op !== "lt" && c.op !== "le")) return undefined;
    const v = bare(c.args[0]), z = bare(c.args[1]), to = changes(s.body);
    if (v.k !== "var" || v.id !== id || to.has(id) || ty(z).k !== "int" || !(z.k === "lit" || (z.k === "var" && !to.has(z.id) && z.id !== id && ownVars().has(z.id)))) return undefined;
    // 中は、ほかの関数に行かない短い計算だけ。ループを抜ける文や、中のくり返しがあれば、やめる
    if (!smooth(s.body)) return undefined;
    let n = 1, size = 0, ok = true;
    const forks = new Set<number>(), gcd = (x: number, y: number): number => (y ? gcd(y, x % y) : x);
    nodes(s.body, (o) => {
      size++;
      if (LOOPS.includes(o.k) || ["break", "return", "switch", "lambda"].includes(o.k) || (o.k === "decl" && o.static)) ok = false;
      const m = modOf(o, id);
      if (m) n = Math.min(1e6, (n * m) / gcd(n, m));
      if (o.k === "if" || (o.k === "op" && o.op === "cond")) nodes(o.k === "if" ? o.cond : o.args[0], (x) => { const f = modOf(x, id); if (f) forks.add(f); });
    });
    return ok && forks.size && n <= 16 && n * size <= 600 ? { by: n, from: Number(a.value), to: z, le: c.op === "le" } : undefined;
  }
  function opExpr(e: Expr & { k: "op" }): string {
    const a = e.args;
    const lap = phase && modOf(e, phase.id);
    if (lap) return `(rt_r${phase!.n} % ${lap})`;
    switch (e.op) {
      case "paren": return `(${ex(a[0])})`;
      case "add": case "sub": {
        const m = rapid ? mad(e) : undefined;
        if (m) return m;
        if (e.op === "add") return `(${beside(a[0], a[1])} + ${beside(a[1], a[0])})`;
        return `(${ex(a[0])} - ${ex(a[1])})`;
      }
      case "mul": case "div": case "idiv": {
        const m = rapid && e.op !== "idiv" ? spread(e) : undefined;
        if (m) return m;
        if (e.op === "mul") return `(${ex(a[0])} * ${ex(a[1])})`;
        return `(${ex(a[0])} / ${ex(a[1])})`;
      }
      case "mod": return lcg(e) ?? tries(e) ?? `(${ex(a[0])} % ${ex(a[1])})`;
      case "neg": return `(-${px(a[0])})`;
      case "eq": case "ne": case "lt": case "le": case "gt": case "ge": {
        const sym = { eq: "==", ne: "!=", lt: "<", le: "<=", gt: ">", ge: ">=" }[e.op];
        // unique_ptr と普通のポインタは、そのままでは比べられない
        const raw = a.every((x) => x.ty?.k === "ptr") && a.some((x) => x.ty?.k === "ptr" && x.ty.smart);
        const side = (x: Expr) => (raw && x.ty?.k === "ptr" && x.ty.smart ? `${px(x)}.get()` : beside(x, x === a[0] ? a[1] : a[0]));
        return `(${side(a[0])} ${sym} ${side(a[1])})`;
      }
      case "cmp": return `(${beside(a[0], a[1])} <=> ${beside(a[1], a[0])})`;
      case "and": return `(${ex(a[0])} && ${ex(a[1])})`;
      case "or": return `(${ex(a[0])} || ${ex(a[1])})`;
      case "not": return `(!${px(a[0])})`;
      case "bitAnd": return `(${ex(a[0])} & ${ex(a[1])})`;
      case "bitOr": return `(${ex(a[0])} | ${ex(a[1])})`;
      case "bitXor": return `(${ex(a[0])} ^ ${ex(a[1])})`;
      case "bitNot": return `(~${px(a[0])})`;
      case "shl": if (streamy(a[0])) return `${ex(a[0])} << ${loose(a[1]) ? px(a[1]) : e.own ? ex(a[1]) : shown(a[1])}`; return `(${ex(a[0])} << ${ex(a[1])})`;
      case "shr": if (streamy(a[0])) return `${ex(a[0])} >> ${loose(a[1]) ? px(a[1]) : ex(a[1])}`; return `(${ex(a[0])} >> ${ex(a[1])})`;
      case "len": return `static_cast<int>(std::size(${ex(a[0])}))`;
    }
    throw new Error(`内部エラー: 未対応の演算 ${e.op}`);
  }

  const streamy = (e: Expr) => e.ty?.k === "struct" && lineage(e.ty.id).includes("std_ios");
  // << で出す値。リストなど、C++ がそのままでは出せないものは rt_show を通す
  function shown(e: Expr): string {
    const t = ty(e);
    if (["list", "array", "dict", "enum", "set", "pair", "tuple", "opt", "queue"].includes(t.k) && !(t.k === "array" && t.c && t.elem.k === "char")) return `rt_show(${ex(e)})`;
    if (t.k === "ptr" && !t.smart && t.elem.k === "char") return ex(e);
    if (t.k === "ptr") return `static_cast<const void*>(${ex(e)}${t.smart ? ".get()" : ""})`;
    return e.k === "op" && ["cond", "paren"].includes(e.op) ? ex(e) : e.k === "lit" && t.k === "string" ? cstr(e.value as string) : ex(e);
  }

  // ---------- 文 ----------
  // ラムダや defer の中身。外の関数がコルーチンでも、中は普通の関数
  function inPlain(ret: Type | undefined, f: () => void) {
    const c = curCoro, rt = curRet, h = hot;
    hot = undefined; // ラムダの中は、別の関数
    curCoro = false;
    curRet = ret;
    f();
    curCoro = c;
    curRet = rt;
    hot = h;
  }
  let curCoro = false;
  let curRet: Type | undefined;
  let tmp = 0;
  // within の中で、外側の同じ名前の変数を使っていなければ、C++ でも同じ名前のまま隠してよい
  function hide(id: string, nm: string | undefined, within: unknown): void {
    if (nm === undefined) return;
    let used = false;
    const hit = (x: string) => { if (x !== id && varNm.get(x) === nm) used = true; };
    const scan = (x: unknown): void => {
      if (used || !x || typeof x !== "object") return;
      if (Array.isArray(x)) { x.forEach(scan); return; }
      const o = x as Record<string, unknown>;
      if (o.k === "var" && typeof o.id === "string") hit(o.id);
      if (typeof o.capture === "string") for (const m of o.capture.matchAll(/#(\w+)/g)) hit(m[1]);
      for (const [k, v] of Object.entries(o)) if (k !== "ty" && k !== "type") scan(v);
    };
    scan(within);
    if (!used) reuse.add(`v:${id}`);
    varNm.set(id, nm);
  }
  const strip = (t: Type): Type => (t.k === "ref" ? t.elem : t);
  const cm = (bid?: string, extra = "") => (bid ? `  // ${bid}${extra}` : extra ? `  //${extra}` : "");
  const line = (ind: string, code: string, bid?: string, extra = "") => void out.push(`${ind}${code}${cm(bid, extra)}`);

  function declInline(s: Stmt & { k: "decl" }): { code: string; extra: string } {
    if (s.type.k === "func" && s.init?.k === "lam") nameFor(`v:${s.id}`, s.nm ?? s.id, "v", s.id, curScope());
    const init = s.init ? (s.auto ? ex(s.init) : s.type.k === "ref" && s.init.k !== "lit" && s.init.k !== "arr" ? ex(s.init) : conv(s.init, strip(s.type))) : undefined; // 最初の値の中は、まだ外側の名前
    const n = nameFor(`v:${s.id}`, s.nm ?? s.id, "v", s.id, curScope());
    const T = declText(s.type, n, s.const);
    const st = s.static ? "static " : "";
    const code = s.auto && s.init ? `${st}auto ${n} = ${init}`
      : s.ctorArgs?.length ? `${st}${T}(${s.type.k === "struct" ? ctorText(s.ctorArgs, s.type) : makeArgs(s.type, s.ctorArgs)})`
      : s.init ? `${st}${T} = ${init}`
      : `${st}${T}${s.uninit || (s.type.k === "struct" && structs.get(s.type.id)?.extern) || s.type.k === "raw" ? "" : "{}"}`;
    return { code, extra: note(n, s.nm) };
  }

  // ---- rapid: 裏で使う C++ (runtime/rt_fast.hpp)。行の数は変えない ----
  const nodes = (x: unknown, f: (o: Stmt | Expr, up?: Stmt | Expr, key?: string) => void, up?: Stmt | Expr, key?: string): void => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach((y) => nodes(y, f, up, key)); return; }
    const o = x as Stmt | Expr;
    if (o.k) f(o, up, key);
    if (o.k === "expr") return nodes(o.e, f, o, "e"); // 型検査が、元の形も残している
    for (const [k, v] of Object.entries(o)) if (k !== "ty" && k !== "type") nodes(v, f, o.k ? o : up, o.k ? k : key);
  };
  // s = s + a + b (s は 1 つの変数) なら [a, b]。s += a; s += b; と同じ。毎回、長い文字列を丸ごと写さずにすむ
  function joined(s: Stmt & { k: "assign" }): Expr[] | undefined {
    const t = s.target;
    if (s.op || t.k !== "var" || ty(t).k !== "string") return undefined;
    const parts: Expr[] = [];
    let e = bare(s.value);
    while (e.k === "op" && e.op === "add") { parts.unshift(e.args[1]); e = bare(e.args[0]); }
    if (e.k !== "var" || e.id !== t.id || !parts.length || !parts.every((p) => ["string", "char"].includes(ty(p).k))) return undefined;
    let ok = true; // s を使うもの・変えるかもしれないものが混ざっていたら、そのまま
    nodes(parts, (o) => { if ((o.k === "var" && o.id === t.id) || !["var", "lit", "op", "index", "field", "builtin", "generic", "cast"].includes(o.k) || (o.k !== "lit" && "ty" in o && o.ty && ["struct", "raw", "ref", "ptr"].includes(o.ty.k))) ok = false; });
    return ok ? parts : undefined;
  }
  // 後ろに足すだけの文なら、足す先の変数
  function addsTo(o: Stmt | Expr): (Expr & { k: "var" }) | undefined {
    const v = o.k === "append" ? o.list : o.k === "expr" && o.e.k === "cm" && o.e.name === "push_back" ? o.e.of : o.k === "assign" && ty(o.target).k === "string" && (o.op === "add" ? ["string", "char"].includes(ty(o.value).k) : joined(o)) ? o.target : undefined;
    if (v?.k !== "var" || isThis(v)) return undefined;
    const t = ty(v);
    return t.k === "string" ? (o.k === "assign" ? v : undefined) : t.k === "list" && !t.deque && isArithmetic(t.elem) && t.elem.k !== "bool" ? v : undefined;
  }
  let mine = new Set<Id>(); // 今の関数の中だけのもので、ほかから見えない変数
  let quiet = false; // 今の関数に、ラムダや生の C++ など、変数の使われ方が分からなくなるものがない
  const finders = new Map<Id, number>(); // さがすための索引 (rt_finder) を付けたリスト
  const held = new Set<Id>(); // 外側のくり返しで、もう手元に持っているもの
  function lookInside(body: Stmt[], ps: Param[]): void {
    quiet = rapid && !activeT.size;
    mine = new Set();
    if (!quiet) return;
    for (const p of ps) if (p.type.k !== "ref") mine.add(p.id);
    nodes(body, (o) => {
      if (["rawCpp", "rawCppExpr", "lam", "lambda", "defer", "goto", "label", "addr"].includes(o.k)) quiet = false;
      if (o.k === "decl" && !o.static && o.type.k !== "ref") mine.add(o.id);
    });
    // 関数に渡したり、別の名前を付けたりしたものは、ほかからも見えるとみなす
    nodes(body, (o, up, key) => {
      if (o.k !== "var" || !mine.has(o.id) || !up) return;
      const ok = up.k === "decl" ? up.type.k !== "ref" && !up.auto : (["append", "cm", "erase", "clear", "resize", "return", "print", "assign", "expr", "builtin", "builtinStmt", "len", "forEach", "index", "if", "while", "for"].includes(up.k) && key !== "call") || (up.k === "op" && !["cond", "paren"].includes(up.op));
      if (!ok) mine.delete(o.id);
    });
  }
  const rootOf = (e: Expr): Expr => (["field", "index", "deref"].includes(e.k) ? rootOf((e as Expr & { k: "deref" }).of) : bare(e) !== e ? rootOf(bare(e)) : e);
  // くり返しの中で、後ろに足すだけにしか使っていないリストと文字列 (tail) と、何度もさがすだけで中身の変わらないリスト (find)
  function loopVars(s: Stmt): { tail: (Expr & { k: "var" })[]; find: (Expr & { k: "var" })[] } {
    const none = { tail: [], find: [] };
    if (!quiet || !["for", "while", "doWhile", "repeat", "forEach", "forEachKV", "forever"].includes(s.k) || waits(s)) return none;
    const add = new Map<Id, { v: Expr & { k: "var" }; n: number }>(), used = new Map<Id, number>(), types: [Type, Id | undefined][] = [];
    const find = new Map<Id, Expr & { k: "var" }>(), busy = new Set<Id>();
    // far: ほかの関数などが、変数に触れるかもしれない。leave: 途中で抜ける。writes: どこかを書きかえるが、どこかは分からない
    let far = false, leave = false, no = false, writes = false;
    const put = (e: Expr) => { const r = rootOf(e); if (r.k === "var" && ownVars().has(r.id) && !isThis(r) && !hasDeref(e)) busy.add(r.id); else writes = true; };
    nodes(s, (o, up, key) => {
      if (o.k === "waitFrame" || ("par" in o && o.par)) no = true;
      if (o.k === "decl") { used.set(o.id, Infinity); busy.add(o.id); if (o.type.k === "ref") writes = true; }
      const v = addsTo(o);
      if (v) { const a = add.get(v.id) ?? { v, n: 0 }; a.n += o.k === "assign" && !o.op ? 2 : 1; add.set(v.id, a); }
      if (o.k === "var") {
        used.set(o.id, (used.get(o.id) ?? 0) + 1);
        const t = ty(o), el = t.k === "list" && !t.deque ? t.elem : undefined;
        if (up?.k === "generic" && !up.it && (up.name === "index_of" || up.name === "contains") && up.args[0] === o && el && ((isArithmetic(el) && el.k !== "bool") || el.k === "string")) find.set(o.id, o);
        else if (!(up?.k === "index" && key === "of") && !(up?.k === "op" && up.op === "len") && !(up?.k === "cm" && up.of === o && ["size", "empty"].includes(up.name)) && !(up?.k === "forEach" && up.list === o && !up.mode)) busy.add(o.id); // 読むだけではないかもしれない
      }
      if (o.k === "assign" || o.k === "asg") put(o.target);
      if (o.k === "incdec") put(o.of);
      if (["append", "erase", "clear", "resize"].includes(o.k)) put((o as Stmt & { k: "clear" }).list);
      if (o.k === "cm" && [methodsOf(ty(o.of))?.[o.name]].flat()[o.mi ?? 0]?.mut) put(o.of);
      if ((o.k === "generic" && (o.it || GENERICS[o.name]?.mut)) || (o.k === "bind" && o.ref) || (o.k === "forEach" && o.mode) || o.k === "forEachKV" || (o.k === "builtin" && BUILTINS[o.name]?.params.some((p) => p.k === "ref"))) writes = true;
      const t = "ty" in o && o.ty ? strip(o.ty) : o.k === "decl" ? strip(o.type) : undefined;
      const fresh = o.k === "lit" || o.k === "builtin" || (o.k === "op" && !["cond", "paren"].includes(o.op)); // その場で作った値なので、足す先と同じものではない
      if (t && !fresh) types.push([t, o.k === "var" ? o.id : undefined]);
      if (["call", "callStmt", "callv", "fnref", "rawx", "structInit", "make", "delete"].includes(o.k) || (t && ["struct", "raw", "func", "ptr"].includes(t.k))) far = true;
      if (o.k === "throw" || o.k === "return") leave = true;
    });
    if (no) return none;
    const named = (v: Expr & { k: "var" }) => /^[A-Za-z_]\w*$/.test(names.get(`v:${v.id}`) ?? "");
    // 同じ型の、ほかの名前のものが、実は同じものかもしれない
    const twin = (v: Expr & { k: "var" }) => types.some(([t, id]) => id !== v.id && !(id !== undefined && (mine.has(id) || (ownVars().has(id) && ownVars().has(v.id)))) && typeEq(t, ty(v)));
    return {
      tail: [...add.values()].filter(({ v, n }) => !held.has(v.id) && used.get(v.id) === n && named(v) && (mine.has(v.id) || (!far && !leave && !twin(v)))).map((x) => x.v),
      find: far || writes ? [] : [...find.values()].filter((v) => !finders.has(v.id) && !held.has(v.id) && !busy.has(v.id) && named(v) && !twin(v)),
    };
  }
  const hasDeref = (e: Expr): boolean => e.k === "deref" || (e.k === "index" && !["list", "string", "array", "dict"].includes(strip(ty(e.of)).k)) || (["field", "index"].includes(e.k) || (e.k === "op" && e.op === "paren") ? hasDeref(e.k === "op" ? e.args[0] : (e as Expr & { k: "field" }).of) : false);

  // ---- 値を見る C++ のくり返しを速くする ----
  // くり返しの中の数の変数は、写し (同じ名前の、だれにも場所を教えない変数) で計算する。値を見せる場所 (rt_s番号) へは、必要なときだけ書く:
  //   ・失敗しない文 (足し算など) … 止まる用事があるときだけ (RT_HOT)
  //   ・リストの番号を使う文 … 止まる用事があるときと、番号が範囲の外だったときだけ (RT_COLD)
  //   ・ほかの、失敗するかもしれない文 (関数の呼び出しなど) … エラーで止まったときに正しい値が見えるように、変わったものを先に書く (RT_SYNC)
  // 用事があるかは、くり返しの 1 回ごとに 1 度だけ見る (RT_TURN)
  interface Slot { n: number; bit?: number; put?: string } // rt_s番号。put: 書き方が決まっているもの (rt_tail)
  interface Hot { slot: Map<Id, Slot>; dirty: Set<Id>; scope: Id[]; views: Map<Id, string>; turns: number; stale?: boolean; cold?: string } // dirty: 見せる場所へまだ書いていないもの ("#" は、今見せる変数の印)。cold: 範囲の外だったときに呼ぶもの。views: くり返しの間、場所と長さを手元に持つリスト (rt_view)。turns: 用事を最後に見てから、ここまでに回るかもしれない回数。stale: ほかの関数に行って戻ってきたので、用事を見直す
  let moving: Set<Id> | undefined; // rapid: 今いる、いちばん内側のくり返しの中で変わる変数
  let ring: Stmt | undefined; // rapid: そのくり返し
  let hot: Hot | undefined;
  let solo = new Set<Id>(); // 今の関数の数の変数のうち、別の名前や場所 (& や参照) から触れられないもの
  let blind = false; // 今の関数に、型の決まらない式がある (可変長の template の中など)。くり返しを調べる書きかえはしない
  const LOOPS = ["for", "while", "doWhile", "repeat", "forEach", "forEachKV", "forever"];
  const small = (t: Type) => isArithmetic(t) || t.k === "bool" || t.k === "enum";
  function findSolo(body: Stmt[], ps: Param[]): void {
    solo = new Set();
    blind = false;
    nodes(body, (o) => { if ((o.k === "op" || o.k === "generic" || o.k === "builtin") && o.args.some((a) => !a.ty) || (o.k === "assign" && !o.target.ty)) blind = true; });
    if (!opt.watch || activeT.size || blind) return;
    let ok = true;
    for (const p of ps) if (small(p.type)) solo.add(p.id);
    nodes(body, (o) => {
      if (["rawCpp", "rawCppExpr", "goto", "label", "defer"].includes(o.k)) ok = false;
      if (o.k === "decl" && !o.static && small(o.type)) solo.add(o.id);
      if (o.k === "forEach" && !o.mode && !o.rv && small(o.vt ?? ((ty(o.list) as { elem?: Type }).elem ?? { k: "string" }))) solo.add(o.id);
    });
    if (!ok) { solo.clear(); return; }
    // out: ここに書いた変数は、別の所から触れられるかもしれない
    const args = (as: Expr[], ps?: { type: Type }[]) => as.forEach((a, i) => walk(a, !ps?.[i] || !!(ps[i] as Param).pk || ps[i].type.k === "ref" || !["int", "double", "bool", "string", "list", "struct", "enum"].includes(ps[i].type.k) && !small(ps[i].type)));
    const walk = (x: unknown, out: boolean): void => {
      if (!x || typeof x !== "object") return;
      if (Array.isArray(x)) { x.forEach((y) => walk(y, out)); return; }
      const o = x as Stmt | Expr;
      const each = (to: boolean, skip = "") => { for (const [k, v] of Object.entries(o)) if (k !== "ty" && k !== "type" && k !== skip) walk(v, to); };
      switch (o.k) {
        case "var": if (out) solo.delete(o.id); return;
        case "lit": return;
        case "expr": walk(o.e, false); return;
        case "decl": walk(o.init, o.type.k === "ref"); walk(o.ctorArgs, o.type.k === "struct"); return;
        case "op":
          if (o.op === "paren") { walk(o.args, out); return; }
          if (o.op === "cond") { walk(o.args[0], false); walk(o.args.slice(1), out); return; }
          walk(o.args, o.args.some((a) => { const t = strip(ty(a)); return !small(t) && !["string", "list"].includes(t.k); })); return;
        case "incdec": walk(o.of, out); return;
        case "assign": walk(o.target, ty(o.target).k === "raw"); walk(o.value, ty(o.target).k === "raw"); return;
        case "asg": walk(o.target, out); walk(o.value, false); return;
        case "call": case "callStmt": args(o.args, funcs.get(o.fn)?.params); return;
        case "builtin": case "builtinStmt": args(o.args, BUILTINS[o.name]?.params.map((t) => ({ type: t }))); return;
        case "structInit": walk(o.fields, !!o.ctor || (structs.get(o.id)?.fields.some((f) => f.type.k === "ref") ?? true)); return;
        case "generic": walk(o.args, !!o.it || !!GENERICS[o.name]?.mut); return;
        case "return": walk(o.value, curRet?.k === "ref"); return;
        case "forEach": walk(o.list, false); walk(o.body, false); return;
        case "cast": walk(o.of, out || o.type.k === "ref"); return;
        case "append": case "erase": case "clear": case "resize": case "print": case "index": case "field": case "if": case "switch": case "while": case "doWhile": case "repeat": case "for": case "forever": case "scope":
        case "assert": case "try": case "throw": case "list": case "comment": case "break": case "continue": case "waitFrame": case "enumVal": case "sizeof": each(false); return;
        case "cm": walk(o.of, false); walk(o.args, !["list", "string", "dict"].includes(strip(ty(o.of)).k)); return;
        default: if (!(o as { k?: string }).k) { each(out); return; } each(true); // 場合分け (case) や catch は、k がない
      }
    };
    walk(body, false);
  }
  // その文で最初に計算する式 (中のブロックは入れない)
  const heads = (s: Stmt): unknown[] => {
    if (s.k === "if") return [s.cond, ...(s.else?.length === 1 && s.else[0].k === "if" && !s.else[0].ct ? heads(s.else[0]) : [])];
    if (s.k === "switch") return [s.value];
    if (s.k === "for") return [s.init, s.more, s.cond];
    if (s.k === "while") return [s.cond];
    if (s.k === "repeat") return [s.count];
    if (s.k === "forEach" || s.k === "forEachKV") return [s.list];
    return ["doWhile", "forever", "scope", "try"].includes(s.k) ? [] : [s];
  };
  const SAFE = new Set(["sqrt", "sin", "cos", "atan2", "to_rad", "to_deg", "atan", "tanh", "fabs", "floor", "ceil", "round", "trunc", "sign", "min_d", "max_d", "min_i", "max_i", "pi", "euler", "tau", "to_double"]); // エラーで止まることのない組み込み関数
  const seat = (e: Expr) => (e.k === "var" && hot?.views.get(e.id)) || px(e);
  const spot = (e: Expr & { k: "index" }) => ["string", "list", "bytes"].includes(ty(e.of).k) && pure(e.of); // rt_vat か rt_sat になる
  // エラーで止まることも、ほかの関数に行くこともない式や文か (整数を 0 で割ると、知らせを出さずに落ちるので、数えない)。spots: リストの番号は、あってもよい
  function calm(x: unknown, spots = false): boolean {
    let ok = true;
    nodes(x, (o) => {
      if (!ok) return;
      if (o.k === "decl" ? !small(o.type) : o.k === "assign" ? !small(ty(o.target))
        : ["break", "continue", "comment", "enumVal", "sizeof"].includes(o.k) ? false
        : o.k === "index" ? !spots || !spot(o) : o.k === "builtin" ? !SAFE.has(o.name) : o.k === "generic" ? !(o.args[0]?.k === "var" && finders.has(o.args[0].id) && ["index_of", "contains"].includes(o.name)) && (!["abs", "min", "max"].includes(o.name) || !small(ty(o)) || !o.args.every((a) => small(strip(ty(a)))))
        : o.k === "return" ? !!o.value && !small(ty(o.value)) : o.k === "expr" ? false
        : o.k === "var" ? !(small(strip(ty(o))) || ["list", "string", "struct", "array"].includes(strip(ty(o)).k)) : o.k === "field" ? hasDeref(o) || !small(strip(ty(o)))
        : ["lit", "op", "asg", "incdec", "cast"].includes(o.k) ? !small(ty(o as Expr)) || (o.k === "op" && o.args.some((a) => !small(strip(ty(a))) && o.op !== "len")) : true) ok = false;
    });
    return ok;
  }
  // 中のブロックまで全部、失敗しない (リストの番号は、あってもよい) か
  const smooth = (l: Stmt[]): boolean => l.every((x) => x.k === "if" ? !x.ct && calm([x.cond], true) && smooth(x.then) && smooth(x.else ?? []) : x.k === "scope" ? smooth(x.body)
    : x.k === "for" ? !x.par && calm([x.init, x.more, x.cond, x.step, x.steps], true) && smooth(x.body) : x.k === "while" || x.k === "doWhile" ? calm([x.cond], true) && smooth(x.body) : x.k === "repeat" ? calm([x.count], true) && smooth(x.body) : calm([x], true));
  // 自分で作った operator * -> ++ [] を呼ぶかもしれない式か
  const onClass = (o: Stmt | Expr): boolean => (o.k === "deref" || o.k === "incdec" || o.k === "index") && strip(ty(o.of)).k === "struct";
  // ほかの関数や、入力待ちなどに行くか。その間に「止める」が押されるかもしれない
  function visits(x: unknown): boolean {
    let yes = false;
    nodes(x, (o) => {
      if (["call", "callStmt", "callv", "rawx", "structInit", "make", "delete", "lam", "throw"].includes(o.k) || (o.k === "decl" && o.type.k === "struct") || (o.k === "op" && (o.own || o.args.some((a) => ["struct", "raw"].includes(strip(ty(a)).k)))) || onClass(o)
        || (o.k === "generic" && !calm([o], true)) || ((o.k === "builtin" || o.k === "builtinStmt") && !SAFE.has(o.name)) || (["assign", "asg"].includes(o.k) && (!!(o as Stmt & { k: "assign" }).own || ty((o as Stmt & { k: "assign" }).target).k === "struct"))) yes = true;
    });
    return yes;
  }
  const changes = (x: unknown): Set<Id> => {
    const to = new Set<Id>();
    nodes(x, (o) => {
      const t = o.k === "assign" || o.k === "asg" ? rootOf(o.target) : o.k === "incdec" ? rootOf(o.of) : undefined;
      if (t?.k === "var") to.add(t.id);
      const v = addsTo(o);
      if (v) to.add(v.id);
      if (o.k === "decl" || o.k === "forEach") to.add(o.id);
    });
    return to;
  };
  // このくり返しの中を、写しで計算するか
  function heat(s: Stmt): { open: string; close: string; hot: Hot } | undefined {
    if (!watching() || opt.still === "each" || hot || blind || activeT.size || !LOOPS.includes(s.k) || waits(s)) return undefined;
    let ok = true, size = 0;
    const own = new Map<Id, Stmt & { k: "decl" | "forEach" }>(), first = new Map<Id, Expr & { k: "var" }>(), not = new Set<Id>();
    nodes(s, (o) => {
      size++;
      if (["waitFrame", "try", "rawCpp", "rawCppExpr", "goto", "label", "defer"].includes(o.k) || ("par" in o && o.par) || (o.k === "if" && o.ct) || (o.k === "callStmt" && coro.has(o.fn))) ok = false;
      if ((o.k === "decl" || o.k === "forEach") && solo.has(o.id)) own.set(o.id, o);
      if (o.k === "var" && solo.has(o.id) && !first.has(o.id)) first.set(o.id, o);
    });
    // 失敗するかもしれない文の途中で変わる変数は、いつの値を見せればよいか決まらないので、今までどおりにする
    const parts = (x: Stmt[]) => x.forEach(mid);
    let rows = 0;
    const mid = (x: Stmt): void => {
      rows++;
      const h = heads(x);
      if (!calm(h)) nodes(h, (o, up) => { if ((o.k === "asg" || o.k === "incdec") && up?.k !== "expr") changes([o]).forEach((id) => not.add(id)); });
      if (x.k === "for") { if (!calm([x.step, x.steps])) ok = false; parts(x.body); }
      else if (x.k === "doWhile") { if (!calm(x.cond)) changes([{ k: "expr", e: x.cond }]).forEach((id) => not.add(id)); parts(x.body); }
      else if (x.k === "if") { parts(x.then); parts(x.else ?? []); }
      else if (x.k === "switch") x.cases.forEach((c) => parts(c.body));
      else if ("body" in x && Array.isArray(x.body) && x.k !== "lambda") parts(x.body as Stmt[]);
    };
    mid(s);
    if (!ok || size > 4000) return undefined;
    const to = changes(s), outer = [...to].filter((id) => solo.has(id) && !own.has(id) && !not.has(id) && first.has(id)), inner = [...own.values()].filter((d) => !not.has(d.id));
    if (outer.length > 40 || inner.length > 60 || (outer.length + inner.length) * rows > 3000) return undefined; // 書き戻す所が多すぎると、ビルドがとても長くなる
    // 同じ名前の変数が重なっていると、写す先を取りちがえるので、やめる
    const nm = (o: { id: Id; nm?: string }) => o.nm ?? o.id, seen = new Set(outer.map((id) => names.get(`v:${id}`)!));
    const clash = (l: Stmt[], up: Set<string>): boolean => {
      const now = new Set(up), add = (n: string) => { if (now.has(n)) return true; now.add(n); return false; };
      return l.some((x) => {
        if ((x.k === "decl" || x.k === "lambda") && add(nm(x))) return true;
        if (x.k === "bind") return x.ids.some((v) => add(nm(v)));
        const mine = new Set(now), put = (n: string) => { if (mine.has(n)) return true; mine.add(n); return false; };
        if (x.k === "for" && [x.init, ...(x.more ?? [])].some((d) => d.k === "decl" && put(nm(d)))) return true;
        if (x.k === "forEach" && put(nm(x))) return true;
        if (x.k === "forEachKV" && (put(nm(x)) || put(x.keyNm ?? x.keyId))) return true;
        if (x.k === "if") return clash(x.then, mine) || clash(x.else ?? [], mine);
        if (x.k === "switch") return x.cases.some((c) => clash(c.body, mine));
        return "body" in x && Array.isArray(x.body) && x.k !== "lambda" && clash(x.body as Stmt[], mine);
      });
    };
    if (clash([s], seen)) return undefined;
    // 中で長さの変わらないリスト。ほかの関数に行くくり返しや、別の名前で変えられるかもしれないときは、使わない
    const views = new Map<Id, string>(), lists = new Map<Id, Expr & { k: "var" }>(), born = new Set<Id>(), grown: { id?: Id; t: Type }[] = [];
    let far = false;
    const grow = (e: Expr) => { const r = rootOf(e); grown.push({ id: r.k === "var" && !hasDeref(e) ? r.id : undefined, t: strip(ty(e)) }); };
    nodes(s, (o) => {
      if ((o.k === "decl" || o.k === "forEach" || o.k === "forEachKV") && o.id) born.add(o.id);
      if (o.k === "index" && o.of.k === "var" && !isThis(o.of) && spot(o) && !(strip(ty(o.of)) as { deque?: boolean }).deque && (strip(ty(o.of)) as { elem?: Type }).elem?.k !== "bool") lists.set(o.of.id, o.of);
      if ((o.k === "assign" || o.k === "asg") && !small(strip(ty(o.target)))) grow(o.target);
      if (["append", "erase", "clear", "resize"].includes(o.k)) grow((o as Stmt & { k: "clear" }).list);
      if (o.k === "cm" && [methodsOf(ty(o.of))?.[o.name]].flat()[o.mi ?? 0]?.mut) grow(o.of);
      if (["call", "callStmt", "callv", "fnref", "rawx", "make", "delete", "lam", "lambda", "addr", "bind"].includes(o.k) || (o.k === "structInit" && o.ctor) || (o.k === "decl" && (o.type.k === "ref" || !!o.ctorArgs?.length)) || (o.k === "forEach" && !!o.mode) || o.k === "forEachKV"
        || (o.k === "generic" && (o.it || !!GENERICS[o.name]?.mut)) || ((o.k === "builtin" || o.k === "builtinStmt") && !!BUILTINS[o.name]?.params.some((p) => p.k === "ref")) || (o.k === "op" && (o.own || o.args.some((a) => ["struct", "raw"].includes(strip(ty(a)).k)))) || onClass(o)) far = true;
    });
    if (!far) for (const [id, v] of lists) {
      const mine = ownVars().has(id), name = names.get(`v:${id}`);
      if (born.has(id) || !name || grown.some((g) => mine ? g.id === id || ((!g.id || !ownVars().has(g.id)) && typeEq(g.t, strip(ty(v)))) : true)) continue;
      views.set(id, `rt_v${++tmp}`);
    }
    const slot = new Map<Id, Slot>();
    const outs = outer.map((id) => { slot.set(id, { n: ++tmp }); return { n: tmp, name: names.get(`v:${id}`)! }; });
    const near = inner.map((d, bit) => {
      slot.set(d.id, { n: ++tmp, bit });
      const t = d.k === "decl" ? d.type : d.vt ?? (ty(d.list) as { elem?: Type }).elem ?? { k: "char" as const };
      return { n: tmp, t: cppType(t).replace(/^const /, ""), nm: d.nm ?? d.id, bit };
    });
    const slots = near.length ? `${near.map((v) => ` ${v.t} rt_s${v.n}{};`).join("")} RT_SLOTS(${near[0].n}, (${near.map((v) => `RT_KIND(${v.t}, ${q(v.nm)}, ${v.bit})`).join(", ")}), ${near.map((v) => `RT_PTR(rt_s${v.n})`).join(", ")})` : "";
    return {
      open: `RT_OPEN(${outs.map((v) => `auto& rt_s${v.n} = ${v.name};`).join(" ")}${slots}${[...views].map(([id, n]) => ` const rt_view ${n}(${names.get(`v:${id}`)});`).join("")} { ${outs.map((v) => `auto ${v.name} = rt_s${v.n};`).join(" ")}) `,
      close: ` RT_CLOSE(${outs.map((v) => `rt_s${v.n} = ${v.name};`).join(" ")})`,
      hot: { slot, dirty: new Set(["#"]), scope: [...outer], views, turns: 1 },
    };
  }
  const line0 = (bid?: string) => Number((bid ?? "").replace(/^\D+/, "")) || 0;
  // 見せる場所へ写す式。sep で区切る
  function stores(sep: string): string {
    const h = hot!, now = h.scope.map((id) => ({ id, ...h.slot.get(id)! }));
    let mask = 0n;
    for (const v of now) if (v.bit !== undefined) mask |= 1n << BigInt(v.bit);
    return [...now.filter((v) => h.dirty.has(v.id)).map((v) => `${v.put ?? `rt_s${v.n} = ${names.get(`v:${v.id}`)}`}${sep}`), ...(h.dirty.has("#") ? [`rt_lm = ${mask}ull${sep}`] : [])].join(" ");
  }
  // rapid: くり返しの中の、めったに成り立たない if か。g++ は、小数の if を「両方計算してから選ぶ」形にすることがあるが、答えが次の回に続くときは、かえって待ちが増える (RT_RARE で止める)
  //   ・if (v[i] > m) { m = v[i]; } … いちばん大きいものや小さいものをさがす
  //   ・if (x > 240) { x -= 480; } … くり返しをまたいで少しずつ動く数が、はしまで行ったら戻す
  function rare(s: Stmt & { k: "if" }): boolean {
    const c = bare(s.cond), key = (e: Expr): string => JSON.stringify(bare(e), (k, v) => (["bid", "ty", "nm"].includes(k) ? undefined : v));
    if (!rapid || !ring || !moving || activeT.size || blind || s.else?.length || c.k !== "op" || !["lt", "le", "gt", "ge"].includes(c.op)) return false;
    const [p, q] = c.args.map(bare), real = (e: Expr) => ["double", "float"].includes(strip(ty(e)).k), num = (e: Expr): boolean => { const b = bare(e); return b.k === "lit" || (b.k === "op" && b.args.length === 1 && num(b.args[0])) || (b.k === "cast" && num(b.of)); };
    const place = (e: Expr) => ["var", "field", "index"].includes(e.k) && real(e) && pure(e);
    const born = new Set<Id>();
    nodes((ring as { body?: Stmt[] }).body, (o) => { if (o.k === "decl" && o.type.k !== "ref") born.add(o.id); });
    if (ring.k === "forEach" && ring.mode !== "ref") born.add(ring.id);
    const keeps = (e: Expr) => { const r = rootOf(e); return r.k === "var" && !born.has(r.id); }; // くり返しをまたいで残るもの
    const sets = s.then.filter((x): x is Stmt & { k: "assign" } => x.k === "assign");
    if (real(p) && real(q) && [[p, q], [q, p]].some(([m, v]) => place(m) && keeps(m) && sets.some((x) => !x.op && key(x.target) === key(m) && key(x.value) === key(v)) && !num(v))) return true;
    const x = num(q) ? p : num(p) ? q : undefined;
    if (!x || !place(x) || !keeps(x)) return false;
    const me = key(x), moved = (o: Stmt & { k: "assign" }) => { const v = bare(o.value); return o.op === "add" || o.op === "sub" ? o.value : !o.op && v.k === "op" && (v.op === "add" || v.op === "sub") && key(v.args[0]) === me ? v.args[1] : undefined; }; // x に足すもの
    if (!sets.some((o) => { const v = key(o.target) === me && moved(o); return v && num(v); })) return false;
    let steps = 0, ok = true;
    nodes((ring as { body?: Stmt[] }).body, (o) => { if (o.k === "assign" && key(o.target) === me) { if (moved(o)) steps++; else ok = false; } });
    return ok && steps > 1;
  }
  // 決まった回数だけ回るくり返しなら、その回数
  function trips(s: Stmt): number | undefined {
    if (s.k === "repeat") { const n = bare(s.count); return n.k === "lit" ? Number(n.value) : undefined; }
    if (s.k !== "for" || s.steps?.length || s.more?.length || s.init.k !== "decl" || !s.init.init || s.init.type.k !== "int" || s.step.k !== "assign" || !["add", "sub"].includes(s.step.op ?? "")) return undefined;
    const id = s.init.id, a = bare(s.init.init), by = bare(s.step.value), c = bare(s.cond), t = bare(s.step.target);
    if (c.k !== "op" || !["lt", "le", "gt", "ge"].includes(c.op) || t.k !== "var" || t.id !== id) return undefined;
    const v = bare(c.args[0]), z = bare(c.args[1]);
    if (v.k !== "var" || v.id !== id || a.k !== "lit" || by.k !== "lit" || z.k !== "lit" || changes(s.body).has(id)) return undefined;
    const d = Number(by.value) * (s.step.op === "sub" ? -1 : 1), n = (Number(z.value) - Number(a.value)) / d;
    return d !== 0 && d > 0 === c.op.startsWith("l") && n >= 0 ? n + 1 : undefined;
  }
  // くり返しの 1 回の始めに、止まる用事を見る。すぐに終わると分かっているくり返し (2 万回まで) なら、入る前の 1 度だけにする
  const turn = (s: Stmt): string => {
    if (!hot || !watching()) return "";
    const n = trips(s);
    if (n !== undefined && !hot.stale && hot.turns * n <= 20001 && !visits(s)) { hot.turns *= Math.max(1, n); return ""; }
    hot.turns = 1;
    hot.stale = false;
    return " RT_TURN();";
  };
  const test = (e: Expr, bid?: string): string => { // くり返しの条件
    if (!hot || !watching() || calm(e)) return ex(e);
    const h = hot, cold = h.cold;
    if (cold && calm(e, true)) return ex(e);
    const text = stores(",");
    h.dirty.clear();
    h.cold = undefined;
    const t = `RT_WHEN(${line0(bid)}, ${text}) ${ex(e)}`;
    h.cold = cold;
    return t;
  };
  // 後ろに足すだけの文で、入りきるときは失敗しないもの (rt_tail)。長さの分からない文字列は、入りきらないかもしれないので除く
  function adds(s: Stmt): { name: string; n: number; vals: Expr[] } | undefined {
    const v = hot ? addsTo(s) : undefined, put = v && hot!.slot.get(v.id)?.put, text = v && ty(v).k === "string";
    if (!put) return undefined;
    const vals = s.k === "append" ? [s.value] : s.k === "assign" ? joined(s) ?? [s.value] : s.k === "expr" && s.e.k === "cm" ? s.e.args : [];
    if (!vals.length || !vals.every((x) => (plainText(x) ? text : small(strip(ty(x))) && (ty(x).k === "char") === text && calm([x], true)))) return undefined;
    return { name: names.get(`v:${v!.id}`)!, vals, n: text ? vals.reduce((n, x) => n + (plainText(x) ? new TextEncoder().encode(String((x as Expr & { k: "lit" }).value)).length : 1), 0) : 1 };
  }
  const slotted = (id: Id): boolean => { if (!watching() || !hot?.slot.has(id)) return false; hot.scope.push(id); return true; };

  // 代入 (文末の ; を含まない式の形。for の増分にも使う)
  function assignExpr(s: Stmt & { k: "assign" }): string {
    const tt = ty(s.target);
    if (tt.k === "raw") return `${ex(s.target)} ${s.incdec ? (s.op === "add" ? "++" : "--") : `${s.op ? { add: "+", sub: "-", mul: "*", div: "/", mod: "%", bitAnd: "&", bitOr: "|", bitXor: "^", shl: "<<", shr: ">>" }[s.op] ?? "" : ""}= ${rawArg(s.value)}`}`;
    if (s.own && tt.k !== "struct") return `${ex(s.target)} ${{ add: "+", sub: "-", mul: "*", div: "/", idiv: "/", mod: "%", bitAnd: "&", bitOr: "|", bitXor: "^", shl: "<<", shr: ">>" }[s.op!]}= ${ex(s.value)}`;
    const more = rapid ? joined(s) : undefined;
    if (more) return more.reduce((t, x, i) => `${i ? `(${t})` : t} += ${plainText(x) ? cstr((x as Expr & { k: "lit" }).value as string) : ex(x)}`, ex(s.target));
    if (tt.k === "string" && (!s.op || s.op === "add") && plainText(s.value)) return `${ex(s.target)} ${s.op ? "+=" : "="} ${cstr((s.value as Expr & { k: "lit" }).value as string)}`;
    if (!s.op) {
      return `${ex(s.target)} = ${conv(s.value, tt)}`;
    }
    const symbols: Record<string, string> = {
      add: "+=", sub: "-=", mul: "*=", div: "/=", idiv: "/=", mod: "%=",
      bitAnd: "&=", bitOr: "|=", bitXor: "^=", shl: "<<=", shr: ">>=",
    };
    const symbol = symbols[s.op];
    if (s.incdec && tt.k === "struct" && !s.post) return `${s.op === "add" ? "++" : "--"}${ex(s.target)}`;
    if (s.incdec) return `${ex(s.target)}${s.op === "add" ? "++" : "--"}`;
    // operator+= を作っていない構造体の += は、+ と = に分ける
    if (tt.k === "struct" && !s.own && symbol) return `${ex(s.target)} = ${ex(s.target)} ${symbol.slice(0, -1)} ${ex(s.value)}`;
    if (!symbol) throw new Error(`内部エラー: 未対応の複合代入 ${s.op}`);
    return `${ex(s.target)} ${symbol} ${conv(s.value, tt)}`;
  }


  // GPU for: GPU で計算してみる。できなかったときだけ、続く rt_parallel_for (CPU) で計算する。
  // 戻り値は、CPU のほうを if の中に入れたかどうか
  function gpuTry(body: Stmt[], loop: GpuLoop, n: number, range: string, ind: string, bid?: string, extra?: string): boolean {
    const g = gpuKernel(body, loop, { ty, ex: (e) => { fromTop = true; try { return ex(e); } finally { fromTop = false; } }, fn: (id) => funcs.get(id) });
    if ("why" in g) { line(ind, `rt_gpu_cpu(${q(bid)}, ${JSON.stringify(g.why)});`, bid); return false; }
    line(ind, `rt_gpu_buf rt_gb${n}[] = { ${g.bufs.map((b) => `rt_gpu_list(${b.cpp}, ${b.write})`).join(", ")} };`, bid);
    if (g.vals.length) line(ind, `const rt_gpu_val rt_gv${n}[] = { ${g.vals.join(", ")} };`, bid);
    line(ind, `if (!rt_gpu_dispatch(${q(bid)}, R"GLSL(${g.glsl})GLSL", rt_n${n}, rt_gb${n}, ${g.bufs.length}, ${g.vals.length ? `rt_gv${n}` : "nullptr"}, ${g.vals.length}, ${range})) {`, bid, extra);
    return true;
  }

  // 1 回分が重そうか (中にくり返しか、関数の呼び出しがある)。重ければ、回数が少なくても手分けする
  const heavy = (x: unknown): boolean => {
    if (!x || typeof x !== "object") return false;
    if (Array.isArray(x)) return x.some(heavy);
    return ["for", "forEach", "while", "doWhile", "repeat", "forever", "call", "callStmt"].includes((x as { k?: string }).k ?? "") || Object.values(x).some(heavy);
  };
  // 範囲 for の中で、回しているリストの長さが変わるかもしれないか。変わると、本物の C++ では壊れる。分からないときも true にする
  let ownIds: Set<Id> | undefined; // 参照ではない、ふつうの変数
  const ownVars = (): Set<Id> => {
    if (ownIds) return ownIds;
    const own = (ownIds = new Set(prog.globals.filter((g) => g.type.k !== "ref").map((g) => g.id)));
    const scan = (x: unknown): void => {
      if (!x || typeof x !== "object") return;
      if (Array.isArray(x)) { x.forEach(scan); return; }
      const o = x as { k?: string; id?: Id; type?: Type };
      if (o.k === "decl" && o.id && o.type?.k !== "ref") own.add(o.id);
      for (const [k, v] of Object.entries(o)) if (k !== "ty" && k !== "type") scan(v);
    };
    prog.funcs.forEach((f) => { f.params.forEach((p) => { if (p.type.k !== "ref") own.add(p.id); }); scan(f.body); });
    prog.handlers.forEach((h) => scan(h));
    return own;
  };
  function mayResize(list: Expr, body: Stmt[]): boolean {
    const own = ownVars(), t = ty(list), mine = list.k === "var" && own.has(list.id) ? list.id : undefined;
    let root = list;
    while (root.k === "field" || root.k === "index" || root.k === "deref") root = root.of;
    if (root.k !== "var") return true; // 関数が返したものなど
    const local = mine !== undefined && !globalIds.has(mine) && !isThis(list); // 関数の中だけの変数なら、ほかの関数からは触れない
    // 同じリストかもしれないか
    const same = (e: Expr | undefined): boolean => !!e && (e.k === "var" && mine !== undefined && own.has(e.id) ? e.id === mine : !e.ty || typeEq(strip(e.ty), t));
    const seen = new Set<Id>();
    const call = (id: Id, args: Expr[]): boolean => {
      const f = funcs.get(id);
      if (!f || args.some((a, i) => { const p = f.params[i]?.type; return !p || (p.k === "ref" && !p.const && same(a)) || p.k === "func"; })) return true;
      if (local || seen.has(id)) return false;
      seen.add(id);
      return !!(f.virtual || f.override) || hit(f.body, true);
    };
    const hit = (x: unknown, far = false): boolean => {
      if (!x || typeof x !== "object") return false;
      if (Array.isArray(x)) return x.some((y) => hit(y, far));
      const o = x as (Stmt | Expr) & { args?: Expr[] };
      const it = (e: Expr | undefined) => (far ? !e?.ty || typeEq(strip(e.ty), t) : same(e)); // 呼んだ関数の中では、引数や this を通して触れる
      switch (o.k) {
        case "rawCpp": case "rawCppExpr": case "callv": case "lam": case "lambda": case "goto": return true;
        case "waitFrame": if (!local) return true; break;
        case "append": case "erase": case "clear": case "resize": if (it(o.list)) return true; break;
        case "assign": case "asg": if (it(o.target) || (!local && (o.own || ty(o.target).k === "struct"))) return true; break;
        case "deref": case "incdec": case "index": if (!local && onClass(o)) return true; break;
        case "op": if (o.own && (!local || o.args.some((a) => it(a)))) return true; break;
        case "addr": if (it(o.of)) return true; break;
        case "cm": if (it(o.of) && [methodsOf(ty(o.of))?.[o.name]].flat()[o.mi ?? 0]?.mut && o.name !== "fill") return true; if (o.args.some(it) && o.name === "swap") return true; break;
        case "generic": case "rawx": if (o.args?.some((a) => it(a)) && (o.k === "rawx" || !!GENERICS[o.name]?.mut || o.name === "move")) return true; break;
        case "call": case "callStmt": if (call(o.fn, o.args)) return true; break;
        case "structInit": if (!local && o.ctor) return true; break;
        case "decl": if (o.type.k === "ref" && it(o.init) || (!local && o.ctorArgs)) return true; break;
        case "bind": if (o.ref && it(o.value)) return true; break;
        case "forEach": if (o.own && !local) return true; if (o.mode === "ref" && ty(o.list).k === "list" && typeEq((ty(o.list) as Type & { k: "list" }).elem, t)) return true; break;
        default: break;
      }
      return Object.entries(o).some(([k, v]) => k !== "ty" && k !== "type" && hit(v, far));
    };
    return hit(body);
  }
  const parContinues = new Set<Stmt>(); // rt_parallel_for の中の continue。C++ では、その回の関数から return する
  function block(ss: Stmt[], ind: string) {
    const h = hot, dirty = new Set(h?.dirty), n = h?.scope.length ?? 0, cold = h?.cold;
    if (h) h.cold = undefined;
    pushScope();
    stmts(ss, ind);
    popScope();
    if (h) { h.dirty = dirty; h.scope.length = n; h.cold = cold; }
  }
  function stmts(ss: Stmt[], ind: string) {
    ss.forEach((s, i) => {
      if (s.k === "decl" || s.k === "lambda") hide(s.id, s.nm, ss.slice(i));
      if (s.k === "bind") s.ids.forEach((v) => hide(v.id, v.nm, ss.slice(i)));
      const warm = heat(s), at = out.length, seen = rapid && (opt.fast || warm || (hot && watching())) ? loopVars(s) : { tail: [], find: [] }, find = seen.find;
      const tail = opt.watch ? (warm ? seen.tail : []) : seen.tail; // 値を見る C++ では、いちばん外のくり返しだけ
      if (warm) tail.forEach((v) => warm.hot.slot.set(v.id, { n: 0, put: `${names.get(`v:${v.id}`)}.show()` })), warm.hot.scope.push(...tail.map((v) => v.id));
      tail.forEach((v) => held.add(v.id));
      find.forEach((v) => finders.set(v.id, ++tmp));
      const old = hot;
      if (warm) hot = warm.hot;
      const h = hot, n = h?.scope.length ?? 0;
      const room = h && !warm ? adds(s) : undefined;
      let mark = watching() && s.bid ? passed(s.bid) : "";
      if (h && !warm && mark) { // 写しを使っているくり返しの中
        const head = heads(s), loop = LOOPS.includes(s.k), all = calm(head), easy = all && !(loop && !smooth([s])); // 中に失敗するかもしれない文があるくり返しなら、入る前に 1 度書いておくと、中で何度も書かずにすむ
        if (easy) mark = `RT_HOT(${line0(s.bid)}, ${stores(";")});`;
        else if ((room || calm(head, true)) && s.k !== "for" && !(loop && !smooth([s]) && s.k !== "while")) {
          const was = new Set(h.dirty);
          if (loop) { changes(s).forEach((id) => h.dirty.add(id)); h.dirty.add("#"); } // while の条件は、毎回計算する
          h.cold = `rt_c${++tmp}`;
          mark = `RT_COLD(${h.cold}, ${line0(s.bid)}, ${stores(";")});${room ? ` RT_ROOM(${h.cold}, ${room.name}, ${room.n});` : ""}`;
          h.dirty = was;
        } else { mark = `RT_SYNC(${line0(s.bid)}, ${stores(";")});`; h.dirty.clear(); }
        if (h.stale) { mark = `RT_TURN(); ${mark}`; h.stale = false; }
        if (visits(head)) h.stale = true;
      }
      const to = h ? changes(s) : undefined, was = new Set(h?.dirty), turns = h?.turns ?? 1;
      if (h) nodes(s, (o) => { if (o.k === "decl" || o.k === "forEach") to!.add("#"); });
      if (h && LOOPS.includes(s.k)) to!.forEach((id) => h.dirty.add(id));
      const outerMoving = moving, outerRing = ring;
      if (rapid && !activeT.size && !blind && LOOPS.includes(s.k)) { moving = changes(s); ring = s; }
      if (room && mark.includes("RT_ROOM")) line(ind, room.vals.map((x) => `${room.name}.fit(${plainText(x) ? cstr((x as Expr & { k: "lit" }).value as string) : ex(x)});`).join(" "), s.bid);
      else stmt(s, ind);
      moving = outerMoving;
      ring = outerRing;
      if (h) {
        h.dirty = new Set([...was, ...to!]);
        h.cold = undefined;
        if (visits(s)) h.stale = true;
        h.turns = LOOPS.includes(s.k) ? 20001 : Math.max(turns, h.turns); // 中で何回も回ったかもしれないので、次のくり返しでは見る
        if (s.k !== "decl") h.scope.length = n;
      }
      if (warm) {
        hot = old;
        out[at] = out[at].replace(/^\s*/, (sp) => sp + warm.open);
        out[out.length - 1] += warm.close;
      }
      if (tail.length || find.length) {
        out[at] = out[at].replace(/^\s*/, (sp) => sp + find.map((v) => `RT_FIND(${finders.get(v.id)}, ${cppType(ty(v)).replace(/^const /, "")}, ${names.get(`v:${v.id}`)}, ${(trips(s) ?? 0) >= 64 ? 2 : 0}) `).join("") + tail.map((v) => `RT_TAIL(${++tmp}, ${cppType(ty(v))}, ${names.get(`v:${v.id}`)}) `).join(""));
        tail.forEach((v) => held.delete(v.id));
        find.forEach((v) => finders.delete(v.id));
      }
      // 通った印を、同じ行の先頭に付ける (行の数を変えない)
      if (watching() && s.bid && !["label", "comment"].includes(s.k) && !(s.k === "assert" && s.st) && out.length > at && !/^[\u0005-\u0007]/.test(out[at])) out[at] = out[at].replace(/^\s*/, (sp) => `${sp}${mark} `);
      if (watching()) for (let j = at; j < out.length; j++) out[j] = out[j].replace(/(?<!rt_w_rest\{\}, |std::)(?:std::)?\bthis_thread::sleep_(?:for|until)\(/g, (x) => `rt_w_rest{}, ${x}`); // 待っている間も、今の値を送れるように
    });
  }
  // ---- 「止めて、今の値を見る」ための仕掛け (runtime/rt_watch.hpp)。opt.watch のときだけ入れる ----
  let parDepth = 0; // 手分けする for の中には入れない
  const watching = () => !!opt.watch && !parDepth;
  const seenName = (nm: string) => nm.replace(/<.*$/s, "").replace(/^.*::/, ""); // template は、型を付けない名前にする (型ごとに文字が変わると、1 つにまとめられない)
  const see = (name: string, nm?: string) => (watching() ? ` RT_VAR(${name}, ${q(nm ?? name)});` : "");
  const seeVar = (id: string, nm: string | undefined, t: Type) => (slotted(id) ? "" : watching() && t.k !== "func" ? see(names.get(`v:${id}`)!, nm) : "");
  const passed = (bid: string) => `RT_AT(${Number(bid.replace(/^\D+/, "")) || 0});`; // 「L12」→ 12
  const idle = (body: Stmt[], bid?: string) => (watching() && bid && !body.length ? ` ${hot ? `RT_HOT(${line0(bid)}, ${stores(";")});` : passed(bid)}` : ""); // 中身のないくり返しでも、止められるように
  // 関数と引数の登録。1 回呼ぶごとに通るので、まとめて 1 度にすませる
  const seeFn = (name: string, ps: Param[], bid?: string) => {
    if (!watching()) return "";
    const as = ps.filter((p) => p.pk === undefined && p.type.k !== "packT" && p.type.k !== "func" && p.nm).map((p) => ({ v: names.get(`v:${p.id}`)!, nm: p.nm! }));
    return as.length ? ` RT_FNS(${q(name)}, ${q(bid ?? "")}, (${as.map((a) => `RT_ARG(${a.v}, ${q(a.nm)})`).join(", ")}), ${as.map((a) => `RT_PTR(${a.v})`).join(", ")});` : ` RT_FN(${q(name)}, ${q(bid ?? "")});`;
  };

  // goto の飛び先の名前。C++ では変数などと別に数えるので、予約語でなければそのまま使える
  const labels = new Map<string, string>();
  const labelName = (n: string) => { if (!labels.has(n)) labels.set(n, goodName(n) ? n : `label_${labels.size + 1}`); return labels.get(n)!; };
  function stmt(s: Stmt, ind: string): void {
    const in2 = ind + "  ";
    curInd = ind;
    switch (s.k) {
      case "scope": line(ind, "{", s.bid); block(s.body, in2); line(ind, "}"); return;
      case "bind": {
        const v = ex(s.value);
        const ns = s.ids.map((x) => nameFor(`v:${x.id}`, x.nm, "v", x.id, curScope()));
        line(ind, `auto${s.rv ? "&&" : s.ref ? "&" : ""} [${ns.join(", ")}] = ${v};${ns.map((n, i) => see(n, s.ids[i].nm)).join("")}`, s.bid);
        return;
      }
      case "decl": {
        const d = declInline(s);
        line(ind, `${d.code};${seeVar(s.id, s.nm, s.type)}`, s.bid, d.extra);
        return;
      }
      case "assign": line(ind, `${assignExpr(s)};`, s.bid); return;
      case "if": {
        if (s.ct) { // if constexpr。template を出しているときは、今の型で調べていないほうに印を付けておく
          const side = (b: Stmt[], w: "then" | "else") => {
            if (!activeT.size) return block(b, in2);
            if (s.gone === w) return void out.push(`\u0005${s.ct}${w}`);
            out.push(`\u0006${s.ct}${w}`); block(b, in2); out.push(`\u0007${s.ct}${w}`);
          };
          line(ind, `if constexpr (${ex(s.cond)}) {`, s.bid);
          side(s.then, "then");
          if (s.else) { line(ind, "} else {"); side(s.else, "else"); }
          line(ind, "}");
          return;
        }
        line(ind, `if (${ex(s.cond)}) {${rare(s) ? " RT_RARE;" : ""}`, s.bid);
        block(s.then, in2);
        let els = s.else;
        while (els) {
          if (els.length === 1 && els[0].k === "if" && !els[0].ct) {
            const next = els[0];
            line(ind, `} else if (${ex(next.cond)}) {`, next.bid);
            block(next.then, in2);
            els = next.else;
          } else {
            line(ind, "} else {");
            block(els, in2);
            els = undefined;
          }
        }
        line(ind, "}");
        return;
      }
      case "switch":
        line(ind, `switch (${ex(s.value)}) {`, s.bid);
        for (const c of s.cases) {
          line(in2, c.value ? `case ${ex(c.value)}: {` : "default: {", c.bid);
          block(c.body, in2 + "  ");
          line(in2, "}");
        }
        line(ind, "}");
        return;
      case "while":
        line(ind, `while (${test(s.cond, s.bid)}) {${turn(s)}${idle(s.body, s.bid)}`, s.bid);
        block(s.body, in2);
        line(ind, "}");
        return;
      case "doWhile":
        line(ind, `do {${turn(s)}`, s.bid);
        block(s.body, in2);
        line(ind, `} while (${test(s.cond, s.bid)});`);
        return;
      case "try": {
        line(ind, "try {", s.bid);
        block(s.body, in2);
        for (const c of s.catches) {
          pushScope();
          if (c.type) {
            hide(c.id!, c.nm, c.body);
            const n = nameFor(`v:${c.id}`, c.nm ?? c.id!, "v", c.id!, curScope());
            line(ind, `} catch (${declText(c.type, n)}) {${see(n, c.nm)}`, c.bid);
          } else line(ind, "} catch (...) {", c.bid);
          block(c.body, in2);
          popScope();
        }
        line(ind, "}");
        return;
      }
      case "throw":
        line(ind, s.value ? `throw ${s.raw && s.value.k === "lit" ? cstr(s.value.value as string) : ex(s.value)};` : "throw;", s.bid);
        return;
      case "defer": {
        const n = ++tmp;
        line(ind, `rt_defer_t rt_df${n}([&]() {`, s.bid);
        inPlain(undefined, () => block(s.body, in2));
        line(ind, "});");
        return;
      }
      case "lambda": {
        const name = nameFor(`v:${s.id}`, s.nm ?? s.id, "v", s.id, curScope());
        const inits = capInits(s.capInit, s.body);
        pushScope();
        const cap = captureText(s.capture, inits());
        s.params.forEach((p) => hide(p.id, p.nm, s.body));
        const head = `auto ${name} = ${cap}(${params({ params: s.params })})${s.ret && s.ret.k !== "raw" ? ` -> ${cppType(s.ret)}` : ""} {`;
        line(ind, `${head}${seeFn(s.nm ?? "ラムダ", s.params, s.bid)}`, s.bid, note(name, s.nm));
        inPlain(s.ret, () => stmts(s.body, in2));
        popScope();
        line(ind, "};");
        return;
      }
      case "expr": {
        const b = q(s.bid);
        // cout << a << 待つ関数() << b は、1つの式のままだと、g++ が待つ関数を全部先に呼んでしまうので、1つずつの文に分ける
        const row: Expr[] = [];
        let root = s.e;
        for (; loose(root); root = (root as Expr & { k: "op" }).args[0]) row.unshift(root);
        if (row.length > 1 && (root.k === "var" || (root.k === "rawx" && !root.args)) && waits(row)) {
          const to = ex(root), t = row.map((x) => `${to}${ex(x).slice(ex((x as Expr & { k: "op" }).args[0]).length)};`).join(" ");
          line(ind, t, s.bid);
          return;
        }
        line(ind, `${s.e.k === "generic" ? genericText(s.e, b) : s.e.k === "cm" ? cmText(s.e, b) : s.e.k === "callv" ? callvText(s.e) : ex(s.e)};`, s.bid);
        return;
      }
      case "delete": line(ind, `delete${s.arr ? "[]" : ""} ${ex(s.ptr)};`, s.bid); return;
      case "forEachKV": {
        const listText = ex(s.list);
        pushScope();
        hide(s.keyId, s.keyNm, s.body); hide(s.id, s.nm, s.body);
        const k = nameFor(`v:${s.keyId}`, s.keyNm ?? s.keyId, "v", s.keyId, curScope());
        const v = nameFor(`v:${s.id}`, s.nm ?? s.id, "v", s.id, curScope());
        const temp = s.list.k !== "var" && s.list.k !== "field" && s.list.k !== "index" && s.list.k !== "deref";
        line(ind, `for (${s.copy ? "auto" : temp ? "const auto&" : "auto&"} [${k}, ${v}] : ${listText}) {${turn(s)}${see(k, s.keyNm)}${see(v, s.nm)}`, s.bid);
        block(s.body, in2);
        line(ind, "}");
        popScope();
        return;
      }
      case "rawCpp":
        line(ind, s.code, s.bid);
        return;
      case "comment":
        for (const t of s.text.split("\n")) line(ind, `// ${t.replace(/\\+$/, "")}`); // 行末の \ は次の行までコメントにしてしまう
        return;
      case "assert": {
        if (s.st) return line(ind, `static_assert(${ex(s.cond)}${s.msg?.k === "lit" ? `, ${JSON.stringify(s.msg.value)}` : ""});`, s.bid);
        const msg = s.msg ? `rt_str(${ex(s.msg)}).c_str()` : '"アサーションに失敗しました"';
        line(ind, `if (!(${ex(s.cond)})) rt_fail(${msg}, ${q(s.bid)});`, s.bid);
        return;
      }
      case "repeat": {
        const n = ++tmp;
        line(ind, `for (int rt_n${n} = static_cast<int>(${ex(s.count)}), rt_i${n} = 0; rt_i${n} < rt_n${n}; ++rt_i${n}) {${turn(s)}`, s.bid);
        block(s.body, in2);
        line(ind, "}");
        return;
      }
      case "forEach": {
        const l = ty(s.list);
        const listText = ex(s.list);
        hide(s.id, s.nm, s.body);
        if (["string", "set", "dict", "raw", "struct"].includes(l.k)) { // 文字列は1文字ずつ
          pushScope();
          const n = nameFor(`v:${s.id}`, s.nm ?? s.id, "v", s.id, curScope());
          line(ind, `for (${s.vt ? declText(s.vt, n) : `${s.ro ? "const " : ""}${l.k === "string" && !s.rv ? "char" : "auto"}${s.rv ? "&&" : s.mode === "ref" ? "&" : ""} ${n}`} : ${listText}) {${turn(s)}${slotted(s.id) ? "" : see(n, s.nm)}`, s.bid);
          block(s.body, in2);
          line(ind, "}");
          popScope();
          return;
        }
        if (l.k !== "list" && l.k !== "array") throw new Error("内部エラー: 範囲 for の対象がリストか配列ではありません");
        pushScope();
        const d = declInline({ k: "decl", id: s.id, nm: s.nm, type: s.vt ?? (s.mode === "ptr" ? { k: "ptr", elem: l.elem } : l.elem), bid: s.bid });
        const head = d.code.replace(/\{\}$/, "");
        const name = head.slice(head.lastIndexOf(" ") + 1).replace(/\[.*$/, ""); // 中身が int[3] なら「int r[3]」なので、[3] は名前に入れない
        if (s.par && s.mode !== "ptr") {
          const n = ++tmp;
          line(ind, `{`, s.bid);
          line(in2, `auto& rt_seq${n} = ${listText};`, s.bid);
          line(in2, `const std::int64_t rt_n${n} = static_cast<std::int64_t>(std::size(rt_seq${n}));`, s.bid);
          const gpu = s.par === "gpu" && gpuTry(s.body, { each: s.id, list: s.list, ref: s.mode === "ref" }, n, "0, 1", in2, s.bid, d.extra);
          const in3 = gpu ? in2 + "  " : in2;
          line(in3, `rt_parallel_for(rt_n${n}, [&](std::int64_t rt_pi${n}) {`, s.bid, gpu ? undefined : d.extra);
          if (s.mode === "ref") line(in3 + "  ", `${cppType(l.elem)}& ${name} = rt_seq${n}[static_cast<std::size_t>(rt_pi${n})];`, s.bid);
          else line(in3 + "  ", `${head} = rt_seq${n}[static_cast<std::size_t>(rt_pi${n})];`, s.bid);
          ownContinues(s.body).forEach((c) => parContinues.add(c));
          parDepth++;
          block(s.body, in3 + "  ");
          parDepth--;
          line(in3, `}${heavy(s.body) ? ", true" : ""});`);
          if (gpu) line(in2, "}");
          line(ind, `}`);
          popScope();
          return;
        }
        // くり返しの中で長さが変わるかもしれないときは、写しを回す (append しても壊れない)。& と * は元の要素を指す
        const refT = s.rv ? "auto&&" : l.elem.k === "array" && l.elem.c ? "auto&" : s.ro ? `const ${cppType(l.elem)}&` : `${cppType(l.elem)}&`;
        if (!s.mode) line(ind, `for (${!s.vt && l.elem.k === "array" && l.elem.c ? `auto ${name}` : head} : ${(l.k === "array" && l.c) || s.list.k === "list" || s.list.k === "arr" || !mayResize(s.list, s.body) ? listText : `${cppType(l)}(${listText})`}) {${turn(s)}${slotted(s.id) ? "" : see(name, s.nm)}`, s.bid, d.extra);
        else if (s.mode === "ref") line(ind, `for (${refT} ${name} : ${listText}) {${turn(s)}${see(name, s.nm)}`, s.bid, d.extra);
        else {
          line(ind, `for (${cppType(l.elem)}& ${name}_e : ${listText}) {${turn(s)}`, s.bid, d.extra);
          line(in2, `${head} = &${name}_e;${see(name, s.nm)}`, s.bid);
        }
        block(s.body, in2);
        line(ind, "}");
        popScope();
        return;
      }
      case "for": {
        pushScope();
        if (s.init.k !== "decl" || (s.step.k !== "assign" && s.step.k !== "comment")) throw new Error("内部エラー: for の形が不正です");
        hide(s.init.id, s.init.nm, s);
        s.more?.forEach((m) => m.k === "decl" && hide(m.id, m.nm, s));
        const d = declInline(s.init);
        // for (int i = 0, j = 9; ...; i++, j--)
        for (const m of s.more ?? []) if (m.k === "decl") { const n = nameFor(`v:${m.id}`, m.nm ?? m.id, "v", m.id, curScope()); d.code += `, ${m.type.k === "ptr" && !m.type.smart ? "*" : ""}${n}${m.init ? ` = ${conv(m.init, m.type)}` : "{}"}`; }
        if (s.par && canSplit(s) && s.step.k === "assign" && s.init.init && s.cond.k === "op" &&
            s.cond.args[1]) {
          const opMap: Record<string, number> = { lt: 0, le: 1, gt: 2, ge: 3 };
          const opKind = opMap[s.cond.op];
          const n = ++tmp;
          const vname = names.get(`v:${s.init.id}`)!;
          const it = s.init.type.k === "int" ? "rt_int" : "std::int64_t", to64 = (t: string) => (it === "rt_int" ? t : `static_cast<std::int64_t>(${t})`); // size_t なども使える
          const signedStep = s.step.op === "sub" ? `-rt_d${n}` : `rt_d${n}`;
          line(ind, `{`, s.bid);
          line(in2, `const ${it} rt_s${n} = ${to64(conv(s.init.init, s.init.type))};`, s.bid);
          line(in2, `const ${it} rt_e${n} = ${to64(conv(s.cond.args[1], s.init.type))};`, s.bid);
          line(in2, `const ${it} rt_d${n} = ${to64(conv(s.step.value, s.init.type))};`, s.bid);
          line(in2, `const std::int64_t rt_n${n} = rt_gpu_range_count(rt_s${n}, rt_e${n}, ${signedStep}, ${opKind});`, s.bid);
          const gpu = s.par === "gpu" && gpuTry(s.body, { i: s.init.id, t: s.init.type }, n, it === "rt_int" ? `rt_s${n}, ${signedStep}` : `static_cast<int>(rt_s${n}), static_cast<int>(${signedStep})`, in2, s.bid, d.extra);
          const in3 = gpu ? in2 + "  " : in2;
          line(in3, `rt_parallel_for(rt_n${n}, [&](std::int64_t rt_pi${n}) {`, s.bid, gpu ? undefined : d.extra);
          line(in3 + "  ", `const ${cppType(s.init.type)} ${vname} = static_cast<${cppType(s.init.type)}>(rt_s${n} + rt_pi${n} * (${signedStep}));`, s.bid);
          ownContinues(s.body).forEach((c) => parContinues.add(c));
          parDepth++;
          block(s.body, in3 + "  ");
          parDepth--;
          line(in3, `}${heavy(s.body) ? ", true" : ""});`);
          if (gpu) line(in2, "}");
          line(ind, `}`);
          popScope();
          return;
        }
        if (s.par === "gpu") line(ind, `rt_gpu_cpu(${q(s.bid)}, "この形の for は手分けできません。int i = 0; i < 個数; i++ の形にしてください");`, s.bid);
        const steps = [s.step, ...(s.steps ?? [])].map((x) => (x.k === "assign" ? assignExpr(x) : x.k === "callStmt" ? callText(funcs.get(x.fn)!, x.args, undefined, x.base) : x.k === "expr" ? ex(x.e) : ""));
        // i は、くり返しの間ずっと同じ場所にあるので、値を見るための登録は 1 回目だけにする (登録するものを、for の外に置く)
        const loops: string[] = [];
        const seen = [s.init, ...(s.more ?? [])].map((m) => (m.k === "decl" ? seeVar(m.id, m.nm, m.type).replace("RT_VAR(", () => { loops.push(`rt_lw${++tmp}`); return `RT_LOOP(rt_lw${tmp}, `; }) : "")).join("");
        const lap = loops.length ? undefined : laps(s);
        if (lap) {
          const n = ++tmp, lit = lap.to.k === "lit";
          ownContinues(s.body).forEach((c) => parContinues.add(c));
          // 1 つの文で書く。前に RT_FIND などが付いても、全部がその中に入る
          line(ind, `${lit ? `rt_by<${lap.by}, ${lap.from}, ${Number((lap.to as Expr & { k: "lit" }).value) + (lap.le ? 1 : 0)}>(` : `rt_by<${lap.by}, ${lap.from}>(${ex(lap.to)}, ${lap.le}, `}[&](auto rt_r${n}, int ${names.get(`v:${s.init.id}`)!}) __attribute__((always_inline)) {${turn(s)}${idle(s.body, s.bid)}`, s.bid, d.extra);
          phase = { id: s.init.id, n };
          block(s.body, in2);
          phase = undefined;
          line(ind, `});`);
          popScope();
          return;
        }
        line(ind, `${loops.length ? `if (RT_W_WATCH ${loops.join(", ")}; true) ` : ""}for (${d.code}; ${test(s.cond, s.bid)}; ${steps.join(", ")}) {${turn(s)}${seen}${idle(s.body, s.bid)}`, s.bid, d.extra);
        block(s.body, in2);
        line(ind, "}");
        popScope();
        return;
      }
      case "forever":
        line(ind, `for (;;) {${turn(s)}${idle(s.body, s.bid)}`, s.bid);
        block(s.body, in2);
        line(ind, "}");
        return;
      case "goto": line(ind, `goto ${labelName(s.to)};`, s.bid); return;
      case "label": line(ind.slice(2), s.unused ? `// ${s.nm}: (使われていない飛び先)` : `${labelName(s.nm)}:;`, s.bid); return;
      case "break": line(ind, "break;", s.bid); return;
      case "continue": line(ind, parContinues.has(s) ? "return;" : "continue;", s.bid); return; // C++ と同じく増分を実行してから次へ
      case "return": {
        if (curCoro) line(ind, s.value ? `co_return ${conv(s.value, curRet!)};` : "co_return;", s.bid);
        else line(ind, s.value ? `return ${conv(s.value, curRet!)};` : "return;", s.bid);
        return;
      }
      case "waitFrame": line(ind, "co_await rt_next_frame();", s.bid); return;
      case "callStmt": {
        const f = funcs.get(s.fn)!;
        line(ind, `${coro.has(f.id) ? "co_await " : ""}${callText(f, s.args, undefined, s.base)};`, s.bid);
        return;
      }
      case "builtinStmt": {
        const b = BUILTINS[s.name];
        const args = s.args.map((a, i) => (b.show && i === 0 ? ex(a) : conv(a, b.params[i])));
        line(ind, `${b.cpp}(${[...args, q(s.bid)].join(", ")});`, s.bid);
        return;
      }
      case "clear":
        line(ind, `${px(s.list)}.clear();`, s.bid);
        return;
      case "resize":
        line(ind, `rt_resize(${ex(s.list)}, ${ex(s.size)}, ${q(s.bid)});`, s.bid);
        return;
      case "erase":
        line(ind, `rt_erase(${ex(s.list)}, ${ex(s.index)}, ${q(s.bid)});`, s.bid);
        return;
      case "append": {
        const lt = ty(s.list);
        if (lt.k !== "list") throw new Error("内部エラー: append の対象が list ではありません");
        line(ind, `${px(s.list)}.push_back(${conv(s.value, lt.elem)});`, s.bid);
        return;
      }
      case "print": {
        line(ind, `std::cout << ${[s.value, ...(s.more ?? [])].map(shown).join(" << ")}${s.inline ? " << std::flush" : " << '\\n'"};`, s.bid);
        return;
      }
    }
  }

  // ---------- 全体 ----------
  if (prog.costumes.length) out.push("#define RT_COSTUMES // コスチュームを使う (PNG の読み込みを有効にする)");
  if (prog.sounds.length) out.push("#define RT_SOUNDS // 音を使う");
  out.push("// CLatch 生成コード (試作)。このファイルは自動生成です。");
  out.push("// 各行末の // L数字 は元のブロックの場所です。コンパイル: g++ -std=c++20 -I runtime");
  out.push("#include <array>");
  out.push("#include <functional>");
  out.push("#include <memory>");
  out.push("#include <iostream>");
  out.push("#include <iterator>");
  out.push('#include "rt.hpp"');
  let includeAt = out.length; // 使った機能に合わせて、最後に #include を足す
  const textAt = out.indexOf('#include "rt.hpp"');
  for (const h of prog.cppIncludes ?? []) out.push(`#include <${h}>`);
  for (const c of prog.cppTop ?? []) out.push(c);
  out.push('#include "rt_debug.hpp" // 確認用 (-O0) で、エラーの場所を調べるための仕掛け');
  out.push("");
  out.push("namespace u {");
  out.push("");

  // 構造体: 先に前方宣言し、値で持つ項目の依存順に定義する
  const enumText = (n: NonNullable<Program["enums"]>[number]) => `enum class ${need(`en:${n.id}`)} { ${n.members.map((m, i) => need(`ev:${n.id}:${m}`) + (n.values?.[i] != null ? ` = ${n.values[i]}` : "")).join(", ")} };`;
  const enumSee = (n: NonNullable<Program["enums"]>[number]) => (opt.watch ? ` inline const char* rt_w_enum(${need(`en:${n.id}`)} v) { ${n.members.map((m) => `if (v == ${need(`en:${n.id}`)}::${need(`ev:${n.id}:${m}`)}) return ${q(m)};`).join(" ")} return "?"; } inline const char* rt_w_enum_type(${need(`en:${n.id}`)}) { return ${q(n.nm)}; }` : "");
  for (const n of prog.enums ?? []) if (!n.outer || !structs.has(n.outer)) out.push(enumText(n) + enumSee(n));
  const retType = (f: FuncDef) => {
    if (f.retAuto && (activeT.size || f.inst) && !coro.has(f.id)) return f.dauto ? "decltype(auto)" : "auto";
    const r = f.ret ? cppType(f.ret) : "void";
    return coro.has(f.id) ? `rt_task<${r}>` : r;
  };
  const params = (f: { params: Param[] }, defs = false): string =>
    f.params.map((p): string => {
      varNm.set(p.id, p.nm);
      if (p.type.k === "packT") return `${declText(p.type.pat, `...${p.nm}`)}`.replace(/ ?\.\.\.([^.]*)$/, "... $1");
      if (p.pk !== undefined) { // Ts... args。展開した形で書くときは args_1, args_2
        const key = `v:${p.id}`;
        if (!activeT.size) { names.delete(key); return declText(p.type, nameFor(key, `${p.nm}_${p.pk + 1}`, "p", p.id, curScope()), p.const); }
        const base = p.id.replace(/_\d+$/, "_0");
        if (p.pk === 0) { names.delete(key); nameFor(key, p.nm, "p", p.id, curScope()); } else names.set(key, need(`v:${base}`));
        return packed({ ...p, nm: "" }, () => declText(p.type, `@${need(key)}`, p.const)).replace(/ ?@([^.]*)\.\.\./, "... $1").replace(/ ?@.*$/, "");
      }
      return `${declText(p.type, nameFor(`v:${p.id}`, p.nm, "p", p.id, curScope()), p.const)}${defs && p.def ? ` = ${conv(p.def, strip(p.type))}` : ""}`; }).join(", ");
  const rest = (f: FuncDef) => (hasThis(f) ? { params: f.params.slice(1) } : f);
  const isConstM = (f: FuncDef) => hasThis(f) && f.params[0].type.k === "ref" && !!f.params[0].type.const;
  const tparamText = (ps: TParam[], req?: Expr) => { // 条件の中の T は、T のまま書く
    const add = ps.filter((t) => !activeT.has(t.nm));
    add.forEach((t) => activeT.add(t.nm));
    const r = `template <${ps.map((t) => `${t.int ? "int" : t.con ? conPrefix(t.con) : "typename"}${t.pack ? "..." : ""} ${t.nm}`).join(", ")}>${req ? ` requires (${ex(req)})` : ""}`;
    add.forEach((t) => activeT.delete(t.nm));
    return r;
  };
  const kw = (s: StructDef) => (s.union ? "union" : s.isClass ? "class" : "struct");
  // out に書く処理を実行して、書かれた行だけを取り出す
  const capture = (f: () => void): string[] => { const saved = out; out = []; f(); const r = out; out = saved; return r; };
  // ---- 型ごとに書いた template を比べる ----
  // main: そのまま template として出せるもの (なければ -1)。special: 型ごとに template <> で出すもの
  function chooseTemplate(insts: { lines: string[]; mixed: boolean; none: boolean }[]): { main: string[]; at: number; special: number[] } {
    const texts = insts.map((x) => x.lines.join("\n").replace(/,\s*\u0003/g, ""));
    const known = new Map<string, string>(); // if constexpr の中身。どれかの型で調べたもの
    for (const t of texts) for (const m of t.matchAll(/(?=\u0006(\w+)\n([\s\S]*?)\u0007\1(?:\n|$))/g)) if (!known.has(m[1])) known.set(m[1], m[2]);
    const fill = (t: string): string => {
      for (let i = 0; i < 20 && t.includes("\u0005"); i++) t = t.replace(/\u0005(\w+)(\n|$)/g, (_m, id: string) => known.get(id) ?? "");
      return t.replace(/[\u0006\u0007]\w+(\n|$)/g, "");
    };
    const full = texts.map(fill);
    const show = (t: string) => { for (let i = 0; i < 20 && t.includes("\u0001"); i++) t = t.replace(/\u0001[^\u0001\u0002\u0004]*\u0004([^\u0001\u0002]*)\u0002/g, "$1"); return t; };
    // 数が0個のときの形
    const empty = (t: string) => { for (let i = 0; i < 20 && t.includes("\u0001"); i++) t = t.replace(/, \u0001\u0004[^\u0001\u0002]*\u0002/g, "").replace(/\u0001\u0004[^\u0001\u0002]*\u0002(, )?/g, "").replace(/\u0001([^\u0001\u0002\u0004]+)\u0004[^\u0001\u0002]*\u0002/g, "$1"); return t; };
    const at = insts.findIndex((x) => !x.mixed && !x.none);
    return { at, main: at < 0 ? [] : show(full[at]).split("\n"), special: insts.flatMap((x, i) => (i === at || (at >= 0 && !x.mixed && (full[i] === full[at] || (x.none && empty(full[i]) === empty(full[at])))) ? [] : [i])) };
  }
  // template の中として書く (T などの名前をそのまま出す)
  const asTemplate = (ps: TParam[], id: Id | undefined, args: Type[], f: () => void): { lines: string[]; mixed: boolean; none: boolean } => {
    ps.forEach((t) => activeT.add(t.nm));
    inTemplate = id;
    mixed = false;
    const lines = capture(f);
    activeT.clear();
    inTemplate = undefined;
    const last = args[ps.length - 1];
    return { lines, mixed, none: !!ps.at(-1)?.pack && (last === undefined || (last.k === "pack" && !last.items.length)) }; // none: Ts が0個
  };
  // クラスの中に書く、template のメソッドの宣言
  function memberDecl(f: FuncDef, text: (f: FuncDef) => string): string {
    const ps = f.tparams!, add = ps.filter((t) => !activeT.has(t.nm)), old = mixed, raw = f.raw ?? f;
    add.forEach((t) => activeT.add(t.nm));
    const head = tparamText(ps, f.req);
    const texts = f.auto ? [] : (f.insts ?? []).map((x) => { mixed = false; const last = x.args.at(-1); return { lines: [text(x.f)], mixed, none: !!ps.at(-1)?.pack && last?.k === "pack" && !last.items.length }; });
    const line = chooseTemplate(texts).main[0] ?? text({ ...f, params: raw.params, ret: raw.ret });
    add.forEach((t) => activeT.delete(t.nm));
    mixed = old;
    return `${head} ${line}`;
  }
  // concept。中で使う型の名前が先に要る
  const conceptLines: string[] = [];
  for (const c of prog.concepts ?? []) nameFor(`cn:${c.id}`, c.nm, "c", c.id, topUsed);
  for (const c of prog.concepts ?? []) {
    const head = `${tparamText(c.tparams)} concept ${need(`cn:${c.id}`)} = `;
    c.tparams.forEach((t) => activeT.add(t.nm));
    let body = "false"; // どの型も条件に合わなかったもの
    try { body = ex(c.typed ?? c.e); } catch { /* 型の分からない式がある */ }
    activeT.clear();
    conceptLines.push(`${head}${body.replace(/\u0001[^\u0004]*\u0004([^\u0002]*)\u0002/g, "$1").replace(/,\s*\u0003/g, "")};${cm(c.bid, "")}`);
  }
  const tmplClasses = (prog.classTmpls ?? []).filter((c) => !c.outer).map((c) => ({ c, insts: prog.structs.filter((s) => s.inst?.of === c.id) })).filter((x) => x.insts.length);
  const conOf = (c: { tparams?: TParam[]; req?: Expr }) => !!c.req || !!c.tparams?.some((t) => t.con);
  const fwd = (con: boolean) => { for (const { c } of tmplClasses) if (conOf(c) === con) out.push(`${tparamText(c.tparams!, c.req)} ${kw(c)} ${need(`s:${c.id}`)};`); };
  fwd(false);
  for (const s of prog.structs) if (!s.extern && !s.inst && !s.outer) out.push(`${kw(s)} ${structName(s.id)};`);
  out.push(...conceptLines);
  fwd(true);
  for (const x of prog.usings ?? []) if (aliases.has(x.nm)) { const { alias: _a, ...t } = x.type; out.push(`using ${x.nm} = ${cppType(t as Type)};${cm(x.bid)}`); }
  if (prog.structs.length || prog.usings?.length) out.push("");
  const done = new Set<string>();
  const byValue = (t: Type): void => {
    if (t.k === "struct") defineStruct(t.id);
    else if (t.k === "array" || t.k === "opt") byValue(t.elem);
    else if (t.k === "pair") { byValue(t.a); byValue(t.b); } else if (t.k === "tuple") t.items.forEach(byValue);
    else if ((t.k === "set" || t.k === "dict" || t.k === "queue") && t.by) byValue(t.by);
  };
  const isVirt = (f: FuncDef) => !!(f.virtual || f.override || f.abstract);
  const hasVirt = (id: Id): boolean => prog.funcs.some((f) => ownerOf(f) === id && isVirt(f));
  const lateMethods: string[][] = []; // template のクラスのメソッドの中身 (関数の宣言の後に出す)
  const tmplBodies = new Set<Id>(); // lateMethods で出すクラス
  const ownSpecial = new Set<Id>(); // template <> で別に出した、template のクラス
  const withInner = (id: Id): StructDef[] => [structs.get(id)!, ...prog.structs.filter((x) => x.outer === id).flatMap((x) => withInner(x.id))]; // 自分と、中のクラス全部
  function defineStruct(id: string): void {
    id = outermost(id);
    const s = structs.get(id)!;
    const key = s.inst?.of ?? id;
    if (done.has(key) || s.extern) return;
    done.add(key);
    if (!s.inst) {
      for (const x of withInner(id)) { basesOf(x.id).forEach(defineStruct); for (const f of x.fields) if (!f.static) byValue(f.type); }
      classText(s);
      return;
    }
    // template のクラス: 型ごとに書いてみて、全部同じなら template を1つ出す。違うものは template <> で別に出す
    const { c, insts } = tmplClasses.find((x) => x.c.id === key)!;
    const write = (x: StructDef) => { const m = capture(() => classText(x)); const b = capture(() => prog.funcs.filter((f) => f.owner && !f.tparams && outermost(f.owner) === x.id).forEach((f) => funcDef(f, x.id === inTemplate ? tparamText(c.tparams!, c.req) : ""))); out.push(...m, "\u0000", ...b); };
    const texts = insts.map((x) => asTemplate(c.tparams!, x.id, x.inst!.args, () => write(x)));
    const { main, special } = chooseTemplate(texts);
    const split = (t: string[]) => { const i = t.indexOf("\u0000"); return [t.slice(0, i), t.slice(i + 1)]; };
    for (const x of withInner(insts[0].id)) { for (const f of x.fields) if (!f.static) byValue(f.type); basesOf(x.id).forEach(defineStruct); }
    if (main.length) {
      const [head, bodies] = split(main);
      out.push(`${tparamText(c.tparams!, c.req)} ${head[0]}`, ...head.slice(1));
      lateMethods.push(bodies);
    }
    insts.forEach((x, i) => {
      withInner(x.id).forEach((y) => tmplBodies.add(y.id));
      if (!special.includes(i)) return;
      ownSpecial.add(x.id);
      for (const y of withInner(x.id)) for (const f of y.fields) if (!f.static) byValue(f.type);
      const [h, b] = split(capture(() => write(x)));
      out.push(`template <> ${h[0]}`, ...h.slice(1));
      lateMethods.push(b);
    });
  }
  function classText(s: StructDef): void {
    const old = curCls;
    const id = s.id, sn = bareName(id), title = s.inst && !s.outer && inTemplate !== id ? structName(id) : sn;
    // class は public: / protected: / private: に分けて出す。struct は全部 public
    const bases = (s.bases ?? []).map((b) => `public ${b.virtual ? "virtual " : ""}${cppType(b.type)}`).join(", ");
    for (const fid of s.friends ?? []) { const f = funcs.get(fid); if (f?.ns) { pushScope(); out.push(`namespace ${nsOf(f.ns)} { ${retType(f)} ${plain.get(`f:${f.id}`)}(${params(f)})${tail(f)}; }`); popScope(); } }
    const dump = opt.watch && !s.union ? `${s.isClass ? " public:" : ""} static const char* rt_tn() { return ${q(seenName(s.nm))}; } template <class O> void rt_dump(O& o) const { (void)o;${(s.bases ?? []).filter((b) => b.type.k === "struct" && !structs.get(b.type.id)?.extern && !structs.get(b.type.id)?.union).map((b) => ` ${cppType(b.type)}::rt_dump(o);`).join("")}${s.fields.filter((f) => !f.un && f.type.k !== "func").map((f) => ` o.f(${q(f.nm)}, ${fieldName(id, f.id, f.nm)});`).join("")} }${s.isClass ? " private:" : ""}` : ""; // 中の変数を見せる
    out.push(`${kw(s)} ${title}${bases ? ` : ${bases}` : ""} {${dump}${cm(s.bid, note(sn, s.inst ? sn : s.nm.replace(/^.*::/, "")))}`);
    curCls = id;
    const accessOf = (x: { private?: boolean; protected?: boolean }) => (!s.isClass ? "public" : x.private ? "private" : x.protected ? "protected" : "public");
    // 中の型は、項目や関数より先に出す
    let shown = s.isClass ? "private" : "public";
    const early = (x: { private?: boolean; protected?: boolean }, lines: string[]) => { const a = accessOf(x); if (a !== shown) { out.push(` ${a}:`); shown = a; } out.push(...lines.map((l) => (l ? `  ${l}` : l))); };
    for (const n of prog.enums ?? []) if (n.outer === id) early(n, [enumText(n)]);
    const inner = prog.structs.filter((x) => x.outer === id), put1 = new Set<Id>();
    if (inner.length > 1 || (inner.length && s.usings?.length)) for (const x of inner) early(x, [`${kw(x)} ${bareName(x.id)};`]);
    for (const u of s.usings ?? []) if (goodName(u.nm) && !innerUsed.get(srcId(id))?.has(u.nm)) { const { alias: _a, ...t } = u.type; early(u, [`using ${u.nm} = ${cppType(t as Type)};`]); }
    const putInner = (x: StructDef) => { // 値で持つものを先に
      if (put1.has(x.id)) return;
      put1.add(x.id);
      const holds = (t: Type): void => { if (t.k === "struct") { const y = inner.find((z) => enclosing(t.id).includes(z.id)); if (y) putInner(y); } else if (t.k === "array" || t.k === "opt") holds(t.elem); else if (t.k === "pair") { holds(t.a); holds(t.b); } else if (t.k === "tuple") t.items.forEach(holds); };
      for (const y of withInner(x.id)) { y.fields.forEach((f) => f.static || holds(f.type)); y.bases?.forEach((b) => holds(b.type)); }
      const lines = capture(() => classText(x));
      while (lines.at(-1) === "") lines.pop();
      early(x, lines);
    };
    inner.forEach(putInner);
    const parts: Record<string, string[]> = { public: [], protected: [], private: [] };
    const put = (access: string, text: string) => void parts[access].push(text);
    const methods = prog.funcs.filter((f) => ownerOf(f) === s.id);
    const up = lineage(id).slice(1), virtAbove = up.some(hasVirt), virt = virtAbove || hasVirt(id);
    for (const fid of s.friends ?? []) {
      const f = funcs.get(fid);
      if (!f) { out.push(`  friend class ${need(`s:${fid}`)};`); continue; }
      pushScope();
      if (f.tparams) { // クラスの T と同じ名前は使えないので、別の名前にする
        const raw = f.raw ?? f, own = new Map(f.tparams.map((t) => [t.id, `${t.nm}_`])), as = <X>(x: X): X => x === undefined ? x : JSON.parse(JSON.stringify(x), (_k, v) => (v && typeof v === "object" && own.has(v.id) && v.nm ? { ...v, nm: own.get(v.id) } : v));
        const ps = as(f.tparams), fresh = ps.filter((t) => !activeT.has(t.nm));
        fresh.forEach((t) => activeT.add(t.nm));
        const g = { ...f, params: as(raw.params), ret: as(raw.ret) };
        out.push(`  ${tparamText(ps, as(f.req))} friend ${retType(g)} ${f.ns ? `${nsOf(f.ns)}::` : ""}${plain.get(`f:${f.id}`)}(${params(g)})${tail(f)};`);
        fresh.forEach((t) => activeT.delete(t.nm));
        popScope();
        continue;
      }
      out.push(`  friend ${retType(f)} ${f.ns ? `${nsOf(f.ns)}::` : ""}${plain.get(`f:${f.id}`)}(${params(f)})${tail(f)};`);
      popScope();
    }
    // virtual があるクラスは、親のポインタから delete しても大丈夫なように、デストラクタも virtual にする (親がそうなら要らない)
    if (virt && !virtAbove && !methods.some(isDtor)) {
      put("public", `  virtual ~${sn}() = default;`);
      // デストラクタを書くと、ムーブが自動で作られなくなる。自分で書いていなければ、はっきり頼んでおく
      const self = (t?: Type) => { const e = t && strip(t); return e?.k === "struct" && e.id === s.id; };
      if (!methods.some((f) => (isCtor(f) || f.op === "=") && self(f.params[1]?.type))) {
        if (!methods.some(isCtor)) put("public", `  ${sn}() = default;`);
        for (const a of [`const ${sn}&`, `${sn}&&`]) put("public", `  ${sn}(${a}) = default;`);
        for (const a of [`const ${sn}&`, `${sn}&&`]) put("public", `  ${sn}& operator=(${a}) = default;`);
      }
    }
    const declLine = (f: FuncDef): string => {
      pushScope();
      const ps = params(rest(f), true);
      const head = isCtor(f) ? `${f.explicit ? "explicit " : ""}${sn}(${ps})${tail(f)}` : isDtor(f) ? `${virt ? "virtual " : ""}~${sn}()${tail(f)}`
        : f.conv ? `${f.explicit ? "explicit " : ""}operator ${cppType(f.ret!)}()${tail(f)}`
        : `${f.static ? "static " : ""}${(f.virtual || f.abstract) && !f.override ? "virtual " : ""}${retType(f)} ${plain.get(`f:${f.id}`)}(${ps})${tail(f)}${f.override ? " override" : ""}${f.abstract ? " = 0" : ""}`;
      popScope();
      return `${head}${f.auto ? ` = ${f.auto}` : ""};`;
    };
    for (const f of methods) {
      if (!f.tparams) { put(accessOf(f), `  ${declLine(f)}`); continue; }
      // この型では使っていないものは、ほかの型で調べた形を使う
      const mark = activeT.size && f.srcId ? `d${f.srcId}` : "";
      if (f.skip && mark) put(accessOf(f), `\u0005${mark}`);
      else { if (mark) put(accessOf(f), `\u0006${mark}`); put(accessOf(f), `  ${memberDecl(f, declLine)}`); if (mark) put(accessOf(f), `\u0007${mark}`); }
    }
    // union では、最初の値を付けられるのは1つだけ
    const only = (fs: typeof s.fields) => fs.find((f) => f.init && !f.static) ?? fs.find((f) => !f.static);
    const fieldLine = (f: (typeof s.fields)[number], zero: boolean) => {
      const fn = fieldName(id, f.id, f.nm);
      return `  ${f.static ? "static inline " : ""}${f.mut ? "mutable " : ""}${declText(f.type, fn, f.const)}${f.init ? ` = ${conv(f.init, strip(f.type))}` : f.type.k === "ref" || !zero || needsArgs(f.type) ? "" : "{}"};${note(fn, f.nm) ? `  // ${f.nm}` : ""}`;
    };
    for (const f of s.fields) {
      if (!f.un) { put(accessOf(f), fieldLine(f, !s.union || !!f.static || only(s.fields) === f)); continue; }
      const g = s.fields.filter((x) => x.un === f.un);
      if (g[0] === f) { put(accessOf(f), "  union {"); g.forEach((x) => put(accessOf(f), `  ${fieldLine(x, only(g) === x)}`)); put(accessOf(f), "  };"); }
    }
    for (const [access, lines] of Object.entries(parts)) if (lines.length) { if (s.isClass && !(shown === access && out.at(-1)?.startsWith("  "))) out.push(` ${access}:`); shown = access; out.push(...lines); }
    out.push("};");
    out.push("");
    curCls = old;
  }
  // 引数なしでは作れない型。コンストラクタの : x(1) などで必ず作るので、{} を付けない
  function needsArgs(t: Type, seen: Id[] = []): boolean {
    if (t.k === "array") return needsArgs(t.elem, seen);
    if (t.k === "pair") return needsArgs(t.a, seen) || needsArgs(t.b, seen);
    if (t.k === "tuple") return t.items.some((x) => needsArgs(x, seen));
    if (t.k !== "struct" || seen.includes(t.id)) return false;
    const s = structs.get(t.id);
    if (!s || s.extern) return false;
    const cs = prog.funcs.filter((f) => ownerOf(f) === s.id && isCtor(f));
    if (cs.length) return !cs.some((f) => f.auto !== "delete" && rest(f).params.every((p) => p.def || p.type.k === "packT"));
    return s.fields.some((f) => !f.static && !f.init && needsArgs(f.type, [...seen, t.id])) || (s.bases ?? []).some((b) => needsArgs(b.type, [...seen, t.id]));
  }
  // 引数の後ろに付ける const と noexcept (std::exception の what() を上書きするときに要る)
  const tail = (f: FuncDef) => `${isConstM(f) ? " const" : ""}${f.refq ? ` ${f.refq}` : ""}${f.noexcept || f.owner && !f.static && lineage(f.owner).slice(1).some((b) => structs.get(b)?.extern && prog.funcs.some((g) => g.owner === b && g.virtual && g.nm.replace(/^.*__/, "") === f.nm.replace(/^.*__/, ""))) ? " noexcept" : ""}`;
  prog.structs.forEach((s) => defineStruct(s.id));

  // 関数の宣言
  const inNs = (ns: string | undefined, text: string) => (ns ? `namespace ${nsOf(ns)} { ${text} }` : text);
  const lateFuncs: { done: number; lines: string[] }[] = []; // 戻り値が auto の関数は、使う所より先に中身が要るので、調べ終わった順に出す
  const protoText = (f: FuncDef, targs = "") => {
    pushScope();
    const n = plain.get(`f:${f.id}`)!;
    const r = `${retType(f)} ${n}${targs}(${params(f, !targs)})${tail(f)};`;
    popScope();
    return r;
  };
  for (const f of prog.funcs) {
    if (ownerOf(f) || f.extern) continue;
    const n = plain.get(`f:${f.id}`)!, end = cm(f.bid, f.op ? "" : note(n, f.nm));
    if (!f.tparams) { out.push(`${inNs(f.ns, protoText(f))}${end}`); continue; }
    // template の関数も、型ごとに書いてみて、違うものは template <> で別に出す
    const ps = f.tparams, head = tparamText(ps, f.req);
    const is = f.insts ?? [];
    const texts = is.map((x) => asTemplate(ps, undefined, x.args, () => { out.push(protoText(x.f)); funcDef(x.f, head); }));
    const { main, special } = chooseTemplate(texts), done = Math.min(...is.map((x) => x.f.done ?? 0));
    if (main.length) {
      out.push(`${inNs(f.ns, `${head} ${main[0]}`)}${end}`);
      lateFuncs.push({ done, lines: main.slice(1) });
    } else { // どの型でも形が違う。template は宣言だけにする
      ps.forEach((t) => activeT.add(t.nm));
      const proto = protoText({ ...f, params: f.raw?.params ?? f.params, ret: f.raw ? f.raw.ret : f.ret });
      activeT.clear();
      out.push(`${inNs(f.ns, `${head} ${proto}`)}${end}`);
    }
    for (const i of special) {
      const x = is[i].f, targs = x.op ? "" : `<${is[i].args.map(targ).filter(Boolean).join(", ")}>`;
      out.push(inNs(f.ns, `template <> ${protoText(x, targs)}`));
      lateFuncs.push({ done: x.done ?? 0, lines: capture(() => funcDef(x, "template <>", targs)) });
    }
  }
  // template のメソッド。同じ元のもの (Box<int> の分と Box<string> の分) は、まとめて比べる
  const groups = new Map<Id, FuncDef[]>();
  const classOf = (f: FuncDef) => { const o = structs.get(outermost(f.owner!))!; return o.inst && !ownSpecial.has(o.id) ? o : undefined; };
  for (const f of prog.funcs) if (f.tparams && f.owner && !f.auto) { const k = classOf(f) ? f.srcId! : f.id; groups.set(k, [...(groups.get(k) ?? []), f]); }
  for (const fs of groups.values()) {
    const ps = fs[0].tparams!, is = fs.flatMap((f) => (f.insts ?? []).map((x) => ({ f, x }))), co = classOf(fs[0]), cls = co && prog.classTmpls!.find((c) => c.id === co.inst!.of)!;
    if (!is.length) continue;
    const head = `${cls ? `${tparamText(cls.tparams!, cls.req)} ` : ""}`, all = [...(cls?.tparams ?? []), ...ps];
    const texts = is.map(({ f, x }) => asTemplate(all, classOf(f)?.id, [...all.slice(1).map((): Type => ({ k: "int" })), x.args.at(-1)!], () => funcDef(x.f, `${head}${tparamText(ps, f.req)}`)));
    const { main, special } = chooseTemplate(texts);
    if (main.length) lateFuncs.push({ done: Math.min(...is.map(({ x }) => x.f.done ?? 0)), lines: main });
    for (const i of special) {
      const { x } = is[i], targs = isCtor(x.f) || x.f.op ? "" : `<${x.args.map(targ).filter(Boolean).join(", ")}>`, pre = `template <>${cls ? " template <>" : ""}`;
      pushScope();
      out.push(`${pre} ${defName(x.f, targs)}(${params(rest(x.f))})${tail(x.f)};`);
      popScope();
      lateFuncs.push({ done: x.f.done ?? 0, lines: capture(() => funcDef(x.f, pre, targs)) });
    }
  }
  if (prog.funcs.length) out.push("");

  // グローバル変数
  for (const g of prog.globals) {
    const n = plain.get(`v:${g.id}`)!;
    const decl = g.auto ? `auto ${n}` : declText(g.type, n, g.const);
    out.push(`${inNs(g.ns, `${decl}${g.init ? ` = ${conv(g.init, g.type)}` : "{}"};`)}${cm(g.bid, note(n, g.nm))}`);
  }
  if (prog.globals.length) out.push("");

  // 変数 1 つの、だいたいの大きさ (バイト)。vector などの中身は別の所に置かれるので、数えない
  const bytes = (t: Type, depth = 0): number => {
    if (depth > 20) return 0;
    const all = (ts: Type[]) => ts.reduce((n, x) => n + bytes(x, depth + 1), 0);
    switch (t.k) {
      case "array": return Math.max(1, t.size || 1e9) * bytes(t.elem, depth + 1);
      case "pair": return all([t.a, t.b]);
      case "tuple": return all(t.items);
      case "opt": return 8 + bytes(t.elem, depth + 1);
      case "struct": { const s = structs.get(t.id); return s ? 8 + all(s.fields.map((f) => f.type)) + all((s.bases ?? []).map((b) => b.type)) : 64; }
      case "raw": return 64 + all(t.args ?? []);
      case "string": case "list": case "dict": case "set": case "queue": case "func": case "iter": return 64;
      default: return 8;
    }
  };
  // main を、ふつうの関数にしてよいか。途中で待つもの、大きいもの (スタックに入りきらない) を置くもの、生の C++ で大きい配列や co_ を使うものは、だめ
  const canBePlain = (body: Stmt[]): boolean => {
    let sum = 0;
    const ok = (x: unknown): boolean => {
      if (!x || typeof x !== "object") return true;
      const o = x as { k?: string; type?: Type; ty?: Type; static?: boolean; code?: string };
      if (o.k === "rawCpp" || o.k === "rawCppExpr") return !/\bco_(?:await|yield|return)\b|\w\s*\[[^\]]*[^\]\d\s][^\]]*\]\s*[;={,]|\[\s*\d{4,}\s*\]|\barray\s*</.test(o.code ?? "");
      if (o.k === "decl" && o.type && !o.static) sum += bytes(o.type);
      for (const t of [o.type, o.ty]) if (t && typeof t === "object" && t.k !== "ref" && !(o.k === "decl" && o.static) && bytes(t) > 100000) return false;
      return Object.entries(o).every(([k, v]) => k === "ty" || k === "type" || ok(v));
    };
    return ok(body) && sum <= 1000000;
  };
  // 関数の定義
  function emitBody(head: string, bid: string | undefined, extra: string, isCoro: boolean, ret: Type | undefined, body: Stmt[], withParams?: FuncDef, first?: string, label = "main") {
    const old = { curCoro, curRet, tmp };
    curCoro = isCoro;
    curRet = ret;
    tmp = 0;
    pushScope();
    if (withParams) params(withParams); // 引数名を現在のスコープに登録
    const me = withParams && thisId ? " RT_VAR(*this, \"this\");" : "";
    out.push(`${head} {${watching() ? seeFn(label, withParams?.params ?? [], bid) + me : ""}${cm(bid, extra)}`);
    if (first) out.push(first);
    lookInside(body, withParams?.params ?? []);
    findSolo(body, withParams?.params ?? []);
    stmts(body, "  ");
    if (isCoro && !ret) out.push(watching() && !withParams ? "  rt_w_end(); co_return;" : "  co_return;"); // rt_w_end は main だけ。関数に入れると、呼ぶたびに全部の値を送ってしまう
    if (ret) out.push("  std::abort();");
    out.push("}");
    out.push("");
    popScope();
    ({ curCoro, curRet, tmp } = old);
  }
  function defName(f: FuncDef, targs = ""): string {
    const o = ownerOf(f), sn = o ? structName(o) : "", bn = o ? bareName(o) : "";
    return f.conv ? `${sn}::operator ${cppType(f.ret!)}` : isCtor(f) ? `${sn}::${bn}` : isDtor(f) ? `${sn}::~${bn}` : `${retType(f)} ${o ? `${sn}::${plain.get(`f:${f.id}`)}` : names.get(`f:${f.id}`)}${targs}`;
  }
  function funcDef(f: FuncDef, head = "", targs = ""): void {
    if (f.abstract || f.extern || f.auto) return;
    // template のクラスのメソッドは、使えない型のとき、ほかの型で調べた中身を使う (if constexpr と同じ印)
    const mark = activeT.size && f.srcId && f.owner ? `m${f.srcId}` : "";
    if (f.skip) { if (mark) out.push(`\u0005${mark}`); return; }
    if (mark) out.push(`\u0006${mark}`);
    pushScope();
    const o = ownerOf(f), bn = o ? bareName(o) : "", n = defName(f, targs);
    curCls = o;
    const ps = params(rest(f));
    const oldThis = thisId;
    thisId = hasThis(f) ? f.params[0].id : undefined;
    const inits = (f.inits ?? []).map((i) => {
      if (i.base?.k === "struct") return `${i.base.id === o ? bn : cppType(i.base)}(${ctorText(i.args, i.base)})`;
      const fd = structs.get(o!)!.fields.find((x) => x.nm === i.field)!;
      if (fd.type.k === "array" && fd.type.c && i.args[0]?.k === "arr") return `${fieldName(o!, fd.id, fd.nm)}${ex(i.args[0])}`; // C の配列は { } でしか書けない
      return `${fieldName(o!, fd.id, fd.nm)}(${fd.type.k === "ref" ? i.args.map(ex).join(", ") : fd.type.k === "struct" ? ctorText(i.args, fd.type) : makeArgs(fd.type, i.args)})`;
    });
    popScope();
    emitBody(`${head ? `${head} ` : ""}${n}(${ps})${tail(f)}${inits.length ? ` : ${inits.join(", ")}` : ""}`, f.bid, f.op || f.conv || isCtor(f) || isDtor(f) ? "" : note(plain.get(`f:${f.id}`)!, f.nm.replace(/^.*__/, "")), coro.has(f.srcId && !coro.has(f.id) ? f.srcId : f.id), f.ret, f.body, rest(f) as FuncDef, undefined, `${o ? `${seenName(structs.get(o)!.nm)}::` : f.ns ? `${f.ns}::` : ""}${isCtor(f) && o ? bareName(o) : f.op ? `operator ${f.op}` : seenName(f.nm.replace(/^.*__/, ""))}`);
    thisId = oldThis;
    curCls = undefined;
    if (mark) out.push(`\u0007${mark}`);
  }
  lateFuncs.sort((a, b) => a.done - b.done);
  for (const t of [...lateMethods, ...lateFuncs.map((x) => x.lines)]) out.push(...t);
  for (const f of prog.funcs) if (!f.tparams && !(f.owner && tmplBodies.has(f.owner))) funcDef(f);
  // 途中で待たない main は、ふつうの関数にする。待てる関数 (rt_task) だと、変数が全部、関数の外 (rt_task の箱) に置かれて、計算が何倍も遅くなる
  const plainMain = new Set<number>();
  prog.handlers.forEach((h, i) => {
    const at = out.length;
    emitBody(`rt_task<void> ${handlerNames[i]}()`, h.bid, h.event === "main" ? " int main()" : " legacy on flag", true, undefined, h.body);
    if (out.slice(at).some((l) => /\bco_(?:await|yield)\b/.test(l)) || !canBePlain(h.body)) return;
    plainMain.add(i);
    for (let j = at; j < out.length; j++) out[j] = (j === at ? out[j].replace("rt_task<void> ", "void ") : out[j]).replace(/"(?:[^"\\]|\\.)*"|\bco_return;/g, (x) => (x === "co_return;" ? "return;" : x));
  });

  out.push("} // namespace u");
  out.push("");
  out.push("int main(int argc, char** argv) {");
  // 今の値で見せる順番。変わらない定数は、下にする
  const gs = prog.globals.filter((g) => g.type.k !== "func").sort((a, b) => Number(!!a.const) - Number(!!b.const)).map((g) => `o.var(${q(g.ns ? `${g.ns}::${g.nm}` : g.nm)}, u::${g.ns ? `${nsOf(g.ns)}::` : ""}${plain.get(`v:${g.id}`)!});`).join(" ");
  out.push(`  std::vector<rt_task<void>> tasks;${opt.watch ? ` rt_w_start([](rt_w_out& o) { (void)o; ${gs} }${out.some((l) => /\b(std::(thread|jthread|async)\b|pthread_create)/.test(l)) ? ", true" : ""});` : ""}`);
  if (chk.usesStage) {
    const st = prog.stage;
    out.push(`  rt_stage_enable(${st?.w ?? 640}, ${st?.h ?? 480}); // ステージを使うので実行ウィンドウを開く`);
    if (st?.title) out.push(`  rt_window_title(${JSON.stringify(st.title)}, "");`);
    if (st?.full) out.push('  rt_fullscreen(true, "");');
    if (st?.fps !== undefined) out.push(`  rt_set_fps(${st.fps}, ""); // 1 秒のフレーム数${st.fps ? "" : " (0 = 上限なし)"}`);
  }
  if (chk.usesStage && prog.costumes.length) {
    out.push("  rt_costumes_load({");
    for (const c of prog.costumes) {
      const ref = c.ref ? `true, ${c.ref.x}, ${c.ref.y}` : "false, 0, 0";
      out.push(`    {${JSON.stringify(c.nm)}, ${JSON.stringify(c.path)}, ${ref}, {${c.hits.map((h) => `{${JSON.stringify(h.group)}, ${h.circle}, ${[...h.v, 0].slice(0, 4).join(", ")}}`).join(", ")}}, ${q(c.bid)}},`);
    }
    out.push("  });");
  }
  if (chk.usesStage && prog.sounds.length) {
    out.push("  rt_sounds_load({");
    for (const c of prog.sounds) out.push(`    {${JSON.stringify(c.nm)}, ${JSON.stringify(c.path)}, ${q(c.bid)}},`);
    out.push("  });");
  }
  handlerNames.forEach((n, i) => out.push(plainMain.has(i) ? `  tasks.push_back(rt_plain(u::${n}));` : `  tasks.push_back(u::${n}());`));
  out.push("  return rt_run(tasks, argc > 1 ? std::atol(argv[1]) : -1);");
  out.push("}");
  if (out.some((l) => /\brt_(draw_text|text_width)/.test(l))) { out.splice(textAt, 0, "#define RT_TEXT // 文字をかく (フォントを使えるようにする)"); includeAt++; }
  if (out.some((l) => /\brt_model3d/.test(l))) { out.splice(textAt, 0, "#define RT_MODELS // 3D モデルのファイルを読む"); includeAt++; }
  const text = out.join("\n");
  out.splice(includeAt, 0, ...headersFor(text).filter((h) => !(prog.cppIncludes ?? []).includes(h)).map((h) => `#include <${h}>`));
  return out.join("\n") + "\n";
}
