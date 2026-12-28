// IR (型付き中間表現): 意味だけを持つ。見た目情報は持たない(設計書 第2章)。
// 参照はすべて不変ID。`nm` は表示名のヒント(デバッグ・名前ずれ検出用)で、意味には影響しない。
// `bid` は生成C++のコメントに埋めるブロックID(試作では行番号 "L12")。

export type Id = string;

// alias: using や template の型引数で書かれたときの名前 (生成C++にその名前で出すため。型の比較には使わない)
// pk: 可変長 template で「…」を展開したものの、何番目か (0 から)
export type Type = TypeBody & { alias?: string; pk?: number };
export type TypeBody =
  | { k: "int" }
  | { k: "uint" }
  | { k: "long" } // long long
  | { k: "ulong" } // unsigned long long (size_t)
  | { k: "float" }
  | { k: "double" }
  | { k: "bool" }
  | { k: "char" }
  | { k: "string" }
  | { k: "bytes" }
  | { k: "short" } | { k: "ushort" } | { k: "uchar" } | { k: "schar" } // short / unsigned short / uint8_t / int8_t
  | { k: "list"; elem: Type; deque?: boolean } // vector。deque があれば std::deque
  | { k: "array"; elem: Type; size: number; c?: boolean; sizeId?: Id; sizeNm?: string } // 固定長配列 array<T, N>。c があれば C の配列 T a[N]
  | { k: "dict"; key: Type; value: Type; hash?: boolean; desc?: boolean; by?: Type } // by は、自分で作った並べ方 (hash なら、ハッシュ) のクラス。map。hash があれば unordered_map、desc は大きい順 (greater)
  | { k: "set"; elem: Type; hash?: boolean; multi?: boolean; desc?: boolean; by?: Type } // set / unordered_set / multiset
  | { k: "queue"; elem: Type; kind: "queue" | "stack" | "pq" | "pqmin"; by?: Type } // pq は priority_queue (大きい順)、pqmin は小さい順
  | { k: "pair"; a: Type; b: Type; mapEl?: boolean } // mapEl は map の中身 (pair<const K, V>)
  | { k: "tuple"; items: Type[] }
  | { k: "opt"; elem: Type } // optional<T>
  | { k: "iter"; of: Type; rev?: boolean; const?: boolean } // of の中身を指すイテレータ
  | { k: "nullopt" } // std::nullopt だけの型
  | { k: "auto"; dt?: boolean } // dt は decltype(auto)。無名ラムダの auto の引数、auto& の変数。型検査が実際の型に置き換える
  | { k: "num"; value: number } // template <int N> に渡す数
  | { k: "struct"; id: Id; nm?: string; args?: Type[]; tmpl?: Id } // args は template のクラスの < > の中。tmpl は元のクラスの ID
  | { k: "enum"; id: Id; nm?: string }
  | { k: "ptr"; elem: Type; smart?: "unique" | "shared" | "weak"; const?: boolean } // smart があれば unique_ptr / shared_ptr / weak_ptr。const は const T*
  // const があれば const T&、rv があれば T&&。as は template の中での書き方 (T = int& のときの T&& は int& になるが、T&& と書く)。any は何でも受け取る auto&&
  | { k: "ref"; elem: Type; const?: boolean; rv?: boolean; as?: { t: string; s: string }; any?: boolean }
  | { k: "func"; params: Type[]; ret?: Type; lam?: boolean; mo?: boolean } // std::function<ret(params)>。ラムダと関数の値
  | { k: "raw"; name?: string; args?: Type[] } // 生の C++ の式の値。型が分からないので、どこにでも入れられる (確かめるのは g++)
  | { k: "pack"; items: Type[] } // 可変長の T... に当てはめた型の並び
  | { k: "packT"; pat: Type } // 「const Ts&...」。型検査で、型の数だけ展開する
  | { k: "tparam"; id: Id; nm?: string }; // template の型引数 (型検査のときに実際の型へ置き換わる)

