// 1 つにまとまった C++ (generate の出力) を、本物の C++ と同じように、スプライトごとの .hpp (型と宣言) と .cpp (中身) に分ける。
// main と、いつも最初に動く所は main.cpp に入る。どのファイルも、そのまま g++ *.cpp でビルドできる。
// 行の中身は変えない (extern と inline を付けるだけ)。元の行の番号も返すので、ブロックやエラーの場所を探せる。
import { headersFor } from "./stdlib.ts";

// rt.hpp も読んでいるが、本物の C++ なら自分で書くヘッダー
const BASE: [string, RegExp][] = [
  ["array", /std::array\b/], ["vector", /std::vector\b/], ["string", /std::(?:string|to_string|stoi|stod|getline)\b/], ["map", /std::map\b/], ["memory", /std::(?:unique_ptr|shared_ptr|weak_ptr|make_unique|make_shared)\b/],
  ["functional", /std::(?:function|greater|less|hash|plus)\b/], ["iostream", /std::(?:cout|cin|cerr|endl)\b/], ["utility", /std::(?:move|pair|swap|forward|exchange)\b/], ["iterator", /std::(?:next|prev|distance|advance|back_inserter|begin|end|size)\b/],
  ["algorithm", /std::(?:sort|min|max|clamp|find|find_if|reverse|count|count_if|fill|unique|all_of|any_of|max_element|min_element)\b/], ["cmath", /std::(?:sqrt|pow|sin|cos|tan|abs|floor|ceil|round|hypot|fmod|atan2|log|exp)\b/],
  ["stdexcept", /std::(?:runtime_error|logic_error|out_of_range|invalid_argument)\b/],
];

export interface CodeFile { name: string; text: string; from: number[] } // from[i]: i 行目 (0 から) が、まとまった C++ の何行目か (1 から)。なければ 0

type Kind = "fwd" | "type" | "proto" | "var" | "func" | "tmpl" | "raw" | "note";
interface Item {
  at: number; lines: string[]; row: number; // 元の順番・行・最初の行の番号
  kind: Kind; ns: string; name: string; code: string; // code: 文字列とコメントを空白にした中身 (ns の外側は除く)
  file: string; tmpl: boolean; // tmpl: template <typename …>。中身も .hpp に要る
  put: "hpp" | "cpp" | "both"; // both: 宣言は .hpp、中身は .cpp (グローバル変数)
  inline: boolean;
}

