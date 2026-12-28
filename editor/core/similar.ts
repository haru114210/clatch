// 類似ブロックへの変換ルール。
// 引数や本体 (bodies) を可能な限り保持しつつ block.def を切り替える。
import type { Arg, Blk, BlockDef } from "./model.ts";
import { DEFAULT_ARGS, DEFS } from "./defs.ts";
import { stdArrayText } from "./typesyntax.ts";

export interface SimilarTarget {
  def: string;
  label: string;
  note?: string;
}

// 同じ仲間のブロック。形 (文・値・条件) が同じものどうしだけを入れ替えられる
const GROUP_IDS: Record<string, string> = {
  decl: "decl decl_uninit decl_const decl_auto decl_static",
  declArray: "decl_array decl_std_array decl",
  catchKind: "catch catch_all",
  jump2: "throw rethrow",
  assign: "set add_to sub_to mul_to div_to mod_to and_to or_to xor_to shl_to shr_to inc dec",
  incValue: "post_inc pre_inc post_dec pre_dec",
  forLoop: "for cpu_for gpu_for",
  forEach: "for_each cpu_for_each gpu_for_each",
  condLoop: "while do_while forever",
  condBranch: "if if_else else_if else if_constexpr",
  jump: "break continue goto",
  smartPtr: "unique_new shared_new class_new",
  makePtr: "make_unique make_shared new_obj",
  typeDecl: "class_def class_extends struct_def struct_extends template_class union_def",
  templateFunc: "template_func template_pack_func template_con_func template_req_func template_noexcept_func",
  funcDecl: "func_def func_noexcept_def",
  operatorDecl: "operator_def operator_noexcept_def template_operator_def",
  templateClass: "template_class template_pack_class template_con_class",
  conceptDef: "concept_def concept_req_def",
  innerType: "inner_struct inner_class inner_extends inner_union",
  convDef: "conv_def explicit_conv_def",
  methodDecl: "method_def method_const_def method_static_def virtual_method_def virtual_const_def override_method_def override_const_def method_mods_def method_tmpl_def method_tmpl_static_def",
  pureVirtual: "pure_virtual_def pure_virtual_const_def",
  ctor: "ctor_def ctor_base_def ctor_init_def ctor_move_def ctor_tmpl_def",
  pairPart: "pair_first pair_second",
  setMut: "set_insert set_erase",
  queueGet: "q_front q_top",
  queueMut: "q_push q_pop",
  itEnds: "it_begin it_end",
  minMaxEl: "max_element min_element",
  range1: "find_if count_if",
  range2: "all_of any_of",
  del: "delete_obj delete_arr",
  scopeLike: "scope defer",
  access: "class_public class_protected class_private",
  arith: "op_add op_sub op_mul op_div op_mod min max pow fmod",
  cmp: "op_eq op_ne op_lt op_le op_gt op_ge",
  logic: "op_and op_or op_xor op_xand op_nand op_nor",
  bit: "op_bit_and op_bit_or op_bit_xor op_shl op_shr",
  round: "round floor ceil trunc abs sqrt",
  trig: "sin cos tan asin acos atan sinh cosh tanh",
  log: "exp log log2 log10",
  angleConv: "to_rad to_deg",
  floatPred: "is_nan is_inf is_finite",
  strFind: "str_find str_rfind",
  strPred: "str_contains str_starts_with str_ends_with",
  strUnary: "str_upper str_lower str_trim",
  strToNum: "str_to_int str_to_double",
  stamp: "stamp stamp_rad stamp_i stamp_i_rad",
  soundPlay: "sound_play sound_wait sound_play_ex sound_loop sound_stop",
  costumeHit: "costume_hit costume_hit_group costume_hit_rad",
  costumeHitPoint: "costume_hit_point costume_hit_point_rad",
  mouseAxis: "mouse_x mouse_y",
  stageSize: "stage_width stage_height",
  listMut: "list_append list_insert list_erase list_resize list_pop_back list_clear push_front pop_front",
  listOrder: "sort reverse shuffle",
  listNew: "sorted reversed unique",
  listValue: "sum min_of max_of op_len list_front list_back",
  listFind: "index_of count_of",
  print: "print print2 print3 print_inline cout",
  keys: "key_held key_pressed key_released",
  buttons: "mouse_held mouse_pressed mouse_released",
  drawText: "draw_text draw_text_center",
  input: "read_line input_int input_double",
  time: "time_sec time_ms unix_time",
  file: "write_text_file append_text_file",
};
const inGroup = (g: string, id: string) => GROUP_IDS[g].split(" ").includes(id);
// メニューに出す名前。ブロックの見た目の文字をそのまま使い、欄は … にする
export function blockTitle(d: BlockDef): string {
  const parts = typeof d.head === "function" ? [] : d.head;
  return parts.map((p) => (p.k === "label" ? p.s : "…")).join(" ").replace(/\s+\)/g, ")").replace(/\(\s+/g, "(") || d.id;
}