export interface Meta {
  bid?: string;
  nm?: string;
  hex?: boolean; // 0x で書かれた整数 (生成C++でも 0x で出す)
  as?: string; // template <int N> の N を数に置き換えたときの、元の名前
  ty?: Type; // 型検査が式に付ける型 (生成器が使う。保存はしない)
  pk?: number; // 可変長 template で展開したものの、何番目か
}
// 型への条件。name は標準の concept、id があれば自分で作った concept
export interface Con { k: "con"; name: string; id?: Id; targs: Type[] }
// requires { } の中の1行: 式が書けるか (ret があれば、その結果の型への条件も)・型があるか・条件が成り立つか
export type Req = { e: Expr; ret?: Con } | { member: string; of: Type } | { need: Expr };

export type ExprBody =
  | { k: "lit"; type: Type; value: number | string | boolean; big?: string } // big: 2^53 以上の整数の、正しい数字
  | Con // 型が条件に合うか (bool)
  | { k: "req"; params: Param[]; reqs: Req[] } // requires (引数) { 式; }
  | { k: "packE"; pat: Expr } // 「args...」。型検査で、数だけ展開する
  | { k: "packsize"; id: Id } // sizeof...(Ts)
  | { k: "fold"; op: string; left?: boolean; pat: Expr; init?: Expr; items?: Expr[]; x?: Expr } // (args + ...)。items と x は、型検査が展開したもの
  | { k: "var"; id: Id }
  | { k: "enumVal"; id: Id; member: string; nm?: string; ty?: Type; bid?: string }
  | { k: "field"; of: Expr; field: Id; at?: number } // at: 項目の名前の、IR の中の位置
  | { k: "index"; of: Expr; at: Expr; ro?: boolean } // vector/string は at()、map は [ ] (ro なら at())
  | { k: "structInit"; id: Id; fields: Expr[]; ctor?: boolean; br?: boolean; il?: Type } // il は、initializer_list を受け取るコンストラクタを呼ぶときの、中身の型。 ctor があれば「クラス名(値)」= コンストラクタの呼び出し。br は、元が { } だったもの
  | { k: "op"; op: string; args: Expr[]; own?: boolean } // OPS の固定セット。own: vector や enum などに、自分で作った operator を使う
  | { k: "call"; fn: Id; args: Expr[]; targs?: Type[]; mtargs?: Type[]; at?: number; base?: Id } // base は 親クラス::関数() の親クラス。targs は f<int>(x) の < > の中。static のメソッドでは、targs がクラスの分、mtargs が関数の分
  | { k: "list"; elem: Type; items: Expr[] }
  | { k: "builtin"; name: string; args: Expr[] } // 組み込み関数 (builtins.ts)
  | { k: "nullptr" }                    // ポインタのヌル (どの ptr 型にも代入可)
  | { k: "deref"; of: Expr; arrow?: boolean; ro?: boolean } // arrow: p->x の形、ro: 自分で作った operator が、変えられない中身を返す
  // *p （間接参照）
  | { k: "addr"; of: Expr }             // &x （アドレス取得）
  | { k: "cast"; type: Type; of: Expr; how?: "dynamic" | "reinterpret" | "const"; fwd?: boolean; dt?: boolean } // fwd は std::forward、dt は std::forward<decltype(x)>。cast<T>(e) （明示的型変換）
  | { k: "sizeof"; type: Type }         // sizeof<T> （型のバイト数）
  | { k: "rawCppExpr"; code: string }   // raw_cpp_expr("...") （任意のC++20式）
  | { k: "incdec"; op: "++" | "--"; prefix: boolean; of: Expr; post?: boolean } // 値としての ++ / --
  | { k: "brace"; items: Expr[] }      // { 1, 2 }。型検査が、入れる先の型に合わせて list / arr / structInit に置き換える
  | { k: "arr"; type: Type; items: Expr[] } // 「型{ 値, 値 }」(配列・set・map・pair など)
  | { k: "ctorx"; type: Type; args: Expr[] } // 「型(値, 値)」(vector<int>(3, 0) など)
  | { k: "lam"; capture: string; capInit?: CapInit[]; params: Param[]; ret?: Type; inferRet?: boolean; mut?: boolean; body: Stmt[] } // 無名ラムダ
  | { k: "asg"; target: Expr; value: Expr; op?: string; own?: boolean } // 値としての代入 (x = y = 1、while ((c = f()) != 0))
  | { k: "tget"; i: number; of: Expr } // std::get<i>(tuple)
  | { k: "rawx"; name: string; targs?: Type[]; args?: Expr[]; type?: Type } // 標準ライブラリの名前をそのまま使う (std::cout, std::rand() など)
  | { k: "make"; how: "new" | "unique" | "shared" | "arr"; type: Type; args: Expr[] } // arr は new T[n] // new T(...) / make_unique / make_shared
  | { k: "generic"; name: string; args: Expr[]; it?: boolean } // 型に合わせて働く標準関数 (generics.ts)
  | { k: "cm"; name: string; of: Expr; args: Expr[]; mi?: number; make?: Type } // リスト・文字列・辞書などのメソッド (methods.ts)
  | { k: "callv"; fn: Expr; args: Expr[] } // 変数に入った関数 (ラムダなど) の呼び出し
  | { k: "fnref"; id: Id }             // 関数の名前を値として使う
  | { k: "sfield"; id: Id; field: string; at?: number } // クラス名::static の項目
