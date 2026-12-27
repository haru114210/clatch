// ScratchBench (https://scratch-bench.grady.link/) と同じ種類のテストを CLatch で測って、xyo-cpp や TurboWarp の公開されている数字と並べる。
// 実行: node bench/scratch.ts [出す表.html] (g++ が必要。約 1 分)。相手の数字は bench/scratch-bench.json
// 気をつけること: 向こうのブロックの中身は公開されていないので、テストの説明 (英語の 1 行) から作り直した。大きさが書かれていないものは推測。PC もちがう。
// 数は、Scratch と同じ小数 (double)。番号・回数・印と、くり返しの分野の数だけは int (C++ で書くならそうするもの)。
// くり返しを g++ が消してよいかは、CLatch も相手も同じ条件 (消してよい) で比べる。xyo-cpp の G (10 億) のつく数字は、答えを先に計算して、くり返しごと消したもの。
// CASE=名前 や MODE=はじめ を付けると、その種目や設定だけを測る (表は作らない)。
// KEEP=1 を付けると、くり返しの中に印を置いて、CLatch には 1 回ずつ本当に回させる。
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { dir, makeRunner, pchReady, program } from "./kit.ts";
import type { B } from "./kit.ts";
import type { Blk } from "../editor/core/model.ts";
import { cell, geo, page, short, legend } from "./page.ts";
import { chart } from "./chart.ts";

const site = JSON.parse(readFileSync(new URL("./scratch-bench.json", import.meta.url), "utf8")) as { source: string; date: string; note: string; cpu: string; names: string[]; tests: Record<string, string[]> };
const num = (s: string) => parseFloat(s) * (s.endsWith("G") ? 1e9 : s.endsWith("M") ? 1e6 : s.endsWith("k") ? 1e3 : 1);
const ack = (m: number, n: number): [number, number] => { let c = 0; const f = (m: number, n: number): number => { c++; return m === 0 ? n + 1 : n === 0 ? f(m - 1, 1) : f(m - 1, f(m, n - 1)); }; return [f(m, n), c]; };
const BF = "+++++[>+++++[>+++++[>+<-]<-]<-]"; // 三重のくり返し
const bfSteps = () => { let p = 0, at = 0, n = 0; const m = [0, 0, 0, 0], jump: number[] = [], st: number[] = []; [...BF].forEach((c, i) => { if (c === "[") st.push(i); if (c === "]") { const o = st.pop()!; jump[o] = i; jump[i] = o; } });
  while (p < BF.length) { const c = BF[p]; if (c === "+") m[at]++; if (c === "-") m[at]--; if (c === ">") at++; if (c === "<") at--; if ((c === "[" && !m[at]) || (c === "]" && m[at])) p = jump[p]; p++; n++; } return n; };
let sieveSteps = 0; // 5,000 までのふるいで、消す回数
for (let i = 2; i * i <= 5000; i++) if (![2, 3, 5, 7].some((d) => d < i && i % d === 0)) sieveSteps += Math.floor(5000 / i) - i + 1;
const EXPR = "(1+2)*3-4/(5+6)*7+(8-(9+1)*2)";

