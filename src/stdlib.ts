// 標準ライブラリのクラス (例外・入出力ストリーム) と、名前だけで使える関数・定数の表。
// クラスは「中身を出力しない構造体」として型検査に渡すので、継承・catch・メソッドの呼び出しは、自分で作ったクラスと同じ仕組みで調べられる。
import type { FuncDef, StructDef, Type } from "./ir.ts";
import { T, std } from "./types.ts";

interface M { args?: Type[]; opt?: number; ret?: Type; const?: boolean; virtual?: boolean }
interface C { base?: string[]; ctors?: Type[][]; methods?: Record<string, M | M[]>; noCopy?: boolean; header: string }
const S = T.string, I = T.int, B = T.bool;
const cref = (t: Type): Type => ({ k: "ref", elem: t, const: true });
const err = (base: string, header = "stdexcept"): C => ({ base: [base], ctors: [[cref(S)]], header });
const state: Record<string, M> = { good: { ret: B, const: true }, eof: { ret: B, const: true }, fail: { ret: B, const: true }, bad: { ret: B, const: true }, clear: {} };
const file: Record<string, M> = { is_open: { ret: B, const: true }, close: {}, open: { args: [cref(S)] } };
const buf: Record<string, M | M[]> = { str: [{ ret: S, const: true }, { args: [cref(S)] }] };

export const STD_CLASSES: Record<string, C> = {
  exception: { ctors: [[]], methods: { what: { ret: T.cstr, const: true, virtual: true } }, header: "exception" },
  runtime_error: err("exception"), logic_error: err("exception"),
  out_of_range: err("logic_error"), invalid_argument: err("logic_error"), domain_error: err("logic_error"), length_error: err("logic_error"),
  range_error: err("runtime_error"), overflow_error: err("runtime_error"), underflow_error: err("runtime_error"),
  bad_alloc: { base: ["exception"], ctors: [[]], header: "new" },
  bad_cast: { base: ["exception"], ctors: [[]], header: "typeinfo" },
  bad_function_call: { base: ["exception"], ctors: [[]], header: "functional" },
  bad_optional_access: { base: ["exception"], ctors: [[]], header: "optional" },
  ios: { methods: state, noCopy: true, header: "ios" },
  ostream: { base: ["ios"], methods: { flush: {}, put: { args: [T.char] } }, noCopy: true, header: "ostream" },
  istream: { base: ["ios"], methods: { get: { ret: I }, peek: { ret: I }, ignore: { args: [I, I], opt: 2 } }, noCopy: true, header: "istream" },
  ostringstream: { base: ["ostream"], ctors: [[]], methods: buf, noCopy: true, header: "sstream" },
  istringstream: { base: ["istream"], ctors: [[], [cref(S)]], methods: buf, noCopy: true, header: "sstream" },
  stringstream: { base: ["istream", "ostream"], ctors: [[], [cref(S)]], methods: buf, noCopy: true, header: "sstream" },
  ofstream: { base: ["ostream"], ctors: [[], [cref(S)]], methods: file, noCopy: true, header: "fstream" },
  ifstream: { base: ["istream"], ctors: [[], [cref(S)]], methods: file, noCopy: true, header: "fstream" },
};
// 使われている標準のクラスの定義を作る (親クラスも一緒に)
export function stdDefs(names: Iterable<string>): { structs: StructDef[]; funcs: FuncDef[] } {
  const structs: StructDef[] = [], funcs: FuncDef[] = [];
  const done = new Set<string>();
  const add = (n: string): void => {
    const c = STD_CLASSES[n];
    if (!c || done.has(n)) return;
    done.add(n);
    c.base?.forEach(add);
    const id = `std_${n}`;
    structs.push({ id, nm: n, fields: [], bases: c.base?.map((b) => ({ type: std(b), virtual: true })), isClass: true, extern: `std::${n}`, noCopy: c.noCopy });
    let k = 0;
    const put = (nm: string, m: M) => {
      const fid = `${id}_${nm}${k++}`;
      funcs.push({
        id: fid, nm: `${n}__${nm}`, owner: id, extern: true, ret: m.ret, body: [], virtual: m.virtual,
        params: [{ id: `${fid}_this`, nm: "this", type: { k: "ref", elem: std(n), ...(m.const ? { const: true } : {}) } }, ...(m.args ?? []).map((t, i) => ({ id: `${fid}_a${i}`, nm: `${i + 1}番目`, type: t, ...(i >= m.args!.length - (m.opt ?? 0) ? { def: { k: "lit" as const, type: I, value: 0 } } : {}) }))],
      });
    };
    for (const a of c.ctors ?? []) put("ctor", { args: a });
    for (const [nm, m] of Object.entries(c.methods ?? {})) (Array.isArray(m) ? m : [m]).forEach((x) => put(nm, x));
  };
  for (const n of names) add(n);
  return { structs, funcs };
}

