// ブロックのインライン入力欄向けの予測変換 (オートコンプリート) 候補生成。
import { OPERATOR_DEFS, type Blk, type Part } from "./model.ts";
import { stdArrayText } from "./typesyntax.ts";
import { DEFS, GENERIC_BLOCKS, HIDDEN_DEFS } from "./defs.ts";
import type { Workspace } from "./edit.ts";
import { CONCEPT_NAMES, conceptArity } from "../../src/concepts.ts";
import { BUILTINS } from "../../src/builtins.ts";
import { methodsOf } from "../../src/methods.ts";
import { T } from "../../src/types.ts";

export interface SuggestItem {
  value: string;
  kind: "var" | "type" | "func" | "method" | "enum" | "header" | "key" | "costume" | "sound" | "file" | "color" | "kw";
  hint?: string;
  caret?: number; // 入れたあとのカーソルの位置 (後ろから何文字目か)。関数の ( ) の中へ入れるため
}

const CPP_TYPES: [string, string][] = [
  ["int", "整数"], ["double", "小数"], ["bool", "true / false"], ["string", "文字列"], ["char", "1文字"], ["void", "値なし"],
  ["list<int>", "整数のリスト"], ["list<double>", "小数のリスト"], ["list<string>", "文字列のリスト"], ["list<list<int>>", "2次元のリスト"],
  ["dict<string, int>", "辞書 (キー, 値)"], ["array<int, 10>", "長さの決まった配列"],
  ["unsigned", "0以上の整数・色"], ["long long", "大きな整数"], ["float", "小数 (軽い)"], ["size_t", "0以上の大きな整数"],
  ["int*", "ポインタ"], ["int&", "参照"], ["const string&", "変えない参照"],
  ["set<int>", "重複しない集まり"], ["queue<int>", "先に入れたものから出す"], ["stack<int>", "後に入れたものから出す"], ["deque<int>", "前にも後ろにも足せる"], ["priority_queue<int>", "大きい順に出す"],
  ["priority_queue<int, vector<int>, greater<int>>", "小さい順に出す"], ["pair<int, int>", "2つの値"], ["tuple<int, string, double>", "3つ以上の値"], ["optional<int>", "ないかもしれない値"],
  ["unordered_map<string, int>", "辞書 (並び順なし・速い)"], ["unordered_set<int>", "set (並び順なし・速い)"], ["multiset<int>", "同じ値も入る set"], ["vector<int>", "リスト (list と同じ)"], ["auto", "自動で決める"],
  ["short", "小さい整数"], ["mutable int", "const のメソッドの中でも変えられる項目"], ["uint8_t", "0〜255"], ["const char*", "C の文字列"], ["weak_ptr<int>", "shared_ptr を見るだけ"], ["ostream&", "出力先 (cout など)"], ["stringstream", "文字列に読み書き"],
  ["unique_ptr<int>", "自動で消えるポインタ"], ["shared_ptr<int>", "共有できるポインタ"], ["function<int(int)>", "関数・ラムダ"],
];

const CPP_HEADERS: string[] = [
  "algorithm", "array", "bit", "chrono", "cmath", "cstdint", "cstdio", "cstdlib",
  "filesystem", "fstream", "functional", "iomanip", "iostream", "limits", "map",
  "memory", "numeric", "optional", "queue", "random", "set", "sstream", "stack",
  "string", "thread", "tuple", "unordered_map", "unordered_set", "utility", "variant", "vector",
];

const KEY_NAMES: string[] = [
  '"Space"', '"Up"', '"Down"', '"Left"', '"Right"', '"Return"', '"Escape"', '"Left Shift"', '"Left Ctrl"',
  '"A"', '"B"', '"C"', '"D"', '"E"', '"F"', '"G"', '"H"', '"I"', '"J"', '"K"', '"L"', '"M"',
  '"N"', '"O"', '"P"', '"Q"', '"R"', '"S"', '"T"', '"U"', '"V"', '"W"', '"X"', '"Y"', '"Z"',
  '"0"', '"1"', '"2"', '"3"', '"4"', '"5"', '"6"', '"7"', '"8"', '"9"',
];

