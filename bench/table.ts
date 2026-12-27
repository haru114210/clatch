// 分野ごとに「1 秒に何回できるか」を測って、1 枚の表 (HTML) にする。CLatch が作った C++ と、手で書いた C++ に、まったく同じ文を入れて比べる。
// 実行: node bench/table.ts [出す表.html] (g++ が必要。約 2 分)。測っている間は、ほかの重いことをしない
// 分野の点は、中のテストの「1 秒の回数」の幾何平均 (かけ合わせて、個数で根を取る)。総合は、分野の点の、重み付きの幾何平均 (「待つ」は入れない)
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { dir, makeRunner, pchReady, program } from "./kit.ts";
import { cell, geo, page, short, legend } from "./page.ts";

type Test = { id: string; name: string; what: string; body: string; ops: number | ((answer: number) => number) }; // what: 何を 1 回と数えるか。ops: 全部で何回か (答えから決まるものもある)
type Group = { name: string; weight: number; tests: Test[] };
// seed はいつも 0。ただし g++ には分からないようにしてあるので、計算を先に済ませて消してしまうことがない
const RND = "r ^= r << 13; r ^= r >> 17; r ^= r << 5;"; // 前の値から次を作るので、くり返しを飛ばせない
const GROUPS: Group[] = [
  { name: "くり返しと if", weight: 1, tests: [
    { id: "branch", name: "if で分ける", what: "くり返し 1 回", ops: 2e7, body: `unsigned int r = 1 + seed; long long s = 0; for (int i = 0; i < 20000000; i++) { ${RND} if (r % 3 == 0) { s += i; } else if (r % 5 == 0) { s -= i; } else { s ^= i; } } return s;` },
    { id: "collatz", name: "while (コラッツ)", what: "while 1 回", ops: (a) => a, body: "long long c = 0; for (int i = 1; i <= 200000; i++) { long long n = i + seed; while (n != 1) { if (n % 2 == 0) { n = n / 2; } else { n = n * 3 + 1; } c++; } } return c;" },
  ] },
  { name: "変数", weight: 1, tests: [
    { id: "assign", name: "変数に入れる", what: "代入 1 回", ops: 3 * 5e7, body: "unsigned int a = 1 + seed; unsigned int b = 2; unsigned int c = 0; for (int i = 0; i < 50000000; i++) { c = a + b; a = b ^ i; b = c; } return a + b;" },
    { id: "field", name: "クラスの中の変数", what: "代入 1 回", ops: 2 * 5e7, body: "Cell p; p.a = 1 + seed; for (int i = 0; i < 50000000; i++) { p.a = p.a + p.b; p.b = p.b ^ p.a; } return p.a;" },
  ] },
  { name: "計算と比べる", weight: 1, tests: [
    { id: "mandel", name: "小数 (マンデルブロ)", what: "くり返し 1 回", ops: (a) => a, body: "int hit = 0; for (int y = 0; y < 500; y++) { for (int x = 0; x < 500; x++) { double a = seed; double b = 0; int n = 0; while (n < 100 && a * a + b * b < 4) { double t = a * a - b * b + x / 80.0 - 1.5; b = 2 * a * b + y / 80.0 - 1; a = t; n++; } hit += n; } } return hit;" },
    { id: "trig", name: "sin と sqrt", what: "くり返し 1 回", ops: 4e6, body: "double x = 0.5 + seed; for (int i = 0; i < 4000000; i++) { x = sin(x) + sqrt(x * x + 1.0); } return static_cast<long long>(x * 1000);" },
    { id: "minmax", name: "min・max・余り", what: "くり返し 1 回", ops: 3e7, body: "int v = 7 + seed; long long s = 0; for (int i = 1; i <= 30000000; i++) { v = (v * 73 + 41) % 10007; s += max(100, min(v, 5000)); } return s;" },
  ] },
  { name: "文字", weight: 1, tests: [
    { id: "concat", name: "数を文字にしてつなぐ", what: "つなぐ 1 回", ops: 3e6, body: "string s = \"\"; long long n = 0; for (int i = 0; i < 3000000; i++) { s += to_string(i % 100 + seed); if (s.size() > 1000) { n += s.size(); s = \"\"; } } return n + s.size();" },
    { id: "letter", name: "1 文字ずつ見る", what: "1 文字", ops: 1000 * 26 * 800, body: "string s = \"\"; for (int i = 0; i < 1000; i++) { s += \"abcdefghijklmnopqrstuvwxyz\"; } int c = seed; for (int k = 0; k < 800; k++) { for (int i = 0; i < s.size(); i++) { if (s[i] == 'e' || s[i] == 'x') { c += k; s[i] = 'x'; } } } return c;" },
    { id: "cut", name: "切り出して比べる", what: "切り出し 1 回", ops: 5e6, body: "string s = \"the quick brown fox jumps over the lazy dog\"; int c = seed; for (int i = 0; i < 5000000; i++) { string t = s.substr(i % 40, 3); if (t == \"fox\" || t < \"b\") { c++; } } return c;" },
  ] },
  { name: "リスト", weight: 1, tests: [
    { id: "sieve", name: "書きかえる (素数)", what: "書きかえ 1 回", ops: (a) => a, body: "int n = 4000000 + seed; vector<int> p(n + 1, 1); long long c = 0; for (int i = 2; i <= n; i++) { if (p[i] == 1) { for (long long j = static_cast<long long>(i) * i; j <= n; j += i) { p[j] = 0; c++; } } } return c;" },
    { id: "push", name: "足して、ばらばらに読む", what: "足すか読む 1 回", ops: 2 * 2e7, body: `long long s = 0; unsigned int r = 1 + seed; for (int k = 0; k < 200; k++) { vector<int> v; for (int i = 0; i < 100000; i++) { v.push_back(i); } for (int i = 0; i < 100000; i++) { ${RND} s += v[r % 100000]; } } return s;` },
    { id: "insert", name: "途中に入れて消す", what: "入れるか消す 1 回", ops: 2 * 2e5, body: "vector<int> v(10000, 1); for (int i = 0; i < 200000; i++) { v.insert(v.begin() + i % 10000, i + seed); v.erase(v.begin() + i * 7 % 10000); } long long s = 0; for (int x : v) { s += x; } return s;" },
  ] },
  { name: "アルゴリズム", weight: 1.25, tests: [
    { id: "sorting", name: "並べかえ (sort)", what: "1 個", ops: 1e6, body: "vector<int> v; int r = 1 + seed; for (int i = 0; i < 1000000; i++) { r = (r * 73 + 41) % 1000003; v.push_back(r); } sort(v.begin(), v.end()); return v[1000];" },
    { id: "recur", name: "再帰 (フィボナッチ)", what: "関数を呼ぶ 1 回", ops: 7049155, body: "return fib(32 + seed);" }, // fib(n) は 2 * fib(n + 1) - 1 回呼ばれる
    { id: "matrix", name: "行列のかけ算", what: "かけて足す 1 回", ops: 200 ** 3, body: "int n = 200; vector<vector<double>> a(n, vector<double>(n, 1.5)); vector<vector<double>> b(n, vector<double>(n, 0.5 + seed)); vector<vector<double>> c(n, vector<double>(n, 0)); for (int i = 0; i < n; i++) { for (int j = 0; j < n; j++) { for (int k = 0; k < n; k++) { c[i][j] += a[i][k] * b[k][j]; } } } return static_cast<long long>(c[5][7]);" },
    { id: "dict", name: "辞書で数える (map)", what: "1 回数える", ops: 1e6, body: "map<int, int> m; for (int i = 0; i < 1000000; i++) { m[i * 7 % 5003 + seed] += i % 10; } return m[42];" },
  ] },
  { name: "ゲームの中身", weight: 1.5, tests: [
    { id: "life", name: "ライフゲーム", what: "1 マス", ops: 256 * 256 * 40, body: "int w = 256; vector<int> a(w * w, 0); vector<int> b(w * w, 0); int r = 1 + seed; for (int i = 0; i < w * w; i++) { r = (r * 73 + 41) % 10007; a[i] = r % 3 == 0 ? 1 : 0; } for (int g = 0; g < 40; g++) { for (int y = 0; y < w; y++) { for (int x = 0; x < w; x++) { int n = 0; for (int dy = -1; dy <= 1; dy++) { for (int dx = -1; dx <= 1; dx++) { if (dx != 0 || dy != 0) { n += a[(y + dy + w) % w * w + (x + dx + w) % w]; } } } b[y * w + x] = n == 3 || (n == 2 && a[y * w + x] == 1) ? 1 : 0; } } swap(a, b); } int s = 0; for (int x : a) { s += x; } return s;" },
    { id: "hits", name: "敵と弾の当たり判定", what: "1 組", ops: 300 * 300 * 100, body: "vector<Mob> e(300); vector<Mob> t(300); for (int i = 0; i < 300; i++) { e[i].x = i * 37 % 640; e[i].y = i * 91 % 480; e[i].vx = i % 5 - 2; t[i].x = i * 53 % 640; t[i].y = i * 17 % 480 + seed; t[i].vy = -3; } long long c = 0; for (int f = 0; f < 100; f++) { for (auto& m : e) { m.x += m.vx; if (m.x < 0 || m.x > 640) { m.vx = -m.vx; } } for (auto& m : t) { m.y += m.vy; if (m.y < 0) { m.y = 480; } } for (auto& m : e) { for (auto& b : t) { double dx = m.x - b.x; double dy = m.y - b.y; if (dx * dx + dy * dy < 200) { c++; m.hp--; } } } } return c;" },
    { id: "nbody", name: "引き合う星", what: "1 組", ops: 100 * 100 * 300, body: "vector<Mob> v(100); for (int i = 0; i < 100; i++) { v[i].x = i * 37 % 101; v[i].y = i * 53 % 97 + seed; } for (int f = 0; f < 300; f++) { for (auto& a : v) { double fx = 0; double fy = 0; for (auto& b : v) { double dx = b.x - a.x; double dy = b.y - a.y; double d = dx * dx + dy * dy + 1.0; double k = 1.0 / (d * sqrt(d)); fx += dx * k; fy += dy * k; } a.vx += fx * 0.01; a.vy += fy * 0.01; } for (auto& a : v) { a.x += a.vx; a.y += a.vy; } } return static_cast<long long>(v[7].x * 1000);" },
  ] },
  { name: "待つ (フレーム)", weight: 1.25, tests: [ // 窓は出さない。手で書いた C++ には、同じ仕組みがない
    { id: "wait", name: "次のフレームまで待つ", what: "待って戻る 1 回", ops: 1e6, body: "" },
    { id: "waitfn", name: "待つ関数を呼ぶ", what: "待って戻る 1 回", ops: 1e6, body: "" },
  ] },
];
const FIB = "if (n < 2) { return n; } return fib(n - 1) + fib(n - 2);";
const CLASSES: [string, [string, string, string][]][] = [["Cell", [["unsigned int", "a", "1"], ["unsigned int", "b", "1"]]], ["Mob", [["double", "x", "0"], ["double", "y", "0"], ["double", "vx", "0"], ["double", "vy", "0"], ["int", "hp", "3"]]]];
const plain = GROUPS.filter((g) => g.weight && g.tests[0].body).flatMap((g) => g.tests);