const litOrDefault = (def: string, arg: string, fallback = "0"): Arg => {
  const v = DEFAULT_ARGS[def]?.[arg];
  return { lit: v !== undefined ? v : fallback };
};

const renameArg = (args: Record<string, Arg | undefined>, from: string, to: string) => {
  if (args[from] !== undefined && args[to] === undefined) {
    args[to] = args[from];
  }
  if (from !== to) delete args[from];
};

export function getSimilarTargets(
  blk: Blk,
  defs: Record<string, BlockDef>,
): SimilarTarget[] {
  const curDef = defs[blk.def];
  if (!curDef) return [];
  const out: SimilarTarget[] = [];
  const seen = new Set<string>();
  for (const group of Object.keys(GROUP_IDS)) {
    if (!inGroup(group, blk.def)) continue;
    for (const id of GROUP_IDS[group].split(" ")) {
      if (id === blk.def || seen.has(id)) continue;
      const targetDef = defs[id];
      if (!targetDef) continue;
      // ブロック形状が互換でないものは除外してツリー破損を防ぐ
      if (targetDef.shape !== curDef.shape) continue;
      seen.add(id);
      out.push({ def: id, label: `${blockTitle(targetDef)}${id === "ctor_base_def" ? " (親に値を渡す)" : ""}` });
    }
  }
  return out;
}

/**
 * ブロックを類似ブロックに変換する。
 * @returns ユーザーに知らせる補足メッセージ（なければ null）
 */