type Node = string | { raw: string } | { head: "repeat" | "for" | "while"; cond: string; name?: string; inside: Node[] }; // くり返しのブロックを、そのまま使うテスト用
type Test = { id: string; name: string; what: string; body: string | Node[]; ops: number | ((answer: number) => number) }; // seed: いつも 0。g++ には分からない
const N = 10000, loop = (inside: string) => `for (int i = 0; i < ${N}; i++) { ${inside} }`;
const KEEP = (v: string) => ({ raw: process.env.KEEP ? `asm volatile("" : "+r"(${v}));` : "" }); // この変数を、ここで使ったことにする。命令は増えない
const EIGHT = (p: string) => [..."abcdefgh"].map((v, i, all) => i ? `${p}${v} = ${p}${v} * 0.5 + ${p}${all[i - 1]};` : `${p}a += 1;`).join(" ");
const GROUPS: { name: string; weight: number; tests: Test[] }[] = [
  { name: "くり返しと if", weight: 1, tests: [
    { id: "loops_empty", name: "空のくり返し", what: "1 回", ops: N, body: [{ head: "for", name: "i", cond: `i < ${N}`, inside: [KEEP("i")] }, "return seed;"] },
    { id: "loops_repeat", name: "回数のくり返し", what: "1 回", ops: N, body: ["int v = seed;", { head: "repeat", cond: `${N}`, inside: ["v += 1;", KEEP("v")] }, "return v;"] },
    { id: "loops_until", name: "〜まで", what: "1 回", ops: N, body: ["int v = seed;", { head: "while", cond: `!(v >= ${N})`, inside: ["v += 1;", KEEP("v")] }, "return v;"] },
    { id: "loops_while", name: "while", what: "1 回", ops: N, body: ["int v = seed;", { head: "while", cond: `v < ${N}`, inside: ["v += 1;", KEEP("v")] }, "return v;"] },
    { id: "loops_foreach", name: "合計する for", what: "1 回", ops: N, body: ["int v = seed;", { head: "for", name: "i", cond: `i < ${N}`, inside: ["v += i;", KEEP("v")] }, "return v;"] },
    { id: "loops_nested", name: "二重", what: "1 回", ops: N, body: ["int v = seed;", { head: "repeat", cond: "100", inside: [{ head: "repeat", cond: "100", inside: ["v += 1;", KEEP("v")] }] }, "return v;"] },
    { id: "loops_ifelse", name: "if / else", what: "1 回", ops: N, body: ["int a = seed; int b = 0; int c = 0;", { head: "for", name: "i", cond: `i < ${N}`, inside: ["if (i % 3 == 0) { a += 1; } else if (i % 3 == 1) { b += 1; } else { c += 1; }", KEEP("a")] }, "return a + b * 2 + c * 3;"] },
  ] },
  { name: "変数", weight: 1, tests: [
    { id: "vars_setchange", name: "入れて変える", what: "1 回", ops: N, body: ["int a = seed; int b = 0;", { head: "for", name: "i", cond: `i < ${N}`, inside: ["a = i; a += 1; b += a;", KEEP("b")] }, "return b;"] },
    { id: "vars_many", name: "変数 8 個", what: "8 個で 1 回", ops: N, body: `double a = seed; ${[..."bcdefgh"].map((v) => `double ${v} = 0;`).join(" ")} ${loop(EIGHT(""))} return h;` },
    { id: "vars_local", name: "クラスの変数 8 個", what: "8 個で 1 回", ops: N, body: `Eight s; s.a = seed; ${loop(EIGHT("s."))} return s.h;` },
  ] },
  { name: "計算と比べる", weight: 1, tests: [
    { id: "math_arith", name: "四則と余り", what: "1 回", ops: N, body: `double x = 1 + seed; ${loop("x = fmod((x * 3 + i) / 2, 1000);")} return x;` },
    { id: "math_round", name: "切り捨て・四捨五入", what: "1 回", ops: N, body: `double s = seed; ${loop("double x = i * 0.37 - 1000; s += floor(x) + round(x) + abs(x);")} return s;` },
    { id: "math_trig", name: "sin・cos・atan", what: "1 回", ops: N, body: `double s = seed; ${loop("double x = i * 0.017453292519943295; s += sin(x) + cos(x) + atan(x) * 57.29577951308232;")} return s;` },
    { id: "math_expsqrt", name: "ルート・指数", what: "1 回", ops: N, body: `double s = seed; ${loop("double x = i % 10 + 1; s += sqrt(x) + log(x) + exp(x) + pow(10.0, x);")} return s;` },
    { id: "math_nbody", name: "2 つの星", what: "1 歩", ops: 1000, body: "double ax = seed; double ay = 0; double bx = 10; double by = 0; double au = 0; double av = 0.1; double bu = 0; double bv = -1; for (int i = 0; i < 1000; i++) { double dx = bx - ax; double dy = by - ay; double d = sqrt(dx * dx + dy * dy); double f = 10 / (d * d * d); au += dx * f * 0.1; av += dy * f * 0.1; bu -= dx * f; bv -= dy * f; ax += au * 0.01; ay += av * 0.01; bx += bu * 0.01; by += bv * 0.01; } return (ax + by) * 1000;" },
    { id: "math_mandel", name: "マンデルブロ", what: "くり返し 1 回", ops: (a) => a, body: "int c = 0; for (int y = 0; y < 16; y++) { for (int x = 0; x < 16; x++) { double cr = x / 6.0 - 2; double ci = y / 8.0 - 1; double a = seed; double b = 0; int n = 0; while (n < 50 && a * a + b * b < 4) { double t = a * a - b * b + cr; b = 2 * a * b + ci; a = t; n++; } c += n; } } return c;" },
    { id: "math_collatz", name: "コラッツ", what: "1 歩", ops: (a) => a, body: "int c = 0; for (int i = 1; i <= 100; i++) { int n = i + seed; while (n != 1) { if (n % 2 == 0) { n = n / 2; } else { n = n * 3 + 1; } c++; } } return c;" },
    { id: "math_compare", name: "数を比べる", what: "1 回", ops: N, body: `double x = seed; double c = 0; ${loop("x = x + 7; if (x > 1000) { x -= 1000; } if ((x < 500 && x > 100) || !(x == 700 || x < 800)) { c += 1; }")} return c;` },
    { id: "math_strcompare", name: "文字を比べる", what: "1 回", ops: 1000, body: "string a = \"apple\"; string b = \"banana\"; string c = \"apple\"; int n = seed; for (int i = 0; i < 1000; i++) { if (a == c) { n++; } if (a < b) { n++; } if (b == c) { n += 5; } b[0] = i % 2 == 0 ? 'a' : 'b'; } return n;" },
  ] },
  { name: "文字", weight: 1, tests: [
    { id: "str_join", name: "つなぐ", what: "1 回", ops: N, body: `string s = ""; ${loop("s += \"a\";")} return s.size() + seed;` },
    { id: "str_letter", name: "◯文字目", what: "1 回", ops: N, body: `static string s(${N}, 'b'); s[7] = 'a'; int at = seed; int c = 0; ${loop(`at = (at * 73 + 41) % ${N}; if (s[at] == 'a') { c++; }`)} return c + at;` },
    { id: "str_contains", name: "ふくむか・長さ", what: "1 回", ops: 200, body: "static string s = string(1000, 'x') + \"needle\"; int c = seed; for (int i = 0; i < 200; i++) { if (s.find(\"needle\") != string::npos) { c += s.size(); } s[i] = i % 2 == 0 ? 'y' : 'x'; } return c;" },
    { id: "str_cast", name: "数 ↔ 文字", what: "行って戻る 1 回", ops: 1000, body: "int s = seed; for (int i = 0; i < 1000; i++) { string t = to_string(i * 37); s += stoi(t) % 10; } return s;" },
  ] },
  { name: "リスト", weight: 1, tests: [
    { id: "list_append", name: "後ろに足す", what: "1 個", ops: N, body: `static vector<double> v; v.clear(); ${loop("v.push_back(i + seed);")} double r = v[77] + v.size(); return r;` },
    { id: "list_read", name: "読む (10 万個)", what: "1 回", ops: N, body: `static vector<double> v(100000, 2.0); double s = 0; int at = seed; ${loop("at = (at * 73 + 41) % 100000; s += v[at];")} return s + at;` },
    { id: "list_replace", name: "書きかえる (10 万個)", what: "1 回", ops: N, body: `static vector<double> v(100000, 2.0); int at = seed; ${loop("at = (at * 73 + 41) % 100000; v[at] = i;")} return v[at] + at;` },
    { id: "list_insdel", name: "途中に入れる・消す", what: "1 回", ops: 2000, body: "static vector<double> v(1000, 1.0); for (int i = 0; i < 1000; i++) { v.insert(v.begin() + 500, i); v.erase(v.begin() + 400); } return v.size() + seed;" },
    { id: "list_search", name: "さがす (1000 個)", what: "1 回", ops: 200, body: "static vector<double> v; if (v.size() == 0) { for (int i = 0; i < 1000; i++) { v.push_back(i); } } double c = 0; for (int i = 0; i < 100; i++) { c += index_of(v, 999 - i % 2 + seed); if (contains(v, 1000 + i)) { c += 1; } } return c;" },
  ] },
  { name: "アルゴリズム", weight: 1.25, tests: [
    { id: "algo_sort", name: "バブルソート (100 個)", what: "比べる 1 回", ops: 4950, body: "vector<double> v; int r = 1 + seed; for (int i = 0; i < 100; i++) { r = (r * 73 + 41) % 10007; v.push_back(r); } for (int i = 99; i > 0; i--) { for (int j = 0; j < i; j++) { if (v[j] > v[j + 1]) { double t = v[j]; v[j] = v[j + 1]; v[j + 1] = t; } } } return v[0] * 7 + v[50];" },
    { id: "algo_sieve", name: "素数のふるい (5,000)", what: "消す 1 回", ops: sieveSteps, body: "vector<int> p(5001 + seed, 1); int c = 0; for (int i = 2; i <= 5000; i++) { if (p[i] == 1) { c++; for (int j = i * i; j <= 5000 && i < 71; j += i) { p[j] = 0; } } } return c;" },
    { id: "algo_matmul", name: "行列 (16x16)", what: "かけて足す 1 回", ops: 4096, body: "vector<double> a(256, 1.5 + seed); vector<double> b(256, 0.5); vector<double> c(256, 0); for (int i = 0; i < 16; i++) { for (int j = 0; j < 16; j++) { double s = 0; for (int k = 0; k < 16; k++) { s += a[i * 16 + k] * b[k * 16 + j]; } c[i * 16 + j] = s; } } return c[37];" },
    { id: "algo_fib", name: "再帰 fib(18)", what: "呼ぶ 1 回", ops: 8361, body: "return fib(18 + seed);" },
    { id: "algo_ack", name: "アッカーマン", what: "呼ぶ 1 回", ops: ack(2, 50)[1], body: "return ack(2 + seed, 50);" },
    { id: "algo_primes", name: "わり算で素数", what: "1 つの数", ops: 1000, body: "int c = seed; for (int n = 2; n <= 1001; n++) { bool ok = true; for (int d = 2; d * d <= n; d++) { if (n % d == 0) { ok = false; break; } } if (ok) { c++; } } return c;" },
  ] },
  { name: "作品", weight: 1.5, tests: [
    { id: "app_life", name: "ライフゲーム (12x12)", what: "1 マス", ops: 144 * 20, body: "vector<int> a(144, 0); vector<int> b(144, 0); a[1 + seed] = 1; a[14] = 1; a[24] = 1; a[25] = 1; a[26] = 1; a[77] = 1; a[78] = 1; a[79] = 1; for (int g = 0; g < 20; g++) { for (int y = 0; y < 12; y++) { for (int x = 0; x < 12; x++) { int n = 0; for (int dy = -1; dy <= 1; dy++) { for (int dx = -1; dx <= 1; dx++) { if (dx != 0 || dy != 0) { n += a[(y + dy + 12) % 12 * 12 + (x + dx + 12) % 12]; } } } b[y * 12 + x] = n == 3 || (n == 2 && a[y * 12 + x] == 1) ? 1 : 0; } } swap(a, b); } int s = 0; for (int i = 0; i < 144; i++) { s += a[i] * i; } return s;" },
    { id: "app_brainfuck", name: "Brainfuck", what: "命令 1 つ", ops: bfSteps(), body: `static string s = "${BF}"; int n = s.size(); vector<int> jump(n, 0); vector<int> st; for (int i = 0; i < n; i++) { if (s[i] == '[') { st.push_back(i); } if (s[i] == ']') { int o = st.back(); st.pop_back(); jump[o] = i; jump[i] = o; } } vector<int> m(100, 0); int at = seed; int p = 0; while (p < n) { char c = s[p]; if (c == '+') { m[at]++; } else if (c == '-') { m[at]--; } else if (c == '>') { at++; } else if (c == '<') { at--; } else if (c == '[') { if (m[at] == 0) { p = jump[p]; } } else if (c == ']') { if (m[at] != 0) { p = jump[p]; } } p++; } return m[3];` },
    { id: "app_raycast", name: "レイキャスト (320 本)", what: "光 1 本", ops: 320, body: "static vector<int> w; if (w.size() == 0) { for (int i = 0; i < 256; i++) { int x = i % 16; int y = i / 16; w.push_back(x == 0 || y == 0 || x == 15 || y == 15 || (x % 5 == 3 && y % 4 == 2) ? 1 : 0); } } double sum = 0; for (int i = 0; i < 320; i++) { double an = 0.7 + seed + (i - 160) * 0.00327; double rx = cos(an); double ry = sin(an); int mx = 7; int my = 7; double ex = abs(1 / rx); double ey = abs(1 / ry); int sx = rx < 0 ? -1 : 1; int sy = ry < 0 ? -1 : 1; double tx = ex * 0.5; double ty = ey * 0.5; double d = 0; while (w[my * 16 + mx] == 0) { if (tx < ty) { d = tx; tx += ex; mx += sx; } else { d = ty; ty += ey; my += sy; } } sum += d; } return sum * 100;" },
    { id: "app_projection", name: "回る立方体 (32x32)", what: "1 枚", ops: 4, body: "static vector<int> px(1024, 0); vector<double> qx(8, 0); vector<double> qy(8, 0); int lit = 0; for (int f = 0; f < 4; f++) { for (int i = 0; i < 1024; i++) { px[i] = 0; } double an = f * 0.3 + seed; double c = cos(an); double s = sin(an); for (int i = 0; i < 8; i++) { double x = i % 2 * 2 - 1; double y = i / 2 % 2 * 2 - 1; double z = i / 4 * 2 - 1; double u = x * c - z * s; double v = x * s + z * c; double t = y * c - v * s; double k = 24 / (y * s + v * c + 4); qx[i] = floor(16 + u * k); qy[i] = floor(16 + t * k); } for (int a = 0; a < 8; a++) { for (int bit = 1; bit < 8; bit *= 2) { if ((a & bit) == 0) { int x = static_cast<int>(qx[a]); int y = static_cast<int>(qy[a]); int x1 = static_cast<int>(qx[a + bit]); int y1 = static_cast<int>(qy[a + bit]); int dx = abs(x1 - x); int dy = -abs(y1 - y); int sx = x < x1 ? 1 : -1; int sy = y < y1 ? 1 : -1; int e = dx + dy; while (true) { if (x >= 0 && x < 32 && y >= 0 && y < 32) { px[y * 32 + x] = 1; } if (x == x1 && y == y1) { break; } int e2 = e * 2; if (e2 >= dy) { e += dy; x += sx; } if (e2 <= dx) { e += dx; y += sy; } } } } } for (int i = 5; i < 1024; i += 97) { lit += px[i]; } } int all = 0; for (int i = 0; i < 1024; i++) { all += px[i]; } return all * 100 + lit;" },
    { id: "app_ast", name: "式を読む", what: "1 文字", ops: EXPR.length, body: `static Tree t; t.s = "${EXPR}"; t.p = seed; t.op.clear(); t.l.clear(); t.r.clear(); t.v.clear(); int root = expr(t); return eval(t, root) * 1000;` },
  ] },
];
const CLASSES: [string, [string, string, string][]][] = [["Eight", [..."abcdefgh"].map((v) => ["double", v, "0"] as [string, string, string])], ["Tree", [["string", "s", "\"\""], ["int", "p", "0"], ["vector<char>", "op", ""], ["vector<int>", "l", ""], ["vector<int>", "r", ""], ["vector<double>", "v", ""]]]];
const FUNCS: [string, string, string, string][] = [
  ["int", "fib", "int n", "if (n < 2) { return n; } return fib(n - 1) + fib(n - 2);"],
  ["int", "ack", "int m, int n", "if (m == 0) { return n + 1; } if (n == 0) { return ack(m - 1, 1); } return ack(m - 1, ack(m, n - 1));"],
  ["int", "node", "Tree& t, char o, int l, int r, double v", "t.op.push_back(o); t.l.push_back(l); t.r.push_back(r); t.v.push_back(v); return t.op.size() - 1;"],
  ["int", "atom", "Tree& t", "if (t.s[t.p] == '(') { t.p++; int n = expr(t); t.p++; return n; } double v = 0; while (t.p < t.s.size() && t.s[t.p] >= '0' && t.s[t.p] <= '9') { v = v * 10 + (t.s[t.p] - '0'); t.p++; } return node(t, 'n', 0, 0, v);"],
  ["int", "term", "Tree& t", "int a = atom(t); while (t.p < t.s.size() && (t.s[t.p] == '*' || t.s[t.p] == '/')) { char o = t.s[t.p]; t.p++; int b = atom(t); a = node(t, o, a, b, 0); } return a;"],
  ["int", "expr", "Tree& t", "int a = term(t); while (t.p < t.s.size() && (t.s[t.p] == '+' || t.s[t.p] == '-')) { char o = t.s[t.p]; t.p++; int b = term(t); a = node(t, o, a, b, 0); } return a;"],
  ["double", "eval", "const Tree& t, int n", "char o = t.op[n]; if (o == 'n') { return t.v[n]; } double a = eval(t, t.l[n]); double b = eval(t, t.r[n]); if (o == '+') { return a + b; } if (o == '-') { return a - b; } if (o == '*') { return a * b; } return a / b;"],
];
const some = (x: Node[]) => x.filter((n) => typeof n === "string" || !("raw" in n) || n.raw);
const text = (x: string | Node[]): string => typeof x === "string" ? x : some(x).map((n) => typeof n === "string" ? n : "raw" in n ? n.raw : `${n.head === "while" ? `while (${n.cond})` : n.head === "for" ? `for (int ${n.name} = 0; ${n.cond}; ${n.name}++)` : `for (int k_ = 0; k_ < ${n.cond}; k_++)`} { ${text(n.inside)} }`).join(" ");
const blocks = (b: B, x: string | Node[]): Blk[] => typeof x === "string" ? [b("cpp_line", { line: x })] : some(x).map((n) => typeof n === "string" ? b("cpp_line", { line: n }) : "raw" in n ? b("raw_cpp", { code: n.raw })
  : b(n.head, n.head === "for" ? { name: n.name!, cond: n.cond, step: `${n.name}++` } : n.head === "while" ? { cond: n.cond } : { count: n.cond }, blocks(b, n.inside)));
