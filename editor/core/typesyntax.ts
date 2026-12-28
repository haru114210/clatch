// 型の書き方と、関数の引数を解析する。C++ の書き方 (std::vector<int>、const string& など) もそのまま読める。
export const IDENT = /^[\p{L}_][\p{L}\p{N}_]*$/u;

// 全角の英数字・記号と空白を半角に直す ("..." と '...' の中はそのまま)。日本語入力のまま打っても通るように
export function normalizeText(text: string): string {
  let out = "", quote = "";
  const cs = [...text];
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i];
    if (quote) {
      out += c === "”" && quote === '"' ? '"' : c;
      if (c === "\\" && i + 1 < cs.length) out += cs[++i];
      else if (c === quote || (c === "”" && quote === '"')) quote = "";
      continue;
    }
    const code = c.codePointAt(0)!;
    const h = c === "　" ? " " : c === "“" || c === "”" ? '"' : c === "’" || c === "‘" ? "'" : code >= 0xff01 && code <= 0xff5e ? String.fromCharCode(code - 0xfee0) : c;
    if (h === '"' || (h === "'" && !/[0-9]/.test(out.slice(-1)))) quote = h; // 1'000 の ' は文字ではない
    out += h;
  }
  return out;
}

import { RAW_TYPES, STD_CLASSES, STD_SPACES } from "../../src/stdlib.ts";
import { constValue } from "../../src/types.ts";
export { constValue };
const SIMPLE: Record<string, string> = {
  int: "int", double: "double", float: "float", bool: "bool", char: "char", string: "string", bytes: "bytes", string_view: "string",
  size_t: "ulong", ptrdiff_t: "long", time_t: "long", clock_t: "long", int32_t: "int", uint32_t: "unsigned", int64_t: "long", uint64_t: "ulong",
  short: "short", int16_t: "short", uint16_t: "ushort", uint8_t: "uchar", int8_t: "schar",
};
const TEMPLATES: Record<string, string> = {
  list: "list", vector: "list", array: "array", dict: "dict", map: "dict", unordered_map: "udict", ptr: "ptr", ref: "ref",
  unique_ptr: "unique_ptr", shared_ptr: "shared_ptr", weak_ptr: "weak_ptr", function: "function",
  set: "set", unordered_set: "uset", multiset: "mset", deque: "deque", queue: "queue", stack: "stack", priority_queue: "pqueue", pair: "pair", tuple: "tuple", optional: "optional",
};
export const TYPE_TEMPLATES = new Set(Object.keys(TEMPLATES));

