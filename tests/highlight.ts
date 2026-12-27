// codes タブの色分け (editor/core/highlight.ts) のテスト。
// 実行: node tests/highlight.ts
import { readdirSync, readFileSync } from "node:fs";
import { highlight } from "../editor/core/highlight.ts";

let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); } };
const plain = (h: string) => h.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const has = (name: string, src: string, want: string, lang: "cpp" | "ir" = "cpp") => { const h = highlight(src, lang); ok(name, h.includes(want) && plain(h) === src, h); };

has("キーワード", "return x;", '<span class="hK">return</span> x;');
has("型", "double x = 0;", '<span class="hT">double</span> x = <span class="hN">0</span>;');
has("関数の呼び出し", "u::drawSky();", '<span class="hF">drawSky</span>()');
has("数: 16 進・指数・区切り", "0x0B1026FF 1.5e-3 1'000 .5f", '<span class="hN">0x0B1026FF</span> <span class="hN">1.5e-3</span> <span class="hN">1\'000</span> <span class="hN">.5f</span>');
has("文字列: 逆スラッシュ", 'f("a\\"b", 1)', '<span class="hS">"a\\"b"</span>, ');
has("文字列: 中の // はコメントではない", '"http://x" + y', '<span class="hS">"http://x"</span> + y');
has("文字列: 閉じていなければ、行の終わりまで", '"abc\nint x;', '<span class="hS">"abc</span>\n<span class="hT">int</span>');
has("文字列: 終わりの \\ で止まっても、文字が消えない", '"abc\\', '<span class="hS">"abc\\</span>');
has("文字", "t == '='", "<span class=\"hS\">'='</span>");
has("生文字列", 'R"x(a\n")" // b)x" + 1', '<span class="hS">R"x(a\n")" // b)x"</span> + ');
has("コメント: 複数行", "/* a\n int b */ int", '<span class="hC">/* a\n int b */</span> <span class="hT">int</span>');
has("コメント: 閉じていなくても終わりまで", "/* a\nint", '<span class="hC">/* a\nint</span>');
has("行の印は薄い色", "x = 1;  // L12\n// メモ", '<span class="hM">// L12</span>\n<span class="hC">// メモ</span>');
has("# の行と、<> のファイル名", "#include <array>\nif (a < b) {}", '<span class="hP">#include</span> <span class="hS">&lt;array&gt;</span>\n<span class="hK">if</span> (a &lt; b)');
has("< > & を、そのままの文字として出す", "a<b>&c <script>", "a&lt;b&gt;&amp;c &lt;script&gt;");
has("日本語の名前", "点数 = 足す(1)", '点数 = <span class="hF">足す</span>(');
has("IR: 番号は薄い色", "var x#b1: list<int> = f#b2(1)", '<span class="hK">var</span> x<span class="hM">#b1</span>: <span class="hT">list</span>&lt;<span class="hT">int</span>&gt; = <span class="hF">f</span><span class="hM">#b2</span>(', "ir");

// どんな文字列でも、文字が増えたり減ったりしない (増減すると、カーソルと文字の位置がずれる)
for (const dir of ["../runtime/", "../src/", "../editor/core/"]) for (const f of readdirSync(new URL(dir, import.meta.url))) {
  if (!/\.(hpp|h|ts)$/.test(f)) continue;
  const s = readFileSync(new URL(dir + f, import.meta.url), "utf8");
  ok(`文字が変わらない: ${f}`, plain(highlight(s)) === s && plain(highlight(s, "ir")) === s);
}
{
  const parts = ['"', "'", "\\", "/*", "*/", "//", "\n", "R\"(", ")\"", "#", "#include", "<", ">", "&", "a", "あ", "1", ".", "'", "😀", " ", "\t", "\r\n", "e+"];
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  let bad = "";
  for (let i = 0; i < 5000 && !bad; i++) { const s = Array.from({ length: 1 + rnd(14) }, () => parts[rnd(parts.length)]).join(""); if (plain(highlight(s)) !== s || plain(highlight(s, "ir")) !== s) bad = s; }
  ok("文字が変わらない: でたらめな文字列 5000 個", !bad, JSON.stringify(bad));
}
{
  const big = 'int f(double x) { return x < 3 ? 1 : 2; } // L12\n'.repeat(5000), t = performance.now();
  highlight(big);
  ok("速さ: 5000 行を 0.5 秒以内", performance.now() - t < 500, `${performance.now() - t} ms`);
}
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
