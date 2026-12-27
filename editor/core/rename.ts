// 項目 (p.x の x)・メソッド・型の名前を、使っている所ごと変える (画面に依存しない)
// 項目は、同じ名前のものが別の型にもあるので、型検査の結果 (names) を見て、どれのことかを決める
import { methodsOf } from "../../src/methods.ts";
import type { Names } from "../../src/pipeline.ts";
import type { Type } from "../../src/ir.ts";
import type { Converted } from "./convert.ts";
import { DEFS } from "./defs.ts";
import { QUOTED, eachBlock } from "./edit.ts";
import type { Workspace } from "./edit.ts";
import type { Blk, Script } from "./model.ts";

export const TYPE_DEFS = /^(struct_def|enum_def|using_def|class_def|class_extends|struct_extends|template_(\w+_)?class|concept\w*_def|namespace_def|union_def)$/;
const METHODS = /^(method_(?!call|value|auto)\w+|virtual_\w+|override_\w+|pure_virtual_\w+)$/;
const NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const lit = (b: Blk, k: string) => { const a = b.args[k]; return a && "lit" in a ? a.lit.trim() : ""; };

// 型の名前。変数やメソッドの名前の欄では、「型::名前」の形だけを変える。変えた数を返す
export function renameType(ws: Workspace, from: string, to: string): number {
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])${from}(?![\\p{L}\\p{N}_])`, "gu");
  let n = 0;
  for (const s of ws.scripts) eachBlock(s.blocks, (b) => {
    for (const [k, a] of Object.entries(b.args)) {
      if (!a || "blk" in a || b.def === "cpp_comment" || k === "label") continue;
      const whole = k !== "name" || TYPE_DEFS.test(b.def) || /^(ctor_|dtor_|struct_make$|enum_value$)/.test(b.def);
      b.args[k] = { lit: a.lit.split(QUOTED).map((part, i) => (i % 2 ? part : part.replace(re, (w, at: number) => (/(\.|->)\s*$/.test(part.slice(0, at)) || (!whole && !/^\s*::/.test(part.slice(at + w.length))) ? w : (n++, to))))).join("") };
    }
  });
  return n;
}
export const typeName = (b: Blk): string | null => { const n = lit(b, "name").replace(/<.*$/, "").trim(); return TYPE_DEFS.test(b.def) && NAME.test(n) ? n : null; };
export const methodName = (b: Blk): string | null => { const n = lit(b, "name").replace(/^.*::/, "").trim(); return (METHODS.test(b.def) || (b.def === "func_def" && lit(b, "name").includes("::"))) && NAME.test(n) ? n : null; };

const CPP_WORDS = new Set("alignas alignof and and_eq asm auto bitand bitor bool break case catch char char8_t char16_t char32_t class co_await co_return co_yield compl concept const const_cast consteval constexpr constinit continue decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long main mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public register reinterpret_cast requires return short signed sizeof static static_assert static_cast std struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while xor xor_eq string list dict".split(" "));
// 新しい名前に使えないなら、その理由。scripts は、その名前が見える所 (同じ名前があると、2 つが混ざってしまう)
export function nameProblem(to: string, scripts: Script[], member: boolean): string {
  if (!NAME.test(to)) return "名前に使えるのは、文字・数字・_ だけです (数字から始めない)";
  if (CPP_WORDS.has(to)) return `「${to}」は C++ の言葉なので、名前に使えません`;
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])${to}(?![\\p{L}\\p{N}_])`, "gu");
  let used = false;
  for (const s of scripts) eachBlock(s.blocks, (b) => {
    if (b.def === "cpp_comment") return;
    for (const a of Object.values(b.args)) if (a && "lit" in a) {
      const t = a.lit.replace(new RegExp(QUOTED, "gu"), (q) => " ".repeat(q.length));
      for (const m of t.matchAll(re)) if (member || !/(\.|->)\s*$/.test(t.slice(0, m.index))) used = true;
    }
  });
  return used ? `「${to}」は、もう使われています` : "";
}