const COLOR_PRESETS: Array<[string, string]> = [
  ["0xFF0000FF", "赤"],
  ["0x00FF00FF", "緑"],
  ["0x0000FFFF", "青"],
  ["0xFFFFFFFF", "白"],
  ["0x000000FF", "黒"],
  ["0xFFFF00FF", "黄"],
  ["0x00FFFFFF", "シアン"],
  ["0xFF00FFFF", "マゼンタ"],
  ["0xFFA500FF", "オレンジ"],
  ["0x808080FF", "グレー"],
];

// 式の中で使える関数。ブロックの説明の最初の文を、そのままヒントに使う
const firstSentence = (s: string) => s.split("。")[0].slice(0, 24);
const FN_NAMES: Record<string, string> = { str_to_int: "stoi", str_to_double: "stod", is_nan: "isnan", is_inf: "isinf", is_finite: "isfinite", dict_keys: "keys", dict_values: "values" };
const FUNCTIONS: SuggestItem[] = Object.values(DEFS).filter((d) => !HIDDEN_DEFS.has(d.id) && (d.shape === "reporter" || d.shape === "bool") && (GENERIC_BLOCKS[d.id] || BUILTINS[d.id])).map((d) => {
  const n = GENERIC_BLOCKS[d.id] ? GENERIC_BLOCKS[d.id].length - 1 : BUILTINS[d.id].params.length;
  const name = FN_NAMES[d.id] ?? GENERIC_BLOCKS[d.id]?.[0] ?? d.id;
  return { value: n ? `${name}()` : name, kind: "func", hint: firstSentence(d.desc), caret: n ? 1 : 0 };
});
const EXC_TYPES: [string, string][] = [["const exception&", "標準のエラー全部"], ["string", "throw した文字列"], ["int", "throw した整数"], ["const runtime_error&", "実行中のエラー"], ["const out_of_range&", "範囲の外を使った"], ["const invalid_argument&", "おかしな値 (stoi など)"], ["const logic_error&", "プログラムの間違い"]];
// ブロックはないが、文字で打てる標準の関数・値
const MORE: [string, string][] = [["runtime_error()", "エラーを作る"], ["INT_MAX", "int のいちばん大きい値"], ["INT_MIN", "int のいちばん小さい値"], ["endl", "改行"], ["cout", "表示"], ["cin", "入力"], ["setprecision()", "小数の桁数"], ["setw()", "表示の幅"], ["fixed", "小数の桁をそろえる"], ["rand()", "0 以上の乱数"], ["toupper()", "大文字の文字コード"], ["tolower()", "小文字の文字コード"], ["isdigit()", "数字の文字か"], ["isalpha()", "英字か"],
  ["stable_sort()", "同じ値の順番を変えずに並べる"], ["count()", "範囲の中の、その値の数"], ["iota()", "0, 1, 2… と入れる"], ["none_of()", "1つも合わないか"], ["copy()", "範囲を写す"], ["back_inserter()", "最後に足していく場所"], ["upper_bound()", "その値より大きくなる最初の場所"], ["prev()", "1つ前"], ["make_optional()", "optional を作る"], ["tie()", "いくつかの変数にまとめて入れる"], ["greater<int>()", "大きい順"], ["less<int>()", "小さい順"], ["size()", "中身の数"]];
const MORE_ITEMS: SuggestItem[] = MORE.map(([value, hint]) => ({ value, hint, kind: "func", caret: value.endsWith("()") && !/>\(\)|^rand/.test(value) ? 1 : 0 }));
const EXPR_WORDS: SuggestItem[] = ([["true", "正しい"], ["false", "正しくない"], ["nullptr", "どこも指していない"]] as const).map(([value, hint]) => ({ value, kind: "kw", hint }));