// 型の文字 -> IR の型。読めなければ null。
// structs には、型の名前 -> ID のほかに、"=N" -> 定数の値、"#N" -> template <int N> の ID、"auto" (auto を許すとき) も入る
export function resolveType(text: string, structs: ReadonlyMap<string, string> = new Map()): string | null {
  let i = 0;
  const s = normalizeText(text).trim();
  const ws = () => { while (s[i] === " ") i++; };
  const eat = (c: string) => { ws(); if (!s.startsWith(c, i)) return false; i += c.length; return true; };
  const peekWord = () => { ws(); return /^[\p{L}_][\p{L}\p{N}_]*/u.exec(s.slice(i))?.[0] ?? ""; };
  const word = () => { const w = peekWord(); i += w.length; return w; };
  // C++ と同じ後置の * (ポインタ) と & (参照)。& は最後に1つだけ
  const type = (): string | null => {
    let isConst = peekWord() === "const";
    if (isConst) word();
    let t = base();
    if (!isConst && peekWord() === "const") { word(); isConst = true; }
    for (;;) {
      ws();
      if (!t || (s[i] !== "*" && s[i] !== "&") || /^[cr]?ref</.test(t)) break;
      if (s.startsWith("&&", i)) { i += 2; t = `rref<${isConst ? "const " : ""}${t}>`; isConst = false; continue; } // 右辺値参照 T&&
      if (s[i++] === "*") { t = `${isConst ? "cptr" : "ptr"}<${t}>`; isConst = false; }
      else { t = `${isConst ? "cref" : "ref"}<${t}>`; isConst = false; }
    }
    if (t && !isConst && s.startsWith("...", i)) { i += 3; return `${t}...`; } // 可変長 template の Ts...
    return isConst ? null : t; // 参照でない const は、型ではなく変数に付ける (const のブロックを使う)
  };
  // array の大きさや template に渡す数: 10 / N / W * H
  const size = (): string | null => {
    ws();
    const m = /^[^,<>&]+/.exec(s.slice(i))?.[0];
    if (!m) return null;
    const id = structs.get(`#${m.trim()}`);
    if (id) { i += m.length; return `${m.trim()}#${id}`; }
    const e = tparamSize(m, structs);
    if (e) { i += m.length; return e; }
    const v = constValue(m, structs);
    if (v === null || v < 1) return null;
    i += m.length;
    return String(v);
  };
  const args = (): string[] | null => { // <int, string>
    const as: string[] = [];
    if (eat(">")) return as;
    do {
      const at = i, t = type();
      ws();
      if (t && (s[i] === "," || s[i] === ">")) { as.push(t); continue; }
      i = at;
      const n = size();
      if (!n) return null;
      as.push(n);
    } while (eat(","));
    return eat(">") ? as : null;
  };
  const base = (): string | null => {
    let w = word(), std = false;
    if (w === "std" && eat("::")) { std = true; w = word(); }
    if (w === "typename" || w === "struct" || w === "class") w = word();
    if (w === "unsigned" || w === "long" || w === "signed") {
      const ws2 = [w];
      while (["int", "long", "unsigned", "char", "short", "double"].includes(peekWord())) ws2.push(word());
      const u = ws2.includes("unsigned"), l = ws2.includes("long");
      if (ws2.includes("double")) return "double"; // long double は double として扱う
      if (ws2.includes("char")) return u ? "uchar" : "schar";
      if (ws2.includes("short")) return u ? "ushort" : "short";
      return u ? (l ? "ulong" : "unsigned") : l ? "long" : "int";
    }
    const local = std ? undefined : structs.get(`!${w}`); // 関数の中の struct・enum・using
    if (local) return local.startsWith("=") ? member(local.slice(1)) : `raw "${w}"`;
    if (w === "auto" && structs.has("auto")) return "auto";
    if (w === "short") { if (peekWord() === "int") word(); return "short"; }
    if (SIMPLE[w] && !structs.has(w)) return member(SIMPLE[w]);
    const tp = TEMPLATES[w];
    if (tp && !structs.has(w)) {
      if (!eat("<")) return null;
      if (tp === "function") {
        const ret = peekWord() === "void" && !/^void\s*\*/.test(s.slice(i)) ? word() : type();
        if (!ret || !eat("(")) return null;
        const ps: string[] = [];
        if (!eat(")")) {
          do { const p = type(); if (!p) return null; ps.push(p); if (peekWord()) word(); } while (eat(",")); // 引数の名前は読み飛ばす
          if (!eat(")")) return null;
        }
        return eat(">") ? `function<${ret}(${ps.join(", ")})>` : null;
      }
      if (tp === "pqueue") { // priority_queue<int, vector<int>, greater<int>> は小さい順
        const e = type();
        if (!e) return null;
        if (!eat(",")) return eat(">") ? `pqueue<${e}>` : null;
        const c = type();
        if (c !== `list<${e}>` || !eat(",")) return null;
        const g = type();
        const m = /^raw "std::(greater|less)" <(.*)>$/.exec(g ?? "");
        if (g && (/#/.test(g) || /^raw "/.test(g)) && !m) return eat(">") ? `pqueue<${e}, ${g}>` : null; // 自分で作った並べ方
        return m && (m[2] === e || !m[2]) && eat(">") ? `pqueue${m[1] === "greater" ? "_min" : ""}<${e}>` : null;
      }
      const elem = type();
      if (!elem) return null;
      let rest = "";
      if (tp === "array") {
        if (!eat(",")) return null;
        const n = size();
        if (!n) return null;
        rest = `, ${n}`;
      } else if (tp === "dict" || tp === "udict" || tp === "pair") {
        if (!eat(",")) return null;
        const v = type();
        if (!v) return null;
        rest = `, ${v}`;
      } else if (tp === "tuple") {
        while (eat(",")) { const v = type(); if (!v) return null; rest += `, ${v}`; }
      }
      let order = ""; // map<K, V, greater<K>> は大きい順
      if (["dict", "set", "mset", "udict", "uset"].includes(tp) && eat(",")) {
        const by = type(), g = /^raw "std::(greater|less)" <(.*)>$/.exec(by ?? "");
        if (!by || (g && ((g[2] && g[2] !== elem) || tp[0] === "u"))) return null;
        if (!g && /^[^<]*#|^raw "/.test(by)) rest += `, ${by}`; // 自分で作った並べ方・ハッシュ
        else if (!g) return null;
        else if (g[1] === "greater") order = "_desc";
      }
      return eat(">") ? member(`${tp}${order}<${elem}${rest}>`) : null;
    }
    let id = std ? undefined : structs.get(w), targs = "";
    if (id) {
      for (;;) {
        if (!targs && eat("<")) { const as = args(); if (!as) return null; targs = `<${as.join(", ")}>`; }
        const m = /^\s*::\s*([\p{L}_][\p{L}\p{N}_]*)/u.exec(s.slice(i)), in2: string | undefined = m ? structs.get(`${w}::${m[1]}`) : undefined; // クラスの中のクラス
        if (!m || !in2) return `${w}#${id}${targs}`;
        w = `${w}::${m[1]}`; id = in2; i += m[0].length;
      }
    }
    if (Object.hasOwn(STD_CLASSES, w)) return `${w}#std_${w}`;
    // 中身を調べない標準ライブラリの型。std:: が付いていれば何でも読む
    if (!w || (!std && !RAW_TYPES.has(w) && !(STD_SPACES.has(w) && s.startsWith("::", i)))) return null;
    let nm = `std::${w}`, r = ""; // chrono::milliseconds など
    if (eat("<")) { const as = args(); if (!as) return null; r = ` <${as.join(", ")}>`; }
    while (eat("::")) { const m = word(); if (!m || r) return null; nm += `::${m}`; if (eat("<")) { const as = args(); if (!as) return null; r = ` <${as.join(", ")}>`; } }
    return `raw "${nm}"${r}`;
  };
  // vector<int>::iterator
  const member = (t: string): string | null => {
    if (!eat("::")) return t;
    const m = word();
    return m === "iterator" || m === "const_iterator" ? `${m === "iterator" ? "" : "c"}iterof<${t}>` : m === "size_type" ? "ulong" : null;
  };
  const result = type();
  ws();
  return result && i === s.length ? result : null;
}
// template の数を使った大きさ (R * C など)。"R#id * C#id" の形にして、型検査が数を当てはめる
function tparamSize(text: string, names: ReadonlyMap<string, string>): string | null {
  let hit = false, bad = false;
  const t = text.trim().replace(/[\p{L}_][\p{L}\p{N}_]*/gu, (w) => { const id = names.get(`#${w}`); if (id) { hit = true; return `${w}#${id}`; } const v = constValue(w, names); if (v === null) bad = true; return String(v); });
  return hit && !bad && /^[\p{L}\p{N}_#\s+\-*/%()]+$/u.test(t) ? JSON.stringify(t) : null;
}
// 「a[3]」「g[H][W]」「s[]」の形の名前を、名前と大きさに分ける
export function splitDims(text: string): { name: string; dims: string[] } {
  const m = /^\s*([^[\]]*?)\s*((?:\[[^\]]*\]\s*)+)$/.exec(text);
  return m ? { name: m[1], dims: [...m[2].matchAll(/\[([^\]]*)\]/g)].map((x) => x[1].trim()) } : { name: text.trim(), dims: [] };
}
// std::array のブロックの型。型の欄に書いた const や static は、外に出す
export function stdArrayText(type: string, size: string): string {
  const pre = /^(?:(?:static|inline|volatile|constexpr|const|mutable)\s+)*/.exec(type)![0];
  return `${pre}array<${type.slice(pre.length)}, ${size}>`;
}
// C の配列の型。first は最初の [ ] が空のときの大きさ (最初の値の個数)
export function arrayType(elem: string, dims: string[], names: ReadonlyMap<string, string>, first?: number): string | null {
  let t = elem;
  for (let i = dims.length - 1; i >= 0; i--) {
    const id = names.get(`#${dims[i]}`), n = id ? `${dims[i]}#${id}` : dims[i] ? tparamSize(dims[i], names) ?? constValue(dims[i], names) : i === 0 ? first : null;
    if (!n || (typeof n === "number" && n < 1)) return null;
    t = `carray<${t}, ${n}>`;
  }
  return t;
}

export function isValidType(text: string, structs?: ReadonlyMap<string, string>): boolean {
  return resolveType(text, structs) !== null;
}

// 一番外側の , で分ける ("dict<string, int> d, int n" -> 2つ)
export function splitTop(text: string): string[] {
  const parts: string[] = [];
  let cur = "", quote = "";
  const open: string[] = []; // まだ閉じていないかっこ
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) { cur += ch; if (ch === "\\") cur += text[++i] ?? ""; else if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    if (ch === "<" && text[i + 1] === "<") { cur += "<<"; i++; continue; } // 1 << 2 の << は、かっこではない
    if ("<({[".includes(ch)) open.push(ch);
    if (ch === ">" && text[i - 1] !== "-" && open.at(-1) === "<") open.pop();
    if (")}]".includes(ch)) { while (open.at(-1) === "<") open.pop(); open.pop(); }
    if (ch === "," && !open.length) { parts.push(cur); cur = ""; } else cur += ch;
  }
  parts.push(cur);
  return parts;
}

export interface ParamText { type: string; name: string; def?: string; const?: boolean }
// "list<int> xs, int 目標" -> [{type:"list<int>", name:"xs"}, {type:"int", name:"目標"}]
// noName: 文字なら、その名前を付ける (ラムダの「[](int) { }」)。true は、中身のない関数 (= default / = delete / = 0) なら、「const P&」のように名前を書かなくてもよい
export function parseParams(text: string, structs?: ReadonlyMap<string, string>, noName: string | boolean = false): { params: ParamText[]; error?: string } {
  const t = normalizeText(text).trim();
  if (!t || t === "void") return { params: [] };
  const params: ParamText[] = [];
  for (const raw of splitTop(t)) {
    const eq = raw.search(/(?<![=<>!])=(?!=)/);
    const def = eq >= 0 ? raw.slice(eq + 1).trim() : undefined; // 「int n = 10」のデフォルト値
    if (eq >= 0 && !def) return { params, error: `引数「${raw.trim()}」の = の後にデフォルト値を書いてください` };
    const p = (eq >= 0 ? raw.slice(0, eq) : raw).trim().replace(/\s*\.\.\.\s*/g, "... ").replace(/\s*([*&])\s*(?=[^*&\s,>).])/g, "$1 "); // "int &x" も "int& x" と同じ
    if (!p) return { params, error: "引数の , の間が空です" };
    const fp = /^(.+?)\s*\(\s*\*\s*([\p{L}_][\p{L}\p{N}_]*)\s*\)\s*\((.*)\)$/u.exec(p); // 関数ポインタ int (*f)(int) は、関数の型として受け取る
    if (fp) {
      const type = resolveType(`function<${fp[1]}(${fp[3]})>`, structs);
      if (!type) return { params, error: `引数「${p}」の型が不正です` };
      params.push({ type, name: fp[2] });
      continue;
    }
    if (noName && resolveType(p, structs)) { params.push({ type: resolveType(p, structs)!, name: `${typeof noName === "string" ? noName : "o"}${params.length ? params.length + 1 : ""}`, ...(def === undefined ? {} : { def }) }); continue; }
    const m = /^(.*\S)\s+([^\s[\]]+(?:\s*\[[^\]]*\])*)$/.exec(p);
    if (!m) return { params, error: `引数「${p}」は「型 名前」の形で書いてください (例: int ${IDENT.test(p) && !resolveType(p, structs) ? p : "x"})` };
    let type = resolveType(m[1], structs), isConst = false;
    if (!type && /^const\s/.test(m[1])) { type = resolveType(m[1].slice(5), structs); isConst = !!type; }

    if (!type) return { params, error: `引数「${p}」の型「${m[1]}」が不正です` };
    const arr = splitDims(m[2]);
    if (arr.dims.length) { // int a[] や int a[3] の引数は、C++ と同じくポインタになる
      const inner = arr.dims.length > 1 ? arrayType(type, arr.dims.slice(1), structs ?? new Map()) : type;
      if (!inner) return { params, error: `引数「${p}」の [ ] の中が不正です` };
      type = `${isConst ? "cptr" : "ptr"}<${inner}>`;
      isConst = false;
      m[2] = arr.name;
    }
    if (!IDENT.test(m[2])) return { params, error: `引数の名前「${m[2]}」が不正です` };
    params.push({ type, name: m[2], ...(def === undefined ? {} : { def }), ...(isConst ? { const: true } : {}) });
  }
  return { params };
}
