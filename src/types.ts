// 型の計算 (表示・比較・C++ の算術変換)。型検査・標準関数・メソッドの表が共通で使う。
import type { FieldDef, StructDef, Type } from "./ir.ts";

export const T = {
  int: { k: "int" } as Type,
  uint: { k: "uint" } as Type,
  long: { k: "long" } as Type,
  double: { k: "double" } as Type,
  bool: { k: "bool" } as Type,
  char: { k: "char" } as Type,
  string: { k: "string" } as Type,
  bytes: { k: "bytes" } as Type,
  raw: { k: "raw" } as Type,
  cstr: { k: "ptr", elem: { k: "char" }, const: true } as Type, // const char*
};
export const std = (name: string): Type => ({ k: "struct", id: `std_${name}`, nm: name });

// エラー文に出す型の名前。C++ の書き方に合わせる
export function typeStr(t: Type): string {
  switch (t.k) {
    case "list": return `${t.deque ? "deque" : "list"}<${typeStr(t.elem)}>`;
    case "array": {
      if (!t.c) return `array<${typeStr(t.elem)}, ${t.size}>`;
      let e: Type = t, dims = ""; // int a[2][3] の型は int[2][3] (外側の大きさが先)
      for (; e.k === "array" && e.c; e = e.elem) dims += `[${e.size}]`;
      return `${typeStr(e)}${dims}`;
    }
    case "dict": return `${t.hash ? "unordered_map" : "dict"}<${typeStr(t.key)}, ${typeStr(t.value)}${t.desc ? ", greater" : t.by ? `, ${typeStr(t.by)}` : ""}>`;
    case "set": return `${t.multi ? "multiset" : t.hash ? "unordered_set" : "set"}<${typeStr(t.elem)}${t.desc ? ", greater" : t.by ? `, ${typeStr(t.by)}` : ""}>`;
    case "queue": return `${t.kind === "pq" || t.kind === "pqmin" ? "priority_queue" : t.kind}<${typeStr(t.elem)}${t.by ? `, vector<${typeStr(t.elem)}>, ${typeStr(t.by)}` : ""}>`;
    case "pair": return `pair<${typeStr(t.a)}, ${typeStr(t.b)}>`;
    case "tuple": return `tuple<${t.items.map(typeStr).join(", ")}>`;
    case "opt": return `optional<${typeStr(t.elem)}>`;
    case "iter": return `${t.const ? "const の " : ""}${typeStr(t.of)} のイテレータ`;
    case "num": return String(t.value);
    case "enum": return `enum ${t.nm ?? t.id}`;
    case "struct": return `${t.nm ?? t.id}${t.args && !t.tmpl ? `<${t.args.map(typeStr).join(", ")}>` : ""}`;
    case "tparam": return t.nm ?? t.id;
    case "pack": return t.items.length ? t.items.map(typeStr).join(", ") : "なし";
    case "packT": return `${typeStr(t.pat)}...`;
    case "ptr": return t.smart ? `${t.smart}_ptr<${typeStr(t.elem)}>` : `${t.const ? "const " : ""}${typeStr(t.elem)}*`;
    case "ref": return `${t.const ? "const " : ""}${typeStr(t.elem)}${t.rv ? "&&" : "&"}`;
    case "func": return t.mo ? "コピーできないラムダ" : `function<${t.ret ? typeStr(t.ret) : "void"}(${t.params.map(typeStr).join(", ")})>`;
    case "raw": return t.name ? `${t.name}${t.args ? `<${t.args.map(typeStr).join(", ")}>` : ""}` : "C++ の値";
    case "uint": return "unsigned";
    case "long": return "long long";
    case "ulong": return "unsigned long long";
    case "ushort": return "unsigned short";
    case "uchar": return "uint8_t";
    case "schar": return "int8_t";
    default: return t.k;
  }
}
export const isNullopt = (t: Type | null | undefined) => t?.k === "nullopt";
export const decay = (t: Type): Type => (t.k === "ref" ? decay(t.elem) : t.k === "array" && t.c ? { k: "ptr", elem: t.elem } : t); // 値として渡すと、C の配列はポインタになる
const sameBy = (a?: Type, b?: Type) => (a && b ? typeEq(a, b) : !a && !b);
const allEq = (a: Type[], b: Type[]) => a.length === b.length && a.every((x, i) => typeEq(x, b[i]));
export function typeEq(a: Type, b: Type): boolean {
  if (a.k !== b.k) return false;
  if (a.k === "list" && b.k === "list") return !!a.deque === !!b.deque && typeEq(a.elem, b.elem);
  if (a.k === "array" && b.k === "array") return !!a.c === !!b.c && a.size === b.size && typeEq(a.elem, b.elem);
  if (a.k === "dict" && b.k === "dict") return !!a.hash === !!b.hash && !!a.desc === !!b.desc && sameBy(a.by, b.by) && typeEq(a.key, b.key) && typeEq(a.value, b.value);
  if (a.k === "set" && b.k === "set") return !!a.hash === !!b.hash && !!a.desc === !!b.desc && !!a.multi === !!b.multi && sameBy(a.by, b.by) && typeEq(a.elem, b.elem);
  if (a.k === "queue" && b.k === "queue") return a.kind === b.kind && sameBy(a.by, b.by) && typeEq(a.elem, b.elem);
  if (a.k === "pair" && b.k === "pair") return typeEq(a.a, b.a) && typeEq(a.b, b.b);
  if (a.k === "tuple" && b.k === "tuple") return allEq(a.items, b.items);
  if (a.k === "opt" && b.k === "opt") return typeEq(a.elem, b.elem);
  if (a.k === "iter" && b.k === "iter") return !!a.rev === !!b.rev && typeEq(a.of, b.of);
  if (a.k === "num" && b.k === "num") return a.value === b.value;
  if (a.k === "struct" && b.k === "struct") return a.id === b.id && (a.tmpl || !a.args || !b.args ? true : allEq(a.args, b.args));
  if (a.k === "enum" && b.k === "enum") return a.id === b.id;
  if (a.k === "tparam" && b.k === "tparam") return a.id === b.id;
  if (a.k === "ptr" && b.k === "ptr") return a.smart === b.smart && !!a.const === !!b.const && typeEq(a.elem, b.elem);
  if (a.k === "ref" && b.k === "ref") return !!a.const === !!b.const && !!a.rv === !!b.rv && typeEq(a.elem, b.elem);
  if (a.k === "func" && b.k === "func") return allEq(a.params, b.params) && (a.ret && b.ret ? typeEq(a.ret, b.ret) : !a.ret && !b.ret);
  if (a.k === "pack" && b.k === "pack") return allEq(a.items, b.items);
  if (a.k === "packT" && b.k === "packT") return typeEq(a.pat, b.pat);
  if (a.k === "raw" && b.k === "raw") return (a.name ?? "") === (b.name ?? "") && allEq(a.args ?? [], b.args ?? []);
  return true;
}
const RANK: Record<string, number> = { bool: 0, char: 0, short: 0, ushort: 0, uchar: 0, schar: 0, int: 1, uint: 2, long: 3, ulong: 4, float: 5, double: 6 };
export const isArithmetic = (t: Type) => t.k in RANK;
export const isIntegral = (t: Type) => (RANK[t.k] ?? 9) <= 4;
// C++ の通常の算術変換
export function promotedArithmetic(a: Type, b?: Type): Type {
  const r = Math.max(1, RANK[a.k] ?? 0, b ? RANK[b.k] ?? 0 : 0);
  return { k: Object.keys(RANK).find((k) => RANK[k] === r) as "int" };
}
export const elemOf = (t: Type | null | undefined): Type | undefined => (t?.k === "list" || t?.k === "array" ? t.elem : undefined);
// 範囲 for やイテレータで取り出せる中身の型
export const itemOf = (t: Type | null | undefined): Type | undefined =>
  t?.k === "list" || t?.k === "array" || t?.k === "set" ? t.elem : t?.k === "dict" ? { k: "pair", a: t.key, b: t.value, mapEl: true } : t?.k === "string" ? T.char : t?.k === "bytes" ? { k: "uchar" } : t?.k === "raw" ? t : undefined;