const OPERATORS = ["+", "-", "*", "/", "%", "==", "!=", "<", "<=", ">", ">=", "+=", "-=", "[]", "()", "<<", ">>", "=", "++", "--", "<=>", "->"];
// ( ) の後ろに付ける言葉
const MODS: [string, string][] = [["noexcept", "エラーを投げない"], ["const noexcept", "変数を変えない・エラーを投げない"], ["noexcept override", "親の関数を変える・エラーを投げない"], ["const noexcept override", "3つとも"], ["const", "クラスの変数を変えない"], ["override", "親の関数を変える"], ["const override", "親の const の関数を変える"], ["&", "変数からだけ呼べる"], ["&&", "もう使わない値からだけ呼べる"], ["const &", "変えない・値からも呼べる"], ["& noexcept", "変数からだけ・エラーを投げない"], ["&& noexcept", "もう使わない値からだけ・エラーを投げない"]];
const AUTO_MODS: [string, string][] = [["= default", "ふつうの動きを作ってもらう"], ["= delete", "使えなくする"], ["noexcept = default", "ふつうの動き・エラーを投げない"], ["const = default", "比較の演算子を作ってもらう"]];
const CAPTURES: [string, string][] = [["&", "外の変数をそのまま使う"], ["=", "外の変数を写して使う"], ["", "外の変数は使わない"], ["this", "クラスの変数を使う"]];

const litOf = (b: Blk, name: string): string => {
  const a = b.args[name];
  return a && "lit" in a ? a.lit.trim() : "";
};

const CONCEPT_BLOCKS = /^(concept_def|if_constexpr|template_req_func|static_assert)$/;
const conceptArgs = (n: string): string => (CONCEPT_NAMES.includes(n) && conceptArity(n) === 2 ? "T, int" : "T");
export interface WorkspaceSymbols {
  vars: SuggestItem[];
  types: SuggestItem[];
  funcs: SuggestItem[];
  methods: SuggestItem[];
  enums: Record<string, string[]>;
  concepts: string[]; // 自分で作った concept
  classes: Record<string, { base: string; members: SuggestItem[] }>; // クラス・構造体の中身
}