const NOW = "std::chrono::steady_clock::now()";
const START = "asm volatile(\"\" : \"+g\"(seed) : : \"memory\"); auto t0_ = " + NOW + ";"; // asm: ここで seed が変わったかもしれない、と g++ に思わせる
const end = (id: string) => `asm volatile("" : : "g"(r) : "memory"); std::cout << "結果 ${id} " << std::chrono::duration<double, std::milli>(${NOW} - t0_).count() << " " << r << std::endl;`;
const TIMES = 3; // 1 周の中で、同じテストを何回動かすか

// ---- 同じ文を、手で書いた C++ と、CLatch のブロックに入れる ----
const hand = `#include <bits/stdc++.h>\nusing namespace std;\n${CLASSES.map(([n, f]) => `struct ${n} { ${f.map(([t, x, v]) => `${t} ${x} = ${v};`).join(" ")} };`).join("\n")}\nint fib(int n) { ${FIB} }\n`
  + plain.map((t) => `long long ${t.id}(int seed) { ${t.body} }\n`).join("")
  + `int main() { int seed = 0; long long r = 0; for (int k = 0; k < ${TIMES}; k++) {\n${plain.map((t) => `{ ${START} r = ${t.id}(seed); ${end(t.id)} }\n`).join("")}} }\n`;