const tests = GROUPS.flatMap((g) => g.tests).filter((t) => !process.env.CASE || t.id.includes(process.env.CASE));

// 1 つのテストを、30 ミリ秒をこえるまで何度も呼んで、1 回あたりの時間を出す。3 回測って、いちばん速い値を使う
const TRY = Number(process.env.TRY ?? 3);
const timer = (id: string) => `{ double best_ = 1e300; for (int k_ = 0; k_ < ${TRY}; k_++) { for (long long q_ = 1;; q_ *= 2) { auto t0_ = std::chrono::steady_clock::now(); for (long long i_ = 0; i_ < q_; i_++) { asm volatile("" : "+g"(seed) : : "memory"); r = ${id}(seed); asm volatile("" : : "m"(r) : "memory"); } double ms_ = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0_).count(); if (ms_ >= 30) { best_ = std::min(best_, ms_ / q_); break; } } } std::cout << "結果 ${id} " << best_ << " " << std::fixed << r << std::defaultfloat << std::endl; }`;
const hand = `#include <bits/stdc++.h>\nusing namespace std;\nint index_of(const vector<double>& v, double x) { auto it = find(v.begin(), v.end(), x); return it == v.end() ? -1 : it - v.begin(); }\nbool contains(const vector<double>& v, double x) { return index_of(v, x) >= 0; }\n${CLASSES.map(([n, f]) => `struct ${n} { ${f.map(([t, x, v]) => `${t} ${x}${v ? ` = ${v}` : ""};`).join(" ")} };`).join("\n")}\n${FUNCS.map(([r, n, p]) => `${r} ${n}(${p});\n`).join("")}${FUNCS.map(([r, n, p, b]) => `${r} ${n}(${p}) { ${b} }\n`).join("")}`
  + tests.map((t) => `double ${t.id}(int seed) { ${text(t.body)} }\n`).join("") + `int main() { int seed = 0; double r = 0;\n${tests.map((t) => timer(t.id)).join("\n")}\n}\n`;