export function collectSymbols(workspaces: Workspace[]): WorkspaceSymbols {
  const varSet = new Set<string>();
  const typeSet = new Set<string>();
  const funcSet = new Set<string>();
  const methodSet = new Set<string>();
  const concepts: string[] = [];
  const vars: SuggestItem[] = [];
  const types: SuggestItem[] = [];
  const funcs: SuggestItem[] = [];
  const methods: SuggestItem[] = [];
  const enums: Record<string, string[]> = {};
  const classes: WorkspaceSymbols["classes"] = {};

  const pushVar = (name: string, hint: string) => {
    const n = name.replace(/^[&\s]+/, "").trim();
    if (!n || varSet.has(n)) return;
    varSet.add(n);
    vars.push({ value: n, kind: "var", hint });
  };
  const pushType = (name: string, hint: string) => {
    const n = name.trim();
    if (!n || typeSet.has(n)) return;
    typeSet.add(n);
    types.push({ value: n, kind: "type", hint });
  };
  const pushFunc = (name: string, hint: string) => {
    const n = name.trim();
    if (!n || funcSet.has(n)) return;
    funcSet.add(n);
    funcs.push({ value: n, kind: "func", hint });
  };
  const pushMethod = (name: string, hint: string) => {
    const n = name.trim();
    if (!n || methodSet.has(n)) return;
    methodSet.add(n);
    methods.push({ value: n, kind: "method", hint });
  };

  const addClass = (b: Blk) => {
    const members: SuggestItem[] = [];
    const put = (x: Blk) => {
      if (x.def.startsWith("class_")) (x.bodies?.body0 ?? []).forEach(put);
      else if (x.def === "decl_array") members.push({ value: litOf(x, "name"), kind: "var", hint: `${litOf(x, "type")}[${litOf(x, "size")}]` });
      else if (x.def === "decl_std_array") members.push({ value: litOf(x, "name"), kind: "var", hint: stdArrayText(litOf(x, "type"), litOf(x, "size")) });
      else if (/^decl/.test(x.def)) members.push({ value: litOf(x, "name"), kind: "var", hint: litOf(x, "type") });
      else if (/method|virtual|_const_def$/.test(x.def)) { const ps = litOf(x, "params"); members.push({ value: `${litOf(x, "name")}()`, kind: "method", hint: `(${ps}) ${litOf(x, "ret")}`, caret: ps ? 1 : 0 }); }
    };
    (b.bodies?.body0 ?? []).forEach(put);
    classes[litOf(b, "name")] = { base: litOf(b, "base").split(",")[0].replace(/\b(public|virtual)\s+/g, "").trim(), members };
  };
  const walk = (blocks: Blk[]) => {
    for (const b of blocks) {
      switch (b.def) {
        case "decl":
        case "decl_uninit":
        case "decl_const":
        case "decl_static":
          pushVar(litOf(b, "name"), litOf(b, "type") || "変数");
          break;
        case "decl_auto":
          pushVar(litOf(b, "name"), "auto");
          break;
        case "decl_array":
          pushVar(litOf(b, "name"), `${litOf(b, "type")}[${litOf(b, "size")}]`);
          break;
        case "decl_std_array":
          pushVar(litOf(b, "name"), stdArrayText(litOf(b, "type"), litOf(b, "size")));
          break;
        case "decl_bind":
          litOf(b, "names").split(",").forEach((n) => pushVar(n, "auto"));
          break;
        case "global_const":
          pushVar(litOf(b, "name"), `const ${litOf(b, "type")}`.trim());
          break;
        case "unique_new":
          pushVar(litOf(b, "name"), `unique_ptr<${litOf(b, "type")}>`);
          break;
        case "shared_new":
          pushVar(litOf(b, "name"), `shared_ptr<${litOf(b, "type")}>`);
          break;
        case "class_new":
          pushVar(litOf(b, "name"), litOf(b, "cls") || "object");
          break;
        case "for":
        case "cpu_for":
        case "gpu_for":
          pushVar(litOf(b, "name"), litOf(b, "type") || "ループ変数");
          break;
        case "for_each":
        case "cpu_for_each":
        case "gpu_for_each":
          pushVar(litOf(b, "name"), "要素");
          break;
        case "for_each_kv":
          pushVar(litOf(b, "key"), "キー");
          pushVar(litOf(b, "name"), "値");
          break;
        case "try_catch":
        case "catch":
          pushVar(litOf(b, "err"), litOf(b, "type") || "string");
          break;
        case "lambda_def":
          pushVar(litOf(b, "name"), "lambda");
          break;
        case "inner_struct":
        case "inner_class":
        case "inner_extends":
        case "inner_union":
          if (!litOf(b, "name")) break;
          pushType(litOf(b, "name"), b.def === "inner_struct" ? "struct" : b.def === "inner_union" ? "union" : "class");
          addClass(b);
          break;
        case "union_def":
          pushType(litOf(b, "name"), "union");
          addClass(b);
          break;
        case "struct_def":
        case "struct_extends":
          pushType(litOf(b, "name"), "struct");
          addClass(b);
          break;
        case "class_def":
        case "class_extends":
        case "concept_def":
        case "concept_req_def":
          if (litOf(b, "name")) concepts.push(litOf(b, "name"));
          break;
        case "template_class":
        case "template_pack_class":
        case "template_con_class":
          pushType(b.def.startsWith("template") ? `${litOf(b, "name")}<int>` : litOf(b, "name"), "class");
          addClass(b);
          break;
        case "using_def":
        case "inner_using":
          pushType(litOf(b, "name"), "using");
          break;
        case "enum_def":
        case "inner_enum": {
          const ename = litOf(b, "name");
          if (ename) {
            pushType(ename, "enum");
            const ms = litOf(b, "members").split(",").map((s) => s.trim()).filter(Boolean);
            enums[ename] = ms;
          }
          break;
        }
        case "func_def":
        case "func_noexcept_def":
        case "template_noexcept_func":
        case "template_func":
        case "template_pack_func":
        case "template_con_func":
        case "template_req_func":
          pushFunc(litOf(b, "name"), `(${litOf(b, "params")}) ${litOf(b, "ret")}`);
          // 関数の引数名も候補に含める
          for (const p of litOf(b, "params").split(",")) {
            const m = p.split("=")[0].trim().match(/^(.*?)([\p{L}_][\p{L}\p{N}_]*)$/u);
            if (m && m[1].trim()) pushVar(m[2], m[1].trim());
          }
          break;
        case "method_def":
        case "virtual_method_def":
        case "override_method_def":
        case "method_const_def":
        case "virtual_const_def":
        case "override_const_def":
        case "pure_virtual_const_def":
        case "method_static_def":
        case "pure_virtual_def":
        case "method_mods_def":
        case "method_tmpl_def":
        case "method_tmpl_static_def":
          pushMethod(litOf(b, "name"), litOf(b, "ret") || "method");
          break;
      }
      for (const a of Object.values(b.args)) {
        if (a && "blk" in a) walk([a.blk]);
      }
      if (b.bodies) for (const m of Object.values(b.bodies)) walk(m);
    }
  };

  for (const w of workspaces) {
    for (const s of w.scripts) walk(s.blocks);
  }
  return { vars, types, funcs, methods, enums, concepts, classes };
}

