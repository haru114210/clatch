// 型に合わせて働く標準関数の表。「int 用」「double 用」のように分けず、C++ と同じ1つの名前で使う。
// type は戻り値の型を返す (string を返したらエラー文、undefined は「値を返さない」)。
import type { Type } from "./ir.ts";
import { T, comparable, decay, elemOf, isArithmetic, itemOf, promotedArithmetic, std, strip, typeEq, typeStr } from "./types.ts";

export interface Generic {
  n: [number, number]; // 引数の数 (最小, 最大)
  stmt?: boolean; // 値を返さない = 文として使う
  mut?: number[]; // 書き換える引数 (変数でないといけない)
  writes?: number[]; // この番号のイテレータの指す中身を書き換える
  loose?: boolean; // 値を使わなくても警告しない
  need?: "<" | "=="; // 中身が構造体のとき、この演算子が要る
  fnp?: (i: number, ts: Type[]) => Type[] | undefined; // i 番目に渡す関数が受け取る型 (無名ラムダの auto の型にもなる)
  type: (ts: Type[]) => Type | string | undefined;
  cpp: (a: string[], ts: Type[], ret: string, bid: string) => string;
}
const isNum = (t: Type) => isArithmetic(t);
const ordered = (t: Type) => comparable(t, "<");
const needSeq = (t: Type) => (elemOf(t) ? null : `リストか配列が必要です (${typeStr(t)} が渡されています)`);
const seqFn = (f: (elem: Type) => Type | string) => (ts: Type[]) => needSeq(ts[0]) ?? f(elemOf(ts[0])!);
const sameElem = (ts: Type[], ret: Type) => {
  const e = needSeq(ts[0]);
  if (e) return e;
  const el = elemOf(ts[0])!;
  if (el.k !== "struct" && !comparable(el, "==", () => true)) return `${typeStr(el)} は == で比べられないので、探せません`;
  return typeEq(el, ts[1]) || (isNum(el) && isNum(ts[1])) ? ret : `${typeStr(ts[0])} の中から ${typeStr(ts[1])} は探せません`;
};
const listOf = (elem: Type): Type => ({ k: "list", elem });
const isC = (t: Type) => t.k === "array" && !!t.c;
const beginEnd = (x: string, t: Type) => (isC(t) ? `std::begin(${x}), std::end(${x})` : `${x}.begin(), ${x}.end()`);
const seqT = (t: Type): string | null => (itemOf(t) ? null : `リスト・配列・set などが必要です (${typeStr(t)} が渡されています)`);
const minMax = (name: string): Generic => ({
  n: [2, 40],
  type: (ts) => (ts.every(isNum) ? ts.reduce((a, b) => (typeEq(a, b) ? a : promotedArithmetic(a, b))) : ts.every((t) => t.k === "string") ? T.string : `数どうし、または文字列どうしで比べてください (${ts.map(typeStr).join(", ")} が渡されています)`),
  cpp: (a, ts, ret) => (a.length === 2 ? `std::${name}<${ret}>(${a.join(", ")})` : `std::${name}<${ret}>({${a.map((x, i) => (isNum(ts[i]) ? `static_cast<${ret}>(${x})` : x)).join(", ")}})`),
});