const prog = program((b, top) => {
  for (const [n, f] of CLASSES) top(b("struct_def", { name: n }, f.map(([type, name, value]) => value ? b("decl", { type, name, value }) : b("decl_uninit", { type, name }))));
  for (const [ret, name, params, line] of FUNCS) top(b("func_def", { ret, name, params }), b("cpp_line", { line }));
  for (const t of tests) top(b("func_def", { ret: "double", name: t.id, params: "int seed" }), ...blocks(b, t.body));
  top(b("main"), b("cpp_line", { line: "int seed = 0; double r = 0;" }), ...tests.map((t) => b("raw_cpp", { code: timer(t.id) })));
});

const speed: Record<string, Record<string, number>> = {}, answers: Record<string, string> = {}; // speed[行][テスト] = 1 ミリ秒の回数
const take = (row: string, text: string) => {
  for (const [, id, ms, ans] of text.matchAll(/結果 (\S+) (\S+) (\S+)/g)) {
    if ((answers[id] ??= ans) !== ans) throw new Error(`${id}: 答えがちがう ${answers[id]} / ${ans} (${row})`);
    const t = tests.find((x) => x.id === id)!, n = typeof t.ops === "number" ? t.ops : t.ops(Number(ans));
    (speed[row] ??= {})[id] = Math.max(speed[row]?.[id] ?? 0, n / Number(ms));
  }
  for (const t of tests) if (!speed[row]?.[t.id]) throw new Error(`${row}: ${t.id} の結果がありません\n${text.slice(-1500)}`);
};
const runner = makeRunner(false);
const MODES: [string, string, any][] = [["CLatch (O3)", "とても速い", { ...prog, watch: undefined, opt: "O3" }], ["CLatch (O2)", "速い", { ...prog, watch: undefined, opt: "O2" }], ["CLatch (はじめの設定)", "確認用", { ...prog, opt: "O0" }]].filter((m) => !process.env.MODE || m[0].includes(process.env.MODE)) as any;
{ // 手で書いた C++ と、答えが同じかを確かめる。速さは下に出すだけ
  const src = join(dir, "hand.cpp"), exe = join(dir, "hand.exe");
  writeFileSync(src, hand);
  execFileSync("g++", ["-std=c++20", "-O2", "-static", "-o", exe, src]);
  take("手書き (O2)", execFileSync(exe, { encoding: "utf8" }));
}
for (const [row, , req] of MODES) {
  await runner.warm(req);
  await pchReady();
  let text = "";
  await new Promise<void>((done, bad) => { runner.build(req, (t: string, d: string) => { if (t === "stdout" || t === "stderr") text += d; else if (t === "exit") done(); }).then((r: any) => { if (!r.ok) bad(new Error(`${row}: ビルドに失敗 ${r.log.slice(0, 3000)}`)); else if (req.watch && !r.watch) bad(new Error("値を見る仕掛けが、入っていません")); }); });
  take(row, text);
}
site.names.forEach((n, i) => { speed[n] = Object.fromEntries(Object.entries(site.tests).map(([k, v]) => [k, num(v[i])])); });