const calc = program((b, top) => {
  for (const [n, f] of CLASSES) top(b("struct_def", { name: n }, f.map(([type, name, value]) => b("decl", { type, name, value }))));
  top(b("func_def", { ret: "int", name: "fib", params: "int n" }), b("cpp_line", { line: FIB }));
  for (const t of plain) top(b("func_def", { ret: "long long", name: t.id, params: "int seed" }), b("cpp_line", { line: t.body }));
  top(b("main"), b("cpp_line", { line: "int seed = 0; long long r = 0;" }), b("for", { name: "k", cond: `k < ${TIMES}`, step: "k++" },
    plain.map((t) => b("scope", {}, [b("raw_cpp", { code: START }), b("cpp_line", { line: `r = ${t.id}(seed);` }), b("raw_cpp", { code: end(t.id) })]))));
});
const wait = program((b, top) => {
  top(b("func_def", { ret: "void", name: "nap", params: "" }), b("wait_frame"));
  top(b("main"), b("cpp_line", { line: "int seed = 0; long long r = 0;" }), b("for", { name: "k", cond: `k < ${TIMES}`, step: "k++" }, [["wait", b("wait_frame")], ["waitfn", b("cpp_line", { line: "nap();" })]].map(([id, blk]: any) =>
    b("scope", {}, [b("raw_cpp", { code: START }), b("for", { name: "i", cond: "i < 1000000", step: "i++" }, [blk, b("cpp_line", { line: "r += i & 3;" })]), b("raw_cpp", { code: end(id) })]))));
});

