// ブロックのモデル (見た目つきAST の元になる)。ブロック・口・スクリプトはすべて不変のIDを持つ。
// 値の穴(Arg)は、式のテキスト (lit。例: "xs[i] == 目標") か、はめ込まれたブロック (blk)。
export type Cat = "event" | "control" | "var" | "op" | "list" | "stl" | "func" | "type" | "class" | "string" | "draw" | "sound" | "input";
export type Shape = "hat" | "stack" | "cap" | "c" | "reporter" | "bool";
export type Expect = "bool" | "any"; // 穴の形: bool は六角、それ以外は丸

export type Part =
  | { k: "label"; s: string }
  | { k: "in"; name: string; exp?: Expect } // 値の穴
  | { k: "name"; name: string } // 名前 (宣言する変数名など)。白い角丸
  | { k: "type"; name: string }; // 型の表示 (色つきの小さなラベル)

export interface BlockDef {
  id: string;
  cat: Cat;
  shape: Shape;
  group: string; // パレットの見出し
  desc: string; // ブロックの説明 (マウスを乗せると出る)
  head: Part[] | ((b: Blk) => Part[]);
  mouths?: { label?: Part[] }[]; // C 形または hat 内の口
  plate?: boolean; // 置くだけで働く宣言 (const・struct など)。帽子ではなく板の形になる
}
// 下に何もつなげられないブロック。形にも「つめ」を出さない
export const noBelow = (d: BlockDef): boolean => d.shape === "cap" || !!d.plate || (d.shape === "hat" && !!d.mouths);

export type Arg = { lit: string } | { blk: Blk };
export interface Blk {
  id: string;
  def: string;
  args: Record<string, Arg | undefined>;
  bodies?: Record<string, Blk[]>; // 口の中身 ("body0", "body1")
  shadow?: Record<string, string>; // ブロックをはめる前に欄に書いてあった文字。外すと元に戻る
  extra?: Record<string, unknown>; // 関数の引数の一覧など、定義ごとの追加情報
}
// 折りたたみ (extra.folded)。口のあるブロックは中身を、関数や main の帽子は下につながったブロックを隠す。見た目だけで、変換には関係しない
// template の関数・クラスのブロック。どれも tparamText で < > の中を読む
export const TEMPLATE_FUNCS = ["template_func", "template_pack_func", "template_con_func", "template_req_func", "template_noexcept_func"];
export const TEMPLATE_METHODS = ["method_tmpl_def", "method_tmpl_static_def", "ctor_tmpl_def"];
// ふつうの関数と、演算子のブロック
export const FUNC_DEFS = ["func_def", "func_noexcept_def"];
export const OPERATOR_DEFS = ["operator_def", "operator_noexcept_def", "template_operator_def"];
// namespace の中に置ける関数
export const NS_FUNCS = ["method_def", "method_mods_def", "method_tmpl_def"];
export const TEMPLATE_CLASSES = ["template_class", "template_pack_class", "template_con_class"];
export function tparamText(b: Blk): string {
  const lit = (k: string) => { const a = b.args[k] as Arg | undefined; return a && "lit" in a ? a.lit.trim() : ""; };
  return /_pack_/.test(b.def) ? `typename... ${lit("tparam")}` : /_con_/.test(b.def) ? `${lit("con")} ${lit("tparam")}` : lit("tparam");
}
// 「ここで止まる」印 (extra.mark)。変換には関係しない
export const isMarked = (b: Blk): boolean => b.extra?.mark === true;
export const isFolded = (b: Blk): boolean => b.extra?.folded === true;
export const canFold = (d: BlockDef | undefined): boolean => !!d && (d.shape === "c" || d.shape === "hat");
export const foldsBelow = (d: BlockDef): boolean => d.shape === "hat" && !d.mouths && !d.plate;
// 作業場に置くコメント (付せん)。ブロックに付けたものの x, y は、ブロックの右上からの位置
export interface Note { x: number; y: number; w: number; h: number; text: string; folded?: boolean }
// ハットにつながっていないとき、グローバル変数になるブロック
export const GLOBAL_DEFS = new Set(["decl", "decl_array", "decl_std_array", "decl_uninit", "decl_const", "decl_static", "decl_auto", "class_new", "unique_new", "shared_new", "cpp_comment"]);
// 変数のブロック (とメモ) だけの塊。1つでもほかのブロックが混ざると、グローバル変数にはならない
export const isGlobalScript = (blocks: Blk[]): boolean => blocks.length > 0 && blocks.every((b) => GLOBAL_DEFS.has(b.def));
export interface Script {
  id: string;
  x: number;
  y: number;
  blocks: Blk[];
}
