// IRのテキスト表現 -> IR。参照は必ず「名前#ID」の形(IDは必須)。
import { BUILTINS } from "./builtins.ts";
import { GENERICS } from "./generics.ts";
import { ALGOS } from "./algos.ts";
import { STD_CLASSES, stdDefs } from "./stdlib.ts";
import type { CapInit, CatchPart, Con, Expr, FuncDef, Handler, HitShape, Program, Req, Stmt, StructDef, GlobalDef, TParam, Type, Param, FieldDef } from "./ir.ts";

export class ParseError extends Error {
  line: number;
  constructor(msg: string, line: number) {
    super(msg);
    this.line = line;
  }
}

type Tok = { t: "id" | "ref" | "int" | "dbl" | "char" | "str" | "sym" | "eof"; v: string; id?: string; line: number; suf?: string; hex?: boolean; at?: number }; // at: 名前の、IR の中の位置

const isNameStart = (c: string) => /[\p{L}_]/u.test(c);
const isNameChar = (c: string) => /[\p{L}\p{N}_]/u.test(c);
const isIdChar = (c: string) => /[A-Za-z0-9_]/.test(c);

function lex(src: string): Tok[] {
  const cs = Array.from(src);
  const toks: Tok[] = [];
  let i = 0;
  let line = 1;
  const SYM3 = ["<<=", ">>=", "<=>"];
  const SYM2 = ["++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "==", "!=", "<=", ">=", "&&", "||", "<<", ">>", "->", "::"];
  const SYM1 = "{}()[]<>,:;=+-*/%.!&|^~?";
  const suffix = (re: RegExp) => { let s = ""; while (i < cs.length && re.test(cs[i])) s += cs[i++]; return s.toLowerCase(); };
  // \ の後ろを読む。\n \t のほか、\x41 (16 進) と \033 (8 進) も本物と同じ
  const escaped = (): string => {
    const e = cs[i++] ?? "", plain: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v", e: "\x1b" };
    let d = "";
    if (e === "x") while (/[0-9a-fA-F]/.test(cs[i] ?? "")) d += cs[i++];
    else if (e === "u" || e === "U") for (const n = e === "u" ? 4 : 8; d.length < n && /[0-9a-fA-F]/.test(cs[i] ?? "");) d += cs[i++];
    else if (/[0-7]/.test(e)) for (d = e; d.length < 3 && /[0-7]/.test(cs[i] ?? "");) d += cs[i++];
    else return plain[e] ?? e;
    const v = parseInt(d, /[0-7]/.test(e) ? 8 : 16);
    if (/[uU]/.test(e) && d.length === (e === "u" ? 4 : 8) && v <= 0x10ffff && !(v >= 0xd800 && v < 0xe000)) return String.fromCodePoint(v);
    if (/[uU]/.test(e) || !(v <= 0x7f)) throw new ParseError(`「\\${e}${/[0-7]/.test(e) ? d.slice(1) : d}」は使えません (文字の番号は、\\x7f まで。日本語などは、そのまま書けます)`, line);
    return String.fromCharCode(v);
  };
  while (i < cs.length) {
    const c = cs[i];
    if (c === "\n") { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === "/" && cs[i + 1] === "/") { while (i < cs.length && cs[i] !== "\n") i++; continue; }
    if (c === '"') {
      let s = "";
      i++;
      while (i < cs.length && cs[i] !== '"') {
        if (cs[i] === "\n") throw new ParseError("文字列が閉じていません", line);
        if (cs[i] === "\\") {
          i++;
          s += escaped();
        } else s += cs[i++];
      }
      if (i >= cs.length) throw new ParseError("文字列が閉じていません", line);
      i++;
      toks.push({ t: "str", v: s, line });
      continue;
    }
    if (c === "'") {
      i++;
      let value = "";
      if (i < cs.length && cs[i] === "\\") {
        i++;
        value = escaped();
      } else if (i < cs.length) value = cs[i++];
      if (cs[i] !== "'" || Array.from(value).length !== 1 || value.codePointAt(0)! > 0x7f) {
        throw new ParseError("char リテラルはASCII文字1つで書いてください", line);
      }
      i++;
      toks.push({ t: "char", v: value, line });
      continue;
    }
    if (c === "0" && (cs[i + 1] === "x" || cs[i + 1] === "X") && /[0-9a-fA-F]/.test(cs[i + 2] ?? "")) {
      i += 2;
      let h = "";
      while (i < cs.length && /[0-9a-fA-F']/.test(cs[i])) { if (cs[i] !== "'") h += cs[i]; i++; }
      toks.push({ t: "int", v: BigInt("0x" + h).toString(), line, suf: suffix(/[uUlL]/), hex: true });
      continue;
    }
    if (c === "0" && (cs[i + 1] === "b" || cs[i + 1] === "B") && /[01]/.test(cs[i + 2] ?? "")) {
      i += 2;
      let h = "";
      while (i < cs.length && /[01']/.test(cs[i])) { if (cs[i] !== "'") h += cs[i]; i++; }
      toks.push({ t: "int", v: BigInt("0b" + h).toString(), line, suf: suffix(/[uUlL]/) });
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(cs[i + 1] ?? "") && !/[\p{L}\p{N}_\])]/u.test(cs[i - 1] ?? ""))) {
      let s = "";
      const digits = () => { while (i < cs.length && (/[0-9]/.test(cs[i]) || (cs[i] === "'" && /[0-9]/.test(cs[i + 1] ?? "")))) { if (cs[i] !== "'") s += cs[i]; i++; } };
      digits();
      let isD = false;
      const rest = cs.slice(i + 1, i + 5).join(""); // 「2.」のように、小数点で終わってもよい
      if (cs[i] === "." && (/^[0-9]/.test(rest) || /^([eE][+-]?[0-9]|[fFlL](?![\p{L}\p{N}_])|(?![\p{L}_.]))/u.test(rest))) { isD = true; s = (s || "0") + cs[i++]; digits(); }
      if (/[eE]/.test(cs[i] ?? "") && /^[+-]?[0-9]/.test((cs[i + 1] ?? "") + (cs[i + 2] ?? ""))) {
        isD = true;
        s += cs[i++];
        if (/[+-]/.test(cs[i])) s += cs[i++];
        digits();
      }
      const suf = suffix(isD ? /[fFlL]/ : /[uUlLfF]/);
      if (isD || suf === "f") toks.push({ t: "dbl", v: s, line, suf });
      else if (/^0[0-9]/.test(s)) { // 0 から始まる整数は 8 進数 (017 は 15)
        if (/[89]/.test(s)) throw new ParseError(`「${s}」は使えません。0 から始まる整数は 8 進数になるので、8 と 9 は使えません。前の 0 を取ってください`, line);
        toks.push({ t: "int", v: BigInt(`0o${s}`).toString(), line, suf });
      } else toks.push({ t: "int", v: s, line, suf });
      continue;
    }
    if (isNameStart(c)) {
      const at = i;
      let name = "";
      while (i < cs.length && isNameChar(cs[i])) name += cs[i++];
      for (let j = i, more = ""; cs[j] === ":" && cs[j + 1] === ":" && isNameStart(cs[j + 2] ?? ""); ) { // クラスの中のクラス Outer::Inner#id
        more += "::";
        for (j += 2; j < cs.length && isNameChar(cs[j]); j++) more += cs[j];
        if (cs[j] === "#") { name += more; i = j; break; }
      }
      if (cs[i] === "#") {
        i++;
        let id = "";
        while (i < cs.length && isIdChar(cs[i])) id += cs[i++];
        if (!id) throw new ParseError(`「${name}#」の後にIDがありません`, line);
        toks.push({ t: "ref", v: name, id, line, at });
      } else toks.push({ t: "id", v: name, line, at });
      continue;
    }
    const three = c + (cs[i + 1] ?? "") + (cs[i + 2] ?? "");
    if (SYM3.includes(three)) { toks.push({ t: "sym", v: three, line }); i += 3; continue; }
    const two = c + (cs[i + 1] ?? "");
    if (SYM2.includes(two)) { toks.push({ t: "sym", v: two, line }); i += 2; continue; }
    if (SYM1.includes(c)) { toks.push({ t: "sym", v: c, line }); i++; continue; }
    throw new ParseError(`使えない文字です: ${c}`, line);
  }
  toks.push({ t: "eof", v: "", line });
  return toks;
}

const KEYWORDS = new Set([
  "struct", "class", "union", "goto", "label", "conv", "explicit", "concept", "enum", "global", "func", "private", "virtual", "override", "static", "auto", "using", "main", "cpu", "gpu", "on", "var", "if", "else", "switch", "case", "default", "while", "do", "try", "catch", "throw", "defer", "assert", "cast", "sizeof", "raw_cpp", "raw_cpp_expr", "raw_cpp_top", "cpp_include", "comment", "lambda", "unique_ptr", "shared_ptr", "namespace", "template", "operator", "repeat", "for", "forever",
  "break", "continue", "return", "wait_frame", "true", "false", "and", "or", "not",
  "idiv", "len", "append", "list_erase", "list_clear", "list_resize", "print", "costume", "ref", "const", "list", "array", "dict", "int", "unsigned", "double", "bool", "char", "string", "bytes", "nullptr",
  "short", "ushort", "uchar", "schar", "set", "uset", "mset", "set_desc", "mset_desc", "dict_desc", "udict", "deque", "queue", "stack", "pqueue", "pqueue_min", "pair", "tuple", "optional", "carray", "cptr", "weak_ptr", "raw", "rawx", "iterof", "citerof", "fn", "tget", "scope", "bind", "friend", "init", "dynamic_cast", "reinterpret_cast", "const_cast", "new_arr", "delete_arr", "catch",
  "float", "long", "ulong", "cref", "rref", "forward", "fwdx", "dauto", "function", "void", "new", "delete", "make_unique", "make_shared", "super", "abstract", "protected", "print_inline",
]);

export function parse(src: string): Program {
  const toks = lex(src);
  const structIds = new Set<string>();
  for (let i = 0; i + 1 < toks.length; i++) {
    if (toks[i].t === "id" && ["struct", "class", "union"].includes(toks[i].v) && toks[i + 1].t === "ref") {
      structIds.add(toks[i + 1].id!);
    }
  }
  // 標準ライブラリのクラス (std_ で始まる ID)。使われている分だけ、あとで定義を足す
  const stdUsed = new Set<string>();
  for (const t of toks) if (t.t === "ref" && t.id!.startsWith("std_") && Object.hasOwn(STD_CLASSES, t.id!.slice(4))) { stdUsed.add(t.id!.slice(4)); structIds.add(t.id!); }
  const tparamIds = new Set<string>(), nparamIds = new Set<string>(); // 型の引数 / 数の引数 (int N#id)
  for (let i = 0; i < toks.length; i++) if (toks[i].t === "id" && ((toks[i].v === "template" && toks[i + 1]?.v === "<") || (toks[i].v === "concept" && toks[i + 1]?.t === "ref"))) for (let j = i + (toks[i].v === "concept" ? 3 : 2); toks[j] && toks[j].v !== ">"; j++) if (toks[j].t === "ref") (toks[j - 1].v === "int" ? nparamIds : tparamIds).add(toks[j].id!);
  const enumIds = new Set<string>();
  for (let i = 0; i + 1 < toks.length; i++) if (toks[i].v === "enum" && toks[i + 1].t === "ref") enumIds.add(toks[i + 1].id!);
  let p = 0;
  const typeAliases = new Map<string, Type>();
  const peek = () => toks[p];
  const next = () => toks[p++];
  const sameLine = () => p === 0 || peek().line === toks[p - 1].line; // 次の行の先頭は、新しい文として読む
  const bid = (t: Tok) => `L${t.line}`;
  const show = (t: Tok) => (t.t === "eof" ? "ファイルの終わり" : t.t === "ref" ? `${t.v}#${t.id}` : t.v);

  const isSym = (v: string) => peek().t === "sym" && peek().v === v;
  const isId = (v: string) => peek().t === "id" && peek().v === v;
  const acceptSym = (v: string) => (isSym(v) ? (next(), true) : false);
  const acceptId = (v: string) => (isId(v) ? (next(), true) : false);
  const fail = (msg: string, t: Tok = peek()): never => {
    throw new ParseError(msg, t.line);
  };
  const expectSym = (v: string) => {
    if (!isSym(v)) fail(`「${v}」が必要です (見つかったもの: ${show(peek())})`);
    return next();
  };
  const expectId = (v: string) => {
    if (!isId(v)) fail(`「${v}」が必要です (見つかったもの: ${show(peek())})`);
    return next();
  };
  const expectRef = (what: string): Tok => {
    const t = peek();
    if (t.t === "ref") return next();
    if (t.t === "id" && !KEYWORDS.has(t.v)) fail(`${what}「${t.v}」にIDがありません。「${t.v}#ID」の形で書いてください`);
    return fail(`${what}の名前#IDが必要です (見つかったもの: ${show(t)})`);
  };

  // 型を閉じる「>」。入れ子の型の「>>」は2つに分ける
  const closeType = () => {
    if (isSym(">>")) toks.splice(p, 1, { ...peek(), v: ">" }, { ...peek(), v: ">" });
    expectSym(">");
  };
  const isDots = () => isSym(".") && toks[p + 1]?.v === "." && toks[p + 2]?.v === ".";
  const acceptDots = () => (isDots() ? (next(), next(), next(), true) : false);
  const parseType = (): Type => { const t = parseType1(); return acceptDots() ? { k: "packT", pat: t } : t; }; // 「Ts#a...」
  let ctN = 0; // if constexpr の番号
  function parseCon(): Con { // "integral" <…> / Number#id <…>
    const n = next();
    if (n.t !== "ref" && n.t !== "str") fail("concept の名前が必要です", n);
    return { k: "con", name: n.v, ...(n.t === "ref" ? { id: n.id! } : {}), targs: isSym("<") ? typeArgs() : [] };
  }
  // < T#a, int N#b, ...Ts#c >
  function parseTParams(): TParam[] {
    const ps: TParam[] = [];
    expectSym("<");
    do {
      const pack = acceptDots() || undefined, int = acceptId("int") || undefined, r = expectRef("型引数");
      ps.push({ id: r.id!, nm: r.v, int, ...(pack ? { pack } : {}) });
    } while (acceptSym(","));
    expectSym(">");
    return ps;
  }
  function parseType1(): Type {
    const t = peek();
    if (t.t === "ref") {
      next();
      if (typeAliases.has(t.id!)) return { ...typeAliases.get(t.id!)!, alias: t.v };
      if (tparamIds.has(t.id!) || nparamIds.has(t.id!)) return { k: "tparam", id: t.id!, nm: t.v };
      if (enumIds.has(t.id!)) return { k: "enum", id: t.id!, nm: t.v };
      return { k: "struct", id: t.id!, nm: t.v, ...(isSym("<") && sameLine() ? { args: typeArgs() } : {}) };
    }
    if (t.t === "int") { next(); return { k: "num", value: Number(t.v) }; } // template に渡す数
    if (t.t !== "id") return fail(`型が必要です (見つかったもの: ${show(t)})`);
    next();
    switch (t.v) {
      case "int": case "long": case "ulong": case "float": case "double": case "bool": case "char": case "string": case "bytes": case "short": case "ushort": case "uchar": case "schar": case "auto": case "nullopt":
        return { k: t.v };
      case "dauto": return { k: "auto", dt: true };
      case "raw": { // raw "std::variant" <int, string>
        const n = next();
        if (n.t !== "str") fail("raw の後には、C++ の型の名前が必要です", n);
        return { k: "raw", name: n.v, ...(isSym("<") ? { args: typeArgs() } : {}) };
      }
      case "pair": case "tuple": {
        const as = typeArgs();
        if (t.v === "pair" && as.length !== 2) fail("pair には型を2つ書いてください", t);
        return t.v === "pair" ? { k: "pair", a: as[0], b: as[1] } : { k: "tuple", items: as };
      }
      case "set": case "uset": case "mset": case "set_desc": case "mset_desc": case "deque": case "queue": case "stack": case "pqueue": case "pqueue_min": case "optional": case "cptr": case "weak_ptr": case "iterof": case "citerof": {
        const [elem, more, extra] = typeArgs(), ordered = ["set", "uset", "mset", "pqueue"].includes(t.v); // set<P, 並べ方>
        if (!elem || extra || (more && !ordered)) fail(`${t.v} には型を1つ書いてください`, t);
        const by = more ? { by: more } : {};
        switch (t.v) {
          case "deque": return { k: "list", elem, deque: true };
          case "queue": case "stack": return { k: "queue", elem, kind: t.v };
          case "pqueue": return { k: "queue", elem, kind: "pq", ...by };
          case "pqueue_min": return { k: "queue", elem, kind: "pqmin" };
          case "optional": return { k: "opt", elem };
          case "cptr": return { k: "ptr", elem, const: true };
          case "weak_ptr": return { k: "ptr", elem, smart: "weak" };
          case "iterof": return { k: "iter", of: elem };
          case "citerof": return { k: "iter", of: elem, const: true };
          default: return { k: "set", elem, ...(t.v === "uset" ? { hash: true } : t.v.startsWith("mset") ? { multi: true } : {}), ...(t.v.endsWith("_desc") ? { desc: true } : {}), ...by };
        }
      }
      case "unsigned":
        acceptId("int");
        return { k: "uint" };
      case "list": {
        expectSym("<");
        const elem = parseType();
        closeType();
        return { k: "list", elem };
      }
      case "array": case "carray": {
        expectSym("<");
        const elem = parseType();
        expectSym(",");
        const n = next();
        const c = t.v === "carray" ? { c: true } : {};
        if (n.t === "str") { closeType(); return { k: "array", elem, size: 0, sizeId: "*", sizeNm: n.v, ...c }; } // "R#a * C#b"
        if (n.t === "ref" && nparamIds.has(n.id!)) { closeType(); return { k: "array", elem, size: 0, sizeId: n.id!, sizeNm: n.v, ...c }; }
        if (n.t !== "int" || !Number.isInteger(Number(n.v)) || Number(n.v) < 1) fail("array の大きさは 1 以上の整数で書いてください", n);
        closeType();
        return { k: "array", elem, size: Number(n.v), ...c };
      }
      case "dict": case "udict": case "dict_desc": {
        expectSym("<");
        const key = parseType();
        expectSym(",");
        const value = parseType(), by = acceptSym(",") ? { by: parseType() } : {};
        closeType();
        return { k: "dict", key, value, ...by, ...(t.v === "udict" ? { hash: true } : t.v === "dict_desc" ? { desc: true } : {}) };
      }
      case "ptr": case "unique_ptr": case "shared_ptr": {
        expectSym("<");
        const elem = parseType();
        closeType();
        return t.v === "ptr" ? { k: "ptr", elem } : { k: "ptr", elem, smart: t.v === "unique_ptr" ? "unique" : "shared" };
      }
      case "ref": case "cref": case "rref": {
        expectSym("<");
        const c = acceptId("const");
        const elem = parseType();
        closeType();
        if (t.v === "rref") return { k: "ref", elem, rv: true, ...(c ? { const: true } : {}) };
        return t.v === "ref" ? { k: "ref", elem } : { k: "ref", elem, const: true };
      }
      case "function": {
        expectSym("<");
        const ret = acceptId("void") ? undefined : parseType();
        expectSym("(");
        const params: Type[] = [];
        if (!isSym(")")) { do { params.push(parseType()); } while (acceptSym(",")); }
        expectSym(")");
        closeType();
        return { k: "func", params, ret };
      }
    }
    return fail(`未知の型です: ${t.v}`, t);
  }

  function typeArgs(): Type[] { // <int, string>
    expectSym("<");
    const as: Type[] = [];
    if (!isSym(">") && !isSym(">>")) { do { as.push(parseType()); } while (acceptSym(",")); }
    closeType();
    return as;
  }

  // ---- 式 ----
  const op = (o: string, args: Expr[], t: Tok): Expr => ({ k: "op", op: o, args, bid: bid(t) });
  const COMPOUND: Record<string, string> = {
    "+=": "add", "-=": "sub", "*=": "mul", "/=": "div", "%=": "mod",
    "&=": "bitAnd", "|=": "bitOr", "^=": "bitXor", "<<=": "shl", ">>=": "shr",
  };

  function parseExpr(): Expr {
    const c = parseCond(), t = peek();
    if (t.t !== "sym" || (t.v !== "=" && !COMPOUND[t.v]) || !sameLine()) return c;
    next();
    return { k: "asg", target: c, value: parseExpr(), op: COMPOUND[t.v], bid: bid(t) };
  }
  function parseCond(): Expr {
    const c = parseLogicalOr();
    if (!isSym("?")) return c;
    const t = next();
    const a = parseExpr();
    expectSym(":");
    return op("cond", [c, a, parseExpr()], t);
  }
  function parseLogicalOr(): Expr {
    let l = parseLogicalAnd();
    while (isSym("||") || isId("or")) { const t = next(); l = op("or", [l, parseLogicalAnd()], t); }
    return l;
  }
  function parseLogicalAnd(): Expr {
    let l = parseBitOr();
    while (isSym("&&") || isId("and")) { const t = next(); l = op("and", [l, parseBitOr()], t); }
    return l;
  }
  function parseBitOr(): Expr {
    let l = parseBitXor();
    while (isSym("|")) { const t = next(); l = op("bitOr", [l, parseBitXor()], t); }
    return l;
  }
  function parseBitXor(): Expr {
    let l = parseBitAnd();
    while (isSym("^")) { const t = next(); l = op("bitXor", [l, parseBitAnd()], t); }
    return l;
  }
  function parseBitAnd(): Expr {
    let l = parseEquality();
    while (isSym("&") && sameLine()) { const t = next(); l = op("bitAnd", [l, parseEquality()], t); }
    return l;
  }
  function parseEquality(): Expr {
    let l = parseRelational();
    const names: Record<string, string> = { "==": "eq", "!=": "ne" };
    while (peek().t === "sym" && names[peek().v]) {
      const t = next();
      l = op(names[t.v], [l, parseRelational()], t);
    }
    return l;
  }
  function parseThree(): Expr { // a <=> b
    let l = parseShift();
    while (isSym("<=>")) { const t = next(); l = op("cmp", [l, parseShift()], t); }
    return l;
  }
  function parseRelational(): Expr {
    let l = parseThree();
    const names: Record<string, string> = { "<": "lt", "<=": "le", ">": "gt", ">=": "ge" };
    while (peek().t === "sym" && names[peek().v]) {
      const t = next();
      l = op(names[t.v], [l, parseThree()], t);
    }
    return l;
  }
  function parseShift(): Expr {
    let l = parseAdd();
    while (isSym("<<") || isSym(">>")) { const t = next(); l = op(t.v === "<<" ? "shl" : "shr", [l, parseAdd()], t); }
    return l;
  }
  function parseAdd(): Expr {
    let l = parseMul();
    while (isSym("+") || isSym("-")) { const t = next(); l = op(t.v === "+" ? "add" : "sub", [l, parseMul()], t); }
    return l;
  }
  function parseMul(): Expr {
    let l = parseUnary();
    for (;;) {
      const t = peek();
      if (t.t === "sym" && (t.v === "*" || t.v === "/" || t.v === "%")) {
        // A leading * on a new line may start a dereference assignment statement.
        if (t.v === "*" && t.line > toks[p - 1].line) return l;
        next();
        l = op(t.v === "*" ? "mul" : t.v === "/" ? "div" : "mod", [l, parseUnary()], t);
      } else if (t.t === "id" && t.v === "idiv") {
        next();
        l = op("idiv", [l, parseUnary()], t);
      } else return l;
    }
  }
  function parseUnary(): Expr {
    const t = peek();
    if (isSym("!") || isId("not")) {
      const t = next();
      return op("not", [parseUnary()], t);
    }
    if (isSym("~")) {
      const t = next();
      return op("bitNot", [parseUnary()], t);
    }
    if (isSym("++") || isSym("--")) {
      const t = next();
      return { k: "incdec", op: t.v as "++" | "--", prefix: true, of: parseUnary(), bid: bid(t) };
    }
    if (isSym("-")) {
      const t = next();
      const e = parseUnary();
      if (e.k === "lit" && typeof e.value === "number" && ["int", "long", "float", "double"].includes(e.type.k)) {
        return { ...e, value: -e.value, ...(e.big ? { big: `-${e.big}` } : {}) };
      }
      return op("neg", [e], t);
    }
    if (isSym("&")) {
      const t = next();
      return { k: "addr", of: parseUnary(), bid: bid(t) };
    }
    if (isSym("*")) {
      const t = next();
      return { k: "deref", of: parseUnary(), bid: bid(t) };
    }
    if (isSym("+")) { const t = next(), of = parseUnary(); return of.k === "lit" ? of : op("add", [{ k: "lit", type: { k: "int" }, value: 0 } as Expr, of], t); } // +c は int になる
    return parsePostfix();
  }
  const parseItem = (): Expr => { const t = peek(), e = parseExpr(); return acceptDots() ? { k: "packE", pat: e, bid: bid(t) } : e; }; // 「args...」も書ける
  function parseArgs(): Expr[] {
    expectSym("(");
    const args: Expr[] = [];
    if (!isSym(")")) {
      do { args.push(parseItem()); } while (acceptSym(","));
    }
    expectSym(")");
    return args;
  }
  function parsePostfix(): Expr {
    let e = parsePrimary();
    for (;;) {
      const t = peek();
      if (isDots() || (!sameLine() && (isSym("[") || isSym("++") || isSym("--")))) return e;
      if (isSym("++") || isSym("--")) {
        next();
        e = { k: "incdec", op: t.v as "++" | "--", prefix: false, of: e, bid: bid(t) };
      } else if (isSym("(") && sameLine() && (["lam", "index", "call", "callv", "deref", "cond"].includes(e.k) || (e.k === "structInit" && e.ctor) || (e.k === "rawx" && !!e.args)) || (isSym("(") && sameLine() && ((e.k === "cast" && e.fwd) || (e.k === "generic" && e.name === "move")))) { // 値として得た関数をすぐ呼ぶ
        e = { k: "callv", fn: e, args: parseArgs(), bid: bid(t) };
      } else if (isSym("[")) {
        next();
        const at = parseExpr();
        expectSym("]");
        e = { k: "index", of: e, at, bid: bid(t) };
      } else if (isSym(".") || isSym("->")) {
        next();
        if (t.v === "->") e = { k: "deref", of: e, arrow: true, bid: bid(t) }; // p->x は (*p).x と同じ
        const f = peek();
        if (f.t !== "ref" && (f.t !== "id" || (KEYWORDS.has(f.v) && !sameLine()))) fail(`項目名が必要です (見つかったもの: ${show(f)})`);
        next();
        // obj.名前(引数) はメソッド呼び出し。どの関数かは型検査で決める
        if (f.t === "id" && isSym("::") && toks[p + 1].v === "<") { next(); const targs = typeArgs(); e = { k: "call", fn: ".", nm: f.v, targs, args: [e, ...parseArgs()], bid: bid(f), at: f.at }; continue; } // obj.名前<int>(引数)
        if (f.t === "ref" && isSym("::")) { // this.親クラス#id::名前(引数)
          next();
          const m = next();
          if (m.t !== "id" || !isSym("(")) fail("親クラスの関数は「親クラス::名前(引数)」の形で呼びます");
          e = { k: "call", fn: ".", nm: m.v, base: f.id, args: [e, ...parseArgs()], bid: bid(f), at: m.at };
          continue;
        }
        if (f.t === "id" && isSym("(") && sameLine()) { e = { k: "call", fn: ".", nm: f.v, args: [e, ...parseArgs()], bid: bid(f), at: f.at }; continue; }
        e = { k: "field", of: e, field: f.id ?? f.v, nm: f.v, bid: bid(f), at: f.at };
      } else return e;
    }
  }
  // 「型{ 値 }」「型(値)」の、型の後ろ
  function typeValue(type: Type, t: Tok): Expr {
    if (isSym("(")) return { k: "ctorx", type, args: parseArgs(), bid: bid(t) };
    expectSym("{");
    const items: Expr[] = [];
    if (!isSym("}")) { do { items.push(parseItem()); } while (acceptSym(",")); }
    expectSym("}");
    return { k: "arr", type, items, bid: bid(t) };
  }
  function parsePrimary(): Expr {
    const t = next();
    if (t.t === "id" && ["set", "uset", "mset", "set_desc", "mset_desc", "dict_desc", "deque", "queue", "stack", "pqueue", "pqueue_min", "pair", "tuple", "optional", "dict", "udict", "raw", "unique_ptr", "shared_ptr", "weak_ptr", "function", "iterof", "short", "ushort", "uchar", "schar", "string"].includes(t.v) && (isSym("<") || isSym("(") || isSym("{") || t.v === "raw")) {
      p--;
      return typeValue(parseType(), t);
    }
    if (t.t === "id" && t.v === "list" && isSym("<")) { // list<int>(5, 0)
      let d = 0, j = p;
      do { if (toks[j].v === "<") d++; else if (toks[j].v === ">") d--; else if (toks[j].v === ">>") d -= 2; j++; } while (d > 0 && toks[j]);
      if (toks[j]?.v === "(") { p--; return typeValue(parseType(), t); }
    }
    switch (t.t) {
      case "int": {
        const n = Number(t.v), exact = BigInt(t.v), big = !Number.isSafeInteger(n) || undefined;
        const u = !!t.suf?.includes("u") || (!!t.hex && exact >= 1n << 63n), l = !!t.suf?.includes("l");
        if (exact >= 1n << 64n) fail("整数が大きすぎます (いちばん大きいのは 18446744073709551615ULL)", t);
        if (!u && exact >= 1n << 63n) fail("long long に入らない大きさの整数です。後ろに ULL を付けてください (unsigned long long)", t);
        const kind = u ? (l || n > 0xffffffff ? "ulong" : "uint") : l ? "long" : n <= 0x7fffffff ? "int" : t.hex && n <= 0xffffffff ? "uint" : "long";
        return { k: "lit", type: { k: kind }, value: n, bid: bid(t), ...(t.hex ? { hex: true } : {}), ...(big ? { big: t.v } : {}) };
      }
      case "dbl": return { k: "lit", type: { k: t.suf?.includes("f") ? "float" : "double" }, value: Number(t.v), bid: bid(t) };
      case "char": return { k: "lit", type: { k: "char" }, value: t.v, bid: bid(t) };
      case "str": { // "a" "b" と並べると、つながる
        let v = t.v;
        while (peek().t === "str" && sameLine()) v += next().v;
        return { k: "lit", type: { k: "string" }, value: v, bid: bid(t) };
      }
      case "ref":
        if (structIds.has(t.id!) && isSym("<")) { p--; return typeValue(parseType(), t); } // Box<int>(5)
        if (typeAliases.has(t.id!) && (isSym("(") || isSym("{"))) { p--; return typeValue(parseType(), t); }
        if (tparamIds.has(t.id!) && (isSym("(") || isSym("{"))) { p--; return typeValue(parseType(), t); }
        if (isSym("(") && structIds.has(t.id!)) return { k: "structInit", id: t.id!, fields: parseArgs(), ctor: true, nm: t.v, bid: bid(t) };
        if (isSym("::") && toks[p + 1].v === "<") { // Box<int>::make<double>(x) は「::<int>::<double>」。クラスの分がなければ「::<>::<double>」
          next();
          const targs = typeArgs(), two = isSym("::") && toks[p + 1].v === "<";
          if (two) next();
          const mtargs = two ? typeArgs() : undefined;
          return { k: "call", fn: t.id!, targs: two && !targs.length ? undefined : targs, mtargs, args: parseArgs(), nm: t.v, bid: bid(t) }; } // f<int>(x)
        if (isSym("(") && sameLine()) return { k: "call", fn: t.id!, args: parseArgs(), nm: t.v, bid: bid(t) };
        if (isSym("::")) {
          next();
          const f = next();
          return { k: "sfield", id: t.id!, field: f.v, nm: t.v, bid: bid(t), at: f.at };
        }
        if (enumIds.has(t.id!) && isSym(".")) {
          next();
          return { k: "enumVal", id: t.id!, member: next().v, nm: t.v, bid: bid(t) };
        }
        if (isSym("{") && structIds.has(t.id!)) {
          next();
          const fields: Expr[] = [];
          if (!isSym("}")) { do { fields.push(parseItem()); } while (acceptSym(",")); }
          expectSym("}");
          return { k: "structInit", id: t.id!, fields, nm: t.v, bid: bid(t) };
        }
        return { k: "var", id: t.id!, nm: t.v, bid: bid(t) };
      case "sym":
        if (t.v === "(") {
          const e = parseExpr();
          expectSym(")");
          return e;
        }
        if (t.v === "{") {
          const items: Expr[] = [];
          if (!isSym("}")) { do { items.push(parseItem()); } while (acceptSym(",")); }
          expectSym("}");
          return { k: "brace", items, bid: bid(t) };
        }
        break;
      case "id":
        if (t.v === "true" || t.v === "false") return { k: "lit", type: { k: "bool" }, value: t.v === "true", bid: bid(t) };
        if (t.v === "len") {
          const args = parseArgs();
          return { k: "op", op: "len", args, bid: bid(t) };
        }
        if (t.v === "size") {
          const args = parseArgs();
          return { k: "op", op: "len", args, bid: bid(t) };
        }
        if (t.v === "list") {
          expectSym("<");
          const elem = parseType();
          closeType();
          const close = acceptSym("{") ? "}" : (expectSym("["), "]"); // list<int>{1, 2} (前の書き方 list<int>[1, 2] も読める)
          const items: Expr[] = [];
          if (!isSym(close)) { do { items.push(parseItem()); } while (acceptSym(",")); }
          expectSym(close);
          return { k: "list", elem, items, bid: bid(t) };
        }
        if (t.v === "array" && isSym("<")) {
          p--;
          const type = parseType();
          expectSym("{");
          const items: Expr[] = [];
          if (!isSym("}")) { do { items.push(parseItem()); } while (acceptSym(",")); }
          expectSym("}");
          return { k: "arr", type, items, bid: bid(t) };
        }
        if (t.v === "fwdx") { const [of] = parseArgs(); return { k: "cast", type: { k: "ref", elem: { k: "auto" }, rv: true }, of, fwd: true, dt: true, bid: bid(t) }; } // std::forward<decltype(x)>(x)
        if (t.v === "forward") { const [type] = typeArgs(), [of] = parseArgs(); return { k: "cast", type: { k: "ref", elem: type, rv: true }, of, fwd: true, bid: bid(t) }; }
        if (t.v === "new_arr") { const [type] = typeArgs(); return { k: "make", how: "arr", type, args: parseArgs(), bid: bid(t) }; }
        if (t.v === "new" || t.v === "make_unique" || t.v === "make_shared") {
          expectSym("<");
          const type = parseType();
          closeType();
          return { k: "make", how: t.v === "new" ? "new" : t.v === "make_unique" ? "unique" : "shared", type, args: parseArgs(), bid: bid(t) };
        }
        if (t.v === "con") return { ...parseCon(), bid: bid(t) };
        if (t.v === "packsize") { const r = expectRef("型引数"); return { k: "packsize", id: r.id!, nm: r.v, bid: bid(t) }; }
        if (t.v === "fold") { // fold "+" left (式, 最初の値)
          const o = next(), left = acceptId("left") || undefined;
          if (!left) expectId("right");
          const [pat, init] = parseArgs();
          return { k: "fold", op: o.v, left, pat, init, bid: bid(t) };
        }
        if (t.v === "req") { // req (a#1: T#x) { 式; ret 式 : "same_as" <T#x>; member "value_type" T#x; need 式; }
          const params = isSym("(") ? parseParamList() : [], reqs: Req[] = [];
          expectSym("{");
          while (!acceptSym("}")) {
            if (acceptId("ret")) { const e = parseExpr(); expectSym(":"); reqs.push({ e, ret: parseCon() }); }
            else if (acceptId("member")) { const n = next(); reqs.push({ member: n.v, of: parseType() }); }
            else if (acceptId("need")) reqs.push({ need: parseExpr() });
            else reqs.push({ e: parseExpr() });
            expectSym(";");
          }
          return { k: "req", params, reqs, bid: bid(t) };
        }
        if (t.v === "fn") { // fn "&" (x#1: int) -> int { ... } : 無名ラムダ
          const cap = next();
          if (cap.t !== "str") fail("fn のキャプチャ指定には文字列が必要です", cap);
          return { k: "lam", capture: cap.v, ...lambdaRest(), bid: bid(t) };
        }
        if (t.v === "tget") { // tget<0>(t)
          const [n] = typeArgs();
          if (n?.k !== "num") return fail("get< > の中は、0 から始まる番号にしてください", t);
          const as = parseArgs();
          if (as.length !== 1) return fail("get<番号>( ) の引数は1つです", t);
          return { k: "tget", i: n.value, of: as[0], bid: bid(t) };
        }
        if (t.v === "rawx") { // rawx<int> "std::rand" <型> (引数)
          const type = isSym("<") ? typeArgs()[0] : undefined;
          const n = next();
          if (n.t !== "str") fail("rawx の後には、C++ の名前が必要です", n);
          const targs = acceptSym("::") ? typeArgs() : undefined;
          return { k: "rawx", name: n.v, targs, args: isSym("(") && sameLine() ? parseArgs() : undefined, type, bid: bid(t) };
        }
        if (Object.hasOwn(ALGOS, t.v) && isSym("(")) return { k: "generic", name: t.v, args: parseArgs(), bid: bid(t) };
        if (GENERICS[t.v] && isSym("(")) return { k: "generic", name: t.v, args: parseArgs(), bid: bid(t) };
        if (BUILTINS[t.v] && isSym("(")) return { k: "builtin", name: t.v, args: parseArgs(), bid: bid(t) };
        if (t.v === "nullptr") return { k: "nullptr", bid: bid(t) };
        if (t.v === "cast" || /^(dynamic|reinterpret|const)_cast$/.test(t.v)) {
          expectSym("<");
          const type = parseType();
          closeType();
          const how = t.v === "cast" ? {} : { how: t.v.slice(0, -5) as "dynamic" };
          if (!isSym("(")) return { k: "cast", type, of: parseUnary(), ...how, bid: bid(t) }; // (double)x
          expectSym("(");
          const of = parseExpr();
          expectSym(")");
          return { k: "cast", type, of, ...how, bid: bid(t) };
        }
        if (t.v === "raw_cpp_expr") {
          expectSym("(");
          const codeTok = next();
          if (codeTok.t !== "str") fail("raw_cpp_expr には文字列リテラルが必要です", codeTok);
          expectSym(")");
          return { k: "rawCppExpr", code: codeTok.v, bid: bid(t) };
        }
        if (t.v === "sizeof") {
          expectSym("<");
          const type = parseType();
          closeType();
          return { k: "sizeof", type, bid: bid(t) };
        }
        if (!KEYWORDS.has(t.v)) fail(`「${t.v}」にIDがありません。「${t.v}#ID」の形で書いてください`, t);
        break;
    }
    return fail(`式が必要です (見つかったもの: ${show(t)})`, t);
  }

  // ---- 文 ----
  function parseBlock(): Stmt[] {
    expectSym("{");
    const ss: Stmt[] = [];
    while (!isSym("}")) {
      if (peek().t === "eof") fail("「}」が足りません");
      ss.push(parseStmt());
    }
    expectSym("}");
    return ss;
  }

  function parseDecl(): Stmt {
    const isAuto = isId("auto");
    const isConst = isId("const");
    const isStatic = isId("static");
    const t = isAuto || isConst || isStatic ? next() : expectId("var");
    const r = expectRef("変数");
    if (isAuto) {
      expectSym("=");
      const init = parseExpr();
      return { k: "decl", id: r.id!, nm: r.v, type: { k: "int" }, init, auto: true, bid: bid(t) };
    }
    expectSym(":");
    const type = parseType();
    const ctorArgs = isSym("(") && sameLine() ? parseArgs() : undefined; // 「var p#id: Player#s(100)」はコンストラクタに値を渡す
    const uninit = acceptId("uninit");
    const init = acceptSym("=") ? parseExpr() : undefined;
    if (uninit && init) fail("uninit と初期値は同時に指定できません");
    if (isConst && uninit) fail("const 変数は uninit にできません");
    return { k: "decl", id: r.id!, nm: r.v, type, init, ctorArgs, uninit, const: isConst || undefined, static: isStatic || undefined, bid: bid(t) };
  }

  // 代入 または 関数呼び出し文
  function parseSimple(): Stmt {
    const t = peek();
    const e = parseExpr();
    if (e.k === "incdec") return { k: "assign", target: e.of, op: e.op === "++" ? "add" : "sub", incdec: true, ...(e.prefix ? {} : { post: true }), value: { k: "lit", type: { k: "int" }, value: 1, bid: bid(t) }, bid: bid(t) };
    if (e.k === "asg") return { k: "assign", target: e.target, value: e.value, op: e.op, bid: bid(t) };
    if (e.k === "builtin") {
      if (BUILTINS[e.name].ret) return { k: "expr", e, bid: bid(t) };
      return { k: "builtinStmt", name: e.name, args: e.args, bid: bid(t) };
    }
    if (["generic", "structInit", "rawx", "callv", "ctorx", "fold", "index"].includes(e.k) || (e.k === "op" && (e.op === "shl" || e.op === "shr"))) return { k: "expr", e, bid: bid(t) };
    if (e.k === "call") return e.targs || e.mtargs ? { k: "expr", e, bid: bid(t) } : { k: "callStmt", fn: e.fn, args: e.args, nm: e.nm, bid: bid(t), at: e.at, ...(e.base ? { base: e.base } : {}) };
    return fail("文として書けない式です (代入か関数呼び出しだけが文になります)", t);
  }

  // ラムダの ( ) から後ろ
  function lambdaRest(): { capInit?: CapInit[]; params: Param[]; ret?: Type; inferRet: boolean; mut?: boolean; body: Stmt[] } {
    const capInit: CapInit[] = [];
    if (acceptSym("[")) { do { const ref = acceptSym("&") || undefined, r = expectRef("[ ] の変数"); expectSym("="); capInit.push({ id: r.id!, nm: r.v, e: parseExpr(), ref }); } while (acceptSym(",")); expectSym("]"); }
    const params = parseParamList();
    const mut = acceptId("mutable") || undefined;
    let ret: Type | undefined, inferRet = true;
    if (acceptSym("->")) { inferRet = false; if (!acceptId("void")) ret = parseType(); }
    return { ...(capInit.length ? { capInit } : {}), params, ret, inferRet, mut, body: parseBlock() };
  }

  function parseStmt(): Stmt {
    const t = peek();
    if (t.t === "id") {
      switch (t.v) {
        case "var": case "const": case "auto": case "static": return parseDecl();
        case "if": {
          next();
          const ct = acceptId("constexpr") ? { ct: ++ctN } : {};
          const cond = parseExpr();
          const then = parseBlock();
          let els: Stmt[] | undefined;
          if (acceptId("else")) els = isId("if") ? [parseStmt()] : parseBlock();
          return { k: "if", cond, then, else: els, ...ct, bid: bid(t) };
        }
        case "switch": {
          next();
          const value = parseExpr();
          expectSym("{");
          const cases = [];
          while (!isSym("}")) {
            if (peek().t === "eof") fail("switch の「}」が足りません");
            const label = peek();
            if (acceptId("case")) {
              const caseValue = parseExpr();
              cases.push({ value: caseValue, body: parseBlock(), bid: bid(label) });
            } else if (acceptId("default")) {
              cases.push({ body: parseBlock(), bid: bid(label) });
            } else {
              fail("switch の中には case または default が必要です");
            }
          }
          expectSym("}");
          return { k: "switch", value, cases, bid: bid(t) };
        }
        case "while": {
          next();
          const cond = parseExpr();
          return { k: "while", cond, body: parseBlock(), bid: bid(t) };
        }
        case "do": {
          next();
          const body = parseBlock();
          expectId("while");
          const cond = parseExpr();
          return { k: "doWhile", cond, body, bid: bid(t) };
        }
        case "try": {
          next();
          const body = parseBlock();
          const catches: CatchPart[] = [];
          if (!isId("catch")) expectId("catch");
          while (isId("catch")) {
            const ct = next();
            if (acceptSym("(")) { // catch (e#1: 型) / catch (...)
              if (acceptSym(".")) { expectSym("."); expectSym("."); expectSym(")"); catches.push({ body: parseBlock(), bid: bid(ct) }); continue; }
              const r = expectRef("エラー変数");
              expectSym(":");
              const type = parseType();
              expectSym(")");
              catches.push({ id: r.id!, nm: r.v, type, body: parseBlock(), bid: bid(ct) });
            } else {
              const r = expectRef("エラー変数");
              catches.push({ id: r.id!, nm: r.v, type: { k: "string" }, body: parseBlock(), bid: bid(ct) });
            }
          }
          return { k: "try", body, catches, bid: bid(t) };
        }
        case "throw": {
          next();
          const str = isId("string") && toks[p + 1].t === "str" ? (next(), true) : undefined; // throw string "文字"
          return { k: "throw", ...(str ? { raw: false } : {}), value: isSym("}") || peek().line > t.line ? undefined : parseExpr(), bid: bid(t) };
        }
        case "scope": next(); return { k: "scope", body: parseBlock(), bid: bid(t) };
        case "bind": { // bind &[a#1, b#2] = 値
          next();
          const rv = acceptId("rref") || undefined, ref = acceptSym("&") || rv;
          expectSym("[");
          const ids: { id: string; nm: string }[] = [];
          do { const r = expectRef("変数"); ids.push({ id: r.id!, nm: r.v }); } while (acceptSym(","));
          expectSym("]");
          expectSym("=");
          return { k: "bind", ids, ref, rv, value: parseExpr(), bid: bid(t) };
        }
        case "defer": {
          next();
          const body = parseBlock();
          return { k: "defer", body, bid: bid(t) };
        }
        case "lambda": {
          next();
          const r = expectRef("ラムダ名");
          const capTok = next();
          if (capTok.t !== "str") fail("lambda のキャプチャ指定には文字列が必要です", capTok);
          return { k: "lambda", id: r.id!, nm: r.v, capture: capTok.v, ...lambdaRest(), bid: bid(t) };
        }
        case "delete": case "delete_arr": {
          next();
          expectSym("(");
          const ptr = parseExpr();
          expectSym(")");
          return { k: "delete", ptr, arr: t.v === "delete_arr" || undefined, bid: bid(t) };
        }
        case "raw_cpp": {
          next();
          expectSym("(");
          const codeTok = next();
          if (codeTok.t !== "str") fail("raw_cpp には文字列リテラルが必要です", codeTok);
          expectSym(")");
          return { k: "rawCpp", code: codeTok.v, bid: bid(t) };
        }
        case "comment": {
          next();
          expectSym("(");
          const txtTok = next();
          if (txtTok.t !== "str") fail("comment には文字列リテラルが必要です", txtTok);
          expectSym(")");
          return { k: "comment", text: txtTok.v, bid: bid(t) };
        }
        case "assert": case "static_assert": {
          next();
          const cond = parseExpr();
          const msg = acceptSym(",") ? parseExpr() : undefined;
          return { k: "assert", cond, msg, ...(t.v === "static_assert" ? { st: true } : {}), bid: bid(t) };
        }
        case "repeat": {
          next();
          const count = parseExpr();
          return { k: "repeat", count, body: parseBlock(), bid: bid(t) };
        }
        case "cpu":
        case "gpu": {
          // cpu for / gpu for ... : 同じ形の for に並列実行の印を付ける
          const mode = t.v as "cpu" | "gpu";
          next();
          if (!isId("for")) fail(`${mode} の後には for が必要です`);
          const st = parseStmt();
          if (st.k !== "for" && st.k !== "forEach") fail(`${mode} は for と範囲 for にだけ付けられます`);
          return Object.assign(st, { par: mode });
        }
        case "for": {
          next();
          const copy = isSym("="); // for =[k, v] in は、写しを取り出す (auto [k, v])
          if (copy) next();
          if (acceptSym("[")) { // for [k#1, v#2] in 辞書
            const key = expectRef("キーの変数");
            expectSym(",");
            const v = expectRef("値の変数");
            expectSym("]");
            expectId("in");
            const list = parseExpr();
            return { k: "forEachKV", ...(copy ? { copy } : {}), keyId: key.id!, keyNm: key.v, id: v.id!, nm: v.v, list, body: parseBlock(), bid: bid(t) };
          }
          const rv = isId("rref") || undefined, mode = isSym("&") || rv ? "ref" as const : isSym("*") ? "ptr" as const : undefined;
          if (mode) next();
          if (peek().t === "ref" && (toks[p + 1].v === "in" || toks[p + 1].v === ":")) { // for x#id in リスト / for x#id: 型 in リスト
            const v = next();
            let vt: Type | undefined, vc: boolean | undefined;
            if (acceptSym(":")) { vc = acceptId("const") || undefined; vt = parseType(); }
            expectId("in");
            const list = parseExpr();
            return { k: "forEach", mode, rv, id: v.id!, nm: v.v, ...(vt ? { vt, vc } : {}), list, body: parseBlock(), bid: bid(t) };
          }
          if (mode) fail("& と * は「for &x#id in リスト」の形で使います");
          const init = parseDecl();
          const more: Stmt[] = [], steps: Stmt[] = [];
          while (acceptSym(",")) more.push(parseDecl());
          expectSym(";");
          const cond = parseExpr();
          expectSym(";");
          const stepTok = peek();
          if (isSym("{")) return { k: "for", init, ...(more.length ? { more } : {}), cond, step: { k: "comment", text: "" }, body: parseBlock(), bid: bid(t) }; // 増分なし
          const step = parseSimple();
          if (step.k !== "assign") fail("for の増分には代入だけ書けます", stepTok);
          while (acceptSym(",")) steps.push(parseSimple());
          return { k: "for", init, ...(more.length ? { more } : {}), cond, step, ...(steps.length ? { steps } : {}), body: parseBlock(), bid: bid(t) };
        }
        case "forever": next(); return { k: "forever", body: parseBlock(), bid: bid(t) };
        case "break": next(); return { k: "break", bid: bid(t) };
        case "continue": next(); return { k: "continue", bid: bid(t) };
        case "goto": case "label": { // goto "名前" / label "名前"
          next();
          const n = next();
          if (n.t !== "str") fail(`${t.v} の後には "名前" が必要です`, n);
          return t.v === "goto" ? { k: "goto", to: n.v, bid: bid(t) } : { k: "label", nm: n.v, bid: bid(t) };
        }
        case "wait_frame": next(); return { k: "waitFrame", bid: bid(t) };
        case "return": {
          next();
          const STMT_START = ["var", "const", "auto", "if", "switch", "while", "do", "try", "throw", "defer", "assert", "raw_cpp", "comment", "lambda", "delete", "repeat", "for", "cpu", "gpu", "forever", "break", "continue", "wait_frame", "return", "append", "print", "goto", "label"];
          const nx = peek();
          const noValue = isSym("}") || nx.line > t.line || nx.t === "eof" || (nx.t === "id" && (STMT_START.includes(nx.v) || (!!BUILTINS[nx.v] && !BUILTINS[nx.v].ret)));
          const value = noValue ? undefined : parseExpr();
          return { k: "return", value, bid: bid(t) };
        }
        case "print": case "print_inline": {
          next();
          expectSym("(");
          const value = parseExpr();
          const more: Expr[] = [];
          while (acceptSym(",")) more.push(parseExpr());
          expectSym(")");
          return { k: "print", value, ...(more.length ? { more } : {}), ...(t.v === "print_inline" ? { inline: true } : {}), bid: bid(t) };
        }
        case "list_resize": {
          next();
          expectSym("(");
          const list = parseExpr();
          expectSym(",");
          const size = parseExpr();
          expectSym(")");
          return { k: "resize", list, size, bid: bid(t) };
        }
        case "list_erase": case "list_clear": {
          next();
          expectSym("(");
          const list = parseExpr();
          if (t.v === "list_clear") { expectSym(")"); return { k: "clear", list, bid: bid(t) }; }
          expectSym(",");
          const index = parseExpr();
          expectSym(")");
          return { k: "erase", list, index, bid: bid(t) };
        }
        case "append": {
          next();
          expectSym("(");
          const list = parseExpr();
          expectSym(",");
          const value = parseExpr();
          expectSym(")");
          return { k: "append", list, value, bid: bid(t) };
        }
      }
    }
    return parseSimple();
  }

  function parseParamList(): Param[] {
    expectSym("(");
    const params: Param[] = [];
    if (!isSym(")")) {
      do {
        const isConst = acceptId("const");
        const pr = expectRef("引数");
        expectSym(":");
        const type = parseType();
        params.push({ id: pr.id!, nm: pr.v, type, def: acceptSym("=") ? parseExpr() : undefined, const: isConst || undefined });
      } while (acceptSym(","));
    }
    expectSym(")");
    return params;
  }

  // 「in Outer#id private」: クラスの中の型の、外側のクラスと見え方
  const parseIn = (): { outer?: string; private?: boolean; protected?: boolean } => {
    if (!acceptId("in")) return {};
    const outer = expectRef("外側のクラス").id!;
    return { outer, ...(acceptId("private") ? { private: true } : acceptId("protected") ? { protected: true } : {}) };
  };
  const innerUsings: { outer: string; u: NonNullable<StructDef["usings"]>[number] }[] = [];

  // ---- トップレベル ----
  let ns: string | undefined, tparams: TParam[] | undefined, opSym: string | undefined, req: Expr | undefined; // 次の func / global に付く修飾
  const prog: Program = { structs: [], globals: [], funcs: [], handlers: [], costumes: [], sounds: [] };
  while (peek().t !== "eof") {
    const t = peek();
    if (t.t !== "id") fail(`struct / global / func / main / costume / sound / on のどれかが必要です (見つかったもの: ${show(t)})`);
    next();
    switch (t.v) {
      case "main":
        prog.handlers.push({ event: "main", body: parseBlock(), bid: bid(t) });
        break;
      case "enum": {
        const name = next();
        if (name.t !== "ref") fail("enum の名前#IDが必要です", name);
        const where = parseIn();
        expectSym("{");
        const members: string[] = [], values: (number | null)[] = [];
        while (!isSym("}")) {
          const m = next();
          if (m.t !== "id") fail("enum の値の名前が必要です", m);
          members.push(m.v);
          let v: number | null = null;
          if (acceptSym("=")) { const neg = acceptSym("-"), n = next(); if (n.t !== "int") fail("enum の = の後ろは、整数にしてください", n); v = neg ? -Number(n.v) : Number(n.v); }
          values.push(v);
          if (!isSym("}")) expectSym(",");
        }
        next();
        (prog.enums ??= []).push({ id: name.id!, nm: name.v, members, ...(values.some((v) => v !== null) ? { values } : {}), ...where, bid: bid(t) });
        break;
      }
      case "cpp_include": {
        expectSym("(");
        const hTok = next();
        if (hTok.t !== "str") fail("cpp_include には文字列リテラルが必要です", hTok);
        expectSym(")");
        (prog.cppIncludes ??= []).push(hTok.v);
        break;
      }
      case "namespace": { // 次の func / global / const が、この namespace に入る
        const nTok = next();
        if (nTok.t !== "id") fail("namespace の名前が必要です", nTok);
        ns = nTok.v;
        break;
      }
      case "template": { // template <T#id, U#id> func ...
        tparams = parseTParams();
        while (acceptId("bound")) { const r = expectRef("型引数"), con = parseCon(); const tp = tparams.find((x) => x.id === r.id); if (tp) tp.con = con; } // bound T#a "integral"
        if (acceptId("requires")) { expectSym("("); req = parseExpr(); expectSym(")"); }
        break;
      }
      case "concept": { // concept Number#id <T#a> = 条件
        const r = expectRef("concept"), ps = parseTParams();
        expectSym("=");
        (prog.concepts ??= []).push({ id: r.id!, nm: r.v, tparams: ps, e: parseExpr(), bid: bid(t) });
        break;
      }
      case "operator": { // operator "+" func 名前#ID(...)
        const opTok = next();
        if (opTok.t !== "str") fail("operator の記号が必要です", opTok);
        opSym = opTok.v;
        break;
      }
      case "raw_cpp_top": {
        expectSym("(");
        const cTok = next();
        if (cTok.t !== "str") fail("raw_cpp_top には文字列リテラルが必要です", cTok);
        expectSym(")");
        (prog.cppTop ??= []).push(cTok.v);
        break;
      }
      case "using": {
        const r = expectRef("型エイリアス");
        expectSym("=");
        const ut = parseType();
        typeAliases.set(r.id!, ut);
        const { outer, ...acc } = parseIn();
        if (outer) innerUsings.push({ outer, u: { nm: r.v.replace(/^.*::/, ""), type: ut, ...acc, bid: bid(t) } });
        else (prog.usings ??= []).push({ nm: r.v, type: ut, bid: bid(t) });
        break;
      }
      case "const": {
        const r = expectRef("定数");
        expectSym(":");
        const type = parseType();
        expectSym("=");
        const init = parseExpr();
        prog.globals.push({ id: r.id!, nm: r.v, type, init, const: true, ns, bid: bid(t) });
        ns = undefined;
        break;
      }
      case "struct":
      case "union":
      case "class": {
        const isClass = t.v === "class";
        const r = expectRef(isClass ? "クラス" : "構造体");
        const where = parseIn();
        const bases: { type: Type; virtual?: boolean }[] = [], friends: string[] = [];
        if (acceptSym(":")) {
          do {
            const v = acceptId("virtual") || undefined;
            if (peek().t !== "ref") expectRef("継承元");
            bases.push({ type: parseType(), virtual: v });
          } while (acceptSym(","));
        }
        expectSym("{");
        const fields: FieldDef[] = [];
        let un: string | undefined, unN = 0; // 名前のない union { } の中
        while (!isSym("}") || un) {
          if (un && acceptSym("}")) { un = undefined; if (!acceptSym(";")) acceptSym(","); continue; }
          if (!un && isId("union") && toks[p + 1].v === "{") { next(); next(); un = `u${unN++}`; continue; }
          if (acceptId("friend")) { friends.push(expectRef("friend").id!); if (!acceptSym(";")) acceptSym(","); continue; }
          let priv = false;
          let prot = false;
          let isStatic = false;
          let cst = false;
          let mut = false;
          while (isId("private") || isId("protected") || isId("static") || isId("const") || isId("mutable")) {
            if (acceptId("const")) cst = true;
            if (acceptId("mutable")) mut = true;
            if (isId("private")) { priv = true; next(); }
            if (isId("protected")) { prot = true; next(); }
            if (isId("static")) { isStatic = true; next(); }
          }
          const f = expectRef("項目");
          expectSym(":");
          const type = parseType();
          const init = acceptSym("=") ? parseExpr() : undefined;
          fields.push({ id: f.id!, nm: f.v, type, init, const: cst || undefined, mut: mut || undefined, private: priv || undefined, protected: prot || undefined, static: isStatic || undefined, un });
          if (!acceptSym(";")) acceptSym(",");
        }
        expectSym("}");
        const d: StructDef = { id: r.id!, nm: r.v, fields, bases: bases.length ? bases : undefined, friends: friends.length ? friends : undefined, tparams, isClass: isClass || undefined, union: t.v === "union" || undefined, ...where, req, bid: bid(t) };
        tparams = req = undefined;
        prog.structs.push(d);
        break;
      }
      case "global": {
        const r = expectRef("変数");
        expectSym(":");
        const auto = acceptId("auto"); // 型は最初の値から決める
        const type: Type = auto ? { k: "int" } : parseType();
        const init = acceptSym("=") ? parseExpr() : undefined;
        const d: GlobalDef = { id: r.id!, nm: r.v, type, init, ns, auto: auto || undefined, bid: bid(t) };
        ns = undefined;
        prog.globals.push(d);
        break;
      }
      case "private": case "protected": case "virtual": case "override": case "static": case "explicit": case "conv": case "noexcept": case "onlv": case "onrv": case "func": {
        const mods = new Set<string>();
        if (t.v !== "func") {
          mods.add(t.v);
          while (["private", "protected", "virtual", "override", "static", "explicit", "conv", "noexcept", "onlv", "onrv"].some(isId)) mods.add(next().v);
          expectId("func");
        }
        const r = expectRef("関数");
        const params = parseParamList();
        // コンストラクタの「: 親クラス(値), 項目(値)」。super(値) は、1つ目の親クラスに渡す前の書き方
        let inits: FuncDef["inits"];
        if (isId("super")) { const st = next(); inits = [{ args: parseArgs(), bid: bid(st) }]; }
        if (acceptId("init")) {
          expectSym("[");
          inits = [];
          while (!isSym("]")) {
            const b = peek();
            if (b.t === "ref") { const type = parseType(); inits.push({ base: type, args: parseArgs(), bid: bid(b) }); }
            else {
              next();
              if (acceptSym("{")) { // 名前{値, 値}
                const args: Expr[] = [];
                if (!isSym("}")) { do { args.push(parseItem()); } while (acceptSym(",")); }
                expectSym("}");
                inits.push({ field: b.v, args, br: true, bid: bid(b) });
              } else inits.push({ field: b.v, args: parseArgs(), bid: bid(b) });
            }
            if (!isSym("]")) expectSym(",");
          }
          next();
        }
        const ret0 = acceptSym("->") ? parseType() : undefined, abstract = acceptId("abstract");
        const auto = acceptId("default") ? "default" as const : acceptId("delete") ? "delete" as const : undefined;
        // 「auto operator<=>(…) = default」の型は、C++ が決める
        const retAuto = (ret0?.k === "auto" && !auto) || undefined, ret: Type | undefined = ret0?.k === "auto" ? (auto ? { k: "raw", name: "auto" } : undefined) : ret0;
        const d: FuncDef = { id: r.id!, nm: r.v, params, ret, auto, body: abstract || auto ? [] : parseBlock(), bid: bid(t), inits, abstract: abstract || undefined, ns, tparams, op: opSym, req, retAuto };
        if (retAuto && (ret0 as { dt?: boolean }).dt) d.dauto = true;
        if (mods.delete("onlv")) d.refq = "&";
        if (mods.delete("onrv")) d.refq = "&&";
        for (const m of mods) (d as unknown as Record<string, unknown>)[m] = true;
        ns = tparams = opSym = req = undefined;
        prog.funcs.push(d);
        break;
      }
      case "costume": { // costume 名前#ID "ファイル.png" [ref x y] [hit "グループ" rect x y 幅 高さ | hit "グループ" circle x y 半径]...
        const r = expectRef("コスチューム");
        const label = acceptId("name") ? next().v : r.v; // costume _#c1 name "画像 1" "x.png": 名前に使えない文字があるとき
        const ps = peek();
        if (ps.t !== "str") fail('コスチュームのファイル名が必要です (例: costume ship#c1 "ship.png")');
        next();
        const num = (): number => {
          const neg = acceptSym("-");
          const nt = next();
          if (nt.t !== "int" && nt.t !== "dbl") fail("コスチュームの座標には数が必要です", nt);
          return neg ? -Number(nt.v) : Number(nt.v);
        };
        let ref: { x: number; y: number } | undefined;
        if (acceptId("ref")) {
          const x = num();
          ref = { x, y: num() };
        }
        const hits: HitShape[] = [];
        while (acceptId("hit")) {
          const g = next();
          if (g.t !== "str") fail('ヒットボックスのグループ名が必要です (例: hit "体" rect 0 0 32 32)', g);
          const circle = acceptId("circle");
          if (!circle && !acceptId("rect")) fail("ヒットボックスの形は rect か circle です");
          hits.push({ group: g.v, circle, v: Array.from({ length: circle ? 3 : 4 }, num) });
        }
        prog.costumes.push({ id: r.id!, nm: label, path: ps.v, ref, hits, bid: bid(t) });
        break;
      }
      case "sound": { // sound 名前#ID "ファイル.wav"  /  sound _#s1 name "音 1" "x.wav"
        const r = expectRef("音");
        const label = acceptId("name") ? next().v : r.v;
        const ps = next();
        if (ps.t !== "str") fail('音のファイル名が必要です (例: sound pop#s1 "pop.wav")', ps);
        prog.sounds.push({ id: r.id!, nm: label, path: ps.v, bid: bid(t) });
        break;
      }
      case "stage": { // stage 幅 高さ ["名前"] [full] [fps 数]
        const size = (): number => {
          const n = next(), v = Number(n.v);
          if (n.t !== "int" || v < 1 || v > 8192) fail("画面の幅と高さは 1〜8192 の整数にしてください", n);
          return v;
        };
        const w = size(), h = size();
        const title = peek().t === "str" ? next().v : undefined;
        prog.stage = { w, h, title, full: acceptId("full") };
        if (acceptId("fps")) {
          const n = next(), v = Number(n.v);
          if (n.t !== "int" || v < 0 || v > 1000) fail("fps は 1〜1000 の整数にしてください (0 なら上限なし)", n);
          prog.stage.fps = v;
        }
        break;
      }
      case "on": {
        const ev = peek();
        if (!(ev.t === "id" && ev.v === "flag")) fail("イベントは現在 flag だけです");
        next();
        const d: Handler = { event: "flag", body: parseBlock(), bid: bid(t) };
        prog.handlers.push(d);
        break;
      }
      default:
        fail(`struct / global / func / main / costume / sound / on のどれかが必要です (見つかったもの: ${t.v})`, t);
    }
  }
  // メソッドと static の関数が、どのクラスのものか
  for (const f of prog.funcs) {
    const th = f.params[0]?.nm === "this" ? f.params[0].type : undefined;
    if (th?.k === "ref" && th.elem.k === "struct") f.owner = th.elem.id;
    else if (f.static) f.owner = prog.structs.filter((s) => f.nm.startsWith(`${s.nm}__`)).sort((a, b) => b.nm.length - a.nm.length)[0]?.id;
  }
  for (const { outer, u } of innerUsings) { const s = prog.structs.find((x) => x.id === outer); if (s) (s.usings ??= []).push(u); }
  const lib = stdDefs(stdUsed);
  prog.structs.unshift(...lib.structs);
  prog.funcs.unshift(...lib.funcs);
  return prog;
}