export const isIter = (t: Type | null | undefined): boolean => t?.k === "iter" || (t?.k === "ptr" && !t.smart);
export const pointee = (t: Type): Type | undefined => (t.k === "iter" ? itemOf(t.of) : t.k === "ptr" ? t.elem : t.k === "raw" ? t : t.k === "array" ? t.elem : undefined);
// 最後まで一気に進める (足し算できる) イテレータか
export const isRandom = (t: Type): boolean => t.k === "ptr" || (t.k === "iter" && ["list", "array", "string", "bytes"].includes(t.of.k));
export const strip = (t: Type): Type => (t.k === "ref" ? t.elem : t);
// 「P{1, 2}」の値を、順に入れる項目。union に入るのは最初の1つだけ
export const aggFields = (s: StructDef): FieldDef[] => {
  const own = s.fields.filter((f) => !f.static);
  return s.union ? own.slice(0, 1) : own.filter((f, i) => !f.un || own.findIndex((x) => x.un === f.un) === i);
};
// < で比べられるか / == で比べられるか。構造体は cmp (operator があるか) に聞く
export function comparable(t: Type, op: "<" | "==", cmp: (t: Type) => boolean = () => false): boolean {
  const all = (...ts: Type[]) => ts.every((x) => comparable(x, op, cmp));
  switch (t.k) {
    case "string": case "enum": case "bytes": case "raw": return true;
    case "list": return all(t.elem);
    case "array": return !t.c && all(t.elem);
    case "set": return (op === "==" || !t.hash) && all(t.elem);
    case "dict": return (op === "==" || !t.hash) && all(t.key, t.value);
    case "pair": return all(t.a, t.b);
    case "tuple": return all(...t.items);
    case "opt": return all(t.elem);
    case "ptr": return op === "==" || t.smart !== "weak";
    case "iter": return op === "==" || isRandom(t);
    case "struct": return cmp(t);
    default: return isArithmetic(t);
  }
}