// ---- 測る ----
const runner = makeRunner(false);
const best: Record<string, Record<string, number>> = {}, answers: Record<string, string> = {}; // best[行][テスト] = いちばん速い回の時間 (ms)
const take = (row: string, text: string, want: Test[]) => {
  const seen = new Set<string>();
  for (const [, id, ms, ans] of text.matchAll(/結果 (\S+) (\S+) (\S+)/g)) {
    seen.add(id);
    const a = id.startsWith("wait") ? id : ans; // 待つテストの r は、足し続けるだけ
    if ((answers[id] ??= a) !== a) throw new Error(`${id}: 答えがちがう ${answers[id]} / ${a} (${row})`);
    const at = (best[row] ??= {});
    at[id] = Math.min(at[id] ?? Infinity, Number(ms));
  }
  for (const t of want) if (!seen.has(t.id)) throw new Error(`${row}: ${t.id} の結果がありません\n${text.slice(-800)}`);
};
const run = async (row: string, req: any, want: Test[]) => {
  await runner.warm(req);
  await pchReady();
  let text = "";
  await new Promise<void>((done, bad) => { runner.build(req, (t: string, d: string) => { if (t === "stdout" || t === "stderr") text += d; else if (t === "exit") done(); }).then((r: any) => { if (!r.ok) bad(new Error(`${row}: ビルドに失敗 ${r.log.slice(0, 2000)}`)); else if (req.watch && !r.watch) bad(new Error("値を見る仕掛けが、入っていません")); }); });
  take(row, text, want);
};
const waits = GROUPS.at(-1)!.tests;
const MODES: [string, string, (p: any) => any][] = [
  ["CLatch (O3)", "とても速い", (p) => ({ ...p, watch: undefined, opt: "O3" })],
  ["CLatch (O2)", "速い", (p) => ({ ...p, watch: undefined, opt: "O2" })],
  ["CLatch (はじめの設定)", "確認用。値を見る仕掛けと、まちがいの見張りつき", (p) => ({ ...p, opt: "O0" })],
];
const HANDS: [string, string, string][] = [["手で書いた C++ (O2)", "g++ -O2", "O2"], ["手で書いた C++ (O0)", "g++ -O0", "O0"]];
const src = join(dir, "hand.cpp");
writeFileSync(src, hand);
for (const [, , o] of HANDS) execFileSync("g++", ["-std=c++20", `-${o}`, "-static", "-o", join(dir, `${o}.exe`), src]);
for (let round = 0; round < 2; round++) { // 2 周して、速いほうを使う (PC が熱くなって遅くなった分を、1 つの行だけが受けないように)
  for (const [row, , o] of HANDS) take(row, execFileSync(join(dir, `${o}.exe`), { encoding: "utf8" }), plain);
  for (const [row, , f] of MODES) { await run(row, f(calc), plain); await run(row, f(wait), waits); }
  console.log(`${round + 1} / 2 周`);
}