const all = ["手書き (O2)", ...MODES.map((m) => m[0]), ...site.names]; // MODE=はじめ なら、CLatch ははじめの設定だけを測る
if (process.env.CPPF) writeFileSync(process.env.CPPF, prog.fast ?? prog.cpp); // こちらは O2 と O3 のもの
if (process.env.CPP) writeFileSync(process.env.CPP, prog.watch!); // CPP=ファイル なら、測った C++ (はじめの設定) を書き出す
for (const t of tests) console.log(`${t.id.padEnd(16)} ${all.map((r) => short(speed[r][t.id]).padStart(6)).join(" ")}  答え ${answers[t.id]}`);
if (process.env.CASE || process.env.MODE) process.exit(0);
const rows: [string, string][] = [...MODES.map(([n, m]) => [n, m] as [string, string]), ...site.names.map((n) => [n, "公開されている数字"] as [string, string])];
const one = (row: string, t: Test) => speed[row][t.id];
const score = (row: string, g: typeof GROUPS[number]) => geo(g.tests.map((t) => one(row, t)));
const total = (row: string, gs = GROUPS) => geo(gs.map((g) => score(row, g)), gs.map((g) => g.weight));
const table = (heads: [string, string][], cols: ((row: string) => number)[]) => `<div class="wrap"><table><thead><tr><th class="l">種類</th>${heads.map(([a, b]) => `<th>${a}<small>${b}</small></th>`).join("")}</tr></thead><tbody>${rows.map(([r, note]) => `<tr><th class="l">${r}<small>${note}</small></th>${cols.map((c) => cell(c(r), rows.map(([x]) => c(x)))).join("")}</tr>`).join("")}</tbody></table></div>`;
const rest = GROUPS.slice(2);
const both = (f: (row: string) => number) => ({ clatch: MODES.map(([r]) => f(r)), rival: site.names.map(f) }); // グラフに渡す形
const graph = chart({ modes: MODES.map(([n, note]) => ({ name: n.replace(/^CLatch \((.*)\)$/, (_, x) => x.startsWith("O") ? `${note} (${x})` : x), note })), rivals: site.names, main: "xyo-cpp",
  totals: [{ name: "全部", ...both((r) => total(r)) }, { name: "くり返しと変数を除く", ...both((r) => total(r, rest)) }], groups: GROUPS.map((g) => ({ name: g.name, tests: g.tests.map((t) => ({ name: t.name, what: t.what, ...both((r) => one(r, t)) })) })) });