// ---- そのままの名前で使う関数・定数 ----
// ret: 戻り値の型 (null は値なし)。書いていない引数の型は調べない
export interface StdName { ret: Type | null; cpp?: string; value?: boolean; n?: [number, number] }
const fn = (ret: Type | null, lo: number, hi = lo, cpp?: string): StdName => ({ ret, n: [lo, hi], cpp });
const val = (ret: Type, cpp: string): StdName => ({ ret, cpp, value: true });
export const STD_NAMES: Record<string, StdName> = {
  // 文字
  ...Object.fromEntries("isdigit isalpha isalnum isupper islower isspace ispunct isprint isxdigit".split(" ").map((n) => [n, fn(I, 1)])),
  toupper: fn(I, 1), tolower: fn(I, 1),
  // 数
  rand: fn(I, 0), srand: fn(null, 1), cbrt: fn(T.double, 1), fmod: fn(T.double, 2), copysign: fn(T.double, 2), expm1: fn(T.double, 1), log1p: fn(T.double, 1), lround: fn(T.long, 1), llround: fn(T.long, 1), ...Object.fromEntries("exp2 rint nearbyint erf erfc tgamma lgamma".split(" ").map((n) => [n, fn(T.double, 1)])), fdim: fn(T.double, 2), remainder: fn(T.double, 2),
  stoi: fn(I, 1, 3), stod: fn(T.double, 1, 2), stol: fn(T.long, 1, 3), stoll: fn(T.long, 1, 3), stof: fn({ k: "float" }, 1, 2), atoi: fn(I, 1), atof: fn(T.double, 1), stoul: fn({ k: "ulong" }, 1, 3), strtol: fn(T.long, 3), strtod: fn(T.double, 2),
  // 時間・プロセス
  time: fn(T.long, 1), clock: fn(T.long, 0), system: fn(I, 1), getenv: fn(T.cstr, 1), abort: fn(null, 0),
  // C の文字入出力
  printf: fn(I, 1, 99), puts: fn(I, 1), putchar: fn(I, 1), getchar: fn(I, 0), scanf: fn(I, 1, 99), strlen: fn(I, 1), strcmp: fn(I, 2), fflush: fn(I, 1), sprintf: fn(I, 2, 99), snprintf: fn(I, 3, 99),
  // ストリーム
  cout: val(std("ostream"), "std::cout"), cerr: val(std("ostream"), "std::cerr"), clog: val(std("ostream"), "std::clog"), cin: val(std("istream"), "std::cin"),
  endl: val(T.raw, "std::endl"), fixed: val(T.raw, "std::fixed"), scientific: val(T.raw, "std::scientific"), hex: val(T.raw, "std::hex"), dec: val(T.raw, "std::dec"), oct: val(T.raw, "std::oct"), ...Object.fromEntries("boolalpha noboolalpha flush ends showpoint noshowpoint showpos noshowpos showbase noshowbase uppercase nouppercase internal defaultfloat hexfloat skipws noskipws ws".split(" ").map((n) => [n, val(T.raw, `std::${n}`)])), left: val(T.raw, "std::left"), right: val(T.raw, "std::right"), ws: val(T.raw, "std::ws"),
  setw: fn(T.raw, 1), setprecision: fn(T.raw, 1), setfill: fn(T.raw, 1),
  // 決まった値
  INT_MAX: val(I, "INT_MAX"), INT_MIN: val(I, "INT_MIN"), UINT_MAX: val(T.uint, "UINT_MAX"), LLONG_MAX: val(T.long, "LLONG_MAX"), LLONG_MIN: val(T.long, "LLONG_MIN"), LONG_MAX: val(T.long, "LLONG_MAX"), LONG_MIN: val(T.long, "LLONG_MIN"), CHAR_MAX: val(I, "CHAR_MAX"), CHAR_BIT: val(I, "CHAR_BIT"), INT64_MAX: val(T.long, "INT64_MAX"), INT64_MIN: val(T.long, "INT64_MIN"),
  DBL_MAX: val(T.double, "DBL_MAX"), DBL_MIN: val(T.double, "DBL_MIN"), DBL_EPSILON: val(T.double, "DBL_EPSILON"), FLT_MAX: val({ k: "float" }, "FLT_MAX"), INFINITY: val(T.double, "static_cast<double>(INFINITY)"), NAN: val(T.double, "static_cast<double>(NAN)"),
  RAND_MAX: val(I, "RAND_MAX"), CLOCKS_PER_SEC: val(T.long, "static_cast<long long>(CLOCKS_PER_SEC)"), EOF: val(I, "EOF"), stdout: val(T.raw, "stdout"), stdin: val(T.raw, "stdin"),
  ignore: val(T.raw, "std::ignore"),
  ...Object.fromEntries("__builtin_popcount __builtin_popcountll __builtin_clz __builtin_ctz".split(" ").map((n) => [n, fn(I, 1)])),
  nullopt: val({ k: "nullopt" }, "std::nullopt"),
};
// std:: を付けなくても、型の名前として読むもの (中身は調べない)
export const RAW_TYPES = new Set("variant any bitset greater less greater_equal less_equal equal_to plus minus multiplies hash mt19937 mt19937_64 random_device uniform_int_distribution uniform_real_distribution normal_distribution bernoulli_distribution thread jthread mutex recursive_mutex lock_guard unique_lock scoped_lock condition_variable atomic future promise numeric_limits complex span initializer_list monostate reference_wrapper regex smatch valarray forward_list byte holds_alternative get_if visit any_cast make_any async bit_cast ostream_iterator istream_iterator".split(" "));
// std:: を付けなくても読む関数 (引数と結果の型は、g++ に任せる)
export const RAW_FUNCS = new Set("fill_n generate generate_n adjacent_difference reduce make_heap push_heap pop_heap sort_heap is_heap adjacent_find swap_ranges iter_swap minmax minmax_element mismatch search find_end includes set_symmetric_difference inplace_merge partition_point stable_partition is_partitioned rotate_copy reverse_copy remove_copy remove_copy_if replace_copy replace_copy_if unique_copy lexicographical_compare is_permutation sample midpoint format sscanf erase erase_if memset memcpy strcpy strcat strncmp".split(" "));
// std:: を付けなくても読む、標準ライブラリの中の名前空間
export const STD_SPACES = new Set(["chrono", "ranges", "views", "this_thread", "filesystem", "numbers"]);
// 名前 -> 要るヘッダ (rt.hpp が読み込んでいないものだけ)
const HEADERS: Record<string, string> = {};
const h = (header: string, names: string) => names.split(" ").forEach((n) => { HEADERS[n] = header; });
h("set", "set multiset"); h("unordered_set", "unordered_set"); h("unordered_map", "unordered_map"); h("queue", "queue priority_queue"); h("stack", "stack"); h("deque", "deque"); h("tuple", "tuple tie get make_tuple apply"); h("optional", "optional nullopt make_optional bad_optional_access");
h("format", "format"); h("ranges", "ranges views"); h("filesystem", "filesystem"); h("variant", "variant visit holds_alternative get_if monostate"); h("any", "any any_cast"); h("bitset", "bitset"); h("iomanip", "setw setprecision setfill put_time quoted"); h("list", "list"); h("forward_list", "forward_list");
h("thread", "thread jthread this_thread"); h("mutex", "mutex recursive_mutex lock_guard unique_lock scoped_lock once_flag call_once"); h("condition_variable", "condition_variable"); h("atomic", "atomic"); h("future", "future promise async");
h("complex", "complex"); h("span", "span"); h("regex", "regex smatch regex_match regex_search regex_replace"); h("ctime", "time clock tm localtime strftime ctime"); h("cstring", "strlen strcmp strcpy memcpy memset memcmp strcat"); h("valarray", "valarray"); h("string_view", "string_view"); h("typeinfo", "bad_cast"); h("numbers", "numbers"); h("format", "format"); h("ranges", "ranges views"); h("concepts", "integral signed_integral unsigned_integral floating_point same_as convertible_to derived_from equality_comparable totally_ordered copyable copy_constructible movable move_constructible destructible swappable default_initializable semiregular regular invocable predicate constructible_from");
h("type_traits", "is_same_v is_integral_v is_floating_point_v is_arithmetic_v is_signed_v is_unsigned_v is_convertible_v is_base_of_v is_pointer_v is_enum_v is_reference_v is_void_v is_class_v is_union_v is_abstract_v is_copy_constructible_v is_move_constructible_v is_default_constructible_v is_invocable_v is_constructible_v is_trivially_copyable_v"); h("execution", "execution"); h("source_location", "source_location"); h("chrono", "chrono");
export function headersFor(cpp: string): string[] {
  const out = new Set<string>();
  for (const m of cpp.matchAll(/std::(\w+)/g)) if (Object.hasOwn(HEADERS, m[1])) out.add(HEADERS[m[1]]);
  if (/\b(INT|UINT|LLONG|LONG|CHAR)_(MAX|MIN|BIT)\b/.test(cpp)) out.add("climits");
  if (/\b(DBL|FLT)_\w+/.test(cpp)) out.add("cfloat");
  return [...out].sort();
}
