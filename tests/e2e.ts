// IR -> C++ -> コンパイル -> 実行 の結果を確かめる。実行: node tests/e2e.ts  (g++ が必要)
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile, runExe, toCpp } from "../src/build.ts";
import { expectedRgba, hashRgba, makePng, randSamples } from "./png_util.ts";
import type { PngSpec } from "./png_util.ts";

if (spawnSync("g++", ["--version"]).error) {
  console.log("g++ が見つからないのでスキップします");
  process.exit(0);
}

const W = (body: string, pre = "") => `${pre}\nmain {\n${body}\n}`;
interface Case { name: string; src: string; out?: string; code?: number | "nonzero"; err?: string; frames?: number; files?: Record<string, Buffer> }
// ---- PNG デコーダの確認用: いろいろな形式の画像を作る ----
const pngSpecs: { name: string; spec: PngSpec }[] = [
  { name: "rgba8", spec: { w: 7, h: 6, colorType: 6, depth: 8, samples: randSamples(7, 6, 4, 8, 1) } },
  { name: "rgb8", spec: { w: 6, h: 4, colorType: 2, depth: 8, samples: randSamples(6, 4, 3, 8, 2), compress: "fixed" } },
  { name: "gray8", spec: { w: 5, h: 3, colorType: 0, depth: 8, samples: randSamples(5, 3, 1, 8, 3), compress: "stored" } },
  { name: "graya8", spec: { w: 4, h: 4, colorType: 4, depth: 8, samples: randSamples(4, 4, 2, 8, 4) } },
  { name: "pal8", spec: { w: 5, h: 4, colorType: 3, depth: 8, samples: randSamples(5, 4, 1, 3, 5), palette: [[255, 0, 0], [0, 255, 0], [0, 0, 255], [9, 8, 7], [1, 2, 3], [250, 251, 252], [10, 20, 30], [40, 50, 60]], trns: [0, 128, 255] } },
  { name: "pal4", spec: { w: 5, h: 3, colorType: 3, depth: 4, samples: randSamples(5, 3, 1, 4, 6), palette: Array.from({ length: 16 }, (_, k) => [k * 16, 255 - k * 8, k]) } },
  { name: "pal2", spec: { w: 7, h: 2, colorType: 3, depth: 2, samples: randSamples(7, 2, 1, 2, 7), palette: [[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12]], trns: [200, 100] } },
  { name: "gray1", spec: { w: 9, h: 3, colorType: 0, depth: 1, samples: randSamples(9, 3, 1, 1, 8) } },
  { name: "gray4", spec: { w: 5, h: 2, colorType: 0, depth: 4, samples: randSamples(5, 2, 1, 4, 9) } },
  { name: "rgba16", spec: { w: 3, h: 3, colorType: 6, depth: 16, samples: randSamples(3, 3, 4, 16, 10) } },
  { name: "gray8key", spec: { w: 6, h: 2, colorType: 0, depth: 8, samples: [[0, 5, 5, 9, 5, 1], [5, 5, 2, 3, 5, 5]], trns: [0, 5] } },
  { name: "rgb8key", spec: { w: 4, h: 2, colorType: 2, depth: 8, samples: [[1, 2, 3, 9, 9, 9, 1, 2, 3, 4, 5, 6], [7, 7, 7, 1, 2, 3, 0, 0, 0, 1, 2, 3]], trns: [0, 1, 0, 2, 0, 3] } },
  { name: "big", spec: { w: 64, h: 48, colorType: 6, depth: 8, samples: randSamples(64, 48, 4, 8, 11) } }, // 動的ハフマンになる大きさ
];
const pngFiles: Record<string, Buffer> = {};
pngSpecs.forEach((p) => (pngFiles[`${p.name}.png`] = makePng(p.spec)));
const pngSrc = pngSpecs.map((p, k) => `costume ${p.name}#c${k} "${p.name}.png"`).join("\n") + "\non flag { stamp(\"rgba8\", 0, 0) }";
const pngOut = pngSpecs.map((p) => `costume ${p.name} ${p.spec.w}x${p.spec.h} hash=${hashRgba(expectedRgba(p.spec))}`).join("\n") + "\nf0 stamp rgba8 0 0 1 0\n";
const tinyPng = makePng({ w: 1, h: 1, colorType: 6, depth: 8, samples: [[1, 2, 3, 4]] });