const html = page("CLatch と Scratch の仲間の速さ", `
<p>数字は、1 ミリ秒にできる回数 (大きいほど速い。k = 千、M = 100 万、G = 10 億)。<br>CLatch: ${new Date().toLocaleString("sv-SE").slice(0, 16)} に ${cpus()[0].model.trim()} で測った。ほか: <a href="${site.source}">ScratchBench</a> の ${site.date} の数字 (${site.cpu}。${site.note})。</p>
${graph}
<h2 style="font-size:18px;margin-top:44px">数字の表</h2>
<p>色は、その列でいちばん高い数字を 100% とした割合: 0%${legend}100%。3 位までに印を付けた。</p>
${table([["総合", "全部"], ["総合", "くり返しと変数を除く"], ...GROUPS.map((g) => [g.name, `×${g.weight}`] as [string, string])], [(r) => total(r), (r) => total(r, rest), ...GROUPS.map((g) => (r: string) => score(r, g))])}
<p style="margin-top:10px">目安の比べ方。向こうのブロックの中身は公開されていないので、テストの説明から作り直した。大きさが書かれていないものは推測。PC もちがう (向こうのほうが新しい)。<br>${process.env.KEEP ? "CLatch は、くり返しを消せないようにして、本当に回した速さ。" : "CLatch も相手も、くり返しを回さずに答えを出してよい、同じ条件。"}Scheduler (メッセージ・クローン・同時に動くスクリプト) は、CLatch にない仕組みなので入っていない。</p>
${GROUPS.map((g) => `<h2>${g.name}</h2>${table(g.tests.map((t) => [t.name, t.what]), g.tests.map((t) => (r: string) => one(r, t)))}`).join("")}`);
const to = process.argv[2] ?? "bench/scratch.html";
writeFileSync(to, html);
for (const r of all) console.log(`${r.padEnd(20)} ${GROUPS.map((g) => short(score(r, g))).join(" | ")} | 総合 ${short(total(r))} | くり返しと変数を除く ${short(total(r, rest))}`);
console.log(`表: ${to}`);
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