// 定数の名前 (const int N = 10) を使った大きさの計算。names には "=N" -> "10" の形で入っている
export function constValue(text: string, names: ReadonlyMap<string, string>, depth = 0): number | null {
  let bad = depth > 20;
  const t = text.replace(/[\p{L}_][\p{L}\p{N}_]*/gu, (w) => { const v = names.get(`=${w}`), n = v === undefined || v === text ? null : constValue(v, names, depth + 1); if (n === null) bad = true; return `(${n})`; });
  if (bad || !/^[\d\s+\-*/%()']+$/.test(t) || !/\d/.test(t)) return null;
  let i = 0;
  const s = t.replace(/[\s']/g, "");
  const prim = (): number => { if (s[i] === "(") { i++; const v = sum(); if (s[i++] !== ")") throw 0; return v; } if (s[i] === "-") { i++; return -prim(); } const m = /^\d+/.exec(s.slice(i)); if (!m) throw 0; i += m[0].length; return Number(m[0]); };
  const mul = (): number => { let v = prim(); while ("*/%".includes(s[i] ?? "!")) { const o = s[i++], r = prim(); v = o === "*" ? v * r : o === "/" ? Math.trunc(v / r) : v % r; } return v; };
  const sum = (): number => { let v = mul(); while ("+-".includes(s[i] ?? "!")) { const o = s[i++], r = mul(); v = o === "+" ? v + r : v - r; } return v; };
  try { const v = sum(); return i === s.length && Number.isInteger(v) ? v : null; } catch { return null; }
}