// ---- 乱数: 独立に書いた BigInt 版の xoshiro256** と突き合わせる ----
const M64 = (1n << 64n) - 1n;
function makeRng(seed: bigint) {
  let x = seed & M64;
  const sm = () => { x = (x + 0x9e3779b97f4a7c15n) & M64; let z = x; z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64; z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64; return z ^ (z >> 31n); };
  const s = [sm(), sm(), sm(), sm()];
  const rotl = (v: bigint, k: bigint) => ((v << k) | (v >> (64n - k))) & M64;
  const next = () => {
    const r = (rotl((s[1] * 5n) & M64, 7n) * 9n) & M64;
    const t = (s[1] << 17n) & M64;
    s[2] ^= s[0]; s[3] ^= s[1]; s[1] ^= s[2]; s[0] ^= s[3]; s[2] ^= t; s[3] = rotl(s[3], 45n);
    return r;
  };
  const int = (a: bigint, b: bigint) => {
    const range = b - a + 1n, thr = ((1n << 64n) - range) % range;
    let r; do r = next(); while (r < thr);
    return a + (r % range);
  };
  const dbl = () => Number(next() >> 11n) / 9007199254740992;
  return { int, dbl };
}
const rA = makeRng(12345n);
const seededInts = [rA.int(0n, 99n), rA.int(0n, 99n), rA.int(0n, 99n)];
const seededDouble = rA.dbl();
const randSeeded = seededInts.join("\n") + "\n" + seededDouble.toPrecision(6) + "\n" + rA.int(-5n, 5n) + "\n7\n";
const rB = makeRng(0n);
const randDefault = [rB.int(0n, 9n), rB.int(0n, 9n), rB.int(0n, 9n), rB.int(1000000000n, 2000000000n)].join("\n") + "\n";