export type Expr = ExprBody & Meta;

export interface CatchPart { id?: Id; nm?: string; type?: Type; body: Stmt[]; bid?: string } // type がなければ catch (...)
export interface SwitchCase {
  value?: Expr; // 省略 = default
  body: Stmt[];
  bid?: string;
}

export type StmtBody =
  | { k: "decl"; id: Id; type: Type; init?: Expr; ctorArgs?: Expr[]; uninit?: boolean; const?: boolean; auto?: boolean; static?: boolean } // uninit は自動変数を未初期化にする / const は初期化必須・代入不可
  | { k: "assign"; target: Expr; value: Expr; op?: string; incdec?: boolean; post?: boolean; own?: boolean } // op があれば複合代入 (target op= value)。own: 自分で作った operator += などを使う
  | { k: "if"; cond: Expr; then: Stmt[]; else?: Stmt[]; ct?: number; gone?: "then" | "else" } // ct は if constexpr の番号。gone は、今の型では使わないので消したほう
  | { k: "switch"; value: Expr; cases: SwitchCase[] }
  | { k: "while"; cond: Expr; body: Stmt[] }
  | { k: "doWhile"; cond: Expr; body: Stmt[] }
  | { k: "try"; body: Stmt[]; catches: CatchPart[] }
  | { k: "throw"; value?: Expr; raw?: boolean } // 値がなければ、今 catch しているものを投げ直す
  | { k: "scope"; body: Stmt[] } // ただの { }
  | { k: "bind"; ids: { id: Id; nm: string }[]; ref?: boolean; rv?: boolean; value: Expr } // auto [a, b] = 値
  | { k: "defer"; body: Stmt[] }
  | { k: "assert"; cond: Expr; msg?: Expr; st?: boolean } // st は static_assert
  | { k: "rawCpp"; code: string }       // raw_cpp("...") （任意のC++20文）
  | { k: "comment"; text: string }
  | { k: "lambda"; id: Id; nm?: string; capture: string; capInit?: CapInit[]; params: Param[]; ret?: Type; inferRet?: boolean; body: Stmt[] }
  | { k: "expr"; e: Expr } // 値を使わない式 (xs.pop_back() や sort(xs) など)
  | { k: "delete"; ptr: Expr; arr?: boolean }
  | { k: "forEachKV"; copy?: boolean; keyId: Id; keyNm?: string; id: Id; nm?: string; list: Expr; body: Stmt[] } // for (auto& [k, v] : 辞書)
  | { k: "repeat"; count: Expr; body: Stmt[] } // n回繰り返す
  | { k: "forEach"; par?: "cpu" | "gpu"; mode?: "ref" | "ptr"; rv?: boolean; id: Id; nm?: string; vt?: Type; vc?: boolean; list: Expr; elem?: Type; ro?: boolean; own?: Expr[]; body: Stmt[] } // 範囲 for。own は、自分で作ったクラスの begin() と end() を呼ぶ式。vt は、変数の前に書いた型 (vc は const 付き)。中身と同じなら、型検査が消す。elem は型検査が埋める
  | { k: "for"; par?: "cpu" | "gpu"; init: Stmt; more?: Stmt[]; cond: Expr; step: Stmt; steps?: Stmt[]; body: Stmt[] } // C型 for。init は decl、step は assign のみ。more / steps は , で並べた2つ目から
  | { k: "forever"; body: Stmt[] }
  | { k: "break" }
  | { k: "continue" }
  | { k: "goto"; to: string }
  | { k: "label"; nm: string; unused?: boolean } // goto の飛び先。unused はどこからも使われていない (型検査が付ける)
  | { k: "return"; value?: Expr }
  | { k: "waitFrame" }
  | { k: "callStmt"; fn: Id; args: Expr[]; at?: number; base?: Id }
  | { k: "append"; list: Expr; value: Expr }
  | { k: "erase"; list: Expr; index: Expr }
  | { k: "clear"; list: Expr }
  | { k: "resize"; list: Expr; size: Expr }
  | { k: "print"; value: Expr; more?: Expr[]; inline?: boolean }
  | { k: "builtinStmt"; name: string; args: Expr[] }; // 戻り値のない組み込み関数 (描画など) // 試作専用: 確認用の文字出力。描画が入ったら削除する
