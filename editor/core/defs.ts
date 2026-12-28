// ブロックの定義表。ここに足せばパレットにも置き場にも出る。見た目はなるべく C++ の形に合わせる。
// 変換 (ブロック -> IR) は convert.ts。
import type { Blk, BlockDef, Cat, Part, Shape } from "./model.ts";

export const DEFS: Record<string, BlockDef> = {};
// パレットから置いたときの初期値
export const DEFAULT_ARGS: Record<string, Record<string, string>> = {};
// 古いプロジェクトのために残すだけで、パレットには出さないブロック
export const HIDDEN_DEFS = new Set<string>();

// 見た目の書き方: "if ( $b:cond )"。$v: 値の欄 / $b: 条件の欄 (六角) / $a: どちらも入る六角 / $n: 名前の欄 / $t: 型の欄
export function parts(text: string): Part[] {
  const out: Part[] = [];
  let label = "";
  const flush = () => {
    const s = label.trim().replace(/\( \)/g, "()").replace(/((?:\.|std::)\w+|main|exit|assert|sizeof) \(/g, "$1("); // 関数の名前と ( の間は空けない
    if (s) out.push({ k: "label", s });
    label = "";
  };
  for (const w of text.split(" ")) {
    const m = /^\$([vbant]):(\w+)$/.exec(w);
    if (!m) { label += ` ${w}`; continue; }
    flush();
    const name = m[2];
    out.push(m[1] === "n" ? { k: "name", name } : m[1] === "t" ? { k: "type", name } : m[1] === "v" ? { k: "in", name } : { k: "in", name, exp: m[1] === "b" ? "bool" : "any" });
  }
  flush();
  return out;
}

let cat: Cat = "event", group = "";
const section = (c: Cat, g: string) => { cat = c; group = g; };
function add(id: string, shape: Shape, head: string | BlockDef["head"], desc: string, args: Record<string, string> = {}, mouths?: BlockDef["mouths"]) {
  DEFS[id] = { id, cat, group, shape, desc, head: typeof head === "string" ? parts(head) : head, ...(mouths ? { mouths } : shape === "c" ? { mouths: [{}] } : {}) };
  if (Object.keys(args).length) DEFAULT_ARGS[id] = args;
}
const hidden = (...ids: string[]) => ids.forEach((x) => HIDDEN_DEFS.add(x));

const callHead = (b: Blk): Part[] => {
  const labels = (b.extra?.labels as string[] | undefined) ?? [];
  const n = (b.extra?.argc as number | undefined) ?? 0;
  const out: Part[] = [{ k: "label", s: `${String(b.extra?.title ?? "関数")}(` }];
  for (let i = 0; i < n; i++) out.push({ k: "label", s: `${i ? ", " : ""}${labels[i] ?? ""}` }, { k: "in", name: `a${i}` });
  out.push({ k: "label", s: ")" });
  return out;
};

// ================ プログラム ================
section("event", "はじまり");
add("main", "hat", "int main ( )", "プログラムの始まり。「▶ 実行」を押すと、この下のブロックが上から順に動きます。");
section("event", "メモ");
add("cpp_comment", "stack", "// $n:text", "メモを書くブロック。動きには影響しません。", { text: "メモ" });
section("event", "ファイル全体で使うもの");
add("global_const", "hat", "const $t:type $n:name = $v:value", "どの関数からでも使える、変えられない値 (定数) を作ります。", { name: "MAX", type: "int", value: "100" });
add("namespace_def", "hat", "namespace $n:name {", "中の変数や関数に「名前::」を付けて、ほかと名前がぶつからないようにします。中には変数の宣言と、クラスの「void 名前 ( )」のブロックを置けます。使うときは my_ns::x のように書きます。", { name: "my_ns" }, [{}]);
add("cpp_include", "hat", "#include < $n:header >", "生の C++ で標準ライブラリを使うときに読み込みます。ブロックだけで使う分には、よく使うものは最初から入っているので要りません。", { header: "algorithm" });
section("event", "C++ を文字で書く");
add("cpp_line", "stack", "$v:line ;", "C++ の文を、文字でそのまま書きます。「int a = 1, b = 2;」や「if (a > 0) { b++; }」のように、; で区切って何個でも書けます。ブロックと同じように、変数の名前や型のエラーも調べます。", { line: "int a = 1, b = 2" });
section("event", "C++ をそのまま書く");
add("raw_cpp", "stack", "C++ { $n:code }", "ブロックにない命令を、C++ のまま書きます。書いた文字がそのまま出力されるので、間違いは実行するまで分かりません。普通の文なら、上の「 ; 」のブロックを使ってください。", { code: "std::cout << 1;" });
add("raw_cpp_expr", "reporter", "C++ ( $n:code )", "ブロックにない計算を、C++ の式のまま書きます。", { code: "1 + 2" });
add("raw_cpp_top", "hat", "C++ (関数の外) { $n:code }", "関数の外に、C++ をそのまま書きます。関数やマクロを C++ で書き足したいときに使います。", { code: "// ここに C++" });

// ================ 制御 ================
section("control", "条件で分ける");
add("if", "c", "if ( $b:cond )", "条件が正しいときだけ、中を実行します。");
add("else_if", "c", "else if ( $b:cond )", "上の if が正しくなくて、この条件が正しいときに実行します。if のすぐ下に置きます。");
add("else", "c", "else", "上の if が正しくなかったときに実行します。if か else if のすぐ下に置きます。");
add("if_constexpr", "c", "if constexpr ( $b:cond )", "template の中で、型や数によって中身を分けます。条件が当てはまらないほうは、その型ではなかったことになるので、その型では書けない命令が入っていてもかまいません。else もつなげられます。", { cond: "sizeof...(rest) > 0" });
add("if_else", "c", "if ( $b:cond )", "条件が正しいときは上、正しくないときは下を実行します。", {}, [{}, { label: parts("else") }]);
add("switch", "c", "switch ( $v:value )", "値が case のどれと同じかで分けます。中には case と default だけを置きます。整数・char・enum が使えます。", { value: "0" });
add("case", "c", "case $v:value :", "switch の値がこれと同じなら実行します。最後に break を置かないと、次の case も続けて実行されます (C++ の動き)。", { value: "0" });
add("default", "c", "default :", "switch の値がどの case とも違うときに実行します。");
section("control", "くり返す");
add("for", "c", "for ( $t:type $n:name = $v:start ; $b:cond ; $v:step )", "変数を変えながらくり返します。「最初の値 ; 続ける条件 ; 1回ごとの変化」の順です。", { name: "i", type: "int", start: "0", cond: "i < 10", step: "i++" });
add("for_each", "c", "for ( auto $n:name : $v:list )", "リスト・配列・文字列の中身を1つずつ取り出します。名前の前に & を付けると、元の中身を書きかえられます (&x)。", { name: "x" });
add("for_each_kv", "c", "for ( auto& [ $n:key , $n:name ] : $v:dict )", "辞書のキーと値を1組ずつ取り出します。値のほうは書きかえると辞書も変わります。", { key: "key", name: "value" });
add("while", "c", "while ( $b:cond )", "条件が正しい間、くり返します。", { cond: "true" });
add("do_while", "c", "do … while ( $b:cond )", "先に1回実行してから、条件が正しい間くり返します。条件は最後に調べます。", { cond: "false" });
add("repeat", "c", "$v:count 回くり返す", "決まった回数くり返します。", { count: "10" });
add("forever", "c", "ずっとくり返す", "break するまで、ずっとくり返します。");
add("break", "cap", "break", "いちばん内側のくり返し (または switch) を抜けます。");
add("continue", "cap", "continue", "今の回をここで終わりにして、次の回へ進みます。");
add("scope", "c", "{ }", "中で作った変数は、この { } を抜けると消えます。外と同じ名前の変数も作れます。");
hidden("if_else", "repeat", "forever");
section("control", "goto (飛ぶ)");
add("goto", "cap", "goto $n:label", "同じ関数の中の「名前:」の所へ飛びます。何重にもなったくり返しを一気に抜けるときや、最後の片付けへ進むときに使います。変数の宣言は飛び越せません。", { label: "end" });
add("label_def", "stack", "$n:label :", "goto の飛び先です。同じ関数の中では、同じ名前は 1 つだけです。return の下にもつなげられます。", { label: "end" });
section("control", "関数・プログラムを終える");
add("return", "cap", "return $v:value", "関数を終えて、値を返します。値を返さない関数では空のままにします。");
add("exit", "cap", "exit ( $v:code )", "プログラムをここで終わりにします。0 は「正常に終わった」という意味です。", { code: "0" });
section("control", "フレーム");
add("wait_frame", "stack", "次のフレームまで待つ", "画面が1回更新されるまで待ちます。ゲームなど、ずっと動かすくり返しの中に必ず入れます。");
section("control", "エラー");
add("try_catch", "c", "try", "中でエラーが投げられたら、catch の中へ飛びます。const exception& e なら、範囲の外を使った、数として読めない、など標準のエラーを全部受け取れます (e.what() で説明の文字)。throw した文字列を受け取るなら、型を string にします。", { type: "const exception&", err: "e" }, [{}, { label: parts("catch ( $t:type $n:err )") }]);
add("catch", "c", "catch ( $t:type $n:err )", "上の catch と違う型のエラーを受け取ります。try … catch のすぐ下に置きます。上から順に調べて、最初に合ったものだけが動きます。", { type: "string", err: "e" });
add("catch_all", "c", "catch ( ... )", "どんな型のエラーでも受け取ります。catch の最後に置きます。");
add("throw", "cap", "throw $v:value", "エラーを投げます。外側の try … catch で受け取れます。受け取らないと、プログラムが止まります。文字列や数、自分で作ったクラスも投げられます。", { value: 'runtime_error("エラー")' });
add("rethrow", "cap", "throw ;", "catch の中で使います。今受け取っているエラーを、もう一度外側へ投げます。");
add("assert", "stack", "assert ( $b:cond , $v:msg )", "条件が正しいことを確かめます。正しくなければ、メッセージを出して止まります。", { cond: "true", msg: '"条件が成り立っていません"' });
add("defer", "c", "defer (最後に実行)", "今の { } を抜けるときに実行します。途中で return しても、必ず実行されます。");
add("panic", "stack", "エラーで止める $v:msg", "メッセージを出して、プログラムを止めます。", { msg: '"エラー"' });
hidden("panic");
section("control", "同時に計算する (並列)");
add("cpu_for", "c", "CPU for ( $t:type $n:name = $v:start ; $b:cond ; $v:step )", "CPU の全部のコアで手分けして回します。回す順番はばらばらになるので、a[i] への代入のように、1回ごとに別の場所へ書く計算に使います。continue で、その回をとばせます。break は使えません。", { name: "i", type: "int", start: "0", cond: "i < 10", step: "i++" });
add("cpu_for_each", "c", "CPU for ( auto $n:name : $v:list )", "リストの中身を、CPU の全部のコアで手分けして回します。", { name: "&x" });
add("gpu_for", "c", "GPU for ( $t:type $n:name = $v:start ; $b:cond ; $v:step )", "GPU で計算します (option → エディタ設定で「GPU for を本当に GPU で計算する」を入れたとき)。中では、数の計算・リスト・if・for・while・数を返す自分の関数が使えます。GPU で計算できないときは CPU で手分けし、理由をコンソールに出します。", { name: "i", type: "int", start: "0", cond: "i < 10", step: "i++" });
add("gpu_for_each", "c", "GPU for ( auto $n:name : $v:list )", "リストの中身を GPU (使えなければ CPU) で手分けして回します。", { name: "&x" });

// ================ 変数 ================
section("var", "変数を作る");
add("decl", "stack", "$t:type $n:name = $v:value", "変数を作って、最初の値を入れます。どのブロックの下にもつなげずに置くと、どこからでも使える変数 (グローバル変数) になります。", { name: "x", type: "int", value: "0" });
add("decl_uninit", "stack", "$t:type $n:name (最初の値なし)", "最初の値を入れずに変数を作ります。値を入れる前に使うと、でたらめな値になります。", { name: "x", type: "int" });
add("decl_const", "stack", "const $t:type $n:name = $v:value", "あとから変えられない変数を作ります。", { name: "x", type: "int", value: "0" });
add("decl_auto", "stack", "auto $n:name = $v:value", "入れる値を見て、型を自動で決めます。", { name: "x", value: "0" });
add("decl_static", "stack", "static $t:type $n:name = $v:value", "関数の中に置くと、関数が終わっても値が残ります。クラスの中に置くと、全部のオブジェクトで共通の変数になります (クラス名::名前 で使います)。", { name: "count", type: "int", value: "0" });
add("decl_array", "stack", "$t:type $n:name [ $n:size ] = $v:value", "C の配列を作ります。大きさは、決まった整数か const の定数だけです。a[0] から順に使います。大きさをあとから変えたいときは vector (list) を使います。", { name: "a", type: "int", size: "3", value: "{1, 2, 3}" });
add("decl_std_array", "stack", "std::array< $t:type , $n:size > $n:name = $v:value", "大きさの決まった配列 (std::array) を作ります。a[0] から順に使います。C の配列とちがって、a.size() で大きさが分かり、まるごと代入したり、関数に渡したり返したりできます。大きさをあとから変えたいときは vector (list) を使います。", { name: "a", type: "int", size: "3", value: "{1, 2, 3}" });
add("decl_bind", "stack", "auto [ $n:names ] = $v:value", "pair・tuple・構造体・配列の中身を、別々の変数に分けて受け取ります。", { names: "a, b", value: "make_pair(1, 2)" });
section("var", "今ある変数");
add("var_value", "reporter", "$n:name", "作った変数の値です。");
section("var", "値を入れる");
add("set", "stack", "$v:target = $v:value", "変数に値を入れます。a[i] や p.x にも入れられます。");
add("add_to", "stack", "$v:target += $v:value", "今の値に足します。文字列なら、後ろにつなげます。");
add("sub_to", "stack", "$v:target -= $v:value", "今の値から引きます。");
add("mul_to", "stack", "$v:target *= $v:value", "今の値にかけます。");
add("div_to", "stack", "$v:target /= $v:value", "今の値を割ります。整数どうしなら、小数は切り捨てです。");
add("mod_to", "stack", "$v:target %= $v:value", "今の値を割った余りにします。");
add("swap", "stack", "std::swap ( $v:a , $v:b )", "2つの変数の中身を入れかえます。");
section("var", "1 増やす・減らす");
add("inc", "stack", "$v:target ++", "1 増やします。");
add("dec", "stack", "$v:target --", "1 減らします。");
add("post_inc", "reporter", "$v:target ++", "今の値を使ってから、1 増やします。a[n++] = 5 のように、値として使えます。");
add("pre_inc", "reporter", "++ $v:target", "先に 1 増やして、増えた後の値を使います。");
add("post_dec", "reporter", "$v:target --", "今の値を使ってから、1 減らします。");
add("pre_dec", "reporter", "-- $v:target", "先に 1 減らして、減った後の値を使います。");
section("var", "ビットで変える");
add("and_to", "stack", "$v:target &= $v:value", "ビットごとの AND の結果にします。");
add("or_to", "stack", "$v:target |= $v:value", "ビットごとの OR の結果にします。");
add("xor_to", "stack", "$v:target ^= $v:value", "ビットごとの XOR の結果にします。");
add("shl_to", "stack", "$v:target <<= $v:value", "ビットを左へずらします。1 つずらすと 2 倍です。");
add("shr_to", "stack", "$v:target >>= $v:value", "ビットを右へずらします。1 つずらすと半分です。");
section("var", "ポインタ");
add("address_of", "reporter", "& $v:x", "変数の場所 (アドレス) を取り出します。型が int* の変数に入れます。");
add("deref", "reporter", "* $v:x", "ポインタが指している先の中身です。");
add("nullptr", "reporter", "nullptr", "どこも指していないポインタです。");
add("unique_new", "stack", "std::unique_ptr< $t:type > $n:name ( $v:args )", "新しいオブジェクトを作り、使い終わったら自動で消えるポインタに入れます。コピーはできません。", { name: "p", type: "int", args: "0" });
add("shared_new", "stack", "std::shared_ptr< $t:type > $n:name ( $v:args )", "新しいオブジェクトを作り、何か所からでも持てるポインタに入れます。だれも持たなくなると自動で消えます。", { name: "p", type: "int", args: "0" });
add("make_unique", "reporter", "std::make_unique< $t:type >( $v:args )", "unique_ptr に入れる新しいオブジェクトを作ります。リストに直接入れるときなどに使います。", { type: "Player" });
add("make_shared", "reporter", "std::make_shared< $t:type >( $v:args )", "shared_ptr に入れる新しいオブジェクトを作ります。", { type: "Player" });
add("move", "reporter", "std::move ( $v:x )", "中身を移します。元の変数は空になります。unique_ptr を渡すときに使います。");
add("forward", "reporter", "std::forward< $t:type >( $v:x )", "T&& で受け取った引数を、渡されたときの形のまま (変数なら変数、移してよい値なら移してよい値として) 次の関数に渡します。型には T を書きます。auto&& の引数なら decltype(x) と書きます。", { type: "T", x: "x" });
add("exchange", "reporter", "std::exchange ( $v:x , $v:value )", "変数に新しい値を入れて、入れる前の値を返します。ムーブコンストラクタで「p(std::exchange(o.p, nullptr))」のように使います。", { value: "0" });
add("new_obj", "reporter", "new $t:type ( $v:args )", "新しいオブジェクトを作り、そのポインタを返します。使い終わったら delete で消します。", { type: "Player" });
add("delete_obj", "stack", "delete $v:ptr", "new で作ったオブジェクトを消します。");
add("delete_arr", "stack", "delete[] $v:ptr", "new int[10] のように、[ ] を付けて作った配列を消します。");

// ================ 演算 ================
section("op", "計算");
const bin = (id: string, sym: string, desc: string, shape: "reporter" | "bool" = "reporter", slot = "v") => add(id, shape, `$${slot}:a ${sym} $${slot}:b`, desc);
bin("op_add", "+", "足し算。文字列どうしなら、つなげます。");
bin("op_sub", "-", "引き算。");
bin("op_mul", "*", "かけ算。");
bin("op_div", "/", "割り算。整数どうしだと、小数は切り捨てです (7 / 2 は 3)。小数で割りたいときは 7 / 2.0 のように書きます。");
bin("op_mod", "%", "割った余り。整数だけで使えます。");
bin("op_idiv", "idiv", "整数の割り算。/ と同じです。");
hidden("op_idiv");
section("op", "比べる");
bin("op_eq", "==", "同じかどうか。= は「入れる」、== は「比べる」です。", "bool");
bin("op_ne", "!=", "違うかどうか。", "bool");
bin("op_lt", "<", "左のほうが小さいか。", "bool");
bin("op_le", "<=", "左が右以下か。", "bool");
bin("op_gt", ">", "左のほうが大きいか。", "bool");
bin("op_ge", ">=", "左が右以上か。", "bool");
section("op", "条件を組み合わせる");
bin("op_and", "&&", "両方とも正しいか (かつ)。", "bool", "a");
bin("op_or", "||", "どちらかが正しいか (または)。", "bool", "a");
add("op_not", "bool", "! $a:a", "正しくないか (反対にする)。");
bin("op_xor", "XOR", "片方だけが正しいか。", "bool", "a");
bin("op_xand", "XNOR", "両方とも正しいか、両方とも正しくないか (XOR の反対)。", "bool", "a");
add("op_nand", "bool", "! ( $a:a && $a:b )", "「両方とも正しい」の反対 (NAND)。");
add("op_nor", "bool", "! ( $a:a || $a:b )", "「どちらかが正しい」の反対 (NOR)。");
add("op_cond", "reporter", "$b:c ? $v:a : $v:b", "条件が正しければ左の値、正しくなければ右の値になります。");
section("op", "大きさをそろえる");
add("min", "reporter", "std::min ( $v:a , $v:b )", "小さいほうの値。");
add("max", "reporter", "std::max ( $v:a , $v:b )", "大きいほうの値。");
add("clamp", "reporter", "std::clamp ( $v:x , $v:lo , $v:hi )", "左から順に「値, 最小, 最大」。最小より小さければ最小、最大より大きければ最大にします。", { lo: "0", hi: "100" });
add("abs", "reporter", "std::abs ( $v:x )", "絶対値 (マイナスを取った値)。");
add("sign", "reporter", "符号 ( $v:x )", "プラスなら 1、マイナスなら -1、0 なら 0。");
add("lerp", "reporter", "$v:a から $v:b への途中 (割合 $v:t )", "割合 0 で左、1 で右、0.5 でちょうど真ん中の値になります (線形補間 lerp)。", { a: "0", b: "10", t: "0.5" });
add("gcd", "reporter", "std::gcd ( $v:a , $v:b )", "最大公約数。", { a: "12", b: "18" });
add("lcm", "reporter", "std::lcm ( $v:a , $v:b )", "最小公倍数。", { a: "4", b: "6" });
section("op", "小数を整える");
add("round", "reporter", "std::round ( $v:x )", "四捨五入。");
add("floor", "reporter", "std::floor ( $v:x )", "切り捨て (小さいほうの整数)。-1.5 は -2 です。");
add("ceil", "reporter", "std::ceil ( $v:x )", "切り上げ (大きいほうの整数)。");
add("trunc", "reporter", "std::trunc ( $v:x )", "0 に近いほうへ切り捨て。-1.5 は -1 です。");
add("fmod", "reporter", "std::fmod ( $v:a , $v:b )", "小数の割り算の余り。% は整数でしか使えないので、小数ではこちらを使います。");
add("cast", "reporter", "static_cast< $t:type >( $v:value )", "値を別の型に変えます。小数を int にすると、小数点以下は切り捨てです。", { type: "int", value: "0" });
section("op", "累乗・対数");
add("pow", "reporter", "std::pow ( $v:x , $v:y )", "x の y 乗。", { x: "2", y: "3" });
add("sqrt", "reporter", "std::sqrt ( $v:x )", "平方根 (ルート)。");
add("hypot", "reporter", "std::hypot ( $v:x , $v:y )", "縦と横の長さから、斜めの長さ (距離) を出します。", { x: "3", y: "4" });
add("exp", "reporter", "std::exp ( $v:x )", "e の x 乗。");
add("log", "reporter", "std::log ( $v:x )", "自然対数 (底が e)。");
add("log2", "reporter", "std::log2 ( $v:x )", "2 を底とする対数。");
add("log10", "reporter", "std::log10 ( $v:x )", "常用対数 (底が 10)。");
section("op", "角度・三角関数");
add("to_rad", "reporter", "度 → ラジアン ( $v:x )", "三角関数の角度はラジアンで渡します。度をラジアンに直します (180 度 = π)。");
add("to_deg", "reporter", "ラジアン → 度 ( $v:x )", "ラジアンを度に直します。");
add("sin", "reporter", "std::sin ( $v:x )", "サイン。角度はラジアンです。");
add("cos", "reporter", "std::cos ( $v:x )", "コサイン。角度はラジアンです。");
add("tan", "reporter", "std::tan ( $v:x )", "タンジェント。角度はラジアンです。", { x: "0" });
add("atan2", "reporter", "std::atan2 ( $v:y , $v:x )", "横 x、縦 y の方向の角度 (ラジアン)。y が先です。");
add("asin", "reporter", "std::asin ( $v:x )", "サインの逆 (角度を出す)。");
add("acos", "reporter", "std::acos ( $v:x )", "コサインの逆 (角度を出す)。");
add("atan", "reporter", "std::atan ( $v:x )", "タンジェントの逆 (角度を出す)。方向を出すなら atan2 が便利です。");
add("sinh", "reporter", "std::sinh ( $v:x )", "双曲線サイン。");
add("cosh", "reporter", "std::cosh ( $v:x )", "双曲線コサイン。");
add("tanh", "reporter", "std::tanh ( $v:x )", "双曲線タンジェント。");
add("pi", "reporter", "π (円周率)", "3.14159…");
add("tau", "reporter", "2π", "1 周分の角度 (ラジアン)。6.28318…");
add("euler", "reporter", "e (自然対数の底)", "2.71828…");
section("op", "乱数");
add("random_int", "reporter", "$v:a から $v:b までの乱数", "両端を含む整数の中から、1つをでたらめに選びます。", { a: "1", b: "6" });
add("random_double", "reporter", "0 以上 1 未満の乱数", "小数の乱数です。");
add("random_seed", "stack", "乱数の種を $v:seed にする", "同じ種なら、毎回同じ順番で乱数が出ます。", { seed: "1" });
add("random_randomize", "stack", "乱数を実行のたびに変える", "これを最初に置くと、実行するたびに違う乱数になります。置かないと、毎回同じ順番で出ます。");
section("op", "ビット");
bin("op_bit_and", "&", "ビットごとの AND。両方 1 の桁だけ 1 になります。");
bin("op_bit_or", "|", "ビットごとの OR。どちらかが 1 の桁は 1 になります。");
bin("op_bit_xor", "^", "ビットごとの XOR。片方だけ 1 の桁は 1 になります。(累乗ではありません。累乗は std::pow)");
add("op_bit_not", "reporter", "~ $v:a", "全部のビットを反対にします。");
bin("op_shl", "<<", "ビットを左へずらします。1 << n は 2 の n 乗です。");
bin("op_shr", ">>", "ビットを右へずらします。");
add("bit_popcount", "reporter", "std::popcount ( $v:x )", "1 になっているビットの数。", { x: "0" });
add("bit_clz", "reporter", "std::countl_zero ( $v:x )", "左端から続く 0 の数。", { x: "1" });
add("bit_ctz", "reporter", "std::countr_zero ( $v:x )", "右端から続く 0 の数。", { x: "1" });
add("bit_width", "reporter", "std::bit_width ( $v:x )", "その数を表すのに必要なビットの数。");
add("bit_rotl", "reporter", "std::rotl ( $v:x , $v:s )", "ビットを左へ回します。はみ出した分は右から入ります。", { x: "1", s: "1" });
add("bit_rotr", "reporter", "std::rotr ( $v:x , $v:s )", "ビットを右へ回します。はみ出した分は左から入ります。", { x: "1", s: "1" });
section("op", "おかしな値を調べる");
add("is_nan", "bool", "std::isnan ( $v:x )", "計算できない値 (NaN) かどうか。0.0 / 0.0 などで出ます。");
add("is_inf", "bool", "std::isinf ( $v:x )", "無限大かどうか。1 / 0.0 などで出ます。");
add("is_finite", "bool", "std::isfinite ( $v:x )", "NaN でも無限大でもない、普通の数かどうか。");

// ================ 文字列 ================
section("string", "作る・つなげる");
add("to_string", "reporter", "std::to_string ( $v:x )", "数を文字列にします。文字列につなげるときに使います。", { x: "0" });
add("str_concat", "reporter", "$v:a + $v:b", "2つの文字列をつなげます。", { a: '"こんにちは "', b: '"世界"' });
add("str_repeat", "reporter", "$v:s を $v:n 回くり返した文字列", '"ab" を 3 回なら "ababab" です。', { s: '"ab"', n: "3" });
section("string", "調べる");
add("str_len", "reporter", "$v:s .size ( )", "文字列の長さ。日本語は 1 文字が 3 と数えられます (UTF-8 のバイト数)。", { s: '"hello"' });
add("str_find", "reporter", "$v:s .find ( $v:needle )", "左の文字列の中で、右の文字列が最初に出てくる場所。先頭は 0、なければ -1 です。", { s: '"hello"', needle: '"ll"' });
add("str_rfind", "reporter", "$v:s .rfind ( $v:needle )", "左の文字列の中で、右の文字列が最後に出てくる場所。なければ -1 です。", { s: '"hello"', needle: '"l"' });
add("str_contains", "bool", "$v:s .contains ( $v:needle )", "左の文字列の中に、右の文字列が入っているか。", { s: '"hello"', needle: '"ell"' });
add("str_starts_with", "bool", "$v:s .starts_with ( $v:prefix )", "左の文字列が、右の文字列で始まるか。", { s: '"hello"', prefix: '"he"' });
add("str_ends_with", "bool", "$v:s .ends_with ( $v:suffix )", "左の文字列が、右の文字列で終わるか。", { s: '"hello"', suffix: '"lo"' });
section("string", "取り出す・変える");
add("str_sub", "reporter", "$v:s .substr ( $v:pos , $v:count )", "「始まりの場所, 文字数」で一部を取り出します。先頭は 0 です。", { s: '"hello"', pos: "0", count: "2" });
add("str_replace", "reporter", "$v:s の中の $v:from を全部 $v:to に変えたもの", "元の文字列は変わりません。", { s: '"hello"', from: '"l"', to: '"L"' });
add("str_upper", "reporter", "大文字にする ( $v:s )", "英字を大文字にした文字列。", { s: '"hello"' });
add("str_lower", "reporter", "小文字にする ( $v:s )", "英字を小文字にした文字列。", { s: '"HELLO"' });
add("str_trim", "reporter", "前後の空白を取る ( $v:s )", "最初と最後の空白や改行を取った文字列。", { s: '"  hi  "' });
section("string", "分ける・まとめる");
add("str_split", "reporter", "$v:s を $v:sep で分けたリスト", '"a,b,c" を "," で分けると、a・b・c の 3 つの文字列のリストになります。', { s: '"a,b,c"', sep: '","' });
add("str_join", "reporter", "$v:list を $v:sep でつないだ文字列", "文字列のリストを、間に文字をはさんで 1 つにまとめます。", { list: 'list<string>{"a", "b"}', sep: '","' });
section("string", "数にする");
add("str_to_int", "reporter", "std::stoi ( $v:s )", "文字列を整数にします。数として読めないとエラーで止まります。", { s: '"123"' });
add("str_to_double", "reporter", "std::stod ( $v:s )", "文字列を小数にします。数として読めないとエラーで止まります。", { s: '"3.14"' });
add("char_code", "reporter", "$v:s の $v:i 番目の文字コード", '"A" の 0 番目なら 65 です。先頭は 0 番目です。', { s: '"A"', i: "0" });
add("char_from_code", "reporter", "文字コード $v:c の文字", "65 なら A です。", { c: "65" });

// ================ リスト・辞書 ================
section("list", "リストを作る");
add("list_make", "reporter", "std::vector< $t:elem >{ $v:items }", "リストの値を作ります。中身は , で区切って並べます。変数の型は list<int> (C++ の std::vector<int> と同じ) です。", { elem: "int", items: "1, 2, 3" });
add("range", "reporter", "$v:a 以上 $v:b 未満の整数のリスト", "0 以上 5 未満なら 0, 1, 2, 3, 4 です。", { a: "0", b: "5" });
section("list", "足す・消す");
add("list_append", "stack", "$v:list .push_back ( $v:value )", "リストの最後に足します。");
add("list_insert", "stack", "$v:list .insert ( $v:index , $v:value )", "「何番目に, 値」の順です。そこから後ろは 1 つずつずれます。先頭は 0 です。", { index: "0" });
add("list_pop_back", "stack", "$v:list .pop_back ( )", "リストの最後の 1 つを消します。");
add("list_erase", "stack", "$v:list .erase ( $v:index )", "その番号の中身を消します。後ろは前に詰まります。先頭は 0 です。");
add("list_resize", "stack", "$v:list .resize ( $v:size )", "リストの長さを変えます。長くした分には 0 や空の文字列が入ります。");
add("list_clear", "stack", "$v:list .clear ( )", "中身を全部消します。");
section("list", "調べる");
add("op_len", "reporter", "$v:x .size ( )", "中身の数。リスト・配列・文字列・辞書に使えます。");
add("list_empty", "bool", "$v:x .empty ( )", "空かどうか。");
add("list_front", "reporter", "$v:x .front ( )", "最初の中身。");
add("list_back", "reporter", "$v:x .back ( )", "最後の中身。");
add("contains", "bool", "$v:list に $v:value がある", "リストの中に、その値があるか。");
add("index_of", "reporter", "$v:list の中で $v:value がある番号", "最初に見つかった番号。先頭は 0、なければ -1 です。");
add("count_of", "reporter", "$v:list の中の $v:value の数", "その値がいくつ入っているか。");
add("sum", "reporter", "合計 ( $v:list )", "中身を全部足した値。");
add("min_of", "reporter", "いちばん小さい値 ( $v:list )", "リストの中の最小。空のリストだとエラーで止まります。");
add("max_of", "reporter", "いちばん大きい値 ( $v:list )", "リストの中の最大。空のリストだとエラーで止まります。");
section("list", "元のリストを変える");
add("sort", "stack", "std::sort ( $v:list )", "小さい順に並べかえます。");
add("sort_by", "stack", "std::sort ( $v:list , $v:cmp )", "並べ方を自分で決めます。「2つ受け取って、左を先にするなら true を返す」関数かラムダの名前を書きます。");
add("reverse", "stack", "std::reverse ( $v:list )", "順番を逆にします。");
add("shuffle", "stack", "std::shuffle ( $v:list )", "順番をでたらめに入れかえます。");
add("fill", "stack", "std::fill ( $v:list , $v:value )", "中身を全部同じ値にします。", { value: "0" });
section("list", "新しいリストを作る (元はそのまま)");
add("sorted", "reporter", "小さい順にしたリスト ( $v:list )", "元のリストは変わりません。");
add("reversed", "reporter", "逆順にしたリスト ( $v:list )", "元のリストは変わりません。");
add("unique", "reporter", "重複を取ったリスト ( $v:list )", "同じ値を 1 つにまとめて、小さい順に並べたリスト。元のリストは変わりません。");
section("list", "辞書");
add("dict_has", "bool", "$v:dict .contains ( $v:key )", "辞書にそのキーがあるか。辞書の型は dict<string, int> のように書き、d[\"りんご\"] で読み書きします。");
add("dict_erase", "stack", "$v:dict .erase ( $v:key )", "辞書からそのキーを消します。");
add("dict_keys", "reporter", "$v:dict のキーのリスト", "キーを小さい順に並べたリスト。");
add("dict_values", "reporter", "$v:dict の値のリスト", "値を、キーの順に並べたリスト。");

// ================ 標準ライブラリの入れ物とアルゴリズム ================
section("stl", "前にも後ろにも足せる deque");
add("push_front", "stack", "$v:list .push_front ( $v:value )", "先頭に足します。型が deque<int> の変数で使えます (vector では使えません)。");
add("pop_front", "stack", "$v:list .pop_front ( )", "先頭の 1 つを消します。型が deque<int> の変数で使えます。");
section("stl", "重複しない集まり set");
add("set_insert", "stack", "$v:q .insert ( $v:value )", "set に値を足します。もう入っていれば、何も起きません。型は set<int> のように書きます。中身はいつも小さい順に並びます。");
add("set_erase", "stack", "$v:q .erase ( $v:value )", "set からその値を消します。");
add("set_has", "bool", "$v:q .contains ( $v:value )", "set にその値が入っているか。");
section("stl", "順番に取り出す queue・stack");
add("q_push", "stack", "$v:q .push ( $v:value )", "queue<int>・stack<int>・priority_queue<int> の変数に、値を入れます。");
add("q_pop", "stack", "$v:q .pop ( )", "次に出てくる 1 つを消します。値は返しません。先に front() や top() で見てから使います。");
add("q_front", "reporter", "$v:q .front ( )", "queue の、次に出てくる値 (いちばん先に入れたもの)。");
add("q_top", "reporter", "$v:q .top ( )", "stack では最後に入れたもの、priority_queue ではいちばん大きいもの。小さい順にしたいときは、型を priority_queue<int, vector<int>, greater<int>> にします。");
section("stl", "2つ以上の値をまとめる pair・tuple");
add("make_pair", "reporter", "std::make_pair ( $v:a , $v:b )", "2 つの値を 1 つにまとめます。型は pair<int, string> のように書きます。", { a: "1", b: "2" });
add("pair_first", "reporter", "$v:p .first", "pair の 1 つ目の値。");
add("pair_second", "reporter", "$v:p .second", "pair の 2 つ目の値。");
add("tuple_make", "reporter", "std::make_tuple ( $v:items )", "3 つ以上の値を 1 つにまとめます。型は tuple<int, string, double> のように書きます。", { items: '1, "a", 2.5' });
add("tuple_get", "reporter", "std::get< $n:i >( $v:t )", "tuple の中の 1 つ。番号は 0 から始まる決まった数だけです。", { i: "0" });
section("stl", "ないかもしれない値 optional");
add("opt_has", "bool", "$v:o .has_value ( )", "値が入っているか。型は optional<int> のように書きます。");
add("opt_value", "reporter", "$v:o .value ( )", "中の値。入っていないと、エラーが投げられます。");
add("opt_value_or", "reporter", "$v:o .value_or ( $v:value )", "中の値。入っていなければ、右の値になります。", { value: "0" });
add("nullopt", "reporter", "std::nullopt", "「値が入っていない」という値。");
section("stl", "イテレータ (中身の場所を指すもの)");
add("it_begin", "reporter", "$v:list .begin ( )", "最初の中身を指すイテレータ。*it で中身、++it で次へ進みます。");
add("it_end", "reporter", "$v:list .end ( )", "最後の中身の「次」を指すイテレータ。ここまで来たら終わり、という印に使います。");
add("dict_find", "reporter", "$v:dict .find ( $v:key )", "そのキーの場所を指すイテレータ。なければ .end() と同じになります。見つかったら it->first がキー、it->second が値です。");
add("it_find", "reporter", "std::find ( $v:first , $v:last , $v:value )", "始まりから終わりの間で、その値がある最初の場所。なければ「終わり」を返します。", { first: "a.begin()", last: "a.end()", value: "0" });
add("it_next", "reporter", "std::next ( $v:it , $v:n )", "n 個先を指すイテレータ。", { n: "1" });
add("it_distance", "reporter", "std::distance ( $v:first , $v:last )", "2 つのイテレータの間に、中身がいくつあるか。", { first: "a.begin()", last: "a.end()" });
section("stl", "範囲をまとめて調べる・変える");
const RANGE = { first: "a.begin()", last: "a.end()" };
add("it_sort", "stack", "std::sort ( $v:first , $v:last , $v:cmp )", "始まりから終わりまでを並べかえます。並べ方はラムダや greater<int>() で決めます。", { ...RANGE, cmp: "greater<int>()" });
add("find_if", "reporter", "std::find_if ( $v:first , $v:last , $v:f )", "条件に合う最初の場所。関数は「1 つ受け取って true か false を返す」ものです。", { ...RANGE, f: "[](int x) { return x > 0; }" });
add("count_if", "reporter", "std::count_if ( $v:first , $v:last , $v:f )", "条件に合うものの数。", { ...RANGE, f: "[](int x) { return x > 0; }" });
add("all_of", "bool", "std::all_of ( $v:first , $v:last , $v:f )", "全部が条件に合うか。", { ...RANGE, f: "[](int x) { return x > 0; }" });
add("any_of", "bool", "std::any_of ( $v:first , $v:last , $v:f )", "1 つでも条件に合うものがあるか。", { ...RANGE, f: "[](int x) { return x > 0; }" });
add("for_each_fn", "stack", "std::for_each ( $v:first , $v:last , $v:f )", "全部の中身に、順番に関数を使います。", { ...RANGE, f: "[](int& x) { x *= 2; }" });
add("transform", "stack", "std::transform ( $v:first , $v:last , $v:out , $v:f )", "全部の中身を関数で変えて、out から順に入れます。元と同じ場所にも入れられます。", { ...RANGE, out: "a.begin()", f: "[](int x) { return x * 2; }" });
add("remove_if", "stack", "$v:list .erase ( std::remove_if ( $v:f ) )", "条件に合うものを全部消します。C++ では a.erase(remove_if(a.begin(), a.end(), 関数), a.end()) と書きます。", { f: "[](int x) { return x < 0; }" });
add("accumulate", "reporter", "std::accumulate ( $v:first , $v:last , $v:init )", "最初の値に、全部を順に足した値。最初の値が整数なら、答えも整数になります。", { ...RANGE, init: "0" });
add("max_element", "reporter", "std::max_element ( $v:first , $v:last )", "いちばん大きいものの場所。中身は前に * を付けて取り出します。", RANGE);
add("min_element", "reporter", "std::min_element ( $v:first , $v:last )", "いちばん小さいものの場所。中身は前に * を付けて取り出します。", RANGE);
add("lower_bound", "reporter", "std::lower_bound ( $v:first , $v:last , $v:value )", "小さい順に並んだ中で、その値以上になる最初の場所。速く探せます。", { ...RANGE, value: "0" });
add("binary_search", "bool", "std::binary_search ( $v:first , $v:last , $v:value )", "小さい順に並んだ中に、その値があるか。速く調べられます。", { ...RANGE, value: "0" });
add("next_permutation", "bool", "std::next_permutation ( $v:first , $v:last )", "次の並べ方に変えます。もうなければ false です。do … while と使うと、全部の並べ方を試せます。", RANGE);

// ================ 関数 ================
section("func", "関数を作る");
add("func_def", "hat", "$t:ret $n:name ( $n:params )", "関数を作ります。引数が違えば、同じ名前の関数をいくつでも作れます。左から「返す値の型, 名前, 引数」。値を返さないなら void です。引数は「int a, string s」のように書き、「int a = 10」とすると省略できます。", { name: "f", params: "", ret: "void" });
add("func_noexcept_def", "hat", "$t:ret $n:name ( $n:params ) noexcept", "「エラーを投げない」と約束する関数を作ります。中から throw が外に出ると、プログラムはそこで止まります。", { ret: "int", name: "add", params: "int a, int b" });
add("template_func", "hat", "template < typename $n:tparam > $n:ret $n:name ( $n:params ) {", "どんな型でも使える関数を作ります。T のところに、渡した値の型が入ります。", { tparam: "T", name: "add", params: "T a, T b", ret: "T" }, [{}]);
add("template_pack_func", "hat", "template < typename... $n:tparam > $n:ret $n:name ( $n:params ) {", "引数の数も型も決まっていない関数を作ります。全部をまとめて計算するときは (args + ...)、ほかの関数へそのまま渡すときは args... と書きます。返す値の型を auto にすると、return した値の型になります。", { tparam: "Ts", name: "sum", params: "Ts... args", ret: "auto" }, [{}]);
add("fold", "reporter", "( $n:left $n:op $n:right )", "数の決まっていない引数を、まとめて計算します (たたみ込み式)。片方の欄に ... を書きます。「... + args」は左から、「args + ...」は右から計算します。演算子の欄に , を書くと、順番に実行します。", { left: "...", op: "+", right: "args" });
add("pack_size", "reporter", "sizeof...( $n:name )", "数の決まっていない引数 (typename... Ts や Ts... args) が、いくつあるか。", { name: "args" });
section("func", "concept (型への条件)");
add("template_noexcept_func", "hat", "template < $n:tparam > $n:ret $n:name ( $n:params ) noexcept {", "どんな型でも使えて、「エラーを投げない」と約束する関数を作ります。左の欄には「typename T」「typename... Ts」「int N」のように書きます。", { tparam: "typename T", name: "swapValues", params: "T& a, T& b", ret: "void" }, [{}]);
add("concept_def", "hat", "template < typename $n:tparam > concept $n:name = $v:cond ;", "型が満たすべき条件に、名前を付けます。integral<T> や floating_point<T> などの標準の条件を && や || でつないだり、requires (T a) { a + a; } のように「この式が書けること」を条件にしたりできます。", { tparam: "T", name: "Number", cond: "integral<T> || floating_point<T>" });
add("concept_req_def", "hat", "template < typename $n:tparam > concept $n:name = requires ( $n:params ) {", "中に並べた式が全部書ける型、という条件に名前を付けます。中には「 ; 」のブロックで式を、「{ } -> 」のブロックで結果の型への条件を置きます。", { tparam: "T", name: "Addable", params: "T a, T b" }, [{}]);
add("req_ret", "stack", "{ $v:value } -> $n:con ;", "この式が書けて、結果の型が右の条件に合うこと。右には convertible_to<double> や same_as<int> のように書きます。", { value: "a + b", con: "convertible_to<T>" });
add("req_type", "stack", "typename $n:type ;", "型の中に、この名前の型があること。", { type: "T::value_type" });
add("template_con_func", "hat", "template < $n:con $n:tparam > $n:ret $n:name ( $n:params ) {", "条件に合う型だけで使える関数を作ります。左の欄に concept の名前を書きます。条件に合わない型を渡すと、分かりやすいエラーになります。条件だけが違う同じ名前の関数も作れます。", { con: "integral", tparam: "T", name: "half", params: "T x", ret: "T" }, [{}]);
add("template_req_func", "hat", "template < typename $n:tparam > requires ( $v:req ) $n:ret $n:name ( $n:params ) {", "条件を式で書いて、合う型だけで使える関数を作ります。", { tparam: "T", req: "integral<T> || floating_point<T>", name: "twice", params: "T x", ret: "T" }, [{}]);
add("static_assert", "stack", "static_assert ( $b:cond , $v:msg ) ;", "実行する前に決まる条件を確かめます。正しくなければ、コンパイルのときにメッセージを出します。", { cond: "sizeof(int) == 4", msg: '"int は 4 バイトのはずです"' });
section("func", "作った関数を呼ぶ");
add("call", "stack", callHead, "作った関数を呼び出します。");
add("call_value", "reporter", callHead, "作った関数を呼び出して、返ってきた値を使います。");
section("func", "ラムダ (その場で作る関数)");
add("lambda_def", "c", "auto $n:name = [ $n:capture ] ( $n:params ) -> $t:ret {", "変数に入る小さな関数を作ります。[ ] の中の & は「外の変数をそのまま使う」、= は「写して使う」という意味です。返す型は空にすると自動で決まります。", { name: "fn", capture: "&", params: "int x", ret: "int" });
add("lambda_value", "reporter", "[ $n:capture ] ( $n:params ) { return $v:value ; }", "名前のないラムダ。sort などに、関数をその場で書いて渡すときに使います。引数の型は auto でもかまいません。文字で [](int x) { return x * 2; } と打っても同じです。", { capture: "&", params: "int a, int b", value: "a > b" });
add("call_var", "stack", "$n:fn ( $v:args )", "ラムダなど、変数に入った関数を呼びます。", { fn: "fn" });
add("call_var_value", "reporter", "$n:fn ( $v:args )", "ラムダなど、変数に入った関数を呼んで、返ってきた値を使います。", { fn: "fn", args: "1" });

// ================ 型 ================
section("type", "構造体");
add("struct_def", "hat", "struct $n:name {", "いくつかの変数をまとめた型を作ります。中に変数の宣言ブロックを置きます。使うときは p.x のように書きます。", { name: "Point", fields: "" }, [{}]);
add("union_def", "hat", "union $n:name {", "いくつかの変数で、同じ場所を分け合う型を作ります。覚えていられるのは、最後に入れた 1 つだけです。中に入れられるのは、数・ポインタと、それだけでできた構造体です。", { name: "Value" }, [{}]);
add("struct_make", "reporter", "$n:name { $v:values }", "構造体の値を作ります。中身は、宣言した順に , で区切って並べます。", { name: "Point", values: "1, 2" });
section("type", "enum (名前の付いた選択肢)");
add("enum_def", "hat", "enum class $n:name { $n:members }", "決まった選択肢だけを持つ型を作ります。選択肢は , で区切ります。", { name: "State", members: "Idle, Walk" });
add("enum_value", "reporter", "$n:name :: $n:member", "enum の選択肢の 1 つ。", { name: "State", member: "Idle" });
section("type", "型の名前・大きさ");
add("using_def", "hat", "using $n:name = $t:type", "長い型に、短い別の名前を付けます。", { name: "IntList", type: "list<int>" });
add("sizeof", "reporter", "sizeof ( $t:type )", "その型 1 つ分の大きさ (バイト数)。", { type: "int" });

// ================ クラス ================
section("class", "クラスを作る");
add("class_def", "hat", "class $n:name {", "データと、それを使う関数をまとめた型を作ります。中に public: と private: を置き、その中に変数や関数を置きます。", { name: "Player" }, [{}]);
add("class_extends", "hat", "class $n:name : public $n:base {", "親クラスの変数と関数を受けついだクラスを作ります (継承)。「A, public B」と書くと、2 つ以上のクラスを受けつぎます。", { name: "Dog", base: "Animal" }, [{}]);
add("struct_extends", "hat", "struct $n:name : public $n:base {", "親の変数と関数を受けついだ構造体を作ります。", { name: "Point3", base: "Point" }, [{}]);
add("template_class", "hat", "template < typename $n:tparam > class $n:name {", "どんな型でも使えるクラスを作ります。使うときは Box<int> のように、T に入れる型を書きます。「T, int N」と書くと、数も受け取れます。", { tparam: "T", name: "Box" }, [{}]);
add("template_pack_class", "hat", "template < typename... $n:tparam > class $n:name {", "< > の中に、型をいくつでも書けるクラスを作ります。使うときは Event<int, string> のように書きます。中では、関数の引数を Ts... args、型の並びを Ts... と書きます。", { tparam: "Ts", name: "Event" }, [{}]);
add("template_con_class", "hat", "template < $n:con $n:tparam > class $n:name {", "条件 (concept) に合う型だけで使えるクラスを作ります。", { con: "floating_point", tparam: "T", name: "Vec" }, [{}]);
add("class_public", "c", "public:", "この中のものは、クラスの外からも使えます。");
add("class_protected", "c", "protected:", "この中のものは、このクラスと、受けついだクラスの中だけで使えます。");
add("class_private", "c", "private:", "この中のものは、このクラスの中だけで使えます。");
add("friend_decl", "stack", "friend $n:name", "ここに書いたクラスや関数だけは、private のものも使えるようにします。演算子なら「operator <<」と書きます。", { name: "Other" });
section("class", "クラスの中の型");
add("inner_struct", "c", "struct $n:name {", "クラスの中だけで使う構造体を作ります。中では Node、外からは List::Node のように書きます。リストの節 (Node) などに使います。", { name: "Node" });
add("inner_class", "c", "class $n:name {", "クラスの中に、別のクラスを作ります。中からは、外側のクラスの private のものも使えます。", { name: "Item" });
add("inner_extends", "c", "class $n:name : public $n:base {", "クラスの中に、別のクラスを受けついだクラスを作ります。", { name: "Item", base: "Base" });
add("inner_union", "c", "union $n:name {", "同じ場所を分け合う変数をまとめます。名前を空にすると、中の変数を、クラスの変数と同じように直接使えます。", { name: "" });
add("inner_enum", "stack", "enum class $n:name { $n:members }", "クラスの中で使う選択肢を作ります。外からは Player::State::Idle のように書きます。", { name: "State", members: "Idle, Walk" });
add("inner_using", "stack", "using $n:name = $t:type", "クラスの中で使う、型の別の名前を付けます。", { name: "Items", type: "vector<int>" });
section("class", "作るとき・消えるとき");
add("ctor_def", "c", "$n:name ( $n:params )", "コンストラクタ。オブジェクトを作るときに 1 回だけ実行されます。名前はクラス名と同じにします。値 1 つで作れるなら「Player p = 10」のようにも書けて、「explicit Player」という名前にすると、それを止められます。", { name: "Player", params: "int hp" });
add("ctor_base_def", "c", "$n:name ( $n:params ) : $n:base ( $v:superArgs )", "親クラスのコンストラクタにも値を渡すコンストラクタです。", { name: "Dog", params: "int hp", base: "Animal", superArgs: "hp" });
add("ctor_init_def", "c", "$n:name ( $n:params ) : $n:inits", "クラスの変数に、最初の値を入れながら作るコンストラクタ。「hp(h), name(n)」のように、「変数(値)」を , で区切って並べます。親クラスも「Animal(h)」と書けます。const や & の変数は、ここで値を入れます。", { name: "Player", params: "int h", inits: "hp(h)" });
add("ctor_move_def", "c", "$n:name ( $n:params ) noexcept : $n:inits", "ムーブコンストラクタ。std::move(a) などから作るときに実行され、相手の中身をもらいます。引数は「クラス名&& o」にします。noexcept (エラーを投げない約束) があると、vector が増えるときもコピーではなくムーブになります。", { name: "Player", params: "Player&& o", inits: "name(std::move(o.name))" });
add("ctor_tmpl_def", "c", "template < $n:tparam > $n:name ( $n:params ) : $n:inits", "どんな型の値からでも作れるコンストラクタ。「typename T」の T に、渡した値の型が入ります。「:」の後ろには「変数(値)」を並べます。なければ空にします。", { tparam: "typename T", name: "Player", params: "T h", inits: "hp(h)" });
add("ctor_auto_def", "stack", "$n:name ( $n:params ) $n:mods", "中身を書かないコンストラクタ。「= default」はふつうの動きを C++ に作ってもらい、「= delete」は使えなくします。コピーを禁止するなら「Player(const Player&) = delete」にします。デストラクタは名前を「~Player」にします。", { name: "Player", params: "const Player& o", mods: "= delete" });
add("dtor_def", "c", "~ $n:name ( )", "デストラクタ。オブジェクトが消えるときに 1 回だけ実行されます。", { name: "Player" });
section("class", "クラスの関数 (メソッド)");
add("method_def", "c", "$n:ret $n:name ( $n:params )", "クラスの中の関数。クラスの変数は、名前だけでそのまま使えます。", { ret: "void", name: "move", params: "int dx" });
add("method_const_def", "c", "$n:ret $n:name ( $n:params ) const", "クラスの変数を変えないと約束する関数。const Player& で受け取ったものからも呼べます。", { ret: "int", name: "getHp", params: "" });
add("method_static_def", "c", "static $n:ret $n:name ( $n:params )", "オブジェクトを作らなくても呼べる関数。Player::make() のように、クラス名を付けて呼びます。", { ret: "int", name: "count", params: "" });
add("method_mods_def", "c", "$n:ret $n:name ( $n:params ) $n:mods", "( ) の後ろの言葉を選べる関数。noexcept は「エラーを投げない」という約束です。& を付けると変数からだけ、&& を付けると std::move(a) などのもう使わない値からだけ呼べます。ムーブ代入は、名前を「operator =」、引数を「Player&& o」にして、最後に *this を返します。", { ret: "Player&", name: "operator =", params: "Player&& o", mods: "noexcept" });
add("method_tmpl_def", "c", "template < $n:tparam > $n:ret $n:name ( $n:params ) $n:mods", "どんな型でも使えるメソッド。「typename T」の T に、渡した値の型が入ります。p.get<int>() のように、型を書いて呼ぶこともできます。右の欄には const や noexcept などを書けます。なければ空にします。引数に「auto x」と書く形なら、ふつうのメソッドのブロックでも作れます。", { tparam: "typename T", ret: "void", name: "add", params: "T x", mods: "" });
add("method_tmpl_static_def", "c", "template < $n:tparam > static $n:ret $n:name ( $n:params )", "どんな型でも使えて、オブジェクトを作らなくても呼べる関数。Player::make<int>(1) のように呼びます。", { tparam: "typename T", ret: "T", name: "twice", params: "T x" });
add("method_auto_def", "stack", "$n:ret $n:name ( $n:params ) $n:mods", "中身を書かない関数。「operator =」に「= default」を付けるとふつうの代入になり、「= delete」を付けると使えなくなります。「bool operator == (const Player& o) const = default」なら、全部の変数が同じかを調べます。", { ret: "Player&", name: "operator =", params: "const Player& o", mods: "= delete" });
section("class", "型変換の演算子");
add("conv_def", "c", "operator $t:type ( ) const {", "オブジェクトを、別の型の値として使えるようにします。operator double なら、double の変数にそのまま入れたり、計算に使ったりできます。", { type: "double" });
add("explicit_conv_def", "c", "explicit operator $t:type ( ) const {", "はっきり変換を書いたときだけ使える、型変換の演算子です。explicit operator bool なら、if (p) の条件には使えて、うっかり数として計算されることはありません。", { type: "bool" });
section("class", "受けついで変える (virtual)");
add("virtual_method_def", "c", "virtual $n:ret $n:name ( $n:params )", "受けついだクラスで、中身を変えられる関数。", { ret: "void", name: "speak", params: "" });
add("pure_virtual_def", "stack", "virtual $n:ret $n:name ( $n:params ) = 0", "中身のない関数 (純粋仮想関数)。受けついだクラスが必ず中身を作ります。これがあるクラスは、そのままではオブジェクトを作れません。", { ret: "void", name: "speak", params: "" });
add("pure_virtual_const_def", "stack", "virtual $n:ret $n:name ( $n:params ) const = 0", "中身のない virtual の関数で、クラスの変数を変えないもの。", { ret: "double", name: "area", params: "" });
add("virtual_const_def", "c", "virtual $n:ret $n:name ( $n:params ) const", "受けついだクラスで中身を変えられる関数で、クラスの変数を変えないもの。", { ret: "double", name: "area", params: "" });
add("override_method_def", "c", "$n:ret $n:name ( $n:params ) override", "親クラスの virtual の関数を、このクラス用の中身に変えます。", { ret: "void", name: "speak", params: "" });
add("override_const_def", "c", "$n:ret $n:name ( $n:params ) const override", "親クラスの const の付いた virtual の関数を、このクラス用の中身に変えます。", { ret: "double", name: "area", params: "" });
add("dynamic_cast", "reporter", "dynamic_cast< $t:type >( $v:value )", "親クラスのポインタを、子クラスのポインタに変えます。中身がそのクラスでなければ nullptr になります。", { type: "Dog*" });
section("class", "使う");
add("class_new", "stack", "$t:cls $n:name ( $v:args )", "クラスのオブジェクトを作って、変数に入れます。( ) の中はコンストラクタに渡す値です。", { cls: "Player", name: "p", args: "" });
add("class_make", "reporter", "$n:cls ( $v:args )", "クラスのオブジェクトの値を作ります。リストに直接入れるときなどに使います。", { cls: "Player" });
add("method_call", "stack", "$v:obj . $n:name ( $v:args )", "オブジェクトの関数を呼びます。引数は , で区切ります。ポインタなら *p か、文字で p->move(10) と書きます。", { obj: "p", name: "move", args: "10" });
add("method_value", "reporter", "$v:obj . $n:name ( $v:args )", "オブジェクトの関数を呼んで、返ってきた値を使います。", { obj: "p", name: "getHp" });
section("class", "演算子を作る");
add("operator_def", "hat", "$n:ret operator $n:op ( $n:params ) {", "自分で作った型で + や == を使えるようにします。引数は「左, 右」の 2 つです。cout << で出せるようにするには、「ostream& operator << ( ostream& os, const Vec2& v )」にします。クラスの中のメソッドの名前を operator+ にしても作れます。", { op: "+", params: "const Vec2& a, const Vec2& b", ret: "Vec2" }, [{}]);
add("operator_noexcept_def", "hat", "$n:ret operator $n:op ( $n:params ) noexcept {", "「エラーを投げない」と約束する演算子を作ります。引数は「左, 右」の 2 つです。", { ret: "bool", op: "==", params: "const Vec2& a, const Vec2& b" }, [{}]);
add("template_operator_def", "hat", "template < $n:tparam > $n:ret operator $n:op ( $n:params ) {", "template のクラスで使える演算子を作ります。Box<int> でも Box<string> でも cout << で出せるようにするには、このままの形で使います。左の欄には「typename T」のように書きます。引数は「左, 右」の 2 つです。", { tparam: "typename T", op: "<<", params: "ostream& os, const Box<T>& b", ret: "ostream&" }, [{}]);

// ================ 描画 ================
section("draw", "消す");
add("clear_all", "stack", "画面を全部消す", "かいたものを全部消します。毎フレームかき直すときは、最初に置きます。");
add("clear_rect", "stack", "範囲を消す x $v:x y $v:y 幅 $v:w 高さ $v:h", "四角い範囲だけを消します。x, y は左上です。", { x: "0", y: "0", w: "100", h: "100" });
section("draw", "図形");
add("fill_circle", "stack", "円 x $v:x y $v:y 半径 $v:r 色 $v:color", "塗りつぶした円。x, y は中心です。画面の左上が (0, 0)、右下が (画面の幅, 画面の高さ) です。最初は 640 × 480 です。", { x: "320", y: "240", r: "10", color: "0xFF0000FF" });
add("fill_rect", "stack", "四角形 x $v:x y $v:y 幅 $v:w 高さ $v:h 色 $v:color", "塗りつぶした四角形。x, y は左上です。", { x: "0", y: "0", w: "32", h: "32", color: "0x0000FFFF" });
add("fill_triangle", "stack", "三角形 x1 $v:x1 y1 $v:y1 x2 $v:x2 y2 $v:y2 x3 $v:x3 y3 $v:y3 色 $v:color", "3 つの点を結んで塗りつぶした三角形。", { x1: "320", y1: "100", x2: "220", y2: "300", x3: "420", y3: "300", color: "0x00AA00FF" });
add("draw_line", "stack", "線 x1 $v:x1 y1 $v:y1 x2 $v:x2 y2 $v:y2 太さ $v:w 色 $v:color", "2 つの点を結ぶ線。端は丸くなります。", { x1: "0", y1: "0", x2: "100", y2: "100", w: "2", color: "0x000000FF" });
add("draw_circle", "stack", "円の枠 x $v:x y $v:y 半径 $v:r 太さ $v:w 色 $v:color", "中をぬらない円 (輪)。x, y は中心です。", { x: "320", y: "240", r: "50", w: "2", color: "0xFF0000FF" });
add("draw_rect", "stack", "四角形の枠 x $v:x y $v:y 幅 $v:w 高さ $v:h 太さ $v:t 色 $v:color", "中をぬらない四角形。x, y は左上です。線は、幅と高さの内側にかきます。", { x: "0", y: "0", w: "100", h: "60", t: "2", color: "0x0000FFFF" });
add("fill_ellipse", "stack", "だ円 x $v:x y $v:y 幅 $v:w 高さ $v:h 色 $v:color", "塗りつぶしただ円。x, y は中心です。足もとの影などに使えます。", { x: "320", y: "240", w: "100", h: "40", color: "0xFF0000FF" });
add("fill_rect_rad", "stack", "回した四角形 x $v:x y $v:y 幅 $v:w 高さ $v:h 角度(ラジアン) $v:angle 色 $v:color", "x, y を中心にして回した四角形。角度は増えると時計回りです。度で書くときは to_rad(45) のようにします。", { x: "320", y: "240", w: "100", h: "20", angle: "to_rad(45)", color: "0x0000FFFF" });
add("rgba", "reporter", "色 赤 $v:r 緑 $v:g 青 $v:b 不透明度 $v:a", "それぞれ 0〜255 で色を作ります。不透明度は 255 で完全に見え、0 で見えなくなります。", { r: "255", g: "0", b: "0", a: "255" });
add("hsv", "reporter", "色 色合い $v:h あざやかさ $v:s 明るさ $v:v", "色合いを角度で選びます。0 が赤、120 が緑、240 が青で、360 で赤にもどります (虹色に変えるときに便利です)。あざやかさと明るさは 0〜100 です。", { h: "0", s: "100", v: "100" });
section("draw", "文字");
add("draw_text", "stack", "文字 $v:text をかく x $v:x y $v:y 大きさ $v:size 色 $v:color", "画面に文字をかきます。x, y は左上です。日本語もかけます。数や変数もそのまま入れられます。「\\n」で改行します。毎フレーム変わる文字は、先に「画面を全部消す」を置きます。", { text: '"SCORE " + to_string(100)', x: "10", y: "10", size: "24", color: "0x000000FF" });
add("draw_text_center", "stack", "文字 $v:text を真ん中にそろえてかく x $v:x y $v:y 大きさ $v:size 色 $v:color", "x, y が文字の真ん中になります。タイトルや GAME OVER に使います。", { text: '"GAME OVER"', x: "320", y: "240", size: "48", color: "0xFF0000FF" });
add("text_width", "reporter", "文字 $v:text の幅 大きさ $v:size", "その大きさでかいたときの横の長さ。右にそろえるときは、x から引きます。", { text: '"SCORE"', size: "24" });
section("draw", "画像 (コスチューム)");
add("stamp", "stack", "画像 $v:name をかく x $v:x y $v:y", "costumes タブで入れた画像をかきます。x, y は画像の中心です。", { name: '"ship"', x: "320", y: "240" });
add("stamp_rad", "stack", "画像 $v:name をかく x $v:x y $v:y 倍率 $v:scale 角度(ラジアン) $v:angle", "大きさと向きを変えて画像をかきます。倍率 1 で元の大きさ、角度は増えると時計回りです。", { name: '"ship"', x: "320", y: "240", scale: "1", angle: "0" });
add("stamp_i", "stack", "$v:i 番の画像をかく x $v:x y $v:y", "画像を番号で選びます。番号は、costumes タブに並んでいる順で、最初が 0 です。", { i: "0", x: "320", y: "240" });
add("stamp_i_rad", "stack", "$v:i 番の画像をかく x $v:x y $v:y 倍率 $v:scale 角度(ラジアン) $v:angle", "番号で選んだ画像を、大きさと向きを変えてかきます。", { i: "0", x: "320", y: "240", scale: "1", angle: "0" });
section("draw", "3D の形 (影も付く)");
add("box3d", "stack", "3D の箱 x $v:x y $v:y z $v:z 幅 $v:w 高さ $v:h 奥行き $v:d 色 $v:color", "3D の箱を置きます。x は右、y は上、z は手前がプラスで、x, y, z は箱の真ん中です。前後の重なりと影は、置く順番に関係なく正しくなります。半透明の色なら、すけて影は付きません。2D の図形や文字は、あとに置くと 3D の上にかけます。", { x: "0", y: "0.5", z: "0", w: "1", h: "1", d: "1", color: "0xFF8A3DFF" });
add("box3d_rad", "stack", "3D の回した箱 x $v:x y $v:y z $v:z 幅 $v:w 高さ $v:h 奥行き $v:d 横の向き $v:yaw 上下のかたむき $v:pitch 左右のかたむき $v:roll 色 $v:color", "真ん中を軸にして回した箱。角度はラジアンで、度で書くときは to_rad(45) のようにします。横の向きは、上から見て反時計回りです。上下のかたむきは手前が下がり、左右のかたむきは右が上がります。", { x: "0", y: "0.5", z: "0", w: "1", h: "1", d: "1", yaw: "to_rad(45)", pitch: "0", roll: "0", color: "0xFF8A3DFF" });
add("ball3d", "stack", "3D の玉 x $v:x y $v:y z $v:z 半径 $v:r 色 $v:color", "3D の玉を置きます。x, y, z は真ん中です。", { x: "0", y: "1", z: "0", r: "1", color: "0x3D9BFFFF" });
add("cylinder3d", "stack", "3D の円柱 x $v:x y $v:y z $v:z 半径 $v:r 高さ $v:h 色 $v:color", "立っている円柱。x, y, z は真ん中です。ねかせたいときは「3D の線」を使います。", { x: "0", y: "1", z: "0", r: "0.5", h: "2", color: "0x4CAF50FF" });
add("cone3d", "stack", "3D の円すい x $v:x y $v:y z $v:z 半径 $v:r 高さ $v:h 色 $v:color", "上がとがった形。x, y, z は、下の面と先のちょうど間です。", { x: "0", y: "1", z: "0", r: "1", h: "2", color: "0x4CAF50FF" });
add("line3d", "stack", "3D の線 x1 $v:x1 y1 $v:y1 z1 $v:z1 x2 $v:x2 y2 $v:y2 z2 $v:z2 太さ $v:w 色 $v:color", "2 つの点を結ぶ丸い棒。ロープや、ななめの柱に使えます。", { x1: "0", y1: "0", z1: "0", x2: "2", y2: "2", z2: "0", w: "0.1", color: "0x333333FF" });
add("triangle3d", "stack", "3D の三角形 x1 $v:x1 y1 $v:y1 z1 $v:z1 x2 $v:x2 y2 $v:y2 z2 $v:z2 x3 $v:x3 y3 $v:y3 z3 $v:z3 色 $v:color", "3 つの点を結ぶ板。裏からも見えます。自分で好きな形を作るときに使います。", { x1: "-1", y1: "0", z1: "0", x2: "1", y2: "0", z2: "0", x3: "0", y3: "2", z3: "0", color: "0xE91E63FF" });
add("model3d", "stack", "3D モデル $v:file x $v:x y $v:y z $v:z 大きさ $v:size 横の向き $v:yaw", "3D モデルのファイル (.obj) を読んで置きます。Blender などで作った形が使えます。ファイルは、プロジェクトと同じフォルダに入れてください。大きさ 1 で、ファイルのままの大きさです。向きはラジアンで、度で書くときは to_rad(45) のようにします。色は、点の色・材料 (.mtl) の基本の色・材料の絵を使います。絵は PNG だけで、モデルと同じフォルダに入れてください。", { file: '"model.obj"', x: "0", y: "0", z: "0", size: "1", yaw: "0" });
add("model3d_rad", "stack", "3D の回したモデル $v:file x $v:x y $v:y z $v:z 大きさ $v:size 横の向き $v:yaw 上下のかたむき $v:pitch 左右のかたむき $v:roll 重ねる色 $v:color", "3D モデルのファイル (.obj) を、好きな向きにかたむけて置きます。回り方は「3D の回した箱」と同じです。重ねる色は、白 (0xFFFFFFFF) ならモデルの色のまま、赤なら赤っぽくなります。半透明にもできます。", { file: '"model.obj"', x: "0", y: "0", z: "0", size: "1", yaw: "0", pitch: "0", roll: "0", color: "0xFFFFFFFF" });
section("draw", "3D のカメラと光");
add("camera3d", "stack", "3D のカメラ 場所 x $v:x y $v:y z $v:z 見る所 x $v:lx y $v:ly z $v:lz", "どこから、どこを見るか。何もしなければ (0, 8, 12) から (0, 0, 0) を見ます。形を置く前に使います。一度使えば、次に変えるまでそのままです。", { x: "0", y: "8", z: "12", lx: "0", ly: "0", lz: "0" });
add("camera3d_angle", "stack", "3D のカメラの広さを $v:deg 度にする", "小さくすると望遠、大きくすると広く見えます。最初は 50 度です。", { deg: "50" });
add("light3d", "stack", "3D の光を x $v:x y $v:y z $v:z のほうから当てる", "太陽のある向き。影は反対側にのびます。y を大きくすると真上に近づいて、影が短くなります。", { x: "0.45", y: "1", z: "0.55" });
section("draw", "3D と画面の場所");
add("ground3d_x", "reporter", "地面の x (画面の x $v:sx y $v:sy の先、高さ $v:y )", "画面の点の先にある、平らな地面の x。マウスの場所へ動かすときに、「地面の z」と組にして使います。", { sx: "mouse_x()", sy: "mouse_y()", y: "0" });
add("ground3d_z", "reporter", "地面の z (画面の x $v:sx y $v:sy の先、高さ $v:y )", "画面の点の先にある、平らな地面の z。", { sx: "mouse_x()", sy: "mouse_y()", y: "0" });
add("screen3d_x", "reporter", "画面の x (3D の x $v:x y $v:y z $v:z が見える所)", "3D の場所が、画面のどこに見えるか。敵の上に名前や体力をかくときに使います。カメラの後ろにあるときは、画面の外の -100000 になります。", { x: "0", y: "0", z: "0" });
add("screen3d_y", "reporter", "画面の y (3D の x $v:x y $v:y z $v:z が見える所)", "3D の場所が見える、画面の y。", { x: "0", y: "0", z: "0" });
section("draw", "点を直接かく");
add("put_pixels", "stack", "画面全体に点の色のリスト $v:list をかく", "list<unsigned> に 画面の幅×高さ 個の色を入れてかきます。番号は y * 画面の幅 + x です。");
add("put_pixels_rect", "stack", "点の色のリストをかく x $v:x y $v:y 幅 $v:w 高さ $v:h リスト $v:list", "四角い範囲に、幅×高さ 個の色をかきます。番号は y * 幅 + x です。", { x: "0", y: "0", w: "64", h: "64" });

// ================ 音 ================
section("sound", "鳴らす");
add("sound_play", "stack", "音 $v:name を鳴らす", "sounds タブで入れた音を鳴らします。鳴り終わるのを待たずに、すぐ次へ進みます。鳴っている間にまた使うと、重ねて鳴ります。", { name: '"pop"' });
add("sound_wait", "stack", "音 $v:name を鳴らして、終わるまで待つ", "鳴り終わってから、次のブロックへ進みます。待っている間も、画面は動きます。", { name: '"pop"' });
add("sound_play_ex", "stack", "音 $v:name を鳴らす 音量 $v:volume 速さ $v:speed", "音量は 1 で元の大きさ、0.5 で半分です。速さは 1 で元のまま、2 にすると 2 倍の速さで高い音、0.5 で低い音になります。同じ音でも、速さを少し変えると単調になりません。", { name: '"pop"', volume: "1", speed: "1" });
add("sound_loop", "stack", "音 $v:name をくり返し鳴らす 音量 $v:volume", "BGM に使います。止めるまで、切れ目なくくり返します。もうくり返し鳴っている音なら、始めからにはならず、音量だけが変わります。", { name: '"bgm"', volume: "0.5" });
section("sound", "止める・調べる");
add("sound_stop", "stack", "音 $v:name を止める", "重ねて鳴っている分も、くり返しの分も、全部止めます。", { name: '"bgm"' });
add("sound_stop_all", "stack", "全部の音を止める", "鳴っている音を全部止めます。");
add("sound_volume", "stack", "全体の音量を $v:volume にする", "全部の音の大きさを、まとめて変えます。1 で元の大きさ、0 で聞こえなくなります。", { volume: "1" });
add("sound_playing", "bool", "音 $v:name が鳴っている", "その音が、今鳴っているか。", { name: '"bgm"' });

// ================ 入出力 ================
section("input", "表示する");
add("print", "stack", "表示 $v:value", "値をコンソールに出して、改行します。リストや辞書も出せます。C++ では std::cout << 値 << '\\n' です。");
add("print2", "stack", "表示 $v:a , $v:b", "2 つの値を続けて出します。「\"点数: \" , score」のように、文字と数を並べられます。", { a: '"x = "', b: "" });
add("print3", "stack", "表示 $v:a , $v:b , $v:c", "3 つの値を続けて出します。");
add("print_inline", "stack", "改行しないで表示 $v:value", "値を出しますが、改行しません。次の表示が同じ行に続きます。");
add("cout", "stack", "std::cout << $v:value", "C++ の表示。<< で区切って、いくつでも続けて出せます。endl か \"\\n\" で改行します。小数の桁は「fixed << setprecision(2) << x」で決めます。", { value: '"x = " << 1 << endl' });
section("input", "キーボードから入力");
add("cin", "stack", "std::cin >> $v:target", "コンソールの入力欄に打った値を、変数に入れます。空白か改行までを 1 つとして読みます。");
add("getline", "stack", "std::getline ( std::cin , $v:target )", "1 行全部を、文字列の変数に入れます。");
add("read_line", "reporter", "1 行入力した文字列", "コンソールの入力欄に打った 1 行を、文字列で受け取ります。");
add("input_int", "reporter", "1 行入力した整数", "コンソールの入力欄に打った整数を受け取ります。");
add("input_double", "reporter", "1 行入力した小数", "コンソールの入力欄に打った小数を受け取ります。");
section("input", "キー・マウス (画面を使うとき)");
add("key_held", "bool", "キー $v:key が押されている", 'キーの名前は "A" "Space" "Left" "Right" "Up" "Down" "Return" などです。', { key: '"Space"' });
add("mouse_x", "reporter", "マウスの x", "画面の左端が 0 です。");
add("mouse_y", "reporter", "マウスの y", "画面の上端が 0 です。");
add("mouse_held", "bool", "マウスの $v:button ボタンが押されている", 'ボタンは "left" "right" "middle" のどれかです。', { button: '"left"' });
add("key_pressed", "bool", "キー $v:key を押した瞬間", "押したフレームだけ true になります。押し続けても 1 回だけなので、ジャンプや決定に使います。", { key: '"Space"' });
add("key_released", "bool", "キー $v:key をはなした瞬間", "はなしたフレームだけ true になります。", { key: '"Space"' });
add("mouse_pressed", "bool", "マウスの $v:button ボタンを押した瞬間", "押したフレームだけ true になります。ボタンのクリックに使います。", { button: '"left"' });
add("mouse_released", "bool", "マウスの $v:button ボタンをはなした瞬間", "はなしたフレームだけ true になります。", { button: '"left"' });
add("mouse_wheel", "reporter", "マウスのホイールの動き", "このフレームで回した量。奥へ回すとプラス、手前でマイナス、動かなければ 0 です。");
section("input", "当たり判定");
add("hit_circle", "bool", "円と円が当たる x $v:x1 y $v:y1 半径 $v:r1 と x $v:x2 y $v:y2 半径 $v:r2", "2 つの円が重なっているか。x, y は中心です。端が触れただけでは当たりになりません。", { x1: "0", y1: "0", r1: "10", x2: "0", y2: "0", r2: "10" });
add("hit_rect", "bool", "四角と四角が当たる x $v:x1 y $v:y1 幅 $v:w1 高さ $v:h1 と x $v:x2 y $v:y2 幅 $v:w2 高さ $v:h2", "2 つの四角が重なっているか。x, y は左上です。端が触れただけでは当たりになりません。", { x1: "0", y1: "0", w1: "32", h1: "32", x2: "0", y2: "0", w2: "32", h2: "32" });
add("hit_circle_rect", "bool", "円と四角が当たる 円 x $v:cx y $v:cy 半径 $v:r と 四角 x $v:x y $v:y 幅 $v:w 高さ $v:h", "円と四角が重なっているか。円の x, y は中心、四角の x, y は左上です。", { cx: "0", cy: "0", r: "10", x: "0", y: "0", w: "32", h: "32" });
add("point_in_rect", "bool", "四角の中に点がある 点 x $v:px y $v:py 四角 x $v:x y $v:y 幅 $v:w 高さ $v:h", "点が四角の中にあるか。マウスがボタンの上にあるかを調べるときに使います。", { px: "mouse_x()", py: "mouse_y()", x: "0", y: "0", w: "100", h: "40" });
add("point_in_circle", "bool", "円の中に点がある 点 x $v:px y $v:py 円 x $v:x y $v:y 半径 $v:r", "点が円の中にあるか。円の x, y は中心です。", { px: "mouse_x()", py: "mouse_y()", x: "0", y: "0", r: "20" });
section("input", "画像のヒットボックス");
const hitTip = "形は costumes タブの「ヒットボックス」で作ります。x, y には、画像をかくときと同じ場所を入れます。";
add("costume_hit", "bool", "画像 $v:a x $v:x1 y $v:y1 と 画像 $v:b x $v:x2 y $v:y2 が当たる", `2 つの画像のヒットボックスが、どれか 1 つでも重なっているか。${hitTip}`, { a: '"ship"', x1: "0", y1: "0", b: '"enemy"', x2: "0", y2: "0" });
add("costume_hit_group", "bool", "画像 $v:a のグループ $v:ga x $v:x1 y $v:y1 と 画像 $v:b のグループ $v:gb x $v:x2 y $v:y2 が当たる", `グループを選んで調べます。グループを "" にすると全部の形で調べます。${hitTip}`, { a: '"ship"', ga: '"体"', x1: "0", y1: "0", b: '"enemy"', gb: '"体"', x2: "0", y2: "0" });
add("costume_hit_rad", "bool", "画像 $v:a のグループ $v:ga x $v:x1 y $v:y1 倍率 $v:s1 角度(ラジアン) $v:r1 と 画像 $v:b のグループ $v:gb x $v:x2 y $v:y2 倍率 $v:s2 角度(ラジアン) $v:r2 が当たる", `大きさや向きを変えてかいた画像どうしを調べます。画像をかくときと同じ倍率と角度を入れてください。${hitTip}`, { a: '"ship"', ga: '""', x1: "0", y1: "0", s1: "1", r1: "0", b: '"enemy"', gb: '""', x2: "0", y2: "0", s2: "1", r2: "0" });
add("costume_hit_point", "bool", "画像 $v:a のグループ $v:ga x $v:x1 y $v:y1 の中に点がある 点 x $v:px y $v:py", `点がヒットボックスの中にあるか。画像をクリックしたかを調べるときに使います。${hitTip}`, { a: '"ship"', ga: '""', x1: "0", y1: "0", px: "mouse_x()", py: "mouse_y()" });
add("costume_hit_point_rad", "bool", "画像 $v:a のグループ $v:ga x $v:x1 y $v:y1 倍率 $v:s1 角度(ラジアン) $v:r1 の中に点がある 点 x $v:px y $v:py", `大きさや向きを変えてかいた画像の中に、点があるか。${hitTip}`, { a: '"ship"', ga: '""', x1: "0", y1: "0", s1: "1", r1: "0", px: "mouse_x()", py: "mouse_y()" });
section("input", "画面");
add("window_size", "stack", "画面の大きさ 幅 $v:w 高さ $v:h", "ゲームの画面の大きさを変えます。変わったときは、かいてあったものが消えます。最初の大きさは、右のパネルの「画面」でも決められます。", { w: "800", h: "600" });
add("window_title", "stack", "ウィンドウの名前 $v:title", "ウィンドウの上に出る名前を変えます。", { title: '"ぼくのゲーム"' });
add("fullscreen", "stack", "全画面 $v:on", "true で全画面、false で元のウィンドウに戻ります。絵は割合を保って広がり、余った所は黒くなります。閉じるときは Alt + F4 です。", { on: "true" });
add("set_fps", "stack", "fps を $v:fps にする", "1 秒に何回、画面をかき直すかを決めます。ふつうは 60 で、0 なら上限なしです。1 フレームごとに動くゲームは、fps を上げると動きも速くなります。最初の fps は、右のパネルの「画面」でも決められます。", { fps: "120" });
add("stage_width", "reporter", "画面の幅", "何も変えていなければ 640 です。");
add("stage_height", "reporter", "画面の高さ", "何も変えていなければ 480 です。");
add("frame_count", "reporter", "始まってからのフレーム数", "何も変えていなければ、1 秒に約 60 ずつ増えます。");
section("input", "時間");
add("time_sec", "reporter", "経過時間 (秒)", "プログラムが始まってからの秒数 (小数)。");
add("time_ms", "reporter", "経過時間 (ミリ秒)", "プログラムが始まってからのミリ秒数 (1000 で 1 秒)。");
add("unix_time", "reporter", "今の時刻 (UNIX 時刻)", "1970 年 1 月 1 日からの秒数。");
section("input", "ファイル");
add("read_text_file", "reporter", "ファイル $v:path の中身", "テキストファイルを全部読みます。ないとエラーで止まります。場所は、保存したプロジェクトのフォルダからです。", { path: '"test.txt"' });
add("write_text_file", "stack", "ファイル $v:path に $v:text を書く", "前の中身は消えて、新しい中身になります。", { path: '"test.txt"', text: '"hello"' });
add("append_text_file", "stack", "ファイル $v:path に $v:text を書き足す", "前の中身の後ろに足します。", { path: '"test.txt"', text: '"hello\\n"' });
add("file_exists", "bool", "ファイル $v:path がある", "その名前のファイルがあるか。", { path: '"test.txt"' });
add("env_get", "reporter", "環境変数 $v:name", "PC に設定されている環境変数の値。なければ空の文字列です。", { name: '"PATH"' });

// 置くだけで働く「宣言」。帽子ではなく板の形にして、下にもつなげられないことを見せる
for (const id of ["global_const", "namespace_def", "cpp_include", "raw_cpp_top", "enum_def", "using_def", "struct_def", "struct_extends", "union_def", "class_def", "class_extends", "template_class", "template_pack_class", "template_con_class", "concept_def", "concept_req_def"]) DEFS[id].plate = true;

// ---- 変換の表 ----
// メソッドの形になるブロック: [対象の欄, メソッド名, ...引数の欄]
export const METHOD_BLOCKS: Record<string, string[]> = {
  list_append: ["list", "push_back", "value"], list_insert: ["list", "insert", "index", "value"], list_pop_back: ["list", "pop_back"],
  list_erase: ["list", "erase", "index"], push_front: ["list", "push_front", "value"], pop_front: ["list", "pop_front"],
  set_insert: ["q", "insert", "value"], set_erase: ["q", "erase", "value"], set_has: ["q", "contains", "value"], q_push: ["q", "push", "value"], q_pop: ["q", "pop"], q_front: ["q", "front"], q_top: ["q", "top"],
  opt_has: ["o", "has_value"], opt_value: ["o", "value"], opt_value_or: ["o", "value_or", "value"], it_begin: ["list", "begin"], it_end: ["list", "end"], dict_find: ["dict", "find", "key"], list_resize: ["list", "resize", "size"], list_clear: ["list", "clear"],
  list_empty: ["x", "empty"], list_front: ["x", "front"], list_back: ["x", "back"], op_len: ["x", "size"],
  dict_has: ["dict", "contains", "key"], dict_erase: ["dict", "erase", "key"],
  str_len: ["s", "size"], str_find: ["s", "find", "needle"], str_rfind: ["s", "rfind", "needle"], str_contains: ["s", "contains", "needle"],
  str_starts_with: ["s", "starts_with", "prefix"], str_ends_with: ["s", "ends_with", "suffix"], str_sub: ["s", "substr", "pos", "count"],
};
// 標準関数の形になるブロック: [関数名, ...引数の欄]
export const GENERIC_BLOCKS: Record<string, string[]> = {
  min: ["min", "a", "b"], max: ["max", "a", "b"], clamp: ["clamp", "x", "lo", "hi"], abs: ["abs", "x"], to_string: ["to_string", "x"],
  swap: ["swap", "a", "b"], move: ["move", "x"], exchange: ["exchange", "x", "value"], exit: ["exit", "code"], cin: ["cin", "target"],
  sort: ["sort", "list"], sort_by: ["sort", "list", "cmp"], reverse: ["reverse", "list"], shuffle: ["shuffle", "list"], fill: ["fill", "list", "value"],
  sorted: ["sorted", "list"], reversed: ["reversed", "list"], unique: ["unique", "list"], sum: ["sum", "list"], min_of: ["min_of", "list"], max_of: ["max_of", "list"],
  index_of: ["index_of", "list", "value"], contains: ["contains", "list", "value"], count_of: ["count_of", "list", "value"], range: ["range", "a", "b"],
  gcd: ["gcd", "a", "b"], lcm: ["lcm", "a", "b"], make_pair: ["make_pair", "a", "b"],
  it_find: ["find", "first", "last", "value"], it_next: ["next", "it", "n"], it_distance: ["distance", "first", "last"], it_sort: ["sort", "first", "last", "cmp"],
  ...Object.fromEntries(["find_if", "count_if", "all_of", "any_of"].map((n) => [n, [n, "first", "last", "f"]])), for_each_fn: ["for_each", "first", "last", "f"],
  transform: ["transform", "first", "last", "out", "f"], accumulate: ["accumulate", "first", "last", "init"], max_element: ["max_element", "first", "last"], min_element: ["min_element", "first", "last"],
  lower_bound: ["lower_bound", "first", "last", "value"], binary_search: ["binary_search", "first", "last", "value"], next_permutation: ["next_permutation", "first", "last"],
  dict_keys: ["keys", "dict"], dict_values: ["values", "dict"],
};

// ---- 前の版のブロック -> 今のブロック (プロジェクトを開いたときに置きかえる) ----
// args は「前の欄の名前 -> 今の欄の名前」、fill は足りない欄の値
export const MIGRATE: Record<string, { def: string; args?: Record<string, string>; fill?: Record<string, string> }> = {};
const mig = (ids: string, def: string, args?: Record<string, string>, fill?: Record<string, string>) => ids.split(" ").forEach((id) => { MIGRATE[id] = { def, args, fill }; });
mig("sorted_int sorted_double sorted_str", "sorted", { a: "list" });
mig("reversed_int reversed_double reversed_str", "reversed", { a: "list" });
mig("unique_int", "unique", { a: "list" });
mig("range_int", "range");
mig("sum_int sum_double", "sum", { a: "list" });
mig("min_list_i min_list_d", "min_of", { a: "list" });
mig("max_list_i max_list_d", "max_of", { a: "list" });
mig("find_int find_str", "index_of", { a: "list", b: "value" });
mig("contains_int contains_str", "contains", { a: "list", b: "value" });
mig("count_int", "count_of", { a: "list", b: "value" });
mig("fabs iabs", "abs", { a: "x" });
mig("min_d min_i", "min");
mig("max_d max_i", "max");
mig("clamp_d", "clamp");
mig("clamp_i", "clamp", { a: "x", b: "lo", c: "hi" });
mig("str_from_int str_from_uint str_from_double str_from_bool", "to_string");
mig("to_int", "cast", { x: "value" }, { type: "int" });
mig("to_double", "cast", { a: "value" }, { type: "double" });
mig("to_uint", "cast", { a: "value" }, { type: "unsigned" });
mig("assert_true", "assert", { a: "cond", b: "msg" });
// 名前は同じで、欄の名前だけ変わったもの
mig("asin", "asin", { a: "x" });
for (const id of "acos atan sinh cosh tanh exp log log10 log2 floor ceil round trunc sign is_nan is_inf is_finite bit_width".split(" ")) mig(id, id, { a: "x" });
mig("panic", "panic", { a: "msg" });
mig("print_inline", "print_inline", { a: "value" });
mig("append_text_file", "append_text_file", { a: "path", b: "text" });
mig("env_get", "env_get", { a: "name" });
mig("try_catch", "try_catch", {}, { type: "string" }); // 前の版の catch は、文字列だけを受け取っていた