export const GENERICS: Record<string, Generic> = {
  // ---- 数 ----
  abs: { n: [1, 1], type: ([t]) => (isNum(t) ? promotedArithmetic(t) : `数が必要です (${typeStr(t)} が渡されています)`), cpp: ([x], [t]) => (t.k === "uint" || t.k === "ulong" ? `(${x})` : `std::abs(${x})`) },
  min: minMax("min"),
  max: minMax("max"),
  clamp: { n: [3, 3], type: (ts) => (ts.every(isNum) ? ts.reduce((a, b) => (typeEq(a, b) ? a : promotedArithmetic(a, b))) : `数が必要です (${ts.map(typeStr).join(", ")} が渡されています)`), cpp: (a, _t, ret) => `std::clamp<${ret}>(${a.join(", ")})` },
  to_string: { n: [1, 1], type: ([t]) => (isNum(t) || t.k === "string" ? T.string : `文字列にできるのは数・bool・char です (${typeStr(t)} が渡されています)`), cpp: ([x]) => `rt_to_string(${x})` },
  // ---- 変数 ----
  make_pair: { n: [2, 2], type: ([a, b]) => ({ k: "pair", a: decay(a), b: decay(b) }), cpp: (a, _t, ret) => `${ret}{${a.join(", ")}}` },
  make_tuple: { n: [1, 12], type: (ts) => ({ k: "tuple", items: ts.map(decay) }), cpp: (a, _t, ret) => `${ret}{${a.join(", ")}}` },
  make_optional: { n: [1, 1], type: ([t]) => ({ k: "opt", elem: t }), cpp: (a, _t, ret) => `${ret}{${a[0]}}` },
  tie: { n: [1, 12], mut: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], type: (ts) => (ts.length === 2 ? { k: "pair", a: ts[0], b: ts[1] } : { k: "tuple", items: ts }), cpp: (a) => `std::tie(${a.join(", ")})` },
  gcd: { n: [2, 2], type: (ts) => (ts.every(isNum) ? promotedArithmetic(ts[0], ts[1]) : "整数が必要です"), cpp: (a) => `std::gcd(${a.join(", ")})` },
  lcm: { n: [2, 2], type: (ts) => (ts.every(isNum) ? promotedArithmetic(ts[0], ts[1]) : "整数が必要です"), cpp: (a) => `std::lcm(${a.join(", ")})` },
  // ---- イテレータ ----
  begin: { n: [1, 1], type: ([t]) => seqT(t) ?? (isC(t) ? { k: "ptr", elem: elemOf(t)! } : { k: "iter", of: t }), cpp: ([x]) => `std::begin(${x})` },
  end: { n: [1, 1], type: ([t]) => seqT(t) ?? (isC(t) ? { k: "ptr", elem: elemOf(t)! } : { k: "iter", of: t }), cpp: ([x]) => `std::end(${x})` },
  back_inserter: { n: [1, 1], mut: [0], type: ([t]) => (t.k === "list" || t.k === "string" ? { k: "raw", name: "std::back_insert_iterator", args: [t] } : `リストが必要です (${typeStr(t)} が渡されています)`), cpp: ([x]) => `std::back_inserter(${x})` },
  inserter: { n: [2, 2], mut: [0], type: () => ({ k: "raw" }), cpp: (a) => `std::inserter(${a.join(", ")})` },
  // ---- 1行読む ----
  getline: { n: [2, 3], mut: [0, 1], loose: true, type: (ts) => (ts[1].k === "string" ? std("istream") : `2番目は string の変数にしてください (${typeStr(ts[1])} が渡されています)`), cpp: (a) => `std::getline(${a.join(", ")})` },
  swap: { n: [2, 2], stmt: true, mut: [0, 1], type: ([a, b]) => (typeEq(a, b) ? undefined : `同じ型の変数どうしだけ入れ替えられます (${typeStr(a)} と ${typeStr(b)})`), cpp: ([a, b]) => `std::swap(${a}, ${b})` },
  exchange: { n: [2, 2], mut: [0], loose: true, type: ([a]) => a, cpp: (a) => `std::exchange(${a.join(", ")})` },
  move: { n: [1, 1], mut: [0], type: ([t]) => t, cpp: ([x]) => `std::move(${x})` },
  // ---- リスト (元を書き換える) ----
  sort: {
    n: [1, 2], stmt: true, mut: [0], need: "<",
    fnp: (i, ts) => (i === 1 && elemOf(ts[0]) ? [elemOf(ts[0])!, elemOf(ts[0])!] : undefined),
    type: (ts) => {
      const e = needSeq(ts[0]);
      if (e) return e;
      const el = elemOf(ts[0])!;
      if (ts[1]) {
        const f = ts[1];

        return f.k === "raw" || (f.k === "func" && f.params.length === 2 && f.params.every((p) => typeEq(strip(p), el)) && f.ret?.k === "bool") ? undefined : `並べ方は「2つの ${typeStr(el)} を受け取って bool を返す関数」にしてください (${typeStr(f)} が渡されています)`;
      }
      return ordered(el) || el.k === "struct" ? undefined : `${typeStr(el)} は大小を比べられないので、並べ方の関数を付けてください`;
    },
    cpp: (a, [t]) => `std::sort(${beginEnd(a[0], t)}${a[1] ? `, ${a[1]}` : ""})`,
  },
  reverse: { n: [1, 1], stmt: true, mut: [0], type: ([t]) => (t.k === "string" ? undefined : needSeq(t) ?? undefined), cpp: ([x], [t]) => `std::reverse(${beginEnd(x, t)})` },
  shuffle: { n: [1, 1], stmt: true, mut: [0], type: ([t]) => needSeq(t) ?? undefined, cpp: ([x]) => `rt_shuffle(${x})` },
  fill: { n: [2, 2], stmt: true, mut: [0], type: (ts) => { const r = sameElem(ts, T.bool); return typeof r === "string" ? `${typeStr(ts[0])} を ${typeStr(ts[1])} で埋めることはできません` : undefined; }, cpp: ([x, v], [t], _r, _b) => `std::fill(${beginEnd(x, t)}, ${isNum(elemOf(t)!) ? `static_cast<${CPP_NUM[elemOf(t)!.k]}>(${v})` : v})` },
  // ---- リスト (元は変えない) ----
  sorted: { n: [1, 1], type: seqFn((el) => (ordered(el) || el.k === "struct" ? listOf(el) : `${typeStr(el)} は大小を比べられません`)), cpp: ([x]) => `rt_sorted(${x})` },
  reversed: { n: [1, 1], type: seqFn(listOf), cpp: ([x]) => `rt_reversed(${x})` },
  unique: { n: [1, 1], type: seqFn((el) => (ordered(el) ? listOf(el) : `重複を除けるのは、数か文字列のリストです`)), cpp: ([x]) => `rt_unique(${x})` },
  sum: { n: [1, 1], type: seqFn((el) => (isNum(el) ? promotedArithmetic(el) : el.k === "string" ? el : `合計できるのは数のリストです (${typeStr(el)} のリストが渡されています)`)), cpp: ([x], _t, ret) => `rt_sum<${ret}>(${x})` },
  min_of: { n: [1, 1], type: seqFn((el) => (ordered(el) ? el : `${typeStr(el)} は大小を比べられません`)), cpp: ([x], _t, _r, b) => `rt_min_of(${x}, ${b})` },
  max_of: { n: [1, 1], type: seqFn((el) => (ordered(el) ? el : `${typeStr(el)} は大小を比べられません`)), cpp: ([x], _t, _r, b) => `rt_max_of(${x}, ${b})` },
  index_of: { n: [2, 2], type: (ts) => sameElem(ts, T.int), cpp: ([x, v]) => `rt_index_of(${x}, ${v})` },
  contains: { n: [2, 2], type: (ts) => (ts[0].k === "set" ? (typeEq(ts[0].elem, ts[1]) || (isNum(ts[0].elem) && isNum(ts[1])) ? T.bool : `${typeStr(ts[0])} の中から ${typeStr(ts[1])} は探せません`) : ts[0].k === "dict" ? (typeEq(ts[0].key, ts[1]) || (isNum(ts[0].key) && isNum(ts[1])) ? T.bool : `この辞書のキーは ${typeStr(ts[0].key)} です (${typeStr(ts[1])} が渡されています)`) : sameElem(ts, T.bool)), cpp: ([x, v], [t]) => (t.k === "dict" || t.k === "set" ? `${x}.contains(${v})` : `(rt_index_of(${x}, ${v}) >= 0)`) },
  count_of: { n: [2, 2], type: (ts) => sameElem(ts, T.int), cpp: ([x, v]) => `rt_count_of(${x}, ${v})` },
  range: { n: [2, 2], type: (ts) => (ts.every(isNum) ? listOf(T.int) : "整数が必要です"), cpp: (a, _t, _r, b) => `rt_range_int(${a.join(", ")}, ${b})` },
  keys: { n: [1, 1], type: ([t]) => (t.k === "dict" ? listOf(t.key) : `辞書が必要です (${typeStr(t)} が渡されています)`), cpp: ([x]) => `rt_keys(${x})` },
  values: { n: [1, 1], type: ([t]) => (t.k === "dict" ? listOf(t.value) : `辞書が必要です (${typeStr(t)} が渡されています)`), cpp: ([x]) => `rt_values(${x})` },
  // ---- 入力・終了 ----
  cin: { n: [1, 1], stmt: true, mut: [0], type: ([t]) => (isNum(t) || t.k === "string" ? undefined : `入力できるのは数か文字列の変数です (${typeStr(t)} が渡されています)`), cpp: ([x], _t, _r, b) => `rt_cin(${x}, ${b})` },
  exit: { n: [1, 1], stmt: true, type: ([t]) => (isNum(t) ? undefined : "終了コードは整数にしてください"), cpp: ([x]) => `rt_exit(${x})` },
};
const CPP_NUM: Record<string, string> = { int: "int", uint: "unsigned int", long: "long long", ulong: "unsigned long long", float: "float", double: "double", bool: "bool", char: "char", short: "short", ushort: "unsigned short", uchar: "std::uint8_t", schar: "std::int8_t" };
