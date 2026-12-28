// 組み込み関数の表 (ステージAPI。小さく固定して仕様書化する: 設計書 第8章)。
// 引数の型は IR 側の型。座標・大きさは double (int は暗黙に double になる)。
// 色は int の 0xRRGGBBAA。生成C++では最後にブロックIDが付く: rt_xxx(引数..., "L12")
import type { Type } from "./ir.ts";

export interface Builtin {
  params: Type[];
  ret?: Type; // なければ文として使う
  cpp: string; // ランタイムの関数名
  stage?: boolean; // 実行ウィンドウ(ステージ)を使う = 使った分だけ払う
  text?: boolean; // 文字をかく (フォントを読み込む)
  show?: boolean; // 最初の引数は、表示できる値なら何でもよい
  costume?: boolean; // コスチュームの宣言が必要
  sound?: boolean; // 音の宣言が必要 (最初の引数が string なら、音の名前)
  hits?: [number, number][]; // ヒットボックスを使う引数: [画像の名前, グループ (なければ -1)] の位置
}

const I: Type = { k: "int" };
const U: Type = { k: "uint" };
const D: Type = { k: "double" };
const B: Type = { k: "bool" };
const S: Type = { k: "string" };
const LU: Type = { k: "list", elem: U };
const LI: Type = { k: "list", elem: I };
const LD: Type = { k: "list", elem: D };
const LS: Type = { k: "list", elem: S };

