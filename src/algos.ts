// イテレータの範囲に働く標準アルゴリズムの表 (std::sort(a.begin(), a.end()) など)。
// リストをそのまま渡す sort(xs) などは generics.ts。同じ名前のときは、最初の引数がイテレータかどうかで分ける。
import type { Type } from "./ir.ts";
import type { Generic } from "./generics.ts";
import { T, comparable, decay, isArithmetic, isIter, isRandom, itemOf, pointee, typeEq, typeStr } from "./types.ts";

type R = Type | string | undefined;
const str = (ts: Type[]) => ts.map(typeStr).join(", ");
const el = (t: Type) => pointee(t)!;
const near = (a: Type, b: Type) => typeEq(a, b) || (isArithmetic(a) && isArithmetic(b)) || a.k === "raw" || b.k === "raw" || (a.k === "string" && b.k === "ptr") || a.k === "ptr";
// 最初の it 個はイテレータで、同じものを指していないといけない (0 と 1 番目)
function range(ts: Type[], its = 2): string | null {
  for (let i = 0; i < its; i++) if (ts[i].k !== "raw" && !isIter(ts[i]) && !(ts[i].k === "array" && (ts[i] as { c?: boolean }).c)) return `${i + 1}番目には a.begin() のようなイテレータを渡してください (${typeStr(ts[i])} が渡されています)`;
  const same = (a: Type, b: Type) => a.k === "raw" || b.k === "raw" || typeEq(decay(a), decay(b)) || (a.k === "ptr" && b.k === "ptr" && typeEq(a.elem, b.elem));
  return its >= 2 && !same(ts[0], ts[1]) ? `始まりと終わりは、同じ入れ物のイテレータにしてください (${str(ts.slice(0, 2))} が渡されています)` : null;
}
// どの引数に、どんな引数を受け取る関数を渡すか (無名ラムダの auto の型を決めるのにも使う)
type Fnp = (i: number, ts: Type[]) => Type[] | undefined;
interface O { fnp?: Fnp; stmt?: boolean; loose?: boolean; mut?: boolean; its?: number; name?: string; need?: "<" | "=="; random?: boolean; w?: number[] }
function algo(lo: number, hi: number, ret: (ts: Type[]) => R, o: O = {}): (name: string) => Generic {
  return (name) => ({
    n: [lo, hi], stmt: o.stmt, loose: o.loose, fnp: o.fnp, need: o.need, writes: o.w,
    type: (ts) => {
      const bad = range(ts, o.its ?? 2);
      if (bad) return bad;
      if (o.random && ts[0].k !== "raw" && ts[0].k !== "array" && !isRandom(ts[0])) return `${typeStr(ts[0])} では使えません (vector・array・string のイテレータにしてください)`;
      return ret(ts);
    },
    cpp: (a, ts) => { const t = ts[0].k === "ref" ? ts[0].elem : ts[0]; void t; return `std::${o.name ?? name}(${a.join(", ")})`; },
  });
}
const pred: Fnp = (i, ts) => (i === 2 ? [el(ts[0])] : undefined);
const cmpAt = (k: number): Fnp => (i, ts) => (i === k ? [el(ts[0]), el(ts[0])] : undefined);
const none = (): R => undefined;
const it0 = (ts: Type[]): R => ts[0];
const bool = (): R => T.bool;
const val = (k: number, ret: (ts: Type[]) => R) => (ts: Type[]): R => (near(el(ts[0]), ts[k]) ? ret(ts) : `${typeStr(el(ts[0]))} の中で ${typeStr(ts[k])} は使えません`);
const less = (k: number, ret: (ts: Type[]) => R) => (ts: Type[]): R => (ts.length > k || el(ts[0]).k === "struct" || comparable(el(ts[0]), "<") ? ret(ts) : `${typeStr(el(ts[0]))} は大小を比べられないので、並べ方の関数を付けてください`);
// k 番目の場所に、中身を入れられるか
const into = (k: number) => (ts: Type[]): R => {
  const t = ts[k], to = t.k === "raw" && t.name === "std::back_insert_iterator" ? itemOf(t.args![0]) : isIter(t) ? el(t) : undefined;
  return t.k !== "raw" && !isIter(t) ? `${k + 1}番目には、入れる場所のイテレータを渡してください (${typeStr(t)} が渡されています)` : to && !near(el(ts[0]), to) ? `${typeStr(el(ts[0]))} は ${typeStr(to)} の入れ物に入れられません` : t;
};
const intCast = (g: Generic): Generic => ({ ...g, cpp: (a, t, r, b) => `static_cast<int>(${g.cpp(a, t, r, b)})` });