/** 式入力でカーソル位置の直前のトークン範囲を返す */
export function tokenRangeAt(text: string, cursor: number): { start: number; end: number; query: string } {
  const pos = Math.max(0, Math.min(cursor, text.length));
  let start = pos;
  while (start > 0 && /[\p{L}\p{N}_:]/u.test(text[start - 1])) start--;
  return { start, end: pos, query: text.slice(start, pos) };
}

// 変数の型から、「.」の後ろに書けるものを出す
function memberItems(varName: string, syms: WorkspaceSymbols): SuggestItem[] {
  const type = (varName === "this" ? "" : syms.vars.find((v) => v.value === varName)?.hint ?? "").replace(/^const\s+|std::|[&*\s]+$/g, "");
  const inner = /^(?:unique_ptr|shared_ptr)<(.+)>$/.exec(type)?.[1] ?? type;
  const E = T.int;
  const one = /^(set|unordered_set|multiset)</.test(inner) ? methodsOf({ k: "set", elem: E }) : /^deque</.test(inner) ? methodsOf({ k: "list", elem: E, deque: true }) : /^optional</.test(type) ? methodsOf({ k: "opt", elem: E }) : null;
  const q = /^(queue|stack|priority_queue)</.exec(inner)?.[1];
  if (/^pair</.test(inner)) return [{ value: "first", kind: "var", hint: "1つ目" }, { value: "second", kind: "var", hint: "2つ目" }];
  if (/exception|_error$|out_of_range|invalid_argument/.test(inner)) return [{ value: "what()", kind: "method", hint: "エラーの説明" }];
  const kind = one ?? (q ? methodsOf({ k: "queue", elem: E, kind: q === "priority_queue" ? "pq" : q as "queue" }) : null) ?? (/^(list|vector)</.test(inner) ? methodsOf({ k: "list", elem: E }) : /^array</.test(inner) ? methodsOf({ k: "array", elem: E, size: 1 }) : /^(dict|map|unordered_map)</.test(inner) ? methodsOf({ k: "dict", key: E, value: E }) : inner === "string" ? methodsOf(T.string) : null);
  if (kind) return Object.entries(kind).map(([name, m]) => ({ value: `${name}()`, kind: "method", hint: [m].flat()[0].ret ? "値を返す" : "中身を変える", caret: [m].flat().some((x) => x.args.length || x.make) ? 1 : 0 }));
  const out: SuggestItem[] = [];
  const seen = new Set<string>();
  for (let c = inner.replace(/<.*$/, ""); syms.classes[c] && !seen.has(c); c = syms.classes[c].base) { seen.add(c); out.push(...syms.classes[c].members); }
  return out.length ? out : Object.values(syms.classes).flatMap((c) => c.members); // 型が分からないときは、全部のクラスの中身
}