// 文字列・文字・コメントの中を、同じ長さの空白にする (改行は残す)
export function blank(s: string): string {
  let r = "", i = 0;
  const skip = (to: number) => { r += s.slice(i, to).replace(/[^\n]/g, " "); i = to; };
  while (i < s.length) {
    const c = s[i], two = s.slice(i, i + 2);
    if (two === "//") { const e = s.indexOf("\n", i); skip(e < 0 ? s.length : e); }
    else if (two === "/*") { const e = s.indexOf("*/", i + 2); skip(e < 0 ? s.length : e + 2); }
    else if (two === 'R"' && !/[\w]/.test(s[i - 1] ?? "")) { const m = /^R"([^(\s]*)\(/.exec(s.slice(i)), e = m ? s.indexOf(`)${m[1]}"`, i) : -1; skip(e < 0 ? i + 2 : e + m![1].length + 2); }
    else if (c === '"' || (c === "'" && !/[0-9a-fA-F]/.test(s[i - 1] ?? ""))) {
      let e = i + 1;
      while (e < s.length && s[e] !== c && s[e] !== "\n") e += s[e] === "\\" ? 2 : 1;
      skip(Math.min(s.length, e + 1));
    } else { r += c; i++; }
  }
  return r;
}
// 「<」で始まる template の引数の終わり (次の文字の位置)
function closeAngle(s: string, i: number): number {
  for (let d = 0, p = 0; i < s.length; i++) {
    if (s[i] === "(") p++; else if (s[i] === ")") p--;
    else if (p) continue;
    else if (s[i] === "<") d++;
    else if (s[i] === ">" && s[i - 1] !== "-" && !--d) return i + 1;
  }
  return i;
}
const WORD = /[\p{L}_][\p{L}\p{N}_]*/gu;
const HANDLER = /^(main_body|on_flag)_\d+$/;

// 頭の template <…> (と requires (…)) を外す。own: 型の名前が入る template か
function untemplate(code: string): { rest: string; own: boolean } {
  let s = code.trimStart(), own = false;
  for (let m; (m = /^template\s*(?=<)/.exec(s)); ) {
    const e = closeAngle(s, m[0].length);
    if (s.slice(m[0].length + 1, e - 1).trim()) own = true;
    s = s.slice(e).trimStart();
    if (/^requires\s*\(/.test(s)) { let d = 0, i = s.indexOf("("); for (; i < s.length; i++) { if (s[i] === "(") d++; else if (s[i] === ")" && !--d) break; } s = s.slice(i + 1).trimStart(); }
  }
  return { rest: s, own };
}
// いちばん外側にある、最初の「=」か「{」か「;」の位置 (変数の最初の値の始まり)
function initAt(s: string): number {
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "<") { const e = closeAngle(s, i); if (e < s.length) { i = e - 1; continue; } }
    if (c === "(" || c === "[") d++; else if (c === ")" || c === "]") d--;
    else if (!d && (c === "=" || c === "{" || c === ";")) return i;
  }
  return s.length;
}
// 「<」と「>」の外側にある、最初の「(」の位置
function openAt(s: string): number {
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") return i;
    if (s[i] === "<") { const e = closeAngle(s, i); if (e < s.length) i = e - 1; }
  }
  return -1;
}
// 「int Sub::In::same」の Sub (いちばん外側の型)。なければ ""
function ownerOf(head: string): string {
  let s = head.trimEnd().replace(/~?[\p{L}\p{N}_]*$/u, "").trimEnd(), name = "";
  while (s.endsWith("::")) {
    s = s.slice(0, -2).trimEnd();
    if (s.endsWith(">")) { let d = 0, i = s.length - 1; for (; i > 0; i--) { if (s[i] === ">") d++; else if (s[i] === "<" && !--d) break; } s = s.slice(0, i).trimEnd(); }
    const m = /[\p{L}\p{N}_]+$/u.exec(s);
    if (!m) break;
    name = m[0]; s = s.slice(0, m.index).trimEnd();
  }
  return name === "std" ? "" : name;
}
function classify(code: string): { kind: Kind; name: string; tmpl: boolean; inline: boolean } {
  const { rest: rest0, own } = untemplate(code), rest = rest0.replace(/\bdecltype\s*\(\s*auto\s*\)/g, (m) => "auto".padEnd(m.length)), end = rest.trimEnd(), r = (kind: Kind, name: string, inline = false) => ({ kind, name, tmpl: own, inline });
  let m;
  if ((m = /^(struct|class|union)\s+([\p{L}_][\p{L}\p{N}_]*)/u.exec(rest))) return r(/^[^{]*;$/.test(end) ? "fwd" : "type", m[2]);
  if ((m = /^enum\s+(?:class\s+|struct\s+)?([\p{L}_][\p{L}\p{N}_]*)/u.exec(rest) ?? /^using\s+([\p{L}_][\p{L}\p{N}_]*)\s*=/u.exec(rest) ?? /^concept\s+([\p{L}_][\p{L}\p{N}_]*)/u.exec(rest))) return r("type", m[1]);
  if (/^static_assert\b/.test(rest)) return r("func", "");
  const at = initAt(rest), open = openAt(rest), body = end.endsWith("}");
  const fn = body || (/\)\s*(?:const\s*)?(?:noexcept\s*)?;$/.test(end) && at === end.length - 1 && !/^\(\s*[*&]/.test(rest.slice(open)));
  if (!fn) return r("var", rest.slice(0, at).replace(/\[[^\]]*\]/g, "").replace(/\)\s*\(.*$/s, "").match(WORD)?.at(-1) ?? "");
  // 関数。「int Player::hp(」なら Player の中身。名前は、「(」の前の言葉
  const op = /\boperator\b/.exec(rest), head = rest.slice(0, op && op.index < (open < 0 ? 1e9 : open) + 1 ? op.index : open), owner = ownerOf(head);
  const name = op && op.index <= (open < 0 ? 1e9 : open) ? "operator" : head.replace(/<[^()]*>\s*$/, "").match(WORD)?.at(-1) ?? "";
  const later = /^auto\s/.test(rest) && !/^[^{]*->/.test(rest); // 戻り値の型が中身で決まる: 使う所から中身が見えないといけない
  return { ...r(body ? "func" : "proto", owner ? `${owner}::` : name, later && body && !own) };
}

// 外側の文ごとに切る。文の後ろのコメントは、その文に付ける
function itemsOf(lines: string[], row: number): { lines: string[]; row: number; code: string }[] {
  // 「operator==」などの記号は、式の「=」や「<」とまちがえないように消しておく
  const text = lines.join("\n"), clean = blank(text).replace(/\boperator(\s*)(\(\s*\)|\[\s*\]|[^\w\s([]+)/g, (m) => "operator".padEnd(m.length)).split("\n"), out: { lines: string[]; row: number; code: string }[] = [];
  let from = 0, d = 0, any = false, last = "";
  clean.forEach((l, i) => {
    for (const c of l) { if ("{([".includes(c)) d++; else if ("})]".includes(c)) d--; if (c.trim()) { last = c; any = true; } }
    if (any ? d > 0 || (last !== ";" && last !== "}") : lines[i].trim()) return;
    if (any) out.push({ lines: lines.slice(from, i + 1), row: row + from, code: clean.slice(from, i + 1).join("\n") });
    from = i + 1; any = false; last = "";
  });
  return out;
}

const SIMPLE = /^(?:const |constexpr )*(?:unsigned |signed )?(?:bool|char|short|int|long|long long|float|double|std::\w*int\w*_t|std::size_t|rt_int)\s+[\p{L}_][\p{L}\p{N}_]*\s*(?:\{\s*\}|=\s*[-+*/%().\w\s]*);\s*$/u;
const POINTS = new Set(["(", "vector", "unique_ptr", "shared_ptr", "weak_ptr", "function"]); // クラスの項目にしても、中身の型は「struct Enemy;」だけで足りる入れ物
const MAIN = "/main", SHARED = "/types", RAW = "common"; // 「/」は、同じ名前のスプライトと混ざらないように付ける

// fileOf: IR の行の番号 → スプライトの名前
export function splitCpp(cpp: string, fileOf: (row: number) => string | undefined): CodeFile[] {
  const all = cpp.replace(/\n$/, "").split("\n"), single = [{ name: "main.cpp", text: cpp, from: cpp.split("\n").map((_, i) => i + 1) }];
  const open = all.indexOf("namespace u {"), close = all.lastIndexOf("} // namespace u"), rt = all.indexOf('#include "rt.hpp"'), dbg = all.findIndex((l) => l.startsWith('#include "rt_debug.hpp"'));
  if (open < 0 || close < open || rt < 0 || dbg < rt || dbg > open) return single;

  // ---- 文に切って、どのスプライトのものかを決める ----
  const items: Item[] = [];
  for (const x of itemsOf(all.slice(open + 1, close), open + 2)) {
    const wrap = /^\s*namespace\s+([\p{L}\p{N}_:]+)\s*\{/u.exec(x.code), code = wrap ? x.code.slice(wrap[0].length, x.code.lastIndexOf("}")) : x.code;
    const c = classify(code), l = x.lines.map((t) => /\/\/ L(\d+)/.exec(t)).find(Boolean);
    items.push({ ...x, ...c, at: items.length, code, ns: wrap?.[1] ?? "", file: (l && fileOf(Number(l[1]))) || "", put: "hpp" });
  }
  const owner = new Map<string, string>();
  for (const x of items) if (x.file && x.name && !owner.has(x.name.replace("::", ""))) owner.set(x.name.replace("::", ""), x.file);
  for (const x of items) if (!x.file || /^\s*template\s*<\s*>/.test(x.code)) x.file = owner.get(x.name.replace("::", "")) ?? x.file;
  let near = items.find((x) => x.file)?.file ?? "";
  for (const x of items) if (x.kind !== "fwd") near = x.file ||= near;
  const used = [...new Set(items.filter((x) => x.kind !== "fwd").map((x) => x.file))];
  if (used.length < 2) return single; // 分けるものがない

  // ---- 自分で書いた C++ の、外側に置くもの。全部のファイルから読む ----
  const extra = all.slice(rt + 1, dbg).map((t, i) => ({ t, row: rt + 2 + i })), stds = extra.filter((x) => /^#include\s*</.test(x.t)), raw = extra.filter((x) => !/^#include\s*</.test(x.t));
  const rawText = raw.map((x) => x.t).join("\n");
  if (/^\s*#\s*(?:if|ifdef|ifndef|pragma)\b|\bextern\s*"C"/m.test(rawText)) return single; // どこまでが 1 つの文か、分からない
  const known = new Set(headersFor(cpp)), wanted = stds.filter((x) => !known.has(/<(.*)>/.exec(x.t)![1])); // 自分で入れたヘッダー

  // ---- 置き場所 ----
  const types = new Map<string, Item>(), vars = new Map<string, Item[]>(), byName = new Map<string, Item[]>();
  const add = (n: string, x: Item) => byName.set(n, [...(byName.get(n) ?? []), x]);
  for (const x of items) {
    if (HANDLER.test(x.name)) { x.file = MAIN; x.put = "cpp"; continue; }
    if (x.kind === "type") { types.set(x.name, types.get(x.name) ?? x); add(x.name, x); }
    else if (x.kind === "proto") add(x.name, x);
    else if (x.kind === "func") x.put = x.tmpl || x.inline || /^\s*(?:constexpr|consteval|inline)\b/.test(x.code) ? "hpp" : "cpp";
    else if (x.kind === "var") { vars.set(x.name, [x]); add(x.name, x); x.put = "both"; }
  }
  for (const x of items) if (x.kind === "func" && x.put === "hpp" && !x.name.endsWith("::")) add(x.name, x); // 中身も .hpp に要るもの
  // .hpp に要る中身 (template のメソッドなど) は、いつもクラスや宣言と同じファイルに置く
  const bodies = (x: Item) => items.filter((y) => y.kind === "func" && y.put === "hpp" && y !== x && (y.name === `${x.name}::` || (x.kind === "proto" && y.name === x.name && x.name !== "operator") || (x.name === "operator" && y.name === "operator" && x.kind === "proto" && y.at > x.at && y.lines[0].split("//")[1] === x.lines.at(-1)!.split("//")[1])));
  for (const x of items) if (x.kind === "type" || x.kind === "proto") for (const y of bodies(x)) y.file = x.file;
  const isStruct = (x: Item) => x.kind === "type" && !x.tmpl && /^\s*(?:struct|class|union)\b/.test(x.code);

  // 中で使っている名前。soft: 「struct Enemy;」だけで足りる使い方 (ポインタ・参照・vector の中身・関数の宣言)
  interface Ref { to: Item; soft: boolean }
  const refs = new Map<Item, Ref[]>(), refsOf = (x: Item): Ref[] => {
    const old = refs.get(x);
    if (old) return old;
    const out = new Map<Item, boolean>(), s = x.code, cls = x.kind === "type" && /^\s*(?:template\b.*\b)?(?:struct|class|union)\b/s.test(s), decl = cls || x.kind === "proto" || (x.kind === "var" && x.put === "both");
    const head = cls ? s.indexOf("{") : -1, stack: string[] = [];
    let word = "", init = false, stmt = 0;
    const calls = (i: number) => { // この文は、関数の宣言か
      for (let d = 0; i < s.length; i++) { if (s[i] === "<") { i = closeAngle(s, i) - 1; continue; } if ("([".includes(s[i])) { if (s[i] === "(" && !d) return true; d++; } else if (")]".includes(s[i])) d--; else if ("={;".includes(s[i])) return false; }
      return false;
    };
    const end = x.kind === "var" && x.put === "both" ? initAt(s) : s.length;
    for (let i = 0; i < end; i++) {
      const c = s[i];
      if (/[\p{L}_]/u.test(c)) {
        WORD.lastIndex = i;
        const w = WORD.exec(s)![0], next = s.slice(i + w.length).trimStart(), before = s.slice(0, i).trimEnd();
        i += w.length - 1;
        word = w;
        const to = byName.get(w);
        if (!to || before.endsWith(".") || before.endsWith("->") || /(?:std|rt)\s*::$/.test(before)) continue;
        const inHead = cls && i < head, plain = !stack.some((k) => k !== "{" && k !== "ns");
        if (decl && !inHead && plain && !init && to[0].kind !== "type") continue; // 項目やメソッドの名前
        if (/\bfriend\b[^;]*$/.test(before) && to[0].kind !== "type" && !before.endsWith("::")) continue;
        let soft = false;
        if (decl && !inHead && !init) {
          const inner = stack.filter((k) => k !== "{" && k !== "ns");
          soft = /^(?:const\s*)?[*&]/.test(next) || x.kind === "proto" || inner.some((k) => POINTS.has(k) || !cls) || (cls && calls(stmt)) || /\bfriend\s+(?:class|struct)\s*$/.test(before) || (x.kind === "var" && !/\[/.test(s.slice(0, end)));
          if (!cls && x.kind === "proto" && s.slice(0, i).includes("=")) soft = false; // 引数の最初の値
        }
        for (const t of to) { const ok = soft && isStruct(t); if (t !== x) out.set(t, (out.get(t) ?? true) && ok); }
        continue;
      }
      if (/\d/.test(c)) { while (/[\w.']/.test(s[i + 1] ?? "")) i++; continue; }
      if (c === "<") { const e = closeAngle(s, i); if (e < s.length || s[e - 1] === ">") stack.push(word); }
      else if (c === ">" && s[i - 1] !== "-" && stack.length && !"({[".includes(stack.at(-1)!)) stack.pop();
      else if ("({[".includes(c)) { if (c === "{" && cls && i > head && !calls(stmt)) init = init || !/\b(?:struct|class|union)\s+[\p{L}\p{N}_]+[^;{}]*$/u.test(s.slice(stmt, i)); stack.push(c); }
      else if (")}]".includes(c)) { while (stack.length && !"({[".includes(stack.at(-1)!)) stack.pop(); stack.pop(); if (c === "}" && !init) stmt = i + 1; }
      else if (c === "=") init = true;
      else if (c === ";" || (c === ":" && s[i + 1] !== ":" && s[i - 1] !== ":")) { if (!stack.some((k) => k === "(" || k === "[")) { init = false; stmt = i + 1; } }
    }
    const list = [...out].map(([to, soft]) => ({ to, soft }));
    refs.set(x, list);
    return list;
  };
  // そこから .hpp をたどって届くもの全部 (.cpp の中身はたどらない)
  const reach = (from: Item[]): Set<Item> => {
    const seen = new Set<Item>(), todo = [...from], ops = (byName.get("operator") ?? []).filter((x) => !from.includes(x)), near = new Set(from);
    for (;;) {
      for (let x; (x = todo.pop()); ) for (const { to } of refsOf(x)) if (!seen.has(to)) { seen.add(to); near.add(to); todo.push(to); }
      // 演算子は名前では見つからないので、届いた型のものは全部使うことにする
      const more = ops.filter((x) => { const ts = refsOf(x).filter((r) => r.to.kind === "type"); return !seen.has(x) && (!ts.length || ts.some((r) => near.has(r.to))); }); // vector<int> などに作ったものは、いつも
      if (!more.length) return seen;
      for (const x of more) { seen.add(x); todo.push(x); }
    }
  };

  // ---- グローバル変数 ----
  // 作られる順番: 1 つのファイルなら上から順。別々の .cpp だと決まっていないので、ほかのファイルの変数を使って作るものは、.hpp に inline で書く (読みこんだ順になる)
  // メソッドの中身までたどるのは、作るときに本当に動くかもしれないときだけ (コンストラクタ・デストラクタがある、関数やメソッドを呼んでいる)
  const initRefs = (x: Item) => { // 最初の値から、関数の中身もたどって届く変数
    const seen = new Set<Item>(), text: Item = { ...x, put: "cpp", kind: x.kind === "type" ? "type" : "func" }, todo = refsOf(text).map((r) => r.to), types = new Set<Item>();
    const methods = (t: Item) => items.filter((f) => f.kind === "func" && f.name === `${t.name}::`), calls = (code: string) => /[\w\])}>]\s*(?:\.|->)\s*[\p{L}_][\p{L}\p{N}_]*\s*\(|\[[^\]]*\]\s*(?:\(|\{)/u.test(code);
    const builds = (t: Item) => { const own = methods(t), names = own.map((f) => /::\s*(~?[\p{L}\p{N}_]+)\s*\(/u.exec(f.code)?.[1] ?? ""); return new RegExp(`(?<![~\\p{L}\\p{N}_])~?${t.name}\\s*\\([^;]*\\)[^;{}]*\\{`, "u").test(t.code) || names.some((n) => n.replace("~", "") === t.name || (n && new RegExp(`[={][^;]*\\b${n}\\s*\\(`, "u").test(t.code.slice(t.code.indexOf("{") + 1)))) || calls(t.code); };
    let deep = x.kind === "var" ? calls(x.code.slice(initAt(x.code))) : builds(x);
    if (x.kind === "type") types.add(x);
    for (;;) {
      for (let y; (y = todo.pop()); ) if (!seen.has(y)) {
        seen.add(y); todo.push(...refsOf(y).map((r) => r.to));
        if (y.kind === "type") { types.add(y); deep ||= builds(y); }
        if (y.kind === "func" || y.kind === "proto") { deep = true; for (const f of items) if (f.kind === "func" && f.name === y.name) todo.push(f, ...refsOf(f).map((r) => r.to)); }
      }
      if (deep) for (const t of types) for (const f of methods(t)) if (!seen.has(f)) todo.push(f);
      if (!todo.length) break;
    }
    return [...seen].filter((y) => y.kind === "var" && y !== x);
  };
  const constant = (x: Item) => SIMPLE.test(x.code.trim()) && !refsOf({ ...x, put: "cpp", kind: "func" }).some((r) => r.to.kind !== "var" || !/^\s*const/.test(r.to.code));
  const forced: [Item, Item][] = [];
  for (const [x] of vars.values()) {
    const s = x.code.trim(), type = s.slice(0, initAt(s)), isConst = /^constexpr\b/.test(s) || (type.includes("*") || type.includes("&") ? /[*&]\s*const\s+[\p{L}\p{N}_]+\s*$/u.test(type) : /^const\b/.test(s));
    if (/^(?:const\s+)?auto\b/.test(s) || (isConst && !constant(x))) { x.put = "hpp"; x.inline = true; } else if (isConst) x.put = "hpp";
  }
  for (const x of items) if (x.kind === "var" ? !constant(x) : x.kind === "type" && /\bstatic inline\b/.test(x.code)) for (const y of initRefs(x)) if (y.file !== x.file && !constant(y)) {
    for (const z of [x, y]) if (z.kind === "var" && z.put === "both") { z.put = "hpp"; z.inline = true; }
    forced.push([x, y]);
  }
  refs.clear(); // 置き場所が変わると、要るものも変わる

  // ---- .hpp どうしの読みこみ。ぐるぐる回るものは、types.hpp にまとめる ----
  const inHpp = (x: Item) => x.kind !== "fwd" && x.put !== "cpp";
  const heads = items.filter(inHpp), full = (x: Item) => x.kind === "func" || (x.kind === "var" && x.inline);
  const needs = (x: Item): Item[] => [...(full(x) ? [...reach([x])] : refsOf(x).filter((r) => !r.soft).map((r) => r.to)), ...forced.flatMap(([a, b]) => (a === x ? [b] : []))].filter((y) => y !== x && inHpp(y));
  const need = new Map(heads.map((x) => [x, needs(x)]));
  const fileNeeds = () => { const g = new Map<string, Set<string>>(); for (const x of heads) for (const y of need.get(x)!) if (x.file !== y.file) g.set(x.file, (g.get(x.file) ?? new Set()).add(y.file)); return g; };
  const far = (g: Map<string, Set<string>>, f: string): Set<string> => { const seen = new Set<string>(), todo = [...(g.get(f) ?? [])]; for (let y; (y = todo.pop()); ) if (!seen.has(y)) { seen.add(y); todo.push(...(g.get(y) ?? [])); } return seen; };
  for (;;) {
    const g = fileNeeds(), loop = new Set([...g.keys()].filter((f) => far(g, f).has(f)));
    if (!loop.size) break;
    const move = heads.filter((x) => x.file !== SHARED && loop.has(x.file) && heads.some((y) => y.file !== x.file && loop.has(y.file) && need.get(y)!.includes(x)));
    if (!move.length) for (const x of heads) if (loop.has(x.file)) move.push(x);
    const seen = new Set<Item>();
    for (let x; (x = move.pop()); ) if (!seen.has(x)) { seen.add(x); x.file = SHARED; if (x.kind === "type" || x.kind === "proto") move.push(...bodies(x)); move.push(...need.get(x)!.filter((y) => loop.has(y.file) || y.file === SHARED)); }
  }

  // ---- 書き出す ----
  const names = new Map<string, string>([[MAIN, "main"], [SHARED, "types"]]), taken = new Set(["main", "types", RAW, "rt", "rt_debug"]);
  for (const f of used) {
    const base = f.replace(/[\\/:*?"<>|\s#%]+/g, "_").replace(/^\.+|\.+$/g, "") || "sprite";
    let n = base;
    for (let i = 2; taken.has(n.toLowerCase()); i++) n = `${base}_${i}`;
    taken.add(n.toLowerCase());
    names.set(f, n);
  }
  const defines = all.slice(0, rt).map((t, i) => ({ t, row: i + 1 })).filter((x) => x.t.startsWith("#define")); // 部品の使い方。全部の .cpp で同じにする
  const g = fileNeeds(), out: CodeFile[] = [], hppOf = new Set(heads.map((x) => x.file)), softOf = new Map<string, Set<Item>>();
  const order = [...used, SHARED];
  const write = (name: string, parts: { t: string; row: number }[]) => { while (parts.at(-1)?.t === "") parts.pop(); out.push({ name, text: `${parts.map((p) => p.t).join("\n")}\n`, from: [...parts.map((p) => p.row), 0] }); };
  const L = (t: string) => ({ t, row: 0 });
  const std = (t: string) => { const h = new Set([...headersFor(t), ...BASE.flatMap(([n, re]) => (re.test(t) ? [n] : []))]); for (const x of wanted) h.add(/<(.*)>/.exec(x.t)![1]); return [...h].sort().map((x) => L(`#include <${x}>`)); };
  // 行を書く。宣言どうしは詰めて、中身のあるものの間は 1 行あける
  const put = (parts: { t: string; row: number }[], x: Item, edit: (first: string) => string = (t) => t) => {
    const at = x.lines.findIndex((t, i) => x.code.split("\n")[i]?.trim() || (x.ns && blank(t).trim())), many = x.lines.length > at + 1;
    if (many && parts.at(-1)?.t) parts.push(L(""));
    x.lines.forEach((t, i) => { if (t !== "" || i > at) parts.push({ t: i === at ? edit(t) : t, row: x.row + i }); });
    if (many) parts.push(L(""));
  };
  const word = (x: Item, w: string) => (t: string): string => { const m = x.ns ? /^\s*namespace\s+[\p{L}\p{N}_:]+\s*\{\s*/u.exec(t)![0].length : 0; const h = /^(?:template\s*<\s*>\s*)*/.exec(t.slice(m))![0].length + m; return `${t.slice(0, h)}${w} ${t.slice(h)}`; };
  // 「score{};」などの最初の値を取って、宣言だけにする
  const externOf = (x: Item) => (t: string) => { const s = blank(t), m = x.ns ? /^\s*namespace\s+[\p{L}\p{N}_:]+\s*\{\s*/u.exec(s)![0].length : 0, e = m + initAt(s.slice(m)); return `${t.slice(0, m)}extern ${t.slice(m, e).trimEnd()};${x.ns ? " }" : ""}${/ {2}\/\/ .*$/.exec(t)?.[0] ?? ""}`; };

  const texts = new Map<string, { t: string; row: number }[]>();
  for (const f of order) {
    const mine = heads.filter((x) => x.file === f);
    if (!mine.length) continue;
    const body: { t: string; row: number }[] = [], soft = new Set<Item>();
    for (const x of mine) if (!full(x)) for (const r of refsOf(x)) if (isStruct(r.to) && (r.to.file !== f ? r.soft && !far(g, f).has(r.to.file) : r.to.at > x.at)) soft.add(r.to);
    for (const x of mine) for (const r of refsOf(x)) if (r.to.kind === "type" && r.to.tmpl && r.to.file === f && r.to.at > x.at) soft.add(r.to);
    softOf.set(f, new Set([...soft].filter((x) => x.file !== f)));
    for (const x of [...soft].sort((a, b) => a.at - b.at)) { const w = items.find((y) => y.kind === "fwd" && y.name === x.name); if (w) body.push({ t: w.lines.at(-1)!, row: w.row + w.lines.length - 1 }); }
    if (body.length) body.push(L(""));
    let kind = "";
    for (const x of mine) {
      if (kind && kind !== x.kind && body.at(-1)?.t) body.push(L(""));
      kind = x.kind;
      if (x.put === "both") put(body, { ...x, lines: [x.lines.slice(x.lines.findIndex((_, i) => x.code.split("\n")[i]?.trim())).join(" ")] , row: x.row, code: "x" } as Item, externOf(x));
      else put(body, x, x.inline ? word(x, "inline") : undefined);
    }
    while (body.at(-1)?.t === "") body.pop();
    texts.set(f, body);
  }
  // 遠回りで読みこめるものは、書かない
  const trim = (fs: Set<string>, skip = new Set<string>()) => order.filter((f) => fs.has(f) && hppOf.has(f) && !skip.has(f) && ![...fs].some((o) => o !== f && far(g, o).has(f)));
  const inc = (f: string) => L(`#include "${names.get(f)}.hpp"`), rawInc = rawText.trim() ? [L(`#include "${RAW}.hpp"`)] : [];
  const cppOf = (f: string, tail: { t: string; row: number }[]) => {
    const mine = items.filter((x) => (x.kind === "fwd" ? false : x.put !== "hpp" && (cppHome.get(x) ?? x.file) === f));
    if (!mine.length && !tail.length) return;
    const parts: { t: string; row: number }[] = [...defines], want = new Set([...reach(mine)].filter(inHpp).map((x) => x.file));
    for (const x of mine) if (inHpp(x)) want.add(x.file);
    for (const x of mine) if (x.name.endsWith("::")) { const c = types.get(x.name.slice(0, -2)); if (c) { want.add(c.file); for (const y of reach([c])) if (inHpp(y)) want.add(y.file); } }
    for (const o of [...want]) for (const s of softOf.get(o) ?? []) { want.add(s.file); for (const y of reach([s])) if (inHpp(y)) want.add(y.file); }
    const own = f !== MAIN && hppOf.has(f) ? [inc(f)] : [], skip = own.length ? far(g, f) : new Set<string>();
    if (own.length) { want.delete(f); }
    parts.push(...own, ...rawInc, ...trim(want, skip).map(inc));
    const body: { t: string; row: number }[] = [];
    let kind = "";
    for (const x of mine) { if (kind && kind !== x.kind && body.at(-1)?.t) body.push(L("")); kind = x.kind; put(body, x); }
    while (body.at(-1)?.t === "") body.pop();
    const text = [...body, ...tail].map((p) => p.t).join("\n");
    if (parts.length) parts.push(L(""));
    parts.push(...std(blank(text)), L('#include "rt.hpp"'), { t: all[dbg], row: dbg + 1 }, ...mineToo, L(""));
    if (body.length) parts.push(L("namespace u {"), L(""), ...body, L(""), L("} // namespace u"), L(""));
    parts.push(...tail);
    write(`${names.get(f)}.cpp`, parts);
  };
  // rt_debug.hpp は、pow などを速い版に読みかえる。同じ名前のものを自分で作ったときは、読みかえない
  const mineToo = ["pow", "stoi", "stod"].filter((n) => new RegExp(`(?<!std\\s*::\\s*)\\b${n}\\s*\\(`).test(blank(rawText) + items.map((x) => x.code).join("\n"))).map((n) => L(`#undef ${n} // 自分で作った ${n} を使う`));
  const cppHome = new Map<Item, string>();
  for (const x of items) if (x.put !== "hpp") cppHome.set(x, x.file);
  for (const x of items) if (x.file === SHARED && x.put === "both") cppHome.set(x, SHARED);
  const lead = all.filter((t) => t.startsWith("// CLatch ")).slice(0, 1).map(L);
  cppOf(MAIN, all.slice(close + 1).map((t, i) => ({ t, row: close + 2 + i })).filter((x, i) => i || x.t));
  if (out[0]) { out[0].text = `${lead[0]?.t ?? "// CLatch"}\n// 各行末の // L数字 は元のブロックの場所です。コンパイル: g++ -std=c++20 -I runtime *.cpp\n${out[0].text}`; out[0].from.unshift(0, 0); }
  for (const f of order) {
    const body = texts.get(f);
    if (body) write(`${names.get(f)}.hpp`, [L("#pragma once"), ...rawInc, ...trim(new Set(g.get(f) ?? [])).map(inc), ...std(blank(body.map((p) => p.t).join("\n"))), L('#include "rt.hpp"'), L(""), L("namespace u {"), L(""), ...body, L(""), L("} // namespace u")]);
    cppOf(f, []);
  }
  if (rawInc.length) write(`${RAW}.hpp`, [L("#pragma once"), ...wanted, L('#include "rt.hpp"'), L(""), ...rawLines(raw)]);
  return out;
}
// 自分で書いた関数と変数は、何回読みこんでもよいように inline にする
function rawLines(raw: { t: string; row: number }[]): { t: string; row: number }[] {
  const flat = raw.flatMap((x) => x.t.split("\n").map((t) => ({ t, row: x.row }))), out = flat.map((x) => ({ ...x }));
  const code = flat.map((x) => (/^\s*#/.test(x.t) ? "" : x.t));
  for (const x of itemsOf(code, 0)) {
    const c = classify(x.code), at = x.row + x.code.split("\n").findIndex((l) => l.trim());
    if ((c.kind === "func" || c.kind === "var") && !c.tmpl && !/^\s*(?:inline|static|constexpr|consteval|const|using|typedef|namespace|extern|static_assert|template)\b/.test(out[at].t)) out[at].t = `inline ${out[at].t.trimStart()}`;
  }
  return out;
}
// まとまった C++ の行 → 分けたファイルの場所。宣言と中身の両方にあるときは、中身のほう
export function placesOf(files: CodeFile[]): Map<number, { file: string; line: number }> {
  const out = new Map<number, { file: string; line: number }>();
  for (const f of [...files].sort((a, b) => Number(a.name.endsWith(".cpp")) - Number(b.name.endsWith(".cpp")))) f.from.forEach((row, i) => { if (row) out.set(row, { file: f.name, line: i + 1 }); });
  return out;
}