// ---- まとめる ----
const BASE = HANDS[0][0], rows = [...MODES, ...HANDS].map(([name, note]) => ({ name, note }));
const perSec = (row: string, t: Test): number | undefined => { const ms = best[row]?.[t.id]; return ms === undefined ? undefined : (typeof t.ops === "number" ? t.ops : t.ops(Number(answers[t.id]))) / (ms / 1000); };
const score = (row: string, g: Group) => { const v = g.tests.map((t) => perSec(row, t)); return v.includes(undefined) ? undefined : geo(v as number[]); };
const common = GROUPS.filter((g) => score(BASE, g) !== undefined);
const total = (row: string) => geo(common.map((g) => score(row, g)!), common.map((g) => g.weight));
const table = (heads: string, cols: ((row: string) => number | undefined)[], withTotal: boolean) => `<div class="wrap"><table><thead><tr><th class="l">種類</th>${heads}${withTotal ? "<th>総合<small>「待つ」を除く</small></th>" : ""}</tr></thead><tbody>${rows.map((r) =>
  `<tr><th class="l">${r.name}<small>${r.note}</small></th>${cols.map((c) => cell(c(r.name), rows.map((x) => c(x.name)))).join("")}${withTotal ? cell(total(r.name), rows.map((x) => total(x.name))) : ""}</tr>`).join("")}</tbody></table></div>`;
const date = new Date().toLocaleDateString("sv-SE");
const html = page("CLatch のベンチマーク", `<p>数字は、1 秒にできる回数 (大きいほど速い。k = 千、M = 100 万、G = 10 億)。色は、その列でいちばん高い数字を 100% とした割合: 0%${legend}100%。3 位までに印を付けた。${date} / ${cpus()[0].model.trim()} / ${execFileSync("g++", ["--version"], { encoding: "utf8" }).split("\n")[0].replace(/\(.*\)/, "").replace(/\s+/g, " ").trim()}</p>
${table(GROUPS.map((g) => `<th>${g.name}<small>×${g.weight}</small></th>`).join(""), GROUPS.map((g) => (row: string) => score(row, g)), true)}
<p style="margin-top:10px">「待つ」は CLatch だけの仕組みなので、手で書いた C++ にはなく、総合にも入れていない。窓は出さずに測った。テストの中身がちがうので、ほかのベンチマークの数字とは比べられない。</p>
${GROUPS.map((g) => `<h2>${g.name}</h2>${table(g.tests.map((t) => `<th>${t.name}<small>${t.what}</small></th>`).join(""), g.tests.map((t) => (row: string) => perSec(row, t)), false)}`).join("")}`);
const to = process.argv[2] ?? "bench/table.html";
writeFileSync(to, html);
for (const r of rows) console.log(`${r.name.padEnd(20)} ${GROUPS.map((g) => { const v = score(r.name, g); return v === undefined ? "—" : short(v); }).join(" | ")} | 総合 ${short(total(r.name))}`);
for (const t of GROUPS.flatMap((g) => g.tests)) console.log(`  ${t.id.padEnd(9)} ${rows.map((r) => (best[r.name]?.[t.id] ?? NaN).toFixed(1)).join(" / ")} ms  答え ${answers[t.id]}`);
console.log(`表: ${to}`);
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