const cases: Case[] = [
  { name: "範囲 for は固定長配列にも使える (コピーと &)", src: W(`var a#a: array<int, 3>
a#a[0] = 1
a#a[1] = 2
a#a[2] = 3
for x#x in a#a { print(x#x) }
for &y#y in a#a { y#y = y#y * 10 }
print(a#a[2])`), out: "1\n2\n3\n30\n" },
  { name: "範囲 for は配列にも使える", src: W(`var a#a: array<int, 3>
a#a[0] = 1
a#a[1] = 2
a#a[2] = 3
for &x#x in a#a { x#x = x#x * 10 }
for y#y in a#a { print(y#y) }`), out: "10\n20\n30\n" },
  { name: "GPU for（段階1: CPU で実行）", src: W(`var a#a: array<int, 5>
gpu for var i#i: int = 0; i#i < 5; i#i += 1 { a#a[i#i] = i#i * i#i }
print(a#a[4])
gpu for var j#j: int = 1; j#j < 4; j#j += 1 { a#a[j#j] = a#a[j#j] + 1 }
print(a#a[3])`), out: "16\n10\n" },
  { name: "固定長配列と resize", src: W(`var a#a: array<int, 3>
a#a[0] = 5
a#a[2] = a#a[0] * 2
print(a#a[2])
var l#l: list<int>
list_resize(l#l, 4)
print(len(l#l))
print(l#l[3])`), out: "10\n4\n0\n" },
  { name: "メソッド呼び出し", src: W(`var p#p: P#s = P#s{1}
p#p.add(4)
print(p#p.get() * 2)`, `struct P#s { x#x: int }
func P__add#a(this#t1: ref<P#s>, d#d: int) { this#t1.x#x += d#d }
func P__get#g(this#t2: ref<P#s>) -> int { return this#t2.x#x }`), out: "10\n" },
  { name: "list の削除と全消去", src: W(`var l#l: list<int>
append(l#l, 1)
append(l#l, 2)
append(l#l, 3)
list_erase(l#l, 1)
print(l#l[1])
list_clear(l#l)
print(len(l#l))`), out: "3\n0\n" },
  { name: "範囲 for の & と *", src: W(`var l#l: list<int>
append(l#l, 1)
append(l#l, 2)
for &x#x in l#l { x#x *= 10 }
for *p#p in l#l { *p#p += 1 }
for y#y in l#l { print(y#y)
 y#y = 0 }
print(l#l[0])`), out: "11\n21\n11\n" },
  { name: "enum と switch", src: W(`var s#s: 状態#S = 状態#S.歩く
switch s#s { case 状態#S.待機 { print(1) } case 状態#S.歩く { print(2) } }
print(s#s == 状態#S.歩く ? 3 : 4)`, `enum 状態#S { 待機, 歩く }`), out: "2\n3\n" },
  { name: "範囲 for と三項演算子", src: W(`var l#l: list<int>
append(l#l, 1)
append(l#l, 2)
append(l#l, 3)
var s#s: int = 0
for x#x in l#l { s#s += x#x > 1 ? x#x : 10
 append(l#l, x#x) }
print(s#s)
print(len(l#l))`), out: "15\n6\n" },
  { name: "ポインタ・参照・const・乗算との区別", src: W(`var a#a: int = 6
var p#p: ptr<int> = &a#a
var r#r: ref<int> = a#a
r#r = 7
print(*p#p * *p#p)
const q#q: ptr<int> = p#p
*q#q = 3
print(a#a * 2)`), out: "49\n6\n" },
  { name: "構造体へのポインタと ref 引数", src: W(`var n#n: 節#s = 節#s{1, nullptr}
var m#m: 節#s = 節#s{2, &n#n}
増やす#f(n#n)
print((*m#m.次#x).値#v)`, `struct 節#s { 値#v: int 次#x: ptr<節#s> }
func 増やす#f(t#t: ref<節#s>) { t#t.値#v += 10 }`), out: "11\n" },
  { name: "乱数: シード指定の数列が独立実装と一致する", src: W(`random_seed(12345)
print(random_int(0, 99))
print(random_int(0, 99))
print(random_int(0, 99))
print(random_double())
print(random_int(-5, 5))
print(random_int(7, 7))`), out: randSeeded },
  { name: "乱数: 標準のシードは固定 (毎回同じ数列)", src: W(`print(random_int(0, 9))
print(random_int(0, 9))
print(random_int(0, 9))
print(random_int(1000000000, 2000000000))`), out: randDefault },
  { name: "乱数: 同じシードなら同じ数列", src: W(`random_seed(1)
var a#a: int = random_int(0, 1000000)
random_seed(1)
var b#b: int = random_int(0, 1000000)
print(a#a == b#b)`), out: "1\n" },
  { name: "乱数: 範囲の端まで出る・範囲を超えない", src: W(`var lo#a: int = 99
var hi#b: int = 0
repeat 5000 {
  var v#c: int = random_int(0, 9)
  if v#c < lo#a { lo#a = v#c }
  if v#c > hi#b { hi#b = v#c }
}
print(lo#a)
print(hi#b)`), out: "0\n9\n" },
  { name: "乱数: 最小が最大より大きいとエラー停止", src: W("print(random_int(5, 4))"), code: 1, err: "最小値が最大値より大きい" },

  { name: "PNGデコード: 全形式・全フィルタ・各圧縮方式の画素が一致する", src: pngSrc, out: pngOut, files: pngFiles },
  { name: "PNG: インターレースは分かりやすいエラー", src: 'costume a#c1 "a.png"\non flag { stamp("a", 0, 0) }', code: 1, err: "インターレース", files: { "a.png": makePng({ w: 1, h: 1, colorType: 6, depth: 8, samples: [[1, 2, 3, 4]], interlace: true }) } },
  { name: "PNG: PNGではないファイル", src: 'costume a#c1 "a.png"\non flag { stamp("a", 0, 0) }', code: 1, err: "PNG ではありません", files: { "a.png": Buffer.from("not a png file at all") } },
  { name: "PNG: 壊れた圧縮データ", src: 'costume a#c1 "a.png"\non flag { stamp("a", 0, 0) }', code: 1, err: "コスチューム「a」(a.png)", files: { "a.png": Buffer.concat([tinyPng.subarray(0, tinyPng.length - 30), Buffer.alloc(30, 7)]) } },
  { name: "コスチュームのファイルがない", src: 'costume a#c1 "none.png"\non flag { stamp("a", 0, 0) }', code: 1, err: "コスチュームのファイルを開けません: none.png (L1)" },
  { name: "スタンプ: 名前・番号・拡大・回転(ラジアン)・基準点", src: `costume a#c1 "a.png"
costume b#c2 "sub/b.png" ref 0 0
on flag {
  stamp("a", 10, 20)
  stamp_rad("b", 1.5, 2, 2, pi() / 2)
  stamp_i(1, 3, 4)
  stamp_i_rad(0, 0, 0, -1, 0)
  wait_frame
  stamp("日本", 0, 0)
}`.replace('costume b#c2', 'costume 日本#c3 "sub/b.png"\ncostume b#c2'), out: "costume a 1x1 hash=" + hashRgba([1, 2, 3, 4]) + "\ncostume 日本 1x1 hash=" + hashRgba([1, 2, 3, 4]) + "\ncostume b 1x1 hash=" + hashRgba([1, 2, 3, 4]) + "\nf0 stamp a 10 20 1 0\nf0 stamp b 1.5 2 2 1.5707963267948966\nf0 stamp 日本 3 4 1 0\nf0 stamp a 0 0 -1 0\nf1 stamp 日本 0 0 1 0\n", files: { "a.png": tinyPng, "sub/b.png": tinyPng } },
  { name: "ヒットボックス: 四角・円・グループ・倍率・回転・点", src: `costume a#c1 "a.png" ref 16 16 hit "体" rect 0 0 32 32 hit "剣" circle 40 16 4
costume b#c2 "a.png" ref 0 0 hit "体" rect 0 0 10 10
costume o#c3 "a.png" ref 0 0 hit "体" circle 0 0 10
on flag {
  print(costume_hit("a", 0, 0, "b", 15, 0))
  print(costume_hit_group("a", "体", 0, 0, "b", "", 16, 0))
  print(costume_hit("a", 0, 0, "b", 27, 0))
  print(costume_hit_group("a", "体", 0, 0, "b", "体", 27, 0))
  print(costume_hit_group("a", "剣", 0, 0, "b", "", 27, 0))
  print(costume_hit_rad("a", "体", 0, 0, 2, 0, "b", "", 31, 0, 1, 0))
  print(costume_hit_rad("a", "体", 0, 0, 1, pi() / 4, "b", "", 20, -5, 1, 0))
  print(costume_hit_rad("a", "体", 0, 0, 1, pi() / 4, "b", "", 12, 12, 1, 0))
  print(costume_hit_rad("a", "剣", 0, 0, 1, pi() / 2, "b", "", -5, 20, 1, 0))
  print(costume_hit_rad("a", "", 0, 0, 0, 0, "b", "", 0, 0, 1, 0))
  print(costume_hit("o", 25.9, 0, "a", 0, 0))
  print(costume_hit("o", 60, 0, "a", 0, 0))
  print(costume_hit("o", 0, 0, "o", 19, 0))
  print(costume_hit("o", 0, 0, "o", 20, 0))
  print(costume_hit_point("a", "体", 100, 100, 84, 84))
  print(costume_hit_point("a", "体", 100, 100, 116, 100))
  print(costume_hit_point_rad("a", "体", 0, 0, 1, pi() / 4, 21, 0))
  print(costume_hit_point_rad("a", "体", 0, 0, 1, pi() / 4, 15, 15))
}`, out: ["a", "b", "o"].map((n) => `costume ${n} 1x1 hash=${hashRgba([1, 2, 3, 4])}\n`).join("") + "1 0 1 0 1 1 1 0 1 0 1 0 1 0 1 0 1 0".split(" ").join("\n") + "\n", files: { "a.png": tinyPng } },
  { name: "ヒットボックス: グループがない(変数の名前)", src: 'costume a#c1 "a.png" hit "体" rect 0 0 1 1\non flag {\n var g#v1: string = "x"\n print(costume_hit_point("a", g#v1, 0, 0, 0, 0))\n}', code: 1, err: "グループ「x」がありません", files: { "a.png": tinyPng } },
  { name: "スタンプ: 名前が見つからない(変数の名前)はエラー停止", src: 'costume a#c1 "a.png"\non flag {\n var n#v1: string = "x"\n stamp(n#v1, 0, 0)\n}', code: 1, err: "コスチュームが見つかりません: x (L4)", files: { "a.png": tinyPng } },
  { name: "スタンプ: 番号が範囲外(変数)はエラー停止", src: 'costume a#c1 "a.png"\non flag {\n var i#v1: int = 1\n stamp_i(i#v1, 0, 0)\n}', code: 1, err: "コスチュームの番号 1 は範囲外です (0〜0) (L4)", files: { "a.png": tinyPng } },
  { name: "数学関数はC++の標準出力形式", src: W(`print(sqrt(16.0))
print(sin(0.0))
print(cos(0.0))
print(atan2(1.0, 1.0))
print(pi())
print(to_int(3.9))
print(to_int(-3.9))
print(to_deg(pi()))
print(to_rad(180.0))`), out: "4\n0\n1\n0.785398\n3.14159\n3\n-3\n180\n3.14159\n" },
  { name: "sqrt の負の数は標準C++同様にnan", src: W("print(sqrt(-1.0))"), out: "nan\n" },
  { name: "to_int の範囲外はエラー停止", src: W("var d#a: double = 10.0\nrepeat 30 { d#a *= 10.0 }\nprint(to_int(d#a))"), code: 1, err: "int の範囲を超えています" },

  { name: "算術・比較・文字列", src: W(`print(7 idiv 2)
print(-7 idiv 2)
print(-7 % 2)
print(7 / 2)
print(320.0)
print(1 + 2 * 3)
print(2.5 * 2)
print("あ" + "b")
print(1 < 2)
print(1 == 1.0)
print(len("日本語"))`), out: "3\n-3\n-1\n3\n320\n7\n5\nあb\n1\n1\n9\n" },
  { name: "unsigned int・ビット演算・char のC++動作", src: W(`var u#a: unsigned int = 0xFFFFFFFF
print(u#a)
print((u#a >> 31) & 1)
var c#b: char = 'A'
print(c#b)
print("x" + c#b)`), out: "4294967295\n1\nA\nxA\n" },
  { name: "doubleのゼロ除算はC++同様にinf", src: W("print(1.0 / 0.0)"), out: "inf\n" },
  { name: "範囲外アクセスは番号と長さを出して止まる", src: W("var xs#a: list<int> = list<int>[1, 2, 3]\nprint(xs#a[3])"), code: "nonzero", err: "番号 3 / 長さ 3 (C++ " },
  { name: "負の添字は、負の番号のまま知らせて止まる", src: W("var xs#a: list<int> = list<int>[1, 2, 3]\nprint(xs#a[-1])"), code: "nonzero", err: "番号 -1 / 長さ 3 (C++ " },
  { name: "文字列の添字はC++ string同様にbyte単位", src: W('print("abc"[1])'), out: "b\n" },
  { name: "文字列の範囲外も同じ", src: W('print("abc"[3])'), code: "nonzero", err: "番号 3 / 長さ 3 (C++ " },
  { name: "辞書: 代入・取得・複合代入", src: W('d#g["a"] = 5\nd#g["a"] += 1\nprint(d#g["a"])', "global d#g: dict<string, int>"), out: "6\n" },
  { name: "辞書: [ ] で存在しないキーを使うと 0 で作られる (C++ と同じ)", src: W('d#g["x"]++\nd#g["x"]++\nprint(d#g["x"], d#g["y"])', "global d#g: dict<string, int>"), out: "20\n" },
  { name: "辞書: 存在しないキーは、その場所を知らせて止まる", src: W('print(d#g.at("x"))', "global d#g: dict<string, int>"), code: "nonzero", err: "辞書にないキーです (C++ " },
  { name: "構造体は代入でコピーされる・既定値", src: W(`var a#a: P#s1
var b#b: P#s1 = a#a
b#b.x#f1 = 9
print(a#a.x#f1)
print(b#b.x#f1)
print(a#a.y#f2)`, "struct P#s1 {\n x#f1: int = 7\n y#f2: int\n}"), out: "7\n9\n0\n" },
  { name: "構造体の入れ子と、listの中の構造体", src: W(`var l#a: list<B#s2>
append(l#a, B#s2{})
`.replace("B#s2{}", "mk#f1()") + `l#a[0].p#f1.x#f1 = 3.5
print(l#a[0].p#f1.x#f1)`, "struct P#s1 {\n x#f1: double\n}\nstruct B#s2 {\n p#f1: P#s1\n}\nfunc mk#f1() -> B#s2 {\n var b#b: B#s2\n return b#b\n}"), out: "3.5\n" },
  { name: "listは代入でコピーされる", src: W(`var a#a: list<int> = list<int>[1, 2]
var b#b: list<int> = a#a
append(b#b, 3)
print(len(a#a))
print(len(b#b))`), out: "2\n3\n" },
  { name: "引数はコピー渡し", src: W("var a#a: list<int> = list<int>[1]\nf#f1(a#a)\nprint(len(a#a))", "func f#f1(xs#p1: list<int>) {\n append(xs#p1, 2)\n}"), out: "1\n" },
  { name: "再帰", src: W("print(fib#f1(20))", "func fib#f1(n#p1: int) -> int {\n if n#p1 < 2 { return n#p1 }\n return fib#f1(n#p1 - 1) + fib#f1(n#p1 - 2)\n}"), out: "6765\n" },
  { name: "int→double の暗黙変換 (変数・引数・リスト)", src: W(`var xs#a: list<double> = list<double>[1, 2]
print(xs#a[0] + xs#a[1])
print(half#f1(3))`, "func half#f1(v#p1: double) -> double {\n return v#p1 / 2\n}"), out: "3\n1.5\n" },
  { name: "list<bool> と bool の比較", src: W(`var bs#a: list<bool> = list<bool>[true, false]
bs#a[1] = true
print(bs#a[1])
print(bs#a[0] == bs#a[1])
if bs#a[0] and bs#a[1] { print("ok") }`), out: "1\n1\nok\n" },
  { name: "for / continue / break", src: W(`for var i#a: int = 0; i#a < 6; i#a += 1 {
  if i#a % 2 == 0 { continue }
  print(i#a)
}
var n#b: int = 0
forever {
  n#b += 1
  if n#b == 3 { break }
}
print(n#b)
repeat 2 { print("r") }`), out: "1\n3\n5\n3\nr\nr\n" },
  { name: "複数スクリプトが1フレームずつ交互に進む", src: "on flag { repeat 3 { print(1)\nwait_frame } }\non flag { repeat 3 { print(2)\nwait_frame } }", out: "1\n2\n1\n2\n1\n2\n" },
  { name: "待つ関数(値を返す・入れ子)", src: W("print(a#f2())", "func b#f1() -> int {\n wait_frame\n return 5\n}\nfunc a#f2() -> int {\n var v#v: int = b#f1()\n wait_frame\n return v#v + 1\n}"), out: "6\n" },
  { name: "待つ関数が他スクリプトと交互に動く", src: "func w#f1() {\n print(\"a\")\n wait_frame\n print(\"b\")\n}\non flag { w#f1() }\non flag { print(\"x\")\n wait_frame\n print(\"y\") }", out: "a\nx\nb\ny\n" },
  { name: "フレーム数の上限で止まる", src: W("forever { wait_frame }"), out: "", frames: 5 },
  { name: "日本語・予約語・main などの名前", src: W(`var 変数#v1: int = 3
var class#v2: int = 4
var main#v3: int = 5
var rt_x#v4: int = 6
print(変数#v1 + class#v2 + main#v3 + rt_x#v4)`, "func int#f1() -> int {\n return 1\n}\nfunc div#f2() -> int {\n return 2\n}"), out: "18\n" },
  { name: "同じ名前の変数を別のループで使い回せる", src: W(`for var i#a: int = 0; i#a < 2; i#a += 1 { print(i#a) }
for var i#b: int = 0; i#b < 2; i#b += 1 { print(i#b + 10) }`), out: "0\n1\n10\n11\n" },
  // ---- ステージ (ウィンドウなしの確認用バックエンド: 溜めた命令がフレームごとに出る) ----
  { name: "描画命令はフレーム終了時にまとめて出る (順序・フレーム番号)", src: W(`fill_circle(320, 240, 8, 0xFF0000FF)
fill_rect(1.5, 2, 3, 4, 0x00FF00FF)
wait_frame
draw_line(0, 0, 10, 20, 2, rgba(0, 255, 0, 128))
fill_triangle(0, 0, 10, 0, 0, 10, 0x0000FFFF)
clear_rect(0, 0, 5, 5)
wait_frame
clear_all()`), out: "f0 fill_circle 320 240 8 FF0000FF\nf0 fill_rect 1.5 2 3 4 00FF00FF\nf1 draw_line 0 0 10 20 2 00FF0080\nf1 fill_triangle 0 0 10 0 0 10 0000FFFF\nf1 clear_rect 0 0 5 5\nf2 clear_all\n" },
  { name: "描画は int を座標に使える (暗黙に double)", src: W("var x#a: int = 5\nfill_circle(x#a, x#a * 2, 3, 0x000000FF)"), out: "f0 fill_circle 5 10 3 000000FF\n" },
  { name: "rgba の範囲外はエラー停止", src: W("var c#a: int = rgba(256, 0, 0, 0)"), code: 1, err: "0〜255" },
  { name: "負の半径はエラー停止", src: W("fill_circle(0, 0, -1, 0xFF)"), code: 1, err: "0 以上" },
  { name: "色の引数はC++同様にunsigned変換", src: W("fill_rect(0, 0, 1, 1, -1)"), out: "f0 fill_rect 0 0 1 1 FFFFFFFF\n" },
  { name: "ステージを使わないなら描画関数のない既存の動きのまま", src: W("print(rgba(1, 2, 3, 4))"), out: "16909060\n" },
  { name: "キー・マウス入力 (確認用バックエンドでは押されていない)", src: W(`if key_held("A") { print("A") } else { print("none") }
print(mouse_x())
if mouse_held("left") { print("L") }`), out: "none\n0\n" },
  { name: "未知のキー名は SDL3 でだけ判定できる(ここでは通る)", src: W('print(key_held("Space"))'), out: "0\n" },
  { name: "put_pixels_rect: 範囲に画素を書く", src: W("put_pixels_rect(1, 2, 2, 2, list<unsigned>[0xFF0000FF, 0x00FF00FF, 0x0000FFFF, 0xFFFFFFFF])"), out: "f0 put_pixels 1 2 2 2 FF0000FF 00FF00FF 0000FFFF FFFFFFFF\n" },
  { name: "put_pixels: 全面 (ステージの幅×高さ。ハッシュで確認)", src: W(`var w#a: int = stage_width()
var h#b: int = stage_height()
print(w#a)
print(h#b)
var img#c: list<unsigned>
repeat w#a * h#b { append(img#c, 0xFF0000FF) }
put_pixels(img#c)`), out: "640\n480\nf0 put_pixels 0 0 640 480 #307200 hash=" + (() => { let h = 2166136261 >>> 0; for (let i = 0; i < 307200; i++) { h = (h ^ 0xFF0000FF) >>> 0; h = Math.imul(h, 16777619) >>> 0; } return h.toString(16).toUpperCase().padStart(8, "0"); })() + "\n" },
  { name: "put_pixels: 長さが合わないとエラー停止", src: W("put_pixels(list<unsigned>[1, 2])"), code: 1, err: "リストの長さが画素数と合いません: 必要 307200 / 渡された 2 (L3)" },
  { name: "put_pixels_rect: 長さが 幅×高さ と合わないとエラー停止", src: W("put_pixels_rect(0, 0, 2, 2, list<unsigned>[1, 2, 3])"), code: 1, err: "必要 4 / 渡された 3" },
  { name: "put_pixels_rect: unsigned の最大値も色として使える", src: W("put_pixels_rect(0, 0, 1, 1, list<unsigned>[0xFFFFFFFF])"), out: "f0 put_pixels 0 0 1 1 FFFFFFFF\n" },
  { name: "put_pixels_rect: 負の幅はエラー停止", src: W("put_pixels_rect(0, 0, -1, 1, list<unsigned>[])"), code: 1, err: "0 以上" },
  { name: "put_pixels_rect: 0×0 は何も書かない", src: W("put_pixels_rect(5, 5, 0, 0, list<unsigned>[])"), out: "f0 put_pixels 5 5 0 0\n" },
  { name: "待つ関数の中の throw も、呼んだ側で catch できる", src: W('try { f#f1() } catch e#e { print(e#e) }\nprint("続き")', 'func f#f1() { wait_frame\nthrow "失敗" }'), out: "失敗\n続き\n" },
  { name: "catch されない throw は、内容を出して止まる", src: W('throw "だめ"'), code: 1, err: "throw が catch されませんでした: だめ" },
  { name: "文字列のエスケープ", src: W('print("a\\"b\\\\c?d")'), out: 'a"b\\c?d\n' },
];