export const BUILTINS: Record<string, Builtin> = {
  // ---- ペン (状態を持たず、毎回引数で渡す) ----
  clear_all: { params: [], cpp: "rt_clear_all", stage: true }, // 全消去
  clear_rect: { params: [D, D, D, D], cpp: "rt_clear_rect", stage: true }, // x y 幅 高さ (透明にする)
  fill_circle: { params: [D, D, D, U], cpp: "rt_fill_circle", stage: true }, // x y 半径 色
  fill_rect: { params: [D, D, D, D, U], cpp: "rt_fill_rect", stage: true }, // x y 幅 高さ 色
  fill_triangle: { params: [D, D, D, D, D, D, U], cpp: "rt_fill_triangle", stage: true }, // x1 y1 x2 y2 x3 y3 色 (単色のみ)
  draw_line: { params: [D, D, D, D, D, U], cpp: "rt_draw_line", stage: true }, // x1 y1 x2 y2 太さ 色 (カプセル形)
  draw_circle: { params: [D, D, D, D, U], cpp: "rt_draw_circle", stage: true }, // x y 半径 太さ 色 (輪。線の真ん中が半径)
  draw_rect: { params: [D, D, D, D, D, U], cpp: "rt_draw_rect", stage: true }, // x y 幅 高さ 太さ 色 (枠。内側にかく)
  fill_ellipse: { params: [D, D, D, D, U], cpp: "rt_fill_ellipse", stage: true }, // 中心の x y 幅 高さ 色
  fill_rect_rad: { params: [D, D, D, D, D, U], cpp: "rt_fill_rect_rad", stage: true }, // 中心の x y 幅 高さ 角度(ラジアン) 色
  // ---- 3D (x は右、y は上、z は手前。前後の重なりと影は GPU が計算する。rt_3d.hpp) ----
  camera3d: { params: [D, D, D, D, D, D], cpp: "rt_camera3d", stage: true }, // 場所 x y z 見る所 x y z
  camera3d_angle: { params: [D], cpp: "rt_camera3d_angle", stage: true }, // 上下に見える広さ (度)
  light3d: { params: [D, D, D], cpp: "rt_light3d", stage: true }, // 光が来るほうの x y z
  box3d: { params: [D, D, D, D, D, D, U], cpp: "rt_box3d", stage: true }, // 中心の x y z 幅 高さ 奥行き 色
  box3d_rad: { params: [D, D, D, D, D, D, D, D, D, U], cpp: "rt_box3d_rad", stage: true }, // 中心の x y z 幅 高さ 奥行き 横の向き 上下のかたむき 左右のかたむき (ラジアン) 色
  ball3d: { params: [D, D, D, D, U], cpp: "rt_ball3d", stage: true }, // x y z 半径 色
  cylinder3d: { params: [D, D, D, D, D, U], cpp: "rt_cylinder3d", stage: true }, // 中心の x y z 半径 高さ 色
  cone3d: { params: [D, D, D, D, D, U], cpp: "rt_cone3d", stage: true }, // 中心の x y z 半径 高さ 色 (上がとがる)
  line3d: { params: [D, D, D, D, D, D, D, U], cpp: "rt_line3d", stage: true }, // x1 y1 z1 x2 y2 z2 太さ 色
  triangle3d: { params: [D, D, D, D, D, D, D, D, D, U], cpp: "rt_triangle3d", stage: true }, // 3 つの点 色 (裏からも見える)
  model3d: { params: [S, D, D, D, D, D], cpp: "rt_model3d", stage: true }, // .obj のファイル x y z 大きさ (ファイルの何倍か) 横の向き (ラジアン)
  model3d_rad: { params: [S, D, D, D, D, D, D, D, U], cpp: "rt_model3d_rad", stage: true }, // .obj のファイル x y z 大きさ 横の向き 上下のかたむき 左右のかたむき (ラジアン) 重ねる色
  screen3d_x: { params: [D, D, D], ret: D, cpp: "rt_screen3d_x", stage: true }, // 3D の x y z が見える、画面の x
  screen3d_y: { params: [D, D, D], ret: D, cpp: "rt_screen3d_y", stage: true },
  ground3d_x: { params: [D, D, D], ret: D, cpp: "rt_ground3d_x", stage: true }, // 画面の x y が指す、高さ y の平らな所の x
  ground3d_z: { params: [D, D, D], ret: D, cpp: "rt_ground3d_z", stage: true },
  // ---- 文字 (x y は左上。_center は真ん中。大きさは px) ----
  draw_text: { params: [S, D, D, D, U], cpp: "rt_draw_text", stage: true, text: true, show: true }, // 文字 x y 大きさ 色
  draw_text_center: { params: [S, D, D, D, U], cpp: "rt_draw_text_center", stage: true, text: true, show: true },
  text_width: { params: [S, D], ret: D, cpp: "rt_text_width", stage: true, text: true, show: true }, // 文字 大きさ
  // ---- スタンプ (コスチュームをペン面へ描く。基準点を位置に合わせ、拡大してから回す) ----
  // 回転はラジアン (0 が右、増えると時計回り)。名前に _rad と明記する。拡大は負にすると反転。
  stamp: { params: [S, D, D], cpp: "rt_stamp", stage: true, costume: true }, // コスチューム名 x y
  stamp_rad: { params: [S, D, D, D, D], cpp: "rt_stamp_rad", stage: true, costume: true }, // 名前 x y 拡大 角度(ラジアン)
  stamp_i: { params: [I, D, D], cpp: "rt_stamp_i", stage: true, costume: true }, // コスチューム番号(0始まり) x y
  stamp_i_rad: { params: [I, D, D, D, D], cpp: "rt_stamp_i_rad", stage: true, costume: true }, // 番号 x y 拡大 角度(ラジアン)
  // ---- 画素の直接書き込み (行ごとに左から右、上から下。添字 = y * 幅 + x、色は 0xRRGGBBAA) ----
  // 図形はペンの命令のほうが速い。画素ごとに自分で計算する処理(自作ラスタライザなど)では、
  // 1回で書けるこちらのほうが軽い。長さが 幅×高さ と合わないとエラー停止。
  put_pixels: { params: [LU], cpp: "rt_put_pixels", stage: true }, // ペン面全体 (ステージの 幅×高さ)
  put_pixels_rect: { params: [I, I, I, I, LU], cpp: "rt_put_pixels_rect", stage: true }, // x y 幅 高さ 画素のリスト (はみ出しは切り捨て)
  stage_width: { params: [], ret: I, cpp: "rt_stage_width", stage: true },
  stage_height: { params: [], ret: I, cpp: "rt_stage_height", stage: true },
  window_size: { params: [I, I], cpp: "rt_window_size", stage: true }, // 幅 高さ (変わったときは、かいたものが消える)
  window_title: { params: [S], cpp: "rt_window_title", stage: true },
  fullscreen: { params: [B], cpp: "rt_fullscreen", stage: true },
  set_fps: { params: [I], cpp: "rt_set_fps", stage: true }, // 1 秒のフレーム数。0 なら上限なし
  // ---- 数学 (三角関数はラジアン。nan/inf になる入力はエラー停止) ----
  sin: { params: [D], ret: D, cpp: "std::sin" },
  cos: { params: [D], ret: D, cpp: "std::cos" },
  atan2: { params: [D, D], ret: D, cpp: "std::atan2" }, // y x -> ラジアン
  sqrt: { params: [D], ret: D, cpp: "std::sqrt" },
  pi: { params: [], ret: D, cpp: "std::numbers::pi_v<double>" },
  to_rad: { params: [D], ret: D, cpp: "rt_to_rad" }, // 度 -> ラジアン
  to_deg: { params: [D], ret: D, cpp: "rt_to_deg" }, // ラジアン -> 度
  to_int: { params: [D], ret: I, cpp: "rt_to_int" }, // 0方向へ切り捨て。int の範囲外はエラー停止
  // ---- 乱数 (標準では毎回同じ数列。どの環境・最適化でも同じ。random_randomize() で毎回変わる) ----
  random_int: { params: [I, I], ret: I, cpp: "rt_random_int" }, // 最小 最大 (両端を含む)。最小 > 最大 はエラー停止
  random_double: { params: [], ret: D, cpp: "rt_random_double" }, // 0 以上 1 未満
  random_seed: { params: [I], cpp: "rt_random_seed" }, // 数列の出発点を決める。同じ値なら同じ数列
  random_randomize: { params: [], cpp: "rt_random_randomize" }, // 時刻などから出発点を決める (実行のたびに変わる)
  // ---- 色 ----
  rgba: { params: [I, I, I, I], ret: U, cpp: "rt_rgba" }, // 各 0〜255。範囲外はエラー停止
  hsv: { params: [D, D, D], ret: U, cpp: "rt_hsv" }, // 色合い (度。360 で 1 周) あざやかさ 明るさ (0〜100)。不透明
  // ---- 入力 (物理位置ベースのキー名: "A" "Space" "Left" "Return" など) ----
  key_held: { params: [S], ret: B, cpp: "rt_key_held", stage: true },
  mouse_x: { params: [], ret: D, cpp: "rt_mouse_x", stage: true },
  mouse_y: { params: [], ret: D, cpp: "rt_mouse_y", stage: true },
  mouse_held: { params: [S], ret: B, cpp: "rt_mouse_held", stage: true }, // "left" "right" "middle"
  key_pressed: { params: [S], ret: B, cpp: "rt_key_pressed", stage: true }, // このフレームで押した
  key_released: { params: [S], ret: B, cpp: "rt_key_released", stage: true },
  mouse_pressed: { params: [S], ret: B, cpp: "rt_mouse_pressed", stage: true },
  mouse_released: { params: [S], ret: B, cpp: "rt_mouse_released", stage: true },
  mouse_wheel: { params: [], ret: D, cpp: "rt_mouse_wheel", stage: true }, // 奥へ回すとプラス
  // ---- 当たり判定 (画面を使わない計算だけ) ----
  hit_circle: { params: [D, D, D, D, D, D], ret: B, cpp: "rt_hit_circle" }, // x1 y1 半径1 x2 y2 半径2
  hit_rect: { params: [D, D, D, D, D, D, D, D], ret: B, cpp: "rt_hit_rect" }, // x1 y1 幅1 高さ1 x2 y2 幅2 高さ2
  hit_circle_rect: { params: [D, D, D, D, D, D, D], ret: B, cpp: "rt_hit_circle_rect" }, // 円の x y 半径 四角の x y 幅 高さ
  point_in_rect: { params: [D, D, D, D, D, D], ret: B, cpp: "rt_point_in_rect" }, // 点の x y 四角の x y 幅 高さ
  point_in_circle: { params: [D, D, D, D, D], ret: B, cpp: "rt_point_in_circle" }, // 点の x y 円の x y 半径
  // 画像のヒットボックスどうし。グループが "" なら全部の形で調べる
  costume_hit: { params: [S, D, D, S, D, D], ret: B, cpp: "rt_costume_hit", stage: true, costume: true, hits: [[0, -1], [3, -1]] }, // 名前1 x1 y1 名前2 x2 y2
  costume_hit_group: { params: [S, S, D, D, S, S, D, D], ret: B, cpp: "rt_costume_hit_group", stage: true, costume: true, hits: [[0, 1], [4, 5]] }, // 名前 グループ x y を2つ
  costume_hit_rad: { params: [S, S, D, D, D, D, S, S, D, D, D, D], ret: B, cpp: "rt_costume_hit_rad", stage: true, costume: true, hits: [[0, 1], [6, 7]] }, // 名前 グループ x y 拡大 角度 を2つ
  costume_hit_point: { params: [S, S, D, D, D, D], ret: B, cpp: "rt_costume_hit_point", stage: true, costume: true, hits: [[0, 1]] }, // 名前 グループ x y 点の x y
  costume_hit_point_rad: { params: [S, S, D, D, D, D, D, D], ret: B, cpp: "rt_costume_hit_point_rad", stage: true, costume: true, hits: [[0, 1]] }, // 名前 グループ x y 拡大 角度 点の x y
  // ---- 数学拡張 (<cmath>, <numbers>, <algorithm>) ----
  tan: { params: [D], ret: D, cpp: "rt_tan" },
  asin: { params: [D], ret: D, cpp: "rt_asin" },
  acos: { params: [D], ret: D, cpp: "rt_acos" },
  atan: { params: [D], ret: D, cpp: "rt_atan" },
  sinh: { params: [D], ret: D, cpp: "rt_sinh" },
  cosh: { params: [D], ret: D, cpp: "rt_cosh" },
  tanh: { params: [D], ret: D, cpp: "rt_tanh" },
  exp: { params: [D], ret: D, cpp: "rt_exp" },
  log: { params: [D], ret: D, cpp: "rt_log" },
  log10: { params: [D], ret: D, cpp: "rt_log10" },
  log2: { params: [D], ret: D, cpp: "rt_log2" },
  pow: { params: [D, D], ret: D, cpp: "rt_pow" },
  hypot: { params: [D, D], ret: D, cpp: "rt_hypot" },
  fabs: { params: [D], ret: D, cpp: "rt_fabs" },
  iabs: { params: [I], ret: I, cpp: "rt_iabs" },
  floor: { params: [D], ret: D, cpp: "rt_floor" },
  ceil: { params: [D], ret: D, cpp: "rt_ceil" },
  round: { params: [D], ret: D, cpp: "rt_round" },
  trunc: { params: [D], ret: D, cpp: "rt_trunc" },
  fmod: { params: [D, D], ret: D, cpp: "rt_fmod" },
  sign: { params: [D], ret: D, cpp: "rt_sign" },
  min_d: { params: [D, D], ret: D, cpp: "rt_min_d" },
  max_d: { params: [D, D], ret: D, cpp: "rt_max_d" },
  clamp_d: { params: [D, D, D], ret: D, cpp: "rt_clamp_d" },
  min_i: { params: [I, I], ret: I, cpp: "rt_min_i" },
  max_i: { params: [I, I], ret: I, cpp: "rt_max_i" },
  clamp_i: { params: [I, I, I], ret: I, cpp: "rt_clamp_i" },
  lerp: { params: [D, D, D], ret: D, cpp: "rt_lerp" },
  is_nan: { params: [D], ret: B, cpp: "rt_is_nan" },
  is_inf: { params: [D], ret: B, cpp: "rt_is_inf" },
  is_finite: { params: [D], ret: B, cpp: "rt_is_finite" },
  euler: { params: [], ret: D, cpp: "std::numbers::e_v<double>" },
  tau: { params: [], ret: D, cpp: "(2.0 * std::numbers::pi_v<double>)" },
  to_double: { params: [I], ret: D, cpp: "rt_to_double" },
  to_uint: { params: [I], ret: U, cpp: "rt_to_uint" },
  // ---- 文字列操作 (<string>, <cctype>) ----
  str_len: { params: [S], ret: I, cpp: "rt_str_len" },
  str_sub: { params: [S, I, I], ret: S, cpp: "rt_str_sub" },
  str_find: { params: [S, S], ret: I, cpp: "rt_str_find" },
  str_rfind: { params: [S, S], ret: I, cpp: "rt_str_rfind" },
  str_contains: { params: [S, S], ret: B, cpp: "rt_str_contains" },
  str_starts_with: { params: [S, S], ret: B, cpp: "rt_str_starts_with" },
  str_ends_with: { params: [S, S], ret: B, cpp: "rt_str_ends_with" },
  str_replace: { params: [S, S, S], ret: S, cpp: "rt_str_replace" },
  str_upper: { params: [S], ret: S, cpp: "rt_str_upper" },
  str_lower: { params: [S], ret: S, cpp: "rt_str_lower" },
  str_trim: { params: [S], ret: S, cpp: "rt_str_trim" },
  str_repeat: { params: [S, I], ret: S, cpp: "rt_str_repeat" },
  str_concat: { params: [S, S], ret: S, cpp: "rt_str_concat" },
  str_from_int: { params: [I], ret: S, cpp: "rt_str_from_int" },
  str_from_uint: { params: [U], ret: S, cpp: "rt_str_from_uint" },
  str_from_double: { params: [D], ret: S, cpp: "rt_str_from_double" },
  str_from_bool: { params: [B], ret: S, cpp: "rt_str_from_bool" },
  str_to_int: { params: [S], ret: I, cpp: "std::stoi" },
  str_to_double: { params: [S], ret: D, cpp: "std::stod" },
  char_code: { params: [S, I], ret: I, cpp: "rt_char_code" },
  char_from_code: { params: [I], ret: S, cpp: "rt_char_from_code" },
  str_split: { params: [S, S], ret: LS, cpp: "rt_str_split" },
  str_join: { params: [LS, S], ret: S, cpp: "rt_str_join" },
  // ---- コレクション・アルゴリズム (<algorithm>, <numeric>) ----
  sorted_int: { params: [LI], ret: LI, cpp: "rt_sorted_int" },
  reversed_int: { params: [LI], ret: LI, cpp: "rt_reversed_int" },
  unique_int: { params: [LI], ret: LI, cpp: "rt_unique_int" },
  range_int: { params: [I, I], ret: LI, cpp: "rt_range_int" },
  sum_int: { params: [LI], ret: I, cpp: "rt_sum_int" },
  min_list_i: { params: [LI], ret: I, cpp: "rt_min_list_i" },
  max_list_i: { params: [LI], ret: I, cpp: "rt_max_list_i" },
  find_int: { params: [LI, I], ret: I, cpp: "rt_find_int" },
  contains_int: { params: [LI, I], ret: B, cpp: "rt_contains_int" },
  count_int: { params: [LI, I], ret: I, cpp: "rt_count_int" },
  sorted_double: { params: [LD], ret: LD, cpp: "rt_sorted_double" },
  reversed_double: { params: [LD], ret: LD, cpp: "rt_reversed_double" },
  sum_double: { params: [LD], ret: D, cpp: "rt_sum_double" },
  min_list_d: { params: [LD], ret: D, cpp: "rt_min_list_d" },
  max_list_d: { params: [LD], ret: D, cpp: "rt_max_list_d" },
  sorted_str: { params: [LS], ret: LS, cpp: "rt_sorted_str" },
  reversed_str: { params: [LS], ret: LS, cpp: "rt_reversed_str" },
  find_str: { params: [LS, S], ret: I, cpp: "rt_find_str" },
  contains_str: { params: [LS, S], ret: B, cpp: "rt_contains_str" },
  // ---- ビット演算 (C++20 <bit>) ----
  bit_popcount: { params: [U], ret: I, cpp: "rt_bit_popcount" },
  bit_clz: { params: [U], ret: I, cpp: "rt_bit_clz" },
  bit_ctz: { params: [U], ret: I, cpp: "rt_bit_ctz" },
  bit_width: { params: [U], ret: I, cpp: "rt_bit_width" },
  bit_rotl: { params: [U, I], ret: U, cpp: "rt_bit_rotl" },
  bit_rotr: { params: [U, I], ret: U, cpp: "rt_bit_rotr" },
  // ---- 音 (音量と速さは 1 が元のまま) ----
  sound_play: { params: [S], cpp: "rt_sound_play", stage: true, sound: true }, // 名前
  sound_play_ex: { params: [S, D, D], cpp: "rt_sound_play_ex", stage: true, sound: true }, // 名前 音量 速さ
  sound_loop: { params: [S, D], cpp: "rt_sound_loop", stage: true, sound: true }, // 名前 音量
  sound_stop: { params: [S], cpp: "rt_sound_stop", stage: true, sound: true },
  sound_stop_all: { params: [], cpp: "rt_sound_stop_all", stage: true, sound: true },
  sound_volume: { params: [D], cpp: "rt_sound_volume", stage: true, sound: true }, // 全体の音量
  sound_playing: { params: [S], ret: B, cpp: "rt_sound_playing", stage: true, sound: true },
  // ---- 時間・デバッグ・I/O・ファイル・環境変数 ----
  time_ms: { params: [], ret: I, cpp: "rt_time_ms" },
  time_sec: { params: [], ret: D, cpp: "rt_time_sec" },
  unix_time: { params: [], ret: I, cpp: "rt_unix_time" },
  frame_count: { params: [], ret: I, cpp: "rt_frame_count", stage: true },
  assert_true: { params: [B, S], cpp: "rt_assert_true" },
  panic: { params: [S], cpp: "rt_panic" },
  print_inline: { params: [S], cpp: "rt_print_inline" },
  read_line: { params: [], ret: S, cpp: "rt_read_line" },
  input_int: { params: [], ret: I, cpp: "rt_input_int" },
  input_double: { params: [], ret: D, cpp: "rt_input_double" },
  file_exists: { params: [S], ret: B, cpp: "rt_file_exists" },
  read_text_file: { params: [S], ret: S, cpp: "rt_read_text_file" },
  write_text_file: { params: [S, S], cpp: "rt_write_text_file" },
  append_text_file: { params: [S, S], cpp: "rt_append_text_file" },
  env_get: { params: [S], ret: S, cpp: "rt_env_get" },
};