export function convertToSimilar(blk: Blk, targetDef: string): string | null {
  const from = blk.def;
  if (from === targetDef) return null;
  const args = blk.args;
  let note: string | null = null;

  // --- 宣言系 ---
  if (inGroup("decl", from) && inGroup("decl", targetDef)) {
    if (targetDef === "decl_uninit") {
      if (args.value !== undefined) note = "※ 初期値は削除されました (Ctrl+Z で戻せます)";
      delete args.value;
    } else {
      args.value ??= litOrDefault(targetDef, "value", "0");
    }
    if (targetDef === "decl_auto") {
      delete args.type;
    } else {
      args.type ??= litOrDefault(targetDef, "type", "int");
    }
    args.name ??= litOrDefault(targetDef, "name", "x");
  }

  // --- std::array ⇔ 型の欄に array<型, 大きさ> と書いた変数 ---
  else if (from === "decl_std_array" && targetDef === "decl") {
    const t = args.type, n = args.size;
    if (t && "lit" in t && n && "lit" in n) { args.type = { lit: stdArrayText(t.lit, n.lit) }; delete args.size; }
  } else if (from === "decl" && targetDef === "decl_std_array") {
    const m = args.type && "lit" in args.type ? /^\s*(?:std::)?array\s*<(.*),([^,<>]*)>\s*$/.exec(args.type.lit) : null;
    if (m) { args.type = { lit: m[1].trim() }; args.size = { lit: m[2].trim() }; }
  }

  // --- 代入・増減 ---
  else if (inGroup("assign", from) && inGroup("assign", targetDef)) {
    const isIncDec = (id: string) => id === "inc" || id === "dec";
    if (isIncDec(targetDef)) {
      if (args.value && !("lit" in args.value && args.value.lit === "1")) note = "※ 右側の値は消えました (Ctrl+Z で戻せます)";
      delete args.value;
    } else if (isIncDec(from)) {
      args.value = { lit: "1" };
    } else {
      args.value ??= { lit: "0" };
    }
    args.target ??= { lit: "x" };
  }

  // --- 条件ループ (while / do_while / forever) ---
  else if (inGroup("condLoop", from) && inGroup("condLoop", targetDef)) {
    if (targetDef === "forever") {
      if (args.cond !== undefined) note = "※ 条件式は削除されました (Ctrl+Z で戻せます)";
      delete args.cond;
    } else {
      args.cond ??= litOrDefault(targetDef, "cond", "true");
    }
  }

  // --- 条件分岐 (if / if_else / else_if / else) ---
  else if (inGroup("condBranch", from) && inGroup("condBranch", targetDef)) {
    if (targetDef === "else") {
      if (args.cond !== undefined) note = "※ 条件式は削除されました (Ctrl+Z で戻せます)";
      delete args.cond;
    } else {
      args.cond ??= { lit: "true" };
    }
    if (!blk.bodies) blk.bodies = {};
    if (!blk.bodies.body0) blk.bodies.body0 = [];
    if (targetDef === "if_else") {
      if (!blk.bodies.body1) blk.bodies.body1 = [];
    } else if (blk.bodies.body1) {
      if (blk.bodies.body1.length > 0) {
        note = "※ else の中のブロックは削除されました (Ctrl+Z で戻せます)";
      }
      delete blk.bodies.body1;
    }
  }

  // --- class / struct ---
  else if (inGroup("typeDecl", from) && inGroup("typeDecl", targetDef)) {
    if (!targetDef.startsWith("template_")) delete args.tparam; else args.tparam ??= { lit: "T" };
    if (targetDef === "class_extends" || targetDef === "struct_extends") {
      args.base ??= litOrDefault("class_extends", "base", "Base");
    } else {
      delete args.base;
    }
    args.name ??= litOrDefault(targetDef, "name", "MyType");
    if (!blk.bodies) blk.bodies = {};
    if (!blk.bodies.body0) blk.bodies.body0 = [];
  }

  // --- 文字列判定 (needle / prefix / suffix) ---
  else if (inGroup("strPred", from) && inGroup("strPred", targetDef)) {
    const keyOf = (id: string) =>
      id === "str_starts_with" ? "prefix" : id === "str_ends_with" ? "suffix" : "needle";
    renameArg(args, keyOf(from), keyOf(targetDef));
    args.s ??= litOrDefault(targetDef, "s", '""');
    const tk = keyOf(targetDef);
    args[tk] ??= litOrDefault(targetDef, tk, '""');
  }

  // --- スタンプ ---
  else if (inGroup("stamp", from) && inGroup("stamp", targetDef)) {
    const fromIdx = from === "stamp_i" || from === "stamp_i_rad";
    const toIdx = targetDef === "stamp_i" || targetDef === "stamp_i_rad";
    const toRad = targetDef === "stamp_rad" || targetDef === "stamp_i_rad";
    if (fromIdx && !toIdx) {
      renameArg(args, "i", "name");
      args.name ??= { lit: '"ship"' };
    } else if (!fromIdx && toIdx) {
      renameArg(args, "name", "i");
      args.i ??= { lit: "0" };
    }
    args.x ??= { lit: "320" };
    args.y ??= { lit: "240" };
    if (toRad) {
      args.scale ??= { lit: "1" };
      args.angle ??= { lit: "0" };
    } else {
      delete args.scale;
      delete args.angle;
    }
  }

  // --- リスト変更 ---
  else if (["list_append", "list_erase", "list_resize"].includes(from) && ["list_append", "list_erase", "list_resize"].includes(targetDef)) {
    const keyOf = (id: string) =>
      id === "list_erase" ? "index" : id === "list_resize" ? "size" : "value";
    renameArg(args, keyOf(from), keyOf(targetDef));
    args.list ??= { lit: "xs" };
    const tk = keyOf(targetDef);
    args[tk] ??= { lit: "0" };
  }

  // --- 残り: 足りない欄は、余った欄の値を順に使い、それもなければ初期値にする ---
  const names = (id: string) => { const d = DEFS[id]; return typeof d?.head === "function" ? [] : [...(d?.head ?? []), ...(d?.mouths ?? []).flatMap((m) => m.label ?? [])].flatMap((p) => ("name" in p ? [{ name: p.name, k: p.k }] : [])); };
  const want = names(targetDef);
  const spare = names(from).filter((p) => args[p.name] !== undefined && !want.some((w) => w.name === p.name));
  for (const w of want) {
    if (args[w.name] !== undefined) continue;
    const at = spare.findIndex((p) => p.k === w.k); // 同じ種類の欄どうしで受けつぐ
    if (at >= 0) renameArg(args, spare.splice(at, 1)[0].name, w.name);
    else args[w.name] = { lit: DEFAULT_ARGS[targetDef]?.[w.name] ?? "" };
  }
  for (const { name: s } of spare) {
    const a = args[s];
    if (a && ("blk" in a || a.lit.trim())) note ??= "※ 使わない欄の中身は消えました (Ctrl+Z で戻せます)";
    delete args[s];
  }

  // --- 口の数をそろえる ---
  const mouths = DEFS[targetDef]?.mouths?.length ?? (DEFS[targetDef]?.shape === "c" ? 1 : 0);
  for (let i = 0; i < mouths; i++) (blk.bodies ??= {})[`body${i}`] ??= [];
  for (const k of Object.keys(blk.bodies ?? {})) {
    if (Number(k.slice(4)) < mouths) continue;
    if (blk.bodies![k].length) note = "※ 中のブロックは削除されました (Ctrl+Z で戻せます)";
    delete blk.bodies![k];
  }

  blk.def = targetDef;
  return note;
}