let failed = 0;
const dir = join(tmpdir(), "clatch-e2e");
cases.forEach((c, i) => {
  if (process.stdout.isTTY || (i + 1) % 5 === 0 || i === 0) console.log(`[e2e ${i + 1}/${cases.length}] ${c.name}`);
  const r = toCpp(c.src);
  if (!r.ok) {
    failed++;
    console.log(`NG  ${c.name}\n    IRのエラー: ${r.errors.join(" / ")}`);
    return;
  }
  const b = compile(r.cpp, { outDir: dir, name: `t${i}` });
  if (!b.ok) {
    failed++;
    console.log(`NG  ${c.name}\n    C++のコンパイルに失敗:\n${b.log.split("\n").slice(0, 12).join("\n")}`);
    return;
  }
  let cwd: string | undefined;
  if (c.files) { // コスチュームなどのファイルを、そのケース用のプロジェクトフォルダに置く
    cwd = join(dir, `p${i}`);
    mkdirSync(cwd, { recursive: true });
    for (const [name, data] of Object.entries(c.files)) {
      mkdirSync(join(cwd, name, ".."), { recursive: true });
      writeFileSync(join(cwd, name), data);
    }
  }
  const x = runExe(b.exe, c.frames, cwd);
  const wantCode = c.code ?? 0;
  const okOut = c.out === undefined || x.stdout.replace(/-nan/g, "nan") === c.out; // nan の符号は環境で変わる
  const okErr = c.err === undefined || x.stderr.includes(c.err);
  const okCode = wantCode === "nonzero" ? x.code !== 0 : x.code === wantCode;
  if (!okCode || !okOut || !okErr) {
    failed++;
    console.log(`NG  ${c.name}\n    期待: code=${wantCode} out=${JSON.stringify(c.out)} err~${c.err}\n    実際: code=${x.code} out=${JSON.stringify(x.stdout)} err=${JSON.stringify(x.stderr)}`);
  }
});
// random_randomize() は実行のたびに数列が変わる (2回動かして違えばよい)
{
  const r = toCpp(W("random_randomize()\nprint(random_int(0, 1000000000))"));
  if (!r.ok) { failed++; console.log("NG  random_randomize: IRのエラー"); }
  else {
    const b = compile(r.cpp, { outDir: dir, name: "rand_randomize" });
    const a1 = b.ok ? runExe(b.exe).stdout : "", a2 = b.ok ? runExe(b.exe).stdout : "";
    if (!b.ok || a1 === "" || a1 === a2) { failed++; console.log(`NG  random_randomize: 2回の結果が同じ (${JSON.stringify(a1)} / ${JSON.stringify(a2)})`); }
  }
}
console.log(`${cases.length + 1 - failed}/${cases.length + 1} 件が期待どおり`);
process.exit(failed ? 1 : 0);