// ファイルの名前を書く欄
export const FILE_ARGS: Record<string, string> = { model3d: "file", model3d_rad: "file", read_text_file: "path", write_text_file: "path", append_text_file: "path", file_exists: "path" };
export function getSuggestions(
  blk: Blk,
  part: Part | undefined,
  arg: string,
  text: string,
  cursor: number,
  syms: WorkspaceSymbols,
  costumeNames: string[],
  hitGroups: Record<string, string[]> = {},
  soundNames: string[] = [],
  files: string[] = [], // 作品のフォルダにあるファイル
  all = false, // 今の文字でしぼらずに、全部出す (欄を開いたとき)
): { items: SuggestItem[]; replaceStart: number; replaceEnd: number } {
  if (!part) return { items: [], replaceStart: 0, replaceEnd: text.length };

  let pool: SuggestItem[] = [];
  let isExpr = false;

  if (part.k === "type") {
    pool = [
      ...(blk.def === "try_catch" || blk.def === "catch" ? EXC_TYPES.map(([value, hint]): SuggestItem => ({ value, kind: "type", hint })) : []),
      ...syms.types,
      ...CPP_TYPES.map(([value, hint]): SuggestItem => ({ value, kind: "type", hint })),
    ];
  } else if (part.k === "name") {
    if (blk.def === "cpp_include" && arg === "header") {
      pool = CPP_HEADERS.map((v): SuggestItem => ({ value: v, kind: "header", hint: "ヘッダー" }));
    } else if (arg === "con") { // 型への条件。2つ目からの型は < > に書く (convertible_to<int>)
      pool = [...syms.concepts.map((v): SuggestItem => ({ value: v, kind: "type", hint: "自分で作った条件" })), ...CONCEPT_NAMES.filter((n) => !n.endsWith("_v")).map((n): SuggestItem => ({ value: conceptArity(n) === 2 ? `${n}<int>` : n, kind: "type", hint: "標準の条件" }))];
    } else if (blk.def === "friend_decl") {
      pool = [...syms.types, ...syms.funcs, { value: "operator <<", kind: "kw", hint: "演算子" }];
    } else if ((["class_extends", "struct_extends", "inner_extends"].includes(blk.def) && arg === "base") || (["class_new", "class_make"].includes(blk.def) && arg === "cls") || (blk.def === "struct_make" && arg === "name") || (blk.def === "ctor_base_def" && arg === "base")) {
      pool = [...syms.types];
    } else if ((blk.def === "method_call" || blk.def === "method_value") && arg === "name") {
      pool = memberItems(litOf(blk, "obj"), syms).filter((x) => x.kind === "method").map((x) => ({ ...x, value: x.value.replace(/\(\)$/, ""), caret: 0 }));
      if (!pool.length) pool = [...syms.methods];
    } else if (blk.def === "enum_value" && arg === "name") {
      pool = Object.keys(syms.enums).map((v): SuggestItem => ({ value: v, kind: "enum", hint: "enum" }));
    } else if (blk.def === "enum_value" && arg === "member") {
      const en = litOf(blk, "name");
      pool = (syms.enums[en] ?? []).map((v): SuggestItem => ({ value: v, kind: "enum", hint: en }));
    } else if (blk.def === "var_value" && arg === "name") {
      pool = [...syms.vars];
    } else if (/^call_var/.test(blk.def) && arg === "fn") {
      pool = syms.vars.filter((v) => /lambda|function/.test(v.hint ?? ""));
    } else if (arg === "ret") {
      pool = [...syms.types, ...CPP_TYPES.map(([value, hint]): SuggestItem => ({ value, kind: "type", hint }))];
    } else if (OPERATOR_DEFS.includes(blk.def) && arg === "op") {
      pool = OPERATORS.map((v): SuggestItem => ({ value: v, kind: "kw", hint: "演算子" }));
    } else if (arg === "mods") {
      pool = (blk.def.endsWith("_auto_def") ? AUTO_MODS : MODS).map(([value, hint]): SuggestItem => ({ value, kind: "kw", hint }));
    } else if (blk.def === "lambda_def" && arg === "capture") {
      pool = CAPTURES.map(([value, hint]): SuggestItem => ({ value, kind: "kw", hint }));
    }
  } else if (part.k === "in") {
    const dot = /([\p{L}_][\p{L}\p{N}_]*)\s*(\.|->)\s*$/u.exec(text.slice(0, tokenRangeAt(text, cursor).start));
    if (dot) { // 「p.」の後ろは、p の中身だけを出す
      isExpr = true;
      pool = memberItems(dot[1], syms);
    } else if (blk.def.startsWith("key_") && arg === "key") {
      pool = KEY_NAMES.map((v): SuggestItem => ({ value: v, kind: "key", hint: "キー" }));
    } else if (/^mouse_(held|pressed|released)$/.test(blk.def) && arg === "button") {
      pool = ['"left"', '"right"', '"middle"'].map((v): SuggestItem => ({ value: v, kind: "key", hint: "ボタン" }));
    } else if (((blk.def === "stamp" || blk.def === "stamp_rad") && arg === "name") || (blk.def.startsWith("costume_hit") && (arg === "a" || arg === "b"))) {
      pool = costumeNames.map((n): SuggestItem => ({ value: JSON.stringify(n), kind: "costume", hint: "コスチューム" }));
    } else if (blk.def.startsWith("sound_") && arg === "name") {
      pool = soundNames.map((n): SuggestItem => ({ value: JSON.stringify(n), kind: "sound", hint: "音" }));
    } else if (FILE_ARGS[blk.def] === arg) {
      pool = files.filter((f) => !blk.def.startsWith("model3d") || /\.obj$/i.test(f)).map((f): SuggestItem => ({ value: JSON.stringify(f), kind: "file", hint: "ファイル" }));
    } else if (blk.def.startsWith("costume_hit") && (arg === "ga" || arg === "gb")) {
      const name = litOf(blk, arg === "ga" ? "a" : "b").replace(/^"|"$/g, "");
      pool = [...(hitGroups[name] ?? []).map((g): SuggestItem => ({ value: JSON.stringify(g), kind: "costume", hint: "グループ" })), { value: '""', kind: "costume", hint: "全部" }];
    } else if (arg === "color") {
      pool = [
        ...COLOR_PRESETS.map(([v, h]): SuggestItem => ({ value: v, kind: "color", hint: h })),
        ...syms.vars,
      ];
    } else {
      isExpr = true;
      const enumItems: SuggestItem[] = [];
      for (const [en, ms] of Object.entries(syms.enums)) {
        for (const m of ms) enumItems.push({ value: `${en}::${m}`, kind: "enum", hint: "enum値" });
      }
      pool = [
        ...syms.vars,
        ...(CONCEPT_BLOCKS.test(blk.def) ? [...syms.concepts, ...CONCEPT_NAMES].map((n): SuggestItem => ({ value: `${n}<${conceptArgs(n)}>`, kind: "type", hint: "型への条件" })) : []),
        ...syms.funcs.map((f): SuggestItem => ({ ...f, value: `${f.value}()`, caret: f.hint?.startsWith("()") ? 0 : 1 })),
        ...enumItems,
        ...EXPR_WORDS,
        ...FUNCTIONS,
        ...MORE_ITEMS,
      ];
    }
  }

  if (pool.length === 0) return { items: [], replaceStart: 0, replaceEnd: text.length };

  const range = isExpr ? tokenRangeAt(text, cursor) : { start: 0, end: text.length, query: text.trim() };
  const q = all ? "" : range.query.toLowerCase();
  // 数を打っているときと、"..." の中では、候補を出さない
  if (isExpr && (/^[0-9]/.test(q) || (text.slice(0, range.start).replace(/\\./g, "").match(/"/g) ?? []).length % 2)) return { items: [], replaceStart: range.start, replaceEnd: range.end };

  // 重複除去 & 前方一致を優先して並べ替え
  const seen = new Set<string>();
  const prefix: SuggestItem[] = [];
  const substr: SuggestItem[] = [];
  for (const item of pool) {
    if (seen.has(item.value)) continue;
    seen.add(item.value);
    const vl = item.value.toLowerCase();
    if (!q) {
      prefix.push(item);
    } else if (vl.startsWith(q)) {
      prefix.push(item);
    } else if (vl.includes(q)) {
      substr.push(item);
    }
  }

  // 打った文字とぴったり同じものがあれば、もう出さない (score と打ち終えたのに、score2 をすすめない)
  if (!all && range.query && prefix.some((x) => x.value === range.query)) return { items: [], replaceStart: range.start, replaceEnd: range.end };
  const merged = [...prefix, ...substr].slice(0, all ? 100 : 12);
  return { items: merged, replaceStart: range.start, replaceEnd: range.end };
}