// xs.size() など、標準のものにもある名前。型の分からない所 (C++ を直に書いた所など) で、自分の項目と取りちがえないため
const INT: Type = { k: "int" };
const STD_MEMBERS = new Set(["first", "second", "get", "reset", "lock", ...([{ k: "string" }, { k: "list", elem: INT }, { k: "list", elem: INT, deque: true }, { k: "dict", key: INT, val: INT }, { k: "set", elem: INT }] as Type[]).flatMap((t) => Object.keys(methodsOf(t) ?? {}))]);
export interface MemberPlan { edits: { blockId: string; arg: string; at: number }[]; unsure: number } // unsure: どの型のものか分からなくて、変えられない所
// id のブロックが項目かメソッドなら、変える場所を返す。conv は全部のスプライトをつないだもの (joinSprites) を変換した結果
export function memberPlan(ws: Workspace, conv: Converted, names: Names, id: string, name: string): MemberPlan | null {
  const word = new RegExp(`(?<![\\p{L}\\p{N}_])${name}(?![\\p{L}\\p{N}_])`, "gu"), text = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])+'/g;
  const blank = (s: string) => s.replace(text, (q) => " ".repeat(q.length)); // 文字列の中は見ない
  // IR の中の同じ名前。at の位置から、どの項目かが分かる
  const at = new Map(names.members), lines = conv.text.split("\n"), found = new Map<string, { id: string | null; def: boolean }[]>();
  let pos = 0;
  const token = new RegExp(`(?<![\\p{L}\\p{N}_#])((?:[\\p{L}\\p{N}_]+(?:__|::))*)${name}(?![\\p{L}\\p{N}_])(#\\w+)?`, "gu");
  lines.forEach((line, i) => {
    const b = conv.lineMap[i];
    if (b) for (const m of blank(line).matchAll(token)) {
      const start = pos + m.index + m[1].length, list = found.get(b) ?? [];
      list.push({ id: m[2]?.slice(1) ?? at.get(start) ?? null, def: !!m[2] });
      found.set(b, list);
    }
    pos += line.length + 1;
  });
  let method = false;
  for (const s of ws.scripts) eachBlock(s.blocks, (b) => { if (b.id === id && methodName(b)) method = true; });
  const own = (found.get(id) ?? []).find((x) => (method && x.id === id) || (x.def && /_f\d+$/.test(x.id!)));
  if (!own?.id) return null;
  const ids = new Set([own.id]);
  for (let n = 0; n !== ids.size;) { n = ids.size; for (const [a, b] of names.kin) if (ids.has(a) || ids.has(b)) { ids.add(a); ids.add(b); } }
  const same = new Set([...found.values()].flat().map((x) => x.id).filter((x) => x && (/_f\d+$/.test(x) || names.members.some((m) => m[1] === x) || ids.has(x))));
  const std = STD_MEMBERS.has(name), stdUsed = same.delete("std"); // 標準のものにもある名前か・実際に使っているか
  const only = [...same].every((x) => ids.has(x!)); // この名前の項目は、ほかの型にない
  const plan: MemberPlan = { edits: [], unsure: 0 };
  // 「.名前」が、どの型のものか分からないとき。変えてよければ true、別のものなら false、決められなければ null
  const guess = (call: boolean): boolean | null => (std && !method && call ? false : std && (!method || stdUsed) ? null : only || null);
  const inHome = (s: Script) => { let r = false; eachBlock(s.blocks, (b) => { if (ids.has(b.id) || b.id === id) r = true; }); return r; };
  for (const s of ws.scripts) {
    const home = inHome(s);
    const visit = (b: Blk) => {
      const src: { blockId: string; arg: string; at: number; dot: boolean; call: boolean; init: boolean }[] = [];
      const scan = (x: Blk) => {
        const d = DEFS[x.def], head = d ? (typeof d.head === "function" ? d.head(x) : d.head) : [], keys = head.flatMap((p) => (p.k === "label" ? [] : [p.name]));
        for (const k of [...keys, ...Object.keys(x.args).filter((q) => !keys.includes(q))]) {
          const a = x.args[k];
          if (!a) continue;
          if ("blk" in a) { scan(a.blk); continue; }
          if (x.def === "cpp_comment") continue;
          const t = blank(a.lit);
          for (const m of t.matchAll(word)) src.push({ blockId: x.id, arg: k, at: m.index, dot: /(\.|->)\s*$/.test(t.slice(0, m.index)), call: /^\s*\(/.test(t.slice(m.index + name.length)), init: k === "inits" && /^\s*[({]/.test(t.slice(m.index + name.length)) && /(^|[,:)}])\s*$/.test(t.slice(0, m.index)) });
        }
      };
      scan(b);
      const add = (x: typeof src[number]) => plan.edits.push({ blockId: x.blockId, arg: x.arg, at: x.at });
      const loose = (x: typeof src[number]) => { const g = x.dot ? guess(x.call) : only || null; if (g) add(x); else if (g === null) plan.unsure++; };
      const ir = found.get(b.id) ?? [];
      if (!src.length) { /* 出てこない */ }
      else if (/^raw_cpp/.test(b.def)) { for (const x of src) if (x.dot || home) loose(x); }
      else if (src.length === ir.length) src.forEach((x, i) => {
        const t = ir[i].id;
        if (t ? ids.has(t) : x.init && home) add(x);
        else if (!t && x.dot) loose(x);
      });
      else for (const x of src) if (x.dot || x.init || (x.arg === "name" && ids.has(x.blockId))) { if (!ir.some((t) => t.id)) loose(x); else if (ir.every((t) => !t.id || ids.has(t.id))) add(x); else plan.unsure++; }
      for (const l of Object.values(b.bodies ?? {})) l.forEach(visit);
    };
    s.blocks.forEach(visit);
  }
  return plan;
}
// 決めた場所を書きかえる。後ろから変えて、位置がずれないようにする
export function applyPlan(ws: Workspace, edits: MemberPlan["edits"], from: string, to: string): number {
  const by = new Map<string, MemberPlan["edits"]>();
  for (const e of edits) by.set(e.blockId, [...(by.get(e.blockId) ?? []), e]);
  let n = 0;
  for (const s of ws.scripts) eachBlock(s.blocks, (b) => {
    for (const e of (by.get(b.id) ?? []).sort((x, y) => y.at - x.at)) {
      const a = b.args[e.arg];
      if (a && "lit" in a && a.lit.startsWith(from, e.at)) { b.args[e.arg] = { lit: a.lit.slice(0, e.at) + to + a.lit.slice(e.at + from.length) }; n++; }
    }
  });
  return n;
}
