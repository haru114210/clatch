// 実行: node tests/run.ts
import { parse, ParseError } from "../src/parse.ts";
import { check } from "../src/check.ts";

// expect: "clean"=診断なし / "error:部分文字列" / "warn:部分文字列" / "parse:部分文字列"
const W = (body: string, pre = "") => `${pre}\nmain {\n${body}\n}`;
const cases: { name: string; src: string; expect: string; coroutines?: string[] }[] = [
  { name: "const は代入不可", src: W("const c#a: int = 1\nc#a = 2"), expect: "error:const" },
  { name: "const のアドレスは const のポインタになる", src: W("const c#a: int = 1\nvar p#b: ptr<int> = &c#a"), expect: "error:const int*" },
  { name: "const は ref に結び付けない", src: W("const c#a: int = 1\nvar r#b: ref<int> = c#a"), expect: "error:ref に結び付け" },
  { name: "ref にアドレスは渡せない", src: W("var a#a: int = 1\nvar r#b: ref<int> = &a#a"), expect: "error:ref には" },
  { name: "ref 引数に定数値は渡せない", src: W("f#f(1)", "func f#f(x#x: ref<int>) { }"), expect: "error:ref には" },
  { name: "list の要素に ref は不可", src: W("var l#a: list<ref<int>>"), expect: "error:ref はローカル" },
  { name: "int の間接参照は不可", src: W("var a#a: int = 1\nvar b#b: int = *a#a"), expect: "error:ポインタにだけ" },
  { name: "int→double は暗黙OK", src: W("var d#a: double = 1"), expect: "clean" },
  { name: "unsigned 型と C++ 算術変換", src: W("var u#a: unsigned int = 0xFFFFFFFF\nvar n#b: int = u#a >> 31"), expect: "clean" },
  { name: "char 型と整数昇格", src: W("var c#a: char = 'A'\nvar n#b: int = c#a"), expect: "clean" },
  { name: "double→int はC++の暗黙変換", src: W("var i#a: int = 1.5"), expect: "clean" },
  { name: "int += double はC++の暗黙変換", src: W("var i#a: int = 0\ni#a += 1.5"), expect: "clean" },
  { name: "/ はint同士ならint除算", src: W("var q#a: int = 7 / 2"), expect: "clean" },
  { name: "/ の結果は double 変数に入る", src: W("var q#a: double = 7 / 2"), expect: "clean" },
  { name: "単項 * はポインタを間接参照する", src: W("var x#a: int = 3\nvar p#b: ptr<int> = &x#a\nvar y#c: int = *p#b\n*p#b = 4"), expect: "clean" },
  { name: "二項 * は乗算として解析する", src: W("var a#a: int = 2\nvar b#b: int = 3\nvar product#c: int = a#a * b#b"), expect: "clean" },
  { name: "idiv は int", src: W("var q#a: int = 7 idiv 2\nvar r#b: int = 7 % 2"), expect: "clean" },
  { name: "内側の { } では外側と同じ名前を使える", src: W("var x#a: int = 0\nif true { var x#b: int = 1 }"), expect: "clean" },
  { name: "同じ { } の中の同名は不可", src: W("var x#a: int = 0\nvar x#b: int = 1"), expect: "error:既に使われています" },
  { name: "関数(main)の中の変数は、同名のグローバル変数を隠す", src: W("var g#b: int = 1\nprint(g#b)", "global g#a: int = 7"), expect: "clean" },
  { name: "グローバル同士の同名はエラー", src: W("print(1)", "global g#a: int\nglobal g#c: int"), expect: "error:既に使われています" },
  { name: "宣言前の使用", src: W("x#a = 1\nvar x#a: int = 0"), expect: "error:未宣言" },
  { name: "自分自身で初期化は不可", src: W("var x#a: int = x#a"), expect: "error:未宣言" },
  { name: "ブロックを出た変数は使えない", src: W("if true { var y#a: int = 1 }\ny#a = 2"), expect: "error:未宣言" },
  { name: "ID重複", src: W("var x#a: int = 0\nvar y#a: int = 0"), expect: "error:重複" },
  { name: "名前ずれは警告", src: W("var x#a: int = 0\ny#a = 1"), expect: "warn:名前が宣言と違います" },
  { name: "全経路 return でない", src: "func f#f1() -> int { if true { return 1 } }", expect: "error:戻り値を返さずに終わる" },
  { name: "if/else 両方 return はOK", src: "func f#f1() -> int { if true { return 1 } else { return 2 } }", expect: "clean" },
  { name: "break なしの forever は return 扱い", src: "func f#f1() -> int {\nforever { wait_frame }\n}", expect: "clean" },
  { name: "break ありの forever は return 扱いにならない", src: "func f#f1() -> int {\nforever { break }\n}", expect: "error:戻り値を返さずに終わる" },
  { name: "ループ外の break", src: W("break"), expect: "error:ループまたは switch の中でだけ" },
  { name: "while の条件は bool", src: W("while true { break }"), expect: "clean" },
  { name: "while の条件はC++同様に整数も可", src: W("while 1 { break }"), expect: "clean" },
  { name: "while true で待たないと警告", src: W("while true { print(1) }"), expect: "warn:抜け道もありません" },
  { name: "switch の case / default と break", src: W("var n#a: int = 1\nswitch n#a { case 1 { break } default { break } }"), expect: "clean" },
  { name: "switch の break は許可", src: W("switch 1 { case 1 { break } }"), expect: "clean" },
  { name: "switch 内でも continue はループ外なら不可", src: W("switch 1 { case 1 { continue } }"), expect: "error:continue はループの中でだけ" },
  { name: "switch の値は整数型", src: W('switch "x" { case 1 { } }'), expect: "error:switch の値は整数型が必要" },
  { name: "case は定数式", src: W("var n#a: int = 1\nswitch n#a { case n#a { break } }"), expect: "error:整数の定数式" },
  { name: "default は1つだけ", src: W("switch 1 { default { } default { } }"), expect: "error:default は1つだけ" },
  { name: "case の値の重複", src: W("switch 1 { case 2 { } case 2 { } }"), expect: "error:case の値 2 が重複" },
  { name: "else if は独立した文にはできない", src: W("else if true { }"), expect: "parse:" },
  { name: "else は独立した文にはできない", src: W("else { }"), expect: "parse:" },
  { name: "添字は int", src: W("var xs#a: list<int> = list<int>[1]\nvar v#b: int = xs#a[1.5]"), expect: "error:添字は int" },
  { name: "戻り値なし関数は式に使えない", src: W("var v#a: int = f#f1()", "func f#f1() { }"), expect: "error:式の中で使えません" },
  { name: "引数の算術型変換", src: W("f#f1(1.5)", "func f#f1(a#p1: int) { }"), expect: "clean" },
  { name: "引数の数", src: W("f#f1(1, 2)", "func f#f1(a#p1: int) { }"), expect: "error:引数は 1 個" },
  { name: "int を double 引数に渡すのはOK", src: W("f#f1(1)", "func f#f1(a#p1: double) { }"), expect: "clean" },
  { name: "直接の自己再帰の構造体は禁止", src: "struct A#s1 { a#f1: A#s1 }", expect: "error:直接自分自身を含んで" },
  { name: "間接の自己再帰も禁止", src: "struct A#s1 { b#f1: B#s2 }\nstruct B#s2 { a#f1: A#s1 }", expect: "error:直接自分自身を含んで" },
  { name: "list 越しの自己参照は許可", src: "struct A#s1 { kids#f1: list<A#s1> }", expect: "clean" },
  { name: "構造体の入れ子は許可", src: "struct P#s1 { x#f1: double }\nstruct B#s2 { p#f1: P#s1 }", expect: "clean" },
  { name: "項目への代入", src: W("var b#a: B#s2\nb#a.p#f1.x#f1 = 2", "struct P#s1 { x#f1: double }\nstruct B#s2 { p#f1: P#s1 }"), expect: "clean" },
  { name: "string + string は可、string + int は不可", src: W('var s#a: string = "a" + "b"'), expect: "clean" },
  { name: "string + int", src: W('var s#a: string = "a" + 1'), expect: "error:演算「add」" },
  { name: "条件はC++同様に整数も可", src: W("if 1 { }"), expect: "clean" },
  { name: "repeat の回数は int", src: W("repeat 1.5 { }"), expect: "error:int が必要" },
  { name: "for の増分に関数呼び出しは不可", src: W("for var i#a: int = 0; i#a < 3; f#f1() { }", "func f#f1() { }"), expect: "parse:増分には代入だけ" },
  { name: "for 変数のスコープは for の中だけ", src: W("for var i#a: int = 0; i#a < 3; i#a += 1 { }\ni#a = 0"), expect: "error:未宣言" },
  { name: "ID なしは構文エラー", src: W("var x: int = 0"), expect: "parse:IDがありません" },
  { name: "main() で値を返せない", src: W("return 1"), expect: "error:値を返せません" },
  { name: "main() は重複できない", src: "main { }\nmain { }", expect: "error:main() は1つだけ" },
  { name: "旧 on flag 構文も読み込める", src: "on flag { print(1) }", expect: "clean" },
  { name: "再帰は許可", src: "func f#f1(n#p1: int) -> int { if n#p1 <= 0 { return 0 }\nreturn f#f1(n#p1 - 1) }", expect: "clean" },
  { name: "wait_frame があれば警告なし", src: W("forever { wait_frame }"), expect: "clean" },
  { name: "コルーチン判定は呼び出し元にも伝わる", src: W("g#f2()", "func f#f1() { wait_frame }\nfunc g#f2() { f#f1() }\nfunc h#f3() { }"), expect: "clean", coroutines: ["f1", "f2"] },
  { name: "待つ関数を呼ぶループは警告なし", src: W("forever { f#f1() }", "func f#f1() { wait_frame }"), expect: "clean" },
  { name: "return 後のコードは警告", src: "func f#f1() { return\nvar x#a: int = 0 }", expect: "warn:到達できません" },
  { name: "組み込み: 引数の型", src: W('fill_circle("a", 0, 1, 0)'), expect: "error:1 番目の引数" },
  { name: "組み込み: 引数の数", src: W("fill_circle(0, 0, 1)"), expect: "error:引数は 4 個" },
  { name: "組み込み: 値を返す関数を文にできない", src: W("rgba(1, 2, 3, 4)"), expect: "warn:結果が使われていません" },
  { name: "組み込み: 値を返さない関数を式にできない", src: W("var c#a: int = clear_all()"), expect: "error:式の中で使えません" },
  { name: "組み込み: 色はC++同様に算術変換", src: W("fill_rect(0, 0, 1, 1, 1.5)"), expect: "clean" },
  { name: "組み込み: 正しい呼び出し", src: W('fill_circle(1, 2, 3, rgba(1, 2, 3, 4))\nvar k#a: bool = key_held("A")'), expect: "clean" },
  { name: "組み込み: リストの引数", src: W("put_pixels_rect(0, 0, 1, 1, list<unsigned>[1])\nvar w#a: int = stage_width()"), expect: "clean" },
  { name: "組み込み: リストの要素型が違う", src: W("put_pixels(list<double>[1.0])"), expect: "error:1 番目の引数" },
  { name: "組み込み: 座標はC++同様に算術変換 (put_pixels_rect)", src: W("put_pixels_rect(0.5, 0, 1, 1, list<unsigned>[1])"), expect: "clean" },
  { name: "costume: 正しい宣言とスタンプ", src: 'costume a#c1 "a.png"\ncostume b#c2 "sub/b.png" ref -1.5 2\n' + W('stamp("a", 0, 0)\nstamp_i(1, 0, 0)\nstamp_rad("b", 0, 0, 1.0, pi())'), expect: "clean" },
  { name: "ヒットボックス: まだない画像", src: 'costume a#c1 "a.png"\n' + W('print(costume_hit("a", 0, 0, "a", 0, 0))'), expect: "error:まだヒットボックスがありません" },
  { name: "ヒットボックス: ないグループ", src: 'costume a#c1 "a.png" hit "体" rect 0 0 1 1\n' + W('print(costume_hit_point("a", "剣", 0, 0, 0, 0))'), expect: "error:グループ「剣」はありません" },
  { name: "ヒットボックス: 2つ目の画像の名前", src: 'costume a#c1 "a.png" hit "体" circle 0 0 1\n' + W('print(costume_hit("a", 0, 0, "zz", 0, 0))'), expect: "error:コスチューム「zz」は宣言されていません" },
  { name: "ヒットボックス: 大きさ 0", src: 'costume a#c1 "a.png" hit "体" circle 0 0 0', expect: "error:大きさは、0 より大きく" },
  { name: "costume: .. で外へ出るパスは不可", src: 'costume a#c1 "../a.png"', expect: "error:相対パスで指定" },
  { name: "costume: 絶対パスは不可", src: 'costume a#c1 "C:/a.png"\ncostume b#c2 "/b.png"', expect: "error:相対パスで指定" },
  { name: "costume: PNG 以外は不可", src: 'costume a#c1 "a.jpg"', expect: "error:PNG (.png) だけ" },
  { name: "costume: 名前の重複", src: 'costume a#c1 "a.png"\ncostume a#c2 "b.png"', expect: "error:コスチュームの名前「a」が重複" },
  { name: "stamp: 宣言のない名前 (文字列リテラル)", src: 'costume a#c1 "a.png"\n' + W('stamp("zzz", 0, 0)'), expect: "error:コスチューム「zzz」は宣言されていません" },
  { name: "stamp: 番号が範囲外 (リテラル)", src: 'costume a#c1 "a.png"\n' + W("stamp_i(1, 0, 0)"), expect: "error:番号 1 は範囲外" },
  { name: "stamp: コスチュームの宣言がない", src: W('stamp("a", 0, 0)'), expect: "error:コスチュームの宣言" },
  { name: "stamp: 回転は double (int でもよい)", src: 'costume a#c1 "a.png"\n' + W('stamp_rad("a", 0, 0, 2, 1)'), expect: "clean" },
  { name: "数学: double→int の暗黙変換", src: W('var x#a: int = sqrt(4.0)'), expect: "clean" },
  { name: "乱数: 正しい呼び出し", src: W("random_seed(1)\nrandom_randomize()\nvar a#a: int = random_int(0, 9)\nvar b#b: double = random_double()"), expect: "clean" },
  { name: "乱数: random_int の引数は算術変換", src: W("var a#a: int = random_int(0.5, 9)"), expect: "clean" },
  { name: "乱数: random_double→int の暗黙変換", src: W("var a#a: int = random_double()"), expect: "clean" },
  { name: "16進リテラル", src: W("var c#a: int = 0xFF00FFFF\nvar d#b: int = 0Xff"), expect: "clean" },
  { name: "構造体の項目初期値は算術変換", src: "struct P#s1 { x#f1: int = 1.5 }", expect: "clean" },
  { name: "append はC++同様に要素型へ算術変換", src: W("var xs#a: list<int>\nappend(xs#a, 1.5)"), expect: "clean" },
  { name: "未定義の構造体", src: W("var b#a: Foo#s9"), expect: "error:定義されていません" },
];

let failed = 0;
for (const c of cases) {
  let result = "";
  let coroutines: string[] = [];
  try {
    const r = check(parse(c.src));
    coroutines = r.coroutines;
    result = r.diags.length === 0 ? "clean" : r.diags.map((d) => `${d.sev === "error" ? "error" : "warn"}:${d.msg}`).join(" | ");
  } catch (e) {
    if (e instanceof ParseError) result = `parse:${e.message}`;
    else throw e;
  }
  let ok: boolean;
  if (c.expect === "clean") ok = result === "clean";
  else {
    const [kind, ...rest] = c.expect.split(":");
    const sub = rest.join(":");
    ok = result.split(" | ").some((r) => r.startsWith(kind + ":") && r.includes(sub));
  }
  if (ok && c.coroutines) ok = JSON.stringify([...coroutines].sort()) === JSON.stringify([...c.coroutines].sort());
  if (!ok) {
    failed++;
    console.log(`NG  ${c.name}\n    期待: ${c.expect}${c.coroutines ? " / coroutines=" + c.coroutines : ""}\n    実際: ${result} / coroutines=${coroutines}`);
  }
}
console.log(`${cases.length - failed}/${cases.length} 件が期待どおり`);
process.exit(failed ? 1 : 0);
