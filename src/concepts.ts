// 標準の concept (std::integral など) と、型を調べる定数 (std::is_same_v など) を、C++ と同じように計算する。
// 答えが分からないものは null (g++ に任せる)。
import type { Type } from "./ir.ts";
import { comparable, isArithmetic, isIntegral, typeEq } from "./types.ts";

export interface TypeFacts {
  assignable(from: Type, to: Type): boolean;
  subclass(sub: Type, sup: Type): boolean;
  copyable(t: Type): boolean;
  movable(t: Type): boolean;
  makeable(t: Type): boolean; // 値なしで作れるか
  has(t: Type, op: "<" | "=="): boolean; // 構造体に、その演算子があるか
  kind(t: Type): "class" | "union" | null; // 構造体の種類
  abstract(t: Type): boolean;
  call(f: Type, args: Type[]): boolean | null; // f(args) と呼べるか
}
type F = (h: TypeFacts, ...t: Type[]) => boolean | null;
const bare = (t: Type): Type => (t.k === "ref" ? t.elem : t);
const isFloat = (t: Type) => t.k === "float" || t.k === "double";
const signed = (t: Type) => ["int", "long", "short", "schar", "char"].includes(t.k);
const isVoid = (t: Type) => t.k === "raw" && t.name === "void";
const klass = (h: TypeFacts, t: Type) => (t.k === "struct" ? h.kind(t) === "class" : !(isArithmetic(t) || isVoid(t) || ["ptr", "enum", "ref"].includes(t.k)) || (t.k === "ptr" && !!t.smart));
const eq: F = (h, t) => comparable(bare(t), "==", (x) => h.has(x, "=="));
const lt: F = (h, t) => comparable(bare(t), "<", (x) => h.has(x, "<"));
const conv: F = (h, a, b) => (isVoid(a) || isVoid(b) ? isVoid(a) && isVoid(b) : h.assignable(bare(a), bare(b)));
const copy: F = (h, t) => h.copyable(bare(t));
const def: F = (h, t) => t.k !== "ref" && h.makeable(t);
const both = (...fs: F[]): F => (h, ...t) => { let r: boolean | null = true; for (const f of fs) { const v = f(h, ...t); if (v === false) return false; if (v === null) r = null; } return r; };
const call: F = (h, f, ...a) => h.call(bare(f), a);
const T: Record<string, [number, F]> = { // 名前: [型の数 (-1 はいくつでも), 計算]
  integral: [1, (_h, t) => isIntegral(t)], is_integral_v: [1, (_h, t) => isIntegral(t)],
  signed_integral: [1, (_h, t) => isIntegral(t) && signed(t)], unsigned_integral: [1, (_h, t) => isIntegral(t) && !signed(t)],
  floating_point: [1, (_h, t) => isFloat(t)], is_floating_point_v: [1, (_h, t) => isFloat(t)],
  is_arithmetic_v: [1, (_h, t) => isArithmetic(t)], is_signed_v: [1, (_h, t) => signed(t) || isFloat(t)], is_unsigned_v: [1, (_h, t) => isIntegral(t) && !signed(t)],
  same_as: [2, (_h, a, b) => typeEq(a, b)], is_same_v: [2, (_h, a, b) => typeEq(a, b)],
  convertible_to: [2, conv], is_convertible_v: [2, conv],
  derived_from: [2, (h, a, b) => h.subclass(a, b)], is_base_of_v: [2, (h, a, b) => h.subclass(b, a)],
  is_pointer_v: [1, (_h, t) => t.k === "ptr" && !t.smart], is_enum_v: [1, (_h, t) => t.k === "enum"], is_reference_v: [1, (_h, t) => t.k === "ref"], is_lvalue_reference_v: [1, (_h, t) => t.k === "ref" && !t.rv], is_rvalue_reference_v: [1, (_h, t) => t.k === "ref" && !!t.rv], is_void_v: [1, (_h, t) => isVoid(t)],
  is_class_v: [1, (h, t) => klass(h, t)], is_union_v: [1, (h, t) => t.k === "struct" && h.kind(t) === "union"], is_abstract_v: [1, (h, t) => h.abstract(t)],
  equality_comparable: [1, eq], totally_ordered: [1, both(eq, lt)],
  copyable: [1, copy], copy_constructible: [1, copy], is_copy_constructible_v: [1, copy], movable: [1, (h, t) => t.k !== "ref" && h.movable(t)], move_constructible: [1, (h, t) => t.k === "ref" || h.movable(t)], is_move_constructible_v: [1, (h, t) => t.k === "ref" || h.movable(t)], is_nothrow_move_constructible_v: [1, () => null], destructible: [1, () => true], swappable: [1, () => true],
  default_initializable: [1, def], is_default_constructible_v: [1, def], semiregular: [1, both(copy, def)], regular: [1, both(copy, def, eq)],
  invocable: [-1, call], is_invocable_v: [-1, call], constructible_from: [-1, () => null], is_constructible_v: [-1, () => null], is_trivially_copyable_v: [1, () => null], predicate: [-1, call],
};
export const CONCEPT_NAMES = Object.keys(T); // 入力の候補に出す
export const isConceptName = (n: string): boolean => Object.hasOwn(T, n);
export const conceptArity = (n: string): number => T[n][0];
export function evalStd(name: string, ts: Type[], h: TypeFacts): boolean | null {
  if (ts.some((t) => t.k === "raw" && t.name !== "void")) return null; // 型が分からない
  return T[name][1](h, ...ts);
}