export type Stmt = StmtBody & Meta;

export interface FieldDef { const?: boolean; mut?: boolean; // mut: mutable
  private?: boolean; protected?: boolean; static?: boolean;
  id: Id;
  nm: string;
  type: Type;
  init?: Expr;
  un?: string; // 名前のない union { } の中の項目。同じ文字のものが、同じ union に入る
}
export interface StructDef {
  union?: boolean;
  req?: Expr;
  outer?: Id; // クラスの中のクラスなら、外側のクラス
  private?: boolean; // 外側のクラスの中での、見え方
  protected?: boolean;
  usings?: { nm: string; type: Type; private?: boolean; protected?: boolean; bid?: string }[]; // クラスの中の using
  id: Id;
  nm: string;
  fields: FieldDef[];
  bases?: { type: Type; virtual?: boolean }[]; // 親クラス (多重継承なら2つ以上)
  friends?: string[]; // friend にしたクラス・関数の ID
  tparams?: TParam[]; // template <typename T> class
  inst?: { of: Id; args: Type[]; n: number }; // template のクラスに型を当てはめたもの
  extern?: string; // 標準ライブラリのクラス (std::runtime_error など)。C++ での名前。定義は出さない
  noCopy?: boolean;
  isClass?: boolean;
  bid?: string;
}
export interface GlobalDef {
  id: Id;
  nm: string;
  type: Type;
  init?: Expr;
  const?: boolean;
  auto?: boolean;
  ns?: string; // namespace の名前
  bid?: string;
}
export interface Param {
  const?: boolean;
  def?: Expr; // デフォルト引数
  id: Id;
  nm: string;
  type: Type;
  pk?: number; // 可変長の引数を展開したものの、何番目か
}
export interface TParam { id: Id; nm: string; int?: boolean; pack?: boolean; con?: Con } // int なら template <int N>。pack は typename... Ts。con は型への条件 (1つ目の型は書かない)
export interface CapInit { id: Id; nm: string; e: Expr; ref?: boolean } // ラムダの [p = std::move(p)]
export interface FuncDef { private?: boolean;
  noexcept?: boolean;
  refq?: "&" | "&&"; // メソッドの ( ) の後ろの & と &&。変数からだけ・もう使わない値からだけ呼べる
  auto?: "default" | "delete"; // = default / = delete。本体なし
  protected?: boolean; virtual?: boolean; override?: boolean;
  static?: boolean; // static メンバー関数 (this なし。名前は クラス名__関数名)
  abstract?: boolean; // 純粋仮想 (= 0)。本体なし
  op?: string; // 演算子の定義なら "+" など
  conv?: boolean; // 型変換の演算子 (operator bool など)。変える先の型は ret
  explicit?: boolean;
  inits?: { base?: Type; field?: string; args: Expr[]; br?: boolean; bid?: string }[]; // コンストラクタの「: 親クラス(値), 項目(値)」
  tparams?: TParam[]; // template <typename T>
  insts?: { args: Type[]; f: FuncDef }[]; // template を、使われた型ごとに調べたもの
  owner?: Id; // メソッド・static の関数のクラス
  srcId?: Id; // template のクラスのメソッドの、元の ID
  req?: Expr; // template の requires 条件
  dauto?: boolean; // 戻り値が decltype(auto)。参照は参照のまま返す
  skip?: boolean; // template のクラスの、この型では使えないメソッド (使われていないので書き出さない)
  retAuto?: boolean; // 戻り値が auto。ret は型検査が入れる
  raw?: FuncDef; // template の、型を当てはめる前の形
  inst?: boolean; // template に型を当てはめたもの
  done?: number; // 中身を調べ終わった順番
  extern?: boolean;
  ns?: string; // namespace の名前
  id: Id;
  nm: string;
  params: Param[];
  ret?: Type; // なければ戻り値なし
  body: Stmt[];
  bid?: string;
}
// コスチューム (PNG)。パスはプロジェクトフォルダからの相対パス。基準点は画像内のピクセル座標 (既定は中心)
// 四角は v = 左上 x y 幅 高さ、円は v = 中心 x y 半径 (画像の左上からのピクセル)
export interface HitShape { group: string; circle: boolean; v: number[]; }
export interface CostumeDef {
  id: Id;
  nm: string;
  path: string;
  ref?: { x: number; y: number };
  hits: HitShape[]; // ヒットボックス
  bid?: string;
}
// 音 (WAV)。パスの決まりはコスチュームと同じ
export interface SoundDef { id: Id; nm: string; path: string; bid?: string; }
export interface Handler {
  event: "main" | "flag"; // flag は旧IRの読み込み互換
  body: Stmt[];
  bid?: string;
}
export interface ConceptDef { id: Id; nm: string; tparams: TParam[]; e: Expr; typed?: Expr; bid?: string } // typed は、条件に合った型で調べたもの (C++ を出すときに使う)
export interface Program {
  concepts?: ConceptDef[];
  structs: StructDef[];
  enums?: { id: Id; nm: string; members: string[]; values?: (number | null)[]; outer?: Id; private?: boolean; protected?: boolean; bid?: string }[];
  globals: GlobalDef[];
  funcs: FuncDef[];
  handlers: Handler[];
  costumes: CostumeDef[]; // 並び順 = コスチュームの番号 (0始まり)
  sounds: SoundDef[];
  stage?: { w: number; h: number; title?: string; full: boolean; fps?: number }; // 最初の画面 (なければ 640×480、1 秒 60 フレーム)
  cppIncludes?: string[];
  cppTop?: string[];
  usings?: { nm: string; type: Type; bid?: string }[];
  classTmpls?: StructDef[]; // template のクラスの、型を当てはめる前の定義 (型検査が分ける)
}

// 演算名 -> 引数の数。演算の型と変換規則はC++の通常の算術変換に従う。
export const OPS: Record<string, number> = {
  add: 2, sub: 2, mul: 2, div: 2, idiv: 2, mod: 2, neg: 1,
  eq: 2, ne: 2, lt: 2, le: 2, gt: 2, ge: 2, cmp: 2,
  and: 2, or: 2, not: 1,
  bitAnd: 2, bitOr: 2, bitXor: 2, bitNot: 1, shl: 2, shr: 2,
  len: 1, paren: 1,
};
