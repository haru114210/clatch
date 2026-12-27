// 「速い」「とても速い」と書き出しのときに、裏で使う C++ (runtime/rt_fast.hpp。gen.ts の opt.fast) のテスト。
// 1 つずつ、書きかえるべき形かどうかと、書きかえる前と答えが同じかを確かめる。実行: node tests/fast.ts (g++ が必要)
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { join } from "node:path";
import { dir, program, runtimeDir } from "../bench/kit.ts";
import { FAST_FLAGS } from "../src/build.ts";

// [名前, 書きかえた印の数 (後ろに足すくり返し, かけ算と足し算), 中身, 索引を付けたリストの数]。中身は、文字列を返す関数
const CASES: [string, number, number, string, number?][] = [
  ["後ろに足す", 1, 0, `vector<int> v; for (int i = 0; i < 1000; i++) { v.push_back(i * n); } return to_string(v.size()) + to_string(v[999]);`],
  ["小数・文字のリスト", 1, 0, `vector<double> v; vector<char> w; for (int i = 0; i < 300; i++) { v.push_back(i); w.push_back('a' + i % 26); } return to_string(v[299]) + to_string(w.size()) + w[27];`],
  ["もう入っているリスト", 1, 0, `vector<int> v = {5, 6, 7}; v.reserve(10); for (int i = 0; i < 20; i++) { v.push_back(i); } return to_string(v[2]) + to_string(v[3]) + to_string(v.size());`],
  ["1 回も回らない", 1, 0, `vector<int> v; string s = "x"; for (int i = 0; i < n - 1; i++) { v.push_back(i); s += "y"; } return s + to_string(v.size());`],
  ["二重のくり返しは、外側で 1 回だけ", 1, 0, `vector<int> v; for (int i = 0; i < 9; i++) { for (int j = 0; j < i; j++) { v.push_back(i * j); } if (i == 7) { break; } } return to_string(v.size()) + to_string(v.back());`],
  ["continue・while・do", 2, 0, `vector<int> v; int i = 0; while (i < 50) { i++; if (i % 3 == 0) { continue; } v.push_back(i); } do { v.push_back(i); i--; } while (i > 40); return to_string(v.size()) + to_string(v.back());`],
  ["くり返しの中で return", 1, 0, `static vector<int> v; v.push_back(9); for (int i = 0; i < 9; i++) { v.push_back(i); if (i == 100) { break; } } return to_string(v.size());`],
  ["例外で抜けても、足した分は残る", 1, 0, `vector<int> v; string s; try { for (int i = 0; i < 40; i++) { v.push_back(i); s += "ab"; if (i == 30) { throw 1; } } } catch (int e) { s += "!"; } return s + to_string(v.size());`],
  ["自分の長さを使う", 0, 0, `vector<int> v; for (int i = 0; i < 40; i++) { v.push_back(v.size() * 2); } return to_string(v.back());`],
  ["別の名前でも触る", 0, 0, `vector<int> v; vector<int>& r = v; int c = 0; for (int i = 0; i < 40; i++) { v.push_back(i); c += r.size(); } return to_string(c);`],
  ["ラムダから見ている", 0, 0, `vector<int> v; int c = 0; auto f = [&]() { c += v.size(); }; for (int i = 0; i < 40; i++) { v.push_back(i); f(); } return to_string(c);`],
  ["ポインタから見ている", 0, 0, `vector<int> v; vector<int>* p = &v; int c = 0; for (int i = 0; i < 40; i++) { v.push_back(i); c += p->size(); } return to_string(c);`],
  ["グローバル変数を、呼んだ関数が見る", 0, 0, `gv.clear(); int c = 0; for (int i = 0; i < 40; i++) { gv.push_back(i); c += count_g(); } return to_string(c);`],
  ["グローバル変数に足すだけ", 1, 0, `gv.clear(); gs = ""; for (int i = 0; i < 40; i++) { gv.push_back(i); gs += "あ"; } return to_string(count_g()) + gs;`],
  ["別々のリストの写し", 1, 0, `vector<int> w = {3, 4, 5}; gv.clear(); for (int i = 0; i < 3; i++) { gv.push_back(w[i]); } return to_string(gv[2]) + to_string(count_g());`],
  ["受け取った参照 (同じものかもしれない)", 0, 0, `gv.clear(); gv.push_back(1); return to_string(twice(gv, gv));`],
  ["受け取った参照に足すだけ", 0, 0, `vector<int> v; fill_to(v, 70); fill_to(v, 3); return to_string(v.size()) + to_string(v[70]);`],
  ["自分を呼ぶ関数の static", 0, 0, `return to_string(deep(4));`],
  ["文字をつなぐ", 1, 0, `string s; for (int i = 0; i < 100; i++) { s += "a"; } return s + to_string(s.size());`],
  ["文字: s = s + a + b", 1, 0, `string s = "はじめ"; string w = "zz"; for (int i = 0; i < 30; i++) { s = s + to_string(i) + "," + w; s += 'c'; } return s + to_string(s.size());`],
  ["文字: 自分がもう 1 回出てくる", 0, 0, `string s = "a"; for (int i = 0; i < 6; i++) { s = s + "b" + s; } return s;`],
  ["文字: 自分を自分に足す", 0, 0, `string s = "a"; for (int i = 0; i < 6; i++) { s += s; } return s;`],
  ["文字: 頭に足す", 0, 0, `string s = "a"; for (int i = 0; i < 6; i++) { s = to_string(i) + s; } return s;`],
  ["文字: 関数に渡したあと、足す", 1, 0, `string s = "a"; string u = twin(s); for (int i = 0; i < 20; i++) { s += "b"; } return s + u;`],
  ["文字: 短い (中に入る) 長さから、長くなる", 1, 0, `string s = "12345678901234"; for (int i = 0; i < 3; i++) { s += "x"; } string u = s; return u + to_string(s.size());`],
  ["文字: ちょうど同じ中で、読むだけのもの", 1, 0, `string a = "こんにちは"; string s; for (char c : a) { s += c; } return s;`],
  ["2 つに分けて入れる", 1, 0, `vector<int> v; vector<int> w; for (int i = 0; i < 90; i++) { if (i % 2 == 0) { v.push_back(i); } else { w.push_back(i); } } return to_string(v.size()) + to_string(w.back());`],
  ["かけ算と足し算: 0.5 倍して足す", 0, 1, `double x = n * 0.1; for (int i = 0; i < 100; i++) { x = x * 0.5 + 0.3; } return hex(x);`],
  ["かけ算と足し算: 引く・割る", 0, 3, `double x = 0.7 * n; double y = 0.1; double a = x / 2 - y; double b = y - x * 4; double c = 0.25 * (x + y) + i64(n); return hex(a) + hex(b) + hex(c);`],
  ["かけ算と足し算: 端数の出る数はそのまま", 0, 0, `double x = 0.7 * n; double a = x * 0.3 + 0.1; double b = x / 3 + 0.1; double c = x * n + 0.1; return hex(a) + hex(b) + hex(c);`],
  ["かけ算と足し算: 0 の符号", 0, 4, `double z = 0.0 * n; double m = -z; string r; double a = m * 2 + m; double b = z * 2 - z; double c = m - z * 2; double d = z - m * 0.5; return hex(a) + hex(b) + hex(c) + hex(d);`],
  ["さがす: 同じ値がいくつもある", 1, 0, `vector<int> v; for (int i = 0; i < 500; i++) { v.push_back(i * 7 % 300 - 9); } long long c = n; for (int i = -20; i < 400; i++) { c = c * 31 + index_of(v, i); if (contains(v, i * 2)) { c++; } c %= 1000000007; } return to_string(c);`, 1],
  ["さがす: 小数と 0 の符号と NaN", 1, 1, `double z = 0.0 * n; double bad = sqrt(-1.0 * n); vector<double> v; for (int i = 0; i < 300; i++) { v.push_back(i % 50 == 3 ? bad : i * 0.25 - 5); } v[200] = -z; long long c = 0; for (int i = 0; i < 300; i++) { c = c * 7 + index_of(v, i * 0.125) + index_of(v, -z) + index_of(v, bad); c %= 1000003; } return to_string(c);`, 1],
  ["さがす: 文字列", 0, 0, `vector<string> v; for (int i = 0; i < 90; i++) { v.push_back("名前" + to_string(i * 3)); } long long c = 0; for (int i = 0; i < 200; i++) { string w = "名前" + to_string(i); c = c * 5 + index_of(v, w); if (contains(v, "x")) { c++; } c %= 1000003; } return to_string(c);`, 1],
  ["さがす: 短いリスト・空のリスト", 0, 0, `vector<int> v = {4, 5, 6}; vector<int> e; int c = 0; for (int i = 0; i < 200; i++) { c += index_of(v, i % 8) + index_of(e, i); } return to_string(c);`, 2],
  ["さがす: 二重のくり返し", 1, 0, `vector<int> v; for (int i = 0; i < 500; i++) { v.push_back(i * 7 % 300 - 9); } int c = 0; for (int i = 0; i < 20; i++) { for (int j = 0; j < 20; j++) { if (index_of(v, i * j) == 5) { break; } c += v[j] + v.size(); } } return to_string(c);`, 1],
  ["さがす: 途中で足す", 0, 0, `vector<int> v; int c = 0; for (int i = 0; i < 400; i++) { if (!contains(v, i * i % 101)) { v.push_back(i * i % 101); } c += index_of(v, i % 101); } return to_string(c) + to_string(v.size());`],
  ["さがす: 途中で中身を変える", 1, 0, `vector<int> v; for (int i = 0; i < 500; i++) { v.push_back(i * 7 % 300 - 9); } int c = 0; for (int i = 0; i < 400; i++) { v[i] = i; c += index_of(v, i / 2); } return to_string(c);`],
  ["さがす: 途中で 1 増やす", 1, 0, `vector<int> v; for (int i = 0; i < 500; i++) { v.push_back(i * 7 % 300 - 9); } int c = 0; for (int i = 0; i < 400; i++) { v[i]++; c += index_of(v, i / 2); } return to_string(c);`],
  ["さがす: 中身の別の名前で変える", 1, 0, `vector<int> v; for (int i = 0; i < 500; i++) { v.push_back(i * 7 % 300 - 9); } int& r = v[3]; int c = 0; for (int i = 0; i < 400; i++) { r = i; c += index_of(v, i); } return to_string(c);`],
  ["さがす: 並べかえる", 1, 0, `vector<int> v; for (int i = 0; i < 500; i++) { v.push_back(i * 7 % 300 - 9); } int c = 0; for (int i = 0; i < 100; i++) { if (i == 90) { sort(v); } c += index_of(v, i); } return to_string(c);`],
  ["さがす: 後ろを取り出す", 1, 0, `vector<int> v; for (int i = 0; i < 500; i++) { v.push_back(i * 7 % 300 - 9); } int c = 0; for (int i = 0; i < 400; i++) { v.pop_back(); c += index_of(v, i); } return to_string(c);`],
  ["さがす: 入れかえる", 1, 0, `vector<int> v; for (int i = 0; i < 500; i++) { v.push_back(i * 7 % 300 - 9); } vector<int> w = {1, 2, 3}; int c = 0; for (int i = 0; i < 100; i++) { if (i == 80) { swap(v, w); } c += index_of(v, i); } return to_string(c);`],
  ["さがす: 丸ごと入れる", 1, 0, `vector<int> v; for (int i = 0; i < 500; i++) { v.push_back(i * 7 % 300 - 9); } vector<int> w = {1, 2, 3}; int c = 0; for (int i = 0; i < 100; i++) { if (i == 80) { v = w; } c += index_of(v, i); } return to_string(c);`],
  ["さがす: 範囲 for で変える", 1, 0, `vector<int> v; for (int i = 0; i < 500; i++) { v.push_back(i * 7 % 300 - 9); } int c = 0; for (int i = 0; i < 100; i++) { for (int& x : v) { x++; } c += index_of(v, i); } return to_string(c);`],
  ["さがす: 参照で受け取った 2 つ", 1, 0, `gv.clear(); for (int i = 0; i < 100; i++) { gv.push_back(i); } return to_string(seek2(gv, gv));`],
  ["さがす: 呼んだ関数が変える", 1, 0, `gv.clear(); for (int i = 0; i < 100; i++) { gv.push_back(i); } int c = 0; for (int i = 0; i < 100; i++) { c += index_of(gv, i) + drop_g(); } return to_string(c);`],
  ["小数の余り: 見当を先に付ける", 0, 8, `double x = n; double a = 10; double r = 7; double y = 3; for (int i = 0; i < 3000; i++) { x = fmod((x * 3 + i) / 2, 1000); a = fmod(a + 5.25, 360); r = fmod(r * 16807 + 11, 2147483647); y = fmod(x * 1.5 - y * 2.5 - 40, 0.7); } return hex(x) + hex(a) + hex(r) + hex(y) + hex(fmod(x - x, 3)) + hex(fmod(a * 1e18, 7)) + hex(fmod(-a / 3, 7));`],
  ["小数の余り: 見当の付けられない形", 0, 0, `double x = 5.5 * n; int k = 200000000; double a = fmod(x, 3); double b = fmod(x * x + 1, 3); double c = fmod(x + 1, x); double d = fmod(k * 7 + x * x, 7); return hex(a) + hex(b) + hex(c) + hex(d);`],
  ["小数の余り", 0, 4, `double x = n; for (int i = 0; i < 500; i++) { x = fmod((x * 3 + i) / 2, 1000) - 400; } double y = fmod(-7.5, 2) + fmod(n * 1e18, 7) + fmod(5, n * 3); return hex(x) + hex(y) + hex(fmod(-6.0 * n, 3));`],
  ["かけて足して 2 で割る", 0, 6, `double x = 0.7 * n; double y = 0.1; double a = (x * 3 + n) / 2; double b = (y - 0.3 * x) * 4; double c = 0.25 * (x * 7 - y); double d = (x * -0.1 + 5) / 8; double e = (x * y + 1) / 2 + (x * 3 + y) / 3; for (int i = 0; i < 200; i++) { x = (x * 1.7 - i) / 4; } return hex(a) + hex(b) + hex(c) + hex(d) + hex(e) + hex(x);`],
  ["2 * a * b + c", 0, 3, `double a = 0.3 * n; double b = 1.7; double c = -0.9; double x = 2 * a * b + c; double y = c - a * 2 * b; double z = 4 * a * b - c; return hex(x) + hex(y) + hex(z);`],
  ["さがす: 回る回数が分かっているとき", 1, 0, `vector<int> v; for (int i = 0; i < 400; i++) { v.push_back(i * 7 % 150); } int c = 0; for (int i = 0; i < 100; i++) { c = c * 3 % 10007 + index_of(v, i * 2 + n); } return to_string(c);`, 1],
  ["整数: a * 73 + 41 の余り", 0, 0, `int x = n; int y = -5; int z = 2147483000; int w = 3; long long s = 0; for (int i = 0; i < 5000; i++) { x = (x * 73 + 41) % 100000; y = (y * 5 - 3) % 7; w = (16 * w + 9) % 1000003; z = (z / 40 * 39) % 2147483647; s += x + y * 3 + w + z; } return to_string(s) + " " + to_string((n * 30 + 1) % 31);`],
  ["割り切れるかを順に確かめる", 0, 0, `int c = 0; int m = -91 * n; for (int k = 2; k < 200; k++) { for (int d = 2; d * d <= k; d++) { if (k % d == 0) { c += d; break; } } } for (int d = -9; d < 10; d++) { if (d != 0) { c = c * 3 % 9973 + m % d; } } int a = 1071; int b = 462; while (b != 0) { int t = a % b; a = b; b = t; } return to_string(c) + " " + to_string(a);`],
  ["整数はそのまま", 0, 0, `int a = n * 2 + 1; int b = 7 / 2 + n; return to_string(a) + to_string(b);`],
];
const FUNCS: [string, string, string, string][] = [
  ["int", "count_g", "", "return gv.size();"], ["string", "twin", "string& s", "s += \"!\"; return s;"], ["long long", "i64", "int a", "return a * 5000000000;"],
  ["string", "hex", "double x", "stringstream ss; ss << hexfloat << x; return ss.str() + \" \";"],
  ["int", "twice", "vector<int>& a, vector<int>& b", "for (int i = 0; i < 5; i++) { a.push_back(i); b.push_back(i * 10); } return a.size() * 1000 + a[6];"],
  ["void", "fill_to", "vector<int>& a, int k", "for (int i = 0; i < k; i++) { a.push_back(i); }"],
  ["int", "drop_g", "", "gv.pop_back(); return 1;"], ["int", "seek2", "vector<int>& a, vector<int>& b", "int c = 0; for (int i = 0; i < 90; i++) { b[i] = 7; c += index_of(a, i); } return c;"],
  ["int", "deep", "int k", "static vector<int> v; if (k == 0) { return v.size(); } int c = 0; for (int i = 0; i < 2; i++) { v.push_back(k); c += deep(k - 1); } return c;"],
];
const p = program((b, top) => {
  top(b("decl_uninit", { type: "vector<int>", name: "gv" }));
  top(b("decl", { type: "string", name: "gs", value: '""' }));
  for (const [ret, name, params, line] of FUNCS) top(b("func_def", { ret, name, params }), b("cpp_line", { line }));
  CASES.forEach(([, , , line], i) => top(b("func_def", { ret: "string", name: `case_${i}`, params: "int n" }), b("cpp_line", { line })));
  top(b("main"), b("cpp_line", { line: `int n = 1; ${CASES.map((_, i) => `cout << "${i}: " << case_${i}(n) << "\\n";`).join(" ")}` }));
});
let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail: unknown = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); } };
const fast = p.fast ?? "";
ok("行の数は同じ", fast.split("\n").length === p.cpp.split("\n").length);
ok("ふつうの C++ には入れない", !/RT_TAIL|RT_FIND|rt_mad|rt_f\d/.test(p.cpp));
const bodyOf = (name: string) => { const at = fast.search(new RegExp(`^\\S.* ${name}\\([^;]*\\{`, "m")); return fast.slice(at, fast.indexOf("\n}\n", at)); };
CASES.forEach(([name, tails, mads, , finds = 0], i) => {
  const t = bodyOf(`case_${i}`), a = (t.match(/^.*RT_TAIL/gm) ?? []).length, m = (t.match(/rt_mad/g) ?? []).length, f = (t.match(/RT_FIND/g) ?? []).length;
  ok(`${name}: 書きかえた数`, a === tails && m === mads && f === finds, `${a}, ${m}, ${f}\n${t}`);
});
ok("割り切れるか: 割られる数が変わらないときだけ書きかえる", (bodyOf(`case_${CASES.findIndex((c) => c[0].startsWith("割り切れるか"))}`).match(/rt_imod\(/g) ?? []).length === 2);
ok("a * 73 + 41 の余り: 書きかえた数", (bodyOf(`case_${CASES.findIndex((c) => c[0].startsWith("整数: a * 73"))}`).match(/rt_lcg</g) ?? []).length === 5);
ok("参照の引数: 1 つだけなら書きかえる", /RT_TAIL/.test(bodyOf("fill_to")) && !/RT_TAIL/.test(bodyOf("twice")) && !/RT_TAIL/.test(bodyOf("deep")) && !/RT_FIND/.test(bodyOf("seek2")));
// 答えが同じか。この PC の命令を全部使うとき (「実行」) と、使わないとき (書き出し)
const run = (cmd: string, args: string[]) => new Promise<{ ok: boolean; text: string }>((done) => execFile(cmd, args, { encoding: "utf8", maxBuffer: 1 << 26 }, (e, a, b) => done({ ok: !e, text: a + b })));
const FLAGS: [string, string, string[]][] = [["元の C++", p.cpp, ["-O2", ...FAST_FLAGS]], ["速い", fast, ["-O2", "-fpeel-loops", "-ftree-partial-pre", ...FAST_FLAGS]], ["とても速い", fast, ["-O3", ...FAST_FLAGS]], ["書き出し", fast, ["-O2"]], ["元の C++ (書き出し)", p.cpp, ["-O2"]], ["確認用", fast, ["-O0", "-D_GLIBCXX_ASSERTIONS"]]];
const got: string[] = [];
const jobs = FLAGS.map((x, i) => [i, x] as const);
await Promise.all(Array.from({ length: Math.min(3, cpus().length) }, async () => {
  for (let j = jobs.shift(); j; j = jobs.shift()) {
    const [i, [name, cpp, flags]] = j, src = join(dir, `f${i}.cpp`), exe = join(dir, `f${i}.exe`);
    writeFileSync(src, cpp);
    const b = await run("g++", ["-std=c++20", ...flags, "-I", runtimeDir, "-o", exe, src, ...(process.platform === "win32" ? ["-static"] : ["-pthread"])]);
    ok(`${name}: ビルドできる`, b.ok, b.text.slice(0, 2000));
    if (b.ok) { const r = await run(exe, []); ok(`${name}: 動く`, r.ok, r.text.slice(-500)); got[i] = r.text.replace(/\r/g, ""); }
  }
}));
FLAGS.forEach(([name], i) => { const a = (got[0] ?? "").split("\n"), b = (got[i] ?? "").split("\n"); a.forEach((x, k) => ok(`${name}: ${CASES[k]?.[0] ?? "終わり"}`, x === b[k], `${b[k]} / 元は ${x}`)); });
ok("全部の答えが出た", (got[0] ?? "").split("\n").length === CASES.length + 1, got[0]);
// 小数の余り (rt_rem) が、std::fmod と最後の桁まで同じか。でたらめな数と、ちょうど割り切れる所の前後、0・無限大など
{
  const src = join(dir, "rem.cpp");
  writeFileSync(src, `#include "rt.hpp"
#include <random>
int main() { std::mt19937_64 g(7); long long bad = 0; const auto same = [&](double a, double b) { volatile double A = a, B = b; const double x = rt_rem(A, B), y = std::fmod(A, B); if (std::bit_cast<std::uint64_t>(x) != std::bit_cast<std::uint64_t>(y) && !(x != x && y != y) && bad++ < 5) printf("%a %a: %a / %a\\n", a, b, x, y); };
  const double sp[] = {0.0, -0.0, 1, -1, 0.1, 3, 6, 1000, 1e300, 1e-300, 5e-324, 2.2250738585072014e-308, 1.7976931348623157e308, INFINITY, -INFINITY, NAN, 0x1p50, 0x1p53, 0x1p30, 0x1p20, 0x1p20 + 1, 0.5, 1e16, 1.0 / 3};
  for (double a : sp) for (double b : sp) { same(a, b); same(std::nextafter(a, 1e9), b); same(a, std::nextafter(b, 0)); }
  std::uniform_real_distribution<double> u(-1, 1);
  for (int i = 0; i < 3000000; i++) { const double b = i % 3 == 0 ? double(1 + g() % 2000) : i % 3 == 1 ? std::exp2(u(g) * 20) : double(1 + g() % 100) / 10, q = double(g() >> (12 + g() % 52)); const int k = i % 8; same(k < 3 ? u(g) * b * std::exp2(g() % 52) : k == 3 ? q * b : k == 4 ? std::nextafter(q * b, 0) : k == 5 ? -std::nextafter(q * b, 1e300) : k == 6 ? u(g) * 1e5 : std::bit_cast<double>(g()), b); }
  printf("ちがい %lld\\n", bad); }`);
  await Promise.all([["この PC", FAST_FLAGS], ["書き出し", []]].map(async ([name, flags], i) => {
    const exe = join(dir, `rem${i}.exe`), b = await run("g++", ["-std=c++20", "-O2", ...flags, "-I", runtimeDir, "-o", exe, src, ...(process.platform === "win32" ? ["-static"] : ["-pthread"])]);
    const text = b.ok ? (await run(exe, [])).text.trim() : b.text.slice(0, 1000);
    ok(`小数の余り: std::fmod と同じ (${name})`, text === "ちがい 0", text);
  }));
}
// (a * K + C) % M の書きかえ (rt_lcg) が、int の計算と同じか。0・負の数・int に入りきらないところも
{
  const src = join(dir, "lcg.cpp"), KS = [[73, 41, 100000], [5, -3, 7], [2, 0, 3], [2147483647, 2147483647, 2147483647], [16807, 0, 2147483647], [31, 1000, 1000000007], [3, -2147483647, 1000003], [1103, 12345, 65537], [46341, 1, 46341]];
  writeFileSync(src, `#include "rt.hpp"
#include <random>
long long bad = 0;
template <int K, int C, int M> void go() { std::mt19937 g(K); const auto same = [&](int a) { const int y = (int)((unsigned)a * (unsigned)K + (unsigned)C) % M; if (rt_lcg<K, C, M>(a) != y && bad++ < 5) printf("(%d * %d + %d) %% %d\\n", a, K, C, M); };
  for (int a = -70000; a <= 70000; a++) { same(a); same(2147483647 - (a + 70000)); same(-2147483647 - 1 + (a + 70000)); same((int)((2147483647ll - C) / K) + a % 9); }
  for (int i = 0; i < 1000000; i++) { same((int)g()); same((int)(g() % 2147483648u / K)); } }
int main() { { std::mt19937 g(5); const int sp[] = {1, -1, 2, -2, 3, 7, 1000, 46341, 2147483647, -2147483647, -2147483647 - 1, 65536}; const auto t = [&](int a, int b) { if (b != 0 && !(b == -1 && a < -2147483647) && rt_imod(a, b) != a % b && bad++ < 5) printf("%d %% %d\\n", a, b); }; for (int a : sp) for (int b : sp) for (int i = -2; i < 3; i++) { t((int)((unsigned)a + i), b); t(a, (int)((unsigned)b + i)); } for (int i = 0; i < 3000000; i++) { const int b = (int)g() >> (g() % 31), a = i % 2 ? (int)g() : (int)((unsigned)b * (g() % 1000) - i % 3); t(a, b); } } ${KS.map((k) => `go<${k.join(", ")}>();`).join(" ")} printf("ちがい %lld\\n", bad); }`);
  const exe = join(dir, "lcg.exe"), b = await run("g++", ["-std=c++20", "-O2", ...FAST_FLAGS, "-I", runtimeDir, "-o", exe, src, ...(process.platform === "win32" ? ["-static"] : ["-pthread"])]);
  const text = b.ok ? (await run(exe, [])).text.trim() : b.text.slice(0, 1000);
  ok("(a * K + C) % M と a % b: int の計算と同じ", text === "ちがい 0", text);
}
// i % 3 で分かれるくり返しのまとめ (rt_by)。回る回数・順番・余りが、ふつうの for と同じか
{
  const src = join(dir, "laps.cpp"), lit = [2, 3, 15].flatMap((k) => [0, 1, 4].flatMap((a) => [0, 1, 4, 5, 6, 15, 16, 31].map((n) => `lit<${k}, ${a}, ${n}>();`))).join(" ");
  writeFileSync(src, `#include "rt.hpp"
int bad = 0, runs = 0;
template <int K, int A> void check(const std::vector<int>& got, long long n) { std::vector<int> want; for (long long i = A; i < n; i++) want.push_back((int)i); runs++; if (got != want && bad++ < 5) printf("K=%d A=%d n=%d: %d kai\\n", K, A, (int)n, (int)got.size()); }
template <int K, int A, int N> void lit() { std::vector<int> v; rt_by<K, A, N>([&](auto r, int i) __attribute__((always_inline)) { v.push_back(r == i % K ? i : -1); }); check<K, A>(v, N); }
template <int K, int A> void var() { const auto one = [&](int n, bool same) { std::vector<int> v; rt_by<K, A>(n, same, [&](auto r, int i) __attribute__((always_inline)) { v.push_back(r == i % K ? i : -1); }); check<K, A>(v, (long long)n + same); }; for (int n = -5; n <= 70; n++) { one(n, false); one(n, true); } one(-2147483647 - 1, false); one(-2147483647 - 1, true); }
int main() { ${lit} ${[2, 3, 7, 15, 16].flatMap((k) => [0, 1, 4, 20].map((a) => `var<${k}, ${a}>();`)).join(" ")} printf("NG %d / %d", bad, runs); }`);
  const exe = join(dir, "laps.exe"), b = await run("g++", ["-std=c++20", "-O1", ...FAST_FLAGS, "-I", runtimeDir, "-o", exe, src, ...(process.platform === "win32" ? ["-static"] : ["-pthread"])]);
  const text = b.ok ? (await run(exe, [])).text.trim() : b.text.slice(0, 1000);
  ok("くり返しのまとめ (rt_by): 回数・順番・余りが同じ", text === "NG 0 / 3152", text);
  const fast = (line: string) => { const p = program((b, top) => top(b("main"), b("cpp_line", { line }))); return p.fast ?? p.cpp; };
  const loop = (head: string, body: string) => `int s = 0; int n = 50; vector<int> v = {1, 2, 3}; for (${head}) { ${body} } cout << s << n;`, body = "if (i % 3 == 0) { s += i; } else { s -= 1; }";
  const yes = ["int i = 0; i < 100; i++", "int i = 1; i <= 100; i += 1", "int i = 0; i < n; i++"].filter((h) => !/rt_by</.test(fast(loop(h, body))));
  const no = [loop("int i = 0; i < 100; i += 2", body), loop("int i = -5; i < 100; i++", body), loop("int i = 0; i < 100; i++", `${body} i += 1;`), loop("int i = 0; i < n; i++", `${body} n -= 1;`), loop("int i = 0; i < 100; i++", `${body} if (s > 9) { break; }`), loop("int i = 0; i < 100; i++", "if (i % 3 == 0) { cout << i; }"), loop("int i = 0; i < 100; i++", "s += i % 3;"), loop("int i = 0; i < 100; i++", "if (i % 17 == 0) { s += 1; }")].filter((t) => /rt_by</.test(fast(t)));
  ok("くり返しのまとめ: 使ってよい形だけで使う", !yes.length && !no.length, [yes, no]);
  // さがす索引 (RT_FIND) と同じくり返しに重なっても、1 つの文のままでいるか (2026-12-27 の不具合)
  const mix = "vector<double> w = {1.5, 1, 3}; vector<int> w2 = {3, 1, 2}; int a = 0; int s = 0; for (int x : w2) { for (int i = 0; i < 30; i++) { if (i % 3 == 0) { s += index_of(w, 1); } else { a += x; } } } cout << s << \" \" << a;", both = fast(mix);
  const msrc = join(dir, "mix.cpp"), mexe = join(dir, "mix.exe"); writeFileSync(msrc, both);
  const mb = await run("g++", ["-std=c++20", "-O2", ...FAST_FLAGS, "-I", runtimeDir, "-o", mexe, msrc, ...(process.platform === "win32" ? ["-static"] : ["-pthread"])]), mt = mb.ok ? (await run(mexe, [])).text.trim() : mb.text.slice(0, 800);
  ok("くり返しのまとめ: さがす索引と重なっても動く", /RT_FIND\(/.test(both) && /rt_by</.test(both) && mt === "30 120", [mt, /RT_FIND\(/.test(both), /rt_by</.test(both)]);
}
// 小さい順の並べかえ (rt_order) が std::sort とビットまで同じか。使ってよい形だけで使うか
{
  const src = join(dir, "order.cpp"), exe = join(dir, "order.exe");
  writeFileSync(src, `#include "rt.hpp"
#include <random>
long long bad = 0, runs = 0;
template <class T> bool same(const std::vector<T>& a, const std::vector<T>& b) { return a.empty() || !std::memcmp(a.data(), b.data(), a.size() * sizeof(T)); }
template <class T> void check(std::vector<T> a) { auto b = a; rt_order(a.begin(), a.end()); std::sort(b.begin(), b.end()); runs++; if (!same(a, b)) bad++; }
template <class T> void all() { std::mt19937_64 g(5); for (int n = 0; n < 700; n += n < 140 ? 1 : 61) for (int k = 0; k < 12; k++) { std::vector<T> v(n); for (int i = 0; i < n; i++) v[i] = k == 0 ? T(g() % 1000003) / 3 : k == 1 ? T(g() % 3) : k == 2 ? T(i) : k == 3 ? T(n - i) : k == 4 ? T(7) : k == 5 ? T(i % 16) : k == 6 ? T(i ^ 1) : k == 7 ? T(std::min(i, n - i)) : k == 8 ? T((long long)(g() % 2001) - 1000) : k == 9 ? T(i % 2 ? i : -i) : k == 10 ? T(g() % 2 ? 0 : i) : T(i < n / 2 ? g() % 50 : 50); check(v); } 
  { std::vector<T> v(200000); for (auto& x : v) x = T(g() % 5000); check(v); for (std::size_t i = 0; i < v.size(); i++) v[i] = T(i * 7919 % 200003); check(v); } }
int main() { all<int>(); all<double>(); all<float>(); all<long long>();
  { std::mt19937_64 g(9); for (int k = 0; k < 300; k++) { std::vector<double> v(200); for (auto& x : v) x = g() % 4 ? double(g() % 9) - 4 : -0.0; check(v); } }
  std::vector<double> nan(500); for (int i = 0; i < 500; i++) nan[i] = i % 7 ? i * 37 % 101 : NAN; rt_order(nan.begin(), nan.end()); // 落ちなければよい
  printf("NG %lld / %lld\\n", bad, runs); }`);
  const b = await run("g++", ["-std=c++20", "-O2", ...FAST_FLAGS, "-I", runtimeDir, "-o", exe, src, ...(process.platform === "win32" ? ["-static"] : ["-pthread"])]), text = b.ok ? (await run(exe, [])).text.trim() : b.text.slice(0, 1500);
  ok("並べかえ (rt_order): std::sort と同じ", text === "NG 0 / 7508", text);
  const uses = (t: string) => { const p = program((b, top) => top(b("main"), b("cpp_line", { line: `vector<int> v = {3, 1, 2}; ${t} cout << v[0];` }))); return /rt_order\(/.test(p.fast ?? p.cpp) && !/rt_order\(/.test(p.cpp); };
  const yes = ["sort(v.begin(), v.end());", "sort(v);", "sort(v.begin() + 1, v.end());"].filter((t) => !uses(t)), no = ["sort(v.begin(), v.end(), greater<int>());", "sort(v.begin(), v.end(), [](int a, int b) { return a > b; });"].filter(uses);
  ok("並べかえ (rt_order): 並べ方の関数があるときは使わない", !yes.length && !no.length, JSON.stringify([yes, no]));
}
// リストの途中に入れる (rt_put) が v.insert と、四捨五入 (rt_round) が std::round と同じか
{
  const src = join(dir, "put.cpp");
  writeFileSync(src, `#include "rt.hpp"
#include <random>
long long bad = 0;
struct P3 { char a, b, c; bool operator==(const P3&) const = default; };
template <class T, class F> void put(F make) { for (int n = 0; n <= 400; n += n < 70 ? 1 : 37) for (int room : {0, 1, 5}) for (int at = 0; at <= n; at += at < 5 || at > n - 5 ? 1 : 1 + n / 9) {
  std::vector<T> a; a.reserve(n + room); for (int i = 0; i < n; i++) a.push_back(make(i)); std::vector<T> b = a; b.reserve(n + room);
  const auto x = rt_put(a, a.begin() + at, make(777)); const auto y = b.insert(b.begin() + at, make(777)); if (a != b || x - a.begin() != y - b.begin()) bad++;
  if (n) { rt_put(a, a.begin() + at, a[n / 2]); const T c = b[n / 2]; b.insert(b.begin() + at, c); if (a != b) bad++; } } }
int main() { put<double>([](int i) { return i * 0.5; }); put<int>([](int i) { return i * 7; }); put<char>([](int i) { return (char)i; }); put<bool>([](int i) { return i % 3 == 0; }); put<std::string>([](int i) { return std::to_string(i); }); put<P3>([](int i) { return P3{(char)i, (char)(i * 3), 5}; });
  { std::vector<char> a(3000), b; for (int i = 0; i < 3000; i++) a[i] = (char)(i * 31 + i / 256); for (std::size_t n = 0; n < 700; n += 1 + n / 40) for (std::size_t off = 0; off < 40; off += 3) for (std::size_t by : {1, 3, 8, 24, 32, 40}) { b = a; rt_shift(a.data() + off, n, by); std::memmove(b.data() + off + by, b.data() + off, n); if (a != b) bad++; } }
  std::mt19937_64 g(1); const auto r = [&](double x) { const double p = rt_round(x, ""), q = std::round(x); if (std::bit_cast<std::uint64_t>(p) != std::bit_cast<std::uint64_t>(q) && !(p != p && q != q)) bad++; };
  for (double s : {1.0, -1.0}) { for (int i = 0; i < 50000; i++) { const double h = i + 0.5; r(s * h); r(s * std::nextafter(h, 0.0)); r(s * std::nextafter(h, 1e300)); r(s * i); } for (int e = 48; e < 56; e++) for (int d = -300; d < 300; d++) { const double x = std::ldexp(1.0, e) + d * 0.5; r(s * x); r(s * std::nextafter(x, 0.0)); } r(s * 0.0); r(s * INFINITY); } r(NAN); for (int i = 0; i < 500000; i++) r(std::bit_cast<double>(g()));
  printf("NG %lld", bad); }`);
  const exe = join(dir, "put.exe"), b = await run("g++", ["-std=c++20", "-O2", ...FAST_FLAGS, "-I", runtimeDir, "-o", exe, src, ...(process.platform === "win32" ? ["-static"] : ["-pthread"])]);
  const text = b.ok ? (await run(exe, [])).text.trim() : b.text.slice(0, 1500);
  ok("途中に入れる (rt_put) と四捨五入 (rt_round): 標準のものと同じ", text === "NG 0", text);
  const count = (t: string) => { const p = program((b, top) => top(b("main"), b("cpp_line", { line: `double x = 0; vector<double> v = {1, 2}; double m = v[0]; int at = 0; for (int i = 0; i < 100; i++) { ${t} } cout << x << m << at;` }))); return ((p.fast ?? p.cpp).match(/RT_RARE/g) ?? []).length; };
  const yes = ["if (v[i % 2] > m) { m = v[i % 2]; at = i; }", "if (m > v[i % 2]) { m = v[i % 2]; }", "x += 7; if (x > 1000) { x -= 1000; }", "x = x - 7; if (x < -240) { x += 480; }"].filter((t) => count(t) !== 1);
  const no = ["double w = v[i % 2]; if (w > 0.5) { w -= 0.5; } x += w;", "x = v[i % 2]; if (x > 0.5) { x -= 0.5; }", "x += 7; if (x > 9) { x = 0; }", "x = x * 73; if (x > 1000) { x -= 1000; }", "if (i > 5) { at = i; }"].filter((t) => count(t));
  ok("めったに成り立たない if (RT_RARE): 形から言えるものだけに付ける", !yes.length && !no.length, [yes, no]);
}
// 「実行」と書き出しが、どちらの C++ を使うか。g++ のかわりに、渡された C++ を見るだけのものを使う
{
  const require = createRequire(import.meta.url), { createRunner } = require("../runner.cjs"), { exportGame } = require("../exporter.cjs");
  const seen: string[] = [];
  let broken = false;
  const execFile = (_c: string, args: string[], _o: unknown, cb: (e: unknown, a: string, b: string) => void) => {
    const text = readFileSync(args.find((x) => x.endsWith("prog.cpp"))!, "utf8");
    seen.push(text);
    setImmediate(() => (broken && text === "FAST" ? cb(Object.assign(new Error("x"), { code: 1 }), "", "error: だめ") : cb(null, "", "")));
    return { kill: () => {} };
  };
  const spawn = () => { const p: any = new EventEmitter(); for (const k of ["stdout", "stderr"]) { p[k] = new EventEmitter(); p[k].setEncoding = () => {}; } p.stdin = null; p.kill = () => {}; setImmediate(() => p.emit("close", 0)); return p; };
  const tmpDir = join(dir, "fake"), r = createRunner({ reuse: false, execFile, spawn, tmpDir, runtimeDir });
  const go = async (req: object) => { seen.length = 0; const x = await r.build({ cpp: "PLAIN", ...req }, () => {}); return `${x.ok} ${seen.join()}`; };
  ok("実行: 「速い」と「とても速い」だけで使う", (await go({ fast: "FAST", opt: "O2" })) + (await go({ fast: "FAST", opt: "O3" })) + (await go({ fast: "FAST", opt: "O0" })) + (await go({ opt: "O3" })) === "true FASTtrue FASTtrue PLAINtrue PLAIN");
  ok("実行: 値を見るときは使わない", (await go({ fast: "FAST", watch: "WATCH", opt: "O0" })) === "true WATCH");
  broken = true;
  ok("実行: ビルドできなければ、ふつうの C++ で作り直す", (await go({ fast: "FAST", opt: "O3" })) === "true FAST,PLAIN", seen.join());
  seen.length = 0;
  await exportGame({ execFile, tmpDir, runtimeDir }, { cpp: "PLAIN", fast: "FAST" }, join(dir, "out"), "g").catch(() => {}); // exe はできないので、そのあとは失敗してよい
  ok("書き出し: 使う。ビルドできなければ、ふつうの C++ で作り直す", seen.join() === "FAST,PLAIN", seen.join());
}
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
console.log(failed ? `${failed} / ${total} 件が不合格` : `${total} / ${total} 件合格`);
process.exit(failed ? 1 : 0);