const TABLE: Record<string, (name: string) => Generic> = {
  sort: algo(2, 3, less(2, none), { stmt: true, fnp: cmpAt(2), random: true, need: "<", w: [0] }),
  stable_sort: algo(2, 3, less(2, none), { stmt: true, fnp: cmpAt(2), random: true, need: "<", w: [0] }),
  partial_sort: algo(3, 4, less(3, none), { stmt: true, fnp: cmpAt(3), random: true, its: 3, need: "<", w: [0] }),
  nth_element: algo(3, 4, less(3, none), { stmt: true, fnp: cmpAt(3), random: true, its: 3, need: "<", w: [0] }),
  is_sorted: algo(2, 3, less(2, bool), { fnp: cmpAt(2), need: "<" }),
  reverse: algo(2, 2, none, { stmt: true, w: [0] }),
  rotate: algo(3, 3, it0, { its: 3, loose: true, w: [0] }),
  shuffle: algo(3, 3, none, { stmt: true, random: true, w: [0] }),
  fill: algo(3, 3, val(2, none), { stmt: true, w: [0] }),
  iota: algo(3, 3, val(2, none), { stmt: true, w: [0] }),
  find: algo(3, 3, val(2, it0), { need: "==" }),
  find_if: algo(3, 3, it0, { fnp: pred }), find_if_not: algo(3, 3, it0, { fnp: pred }),
  all_of: algo(3, 3, bool, { fnp: pred }), any_of: algo(3, 3, bool, { fnp: pred }), none_of: algo(3, 3, bool, { fnp: pred }),
  for_each: algo(3, 3, none, { stmt: true, fnp: pred }),
  min_element: algo(2, 3, less(2, it0), { fnp: cmpAt(2), need: "<" }), max_element: algo(2, 3, less(2, it0), { fnp: cmpAt(2), need: "<" }),
  lower_bound: algo(3, 4, val(2, it0), { fnp: cmpAt(3), need: "<" }), upper_bound: algo(3, 4, val(2, it0), { fnp: cmpAt(3), need: "<" }),
  binary_search: algo(3, 4, val(2, bool), { fnp: cmpAt(3), need: "<" }),
  unique: algo(2, 2, it0, { loose: true, need: "==", w: [0] }),
  remove: algo(3, 3, val(2, it0), { need: "==", w: [0] }), remove_if: algo(3, 3, it0, { fnp: pred, w: [0] }),
  replace: algo(4, 4, val(2, none), { stmt: true, need: "==", w: [0] }),
  replace_if: algo(4, 4, none, { stmt: true, fnp: pred, w: [0] }),
  copy: algo(3, 3, into(2), { loose: true, w: [2] }),
  copy_if: algo(4, 4, into(2), { loose: true, fnp: (i, ts) => (i === 3 ? [el(ts[0])] : undefined), w: [2] }),
  transform: algo(4, 5, (ts) => ts[ts.length - 2], { loose: true, fnp: (i, ts) => (ts.length <= 3 && i === 3 ? [el(ts[0])] : i === 4 ? [el(ts[0]), el(ts[2])] : undefined) }),
  partition: algo(3, 3, it0, { loose: true, fnp: pred, w: [0] }),
  next_permutation: algo(2, 2, bool, { loose: true, need: "<", w: [0] }), prev_permutation: algo(2, 2, bool, { loose: true, need: "<", w: [0] }),
  equal: algo(3, 4, bool, { need: "==" }),
  merge: algo(5, 5, into(4), { loose: true, need: "<" }), set_union: algo(5, 5, into(4), { loose: true, need: "<" }), set_intersection: algo(5, 5, into(4), { loose: true, need: "<" }), set_difference: algo(5, 5, into(4), { loose: true, need: "<" }),
  accumulate: algo(3, 4, (ts) => (ts.length === 4 || (isArithmetic(ts[2]) && isArithmetic(el(ts[0]))) || (ts[2].k === "string" && ["string", "char", "raw"].includes(el(ts[0]).k)) || (ts[2].k === "struct" && typeEq(ts[2], el(ts[0]))) || ts[2].k === "raw" ? ts[2] : `最初の値 (${typeStr(ts[2])}) に ${typeStr(el(ts[0]))} は足せません。文字列なら string("") から始めます。足し方を関数で決めることもできます`), { fnp: (i, ts) => (i === 3 ? [ts[2], el(ts[0])] : undefined) }),
  inner_product: algo(4, 4, (ts) => ts[3]),
  partial_sum: algo(3, 3, (ts) => ts[2], { loose: true }),
  next: algo(1, 2, it0, { its: 1 }), prev: algo(1, 2, it0, { its: 1 }),
  advance: algo(2, 2, none, { stmt: true, its: 1 }),
};
export const ALGOS: Record<string, Generic> = Object.fromEntries(Object.entries(TABLE).map(([k, f]) => [k, f(k)]));
ALGOS.count = intCast(algo(3, 3, val(2, () => T.int), { need: "==" })("count"));
ALGOS.count_if = intCast(algo(3, 3, () => T.int, { fnp: pred })("count_if"));
ALGOS.distance = intCast(algo(2, 2, () => T.int)("distance"));
