// 実行中の速さを測る。同じ計算を、CLatch が作った C++ と、手で書いた C++ (同じ -O) で比べる。後半は、ゲームの画面の 1 枚にかかる時間。
// 実行: node bench/run.ts [結果を書くファイル.json] (g++ と SDL3 が必要。後半は、ゲームの窓が何回か開く)
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dir, lastError, makeRunner, pchReady, program } from "./kit.ts";
import type { B } from "./kit.ts";
import type { Blk } from "../editor/core/model.ts";

process.env.SDL_WINDOW_ACTIVATE_WHEN_SHOWN = "0"; // 測っている間、使っている人の窓からキー入力を取らない
const out: Record<string, Record<string, number>> = {}, only = process.env.ONLY ?? "";
const note = (what: string, at: string, v: number) => { (out[what] ??= {})[at] = Math.round(v * 100) / 100; console.log(`${what} [${at}] ${v.toFixed(2)}`); };
const runner = makeRunner(false);
const runs = async (req: any, times = req.watch ? 1 : 4): Promise<number> => { // 出てきた「時間 12.3」の、いちばん速い値 (ms)
  await runner.warm(req); // ふだんと同じように、先に作った部品 (pch.cjs) を使った形で測る
  await pchReady();
  const v: number[] = [];
  for (let i = 0; i < times; i++) {
    let text = "", err = "", code: unknown;
    await new Promise<void>((done, bad) => { runner.build(req, (t: string, d: string) => { if (t === "stdout") text += d; else if (t === "stderr") err += d; else if (t === "exit") { code = d; done(); } }).then((r: any) => { if (req.watch && r.ok && !r.watch) bad(new Error("値を見る仕掛けが、入っていません")); else if (!r.ok) bad(new Error(`ビルドに失敗: ${JSON.stringify(r).slice(0, 1500)} ${lastError()}`)); }); });
    const m = /時間 ([\d.e+-]+)/.exec(text);
    if (!m) throw new Error(`時間が出ていません (終了コード ${code}。0 なら、窓を閉じたとき): ${text.slice(0, 300)} ${err.slice(0, 600)}`);
    v.push(Number(m[1]));
    if (/答え/.test(text)) answers.add(/答え (.*)/.exec(text)![1].trim());
  }
  return Math.min(...v); // 計算は、じゃまが入らなかった回の時間で比べる
};
let answers = new Set<string>();
const START = "auto t0_ = std::chrono::steady_clock::now();", END = 'std::cout << "時間 " << std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0_).count() << std::endl;';
const MODES: [string, (p: any) => any][] = [["確認用 (はじめの設定)", (p) => ({ ...p, opt: "O0" })], ["確認用・値を見ない", (p) => ({ ...p, watch: undefined, opt: "O0" })], ["速い (O2)", (p) => ({ ...p, watch: undefined, opt: "O2" })], ["とても速い (O3)", (p) => ({ ...p, watch: undefined, opt: "O3" })]];

// ---- 計算 ---- [名前, main の中, main の外 (関数), クラス]
const CASES: [string, string, [string, string, string, string][]?, [string, [string, string, string][]]?][] = [
  ["小数の計算", "int hit = 0; for (int y = 0; y < 500; y++) { for (int x = 0; x < 500; x++) { double a = 0; double b = 0; int n = 0; while (n < 100 && a * a + b * b < 4) { double t = a * a - b * b + x / 80.0 - 1.5; b = 2 * a * b + y / 80.0 - 1; a = t; n++; } hit += n; } } cout << \"答え \" << hit << endl;"],
  ["整数の計算と if", "long long s = 0; for (int i = 1; i <= 50000000; i++) { if (i % 3 == 0) { s += i; } else if (i % 5 == 0) { s -= i; } else { s ^= i; } } cout << \"答え \" << s << endl;"],
  ["リストの読み書き (素数)", "int n = 8000000; vector<int> p(n + 1, 1); int c = 0; for (int i = 2; i <= n; i++) { if (p[i] == 1) { c++; for (long long j = (long long)i * i; j <= n; j += i) { p[j] = 0; } } } cout << \"答え \" << c << endl;"],
  ["2次元リスト (行列)", "int n = 300; vector<vector<double>> a(n, vector<double>(n, 1.5)); vector<vector<double>> b(n, vector<double>(n, 0.5)); vector<vector<double>> c(n, vector<double>(n, 0)); for (int i = 0; i < n; i++) { for (int j = 0; j < n; j++) { for (int k = 0; k < n; k++) { c[i][j] += a[i][k] * b[k][j]; } } } cout << \"答え \" << c[5][7] << endl;"],
  ["関数を呼ぶ (再帰)", "cout << \"答え \" << fib(35) << endl;", [["int", "fib", "int n", "if (n < 2) { return n; } return fib(n - 1) + fib(n - 2);"]]],
  ["クラスのリストを動かす", "vector<Mob> v(1000); for (int f = 0; f < 20000; f++) { for (auto& m : v) { m.x += m.vx; if (m.x > 640 || m.x < 0) { m.vx = -m.vx; m.hp++; } } } int s = 0; for (auto& m : v) { s += m.hp; } cout << \"答え \" << s << endl;", undefined, ["Mob", [["double", "x", "10"], ["double", "vx", "3.5"], ["int", "hp", "3"]]]],
  ["文字をつなぐ", "string s = \"\"; for (int i = 0; i < 3000000; i++) { s += to_string(i % 100); if (s.size() > 1000) { s = \"\"; } } cout << \"答え \" << s.size() << endl;"],
  ["辞書 (map)", "map<int, int> m; for (int i = 0; i < 2000000; i++) { m[i * 7 % 5003] += i % 10; } cout << \"答え \" << m[42] << endl;"],
  ["並べかえ (sort)", "vector<int> v; int r = 1; for (int i = 0; i < 1500000; i++) { r = (r * 73 + 41) % 1000003; v.push_back(r); } sort(v.begin(), v.end()); cout << \"答え \" << v[1000] << endl;"],
];
if (!only || only.includes("calc")) for (const [name, main, funcs = [], cls] of CASES) {
  if (process.env.CASE && !name.includes(process.env.CASE)) continue;
  const hand = `#include <bits/stdc++.h>\nusing namespace std;\n${cls ? `struct ${cls[0]} { ${cls[1].map(([t, n, v]) => `${t} ${n} = ${v};`).join(" ")} };\n` : ""}${funcs.map(([r, n, p, b]) => `${r} ${n}(${p}) { ${b} }\n`).join("")}int main() { ${START} ${main} ${END} }\n`;
  const p = program((b, top) => {
    if (cls) top(b("struct_def", { name: cls[0] }, cls[1].map(([type, n, value]) => b("decl", { type, name: n, value }))));
    for (const [ret, n, params, body] of funcs) top(b("func_def", { ret, name: n, params }), b("cpp_line", { line: body }));
    top(b("main"), b("raw_cpp", { code: START }), b("cpp_line", { line: main }), b("raw_cpp", { code: END }));
  });
  answers = new Set();
  const src = join(dir, "hand.cpp"), exe = join(dir, "hand.exe");
  writeFileSync(src, hand);
  if (!process.env.MODE)
  for (const opt of ["O0", "O2"]) {
    execFileSync("g++", ["-std=c++20", `-${opt}`, "-static", "-o", exe, src]);
    const v: number[] = [];
    for (let i = 0; i < 4; i++) { const t = execFileSync(exe, { encoding: "utf8" }); v.push(Number(/時間 ([\d.e+-]+)/.exec(t)![1])); answers.add(/答え (.*)/.exec(t)![1].trim()); }
    note(`手で書いた C++ (${opt})`, name, Math.min(...v));
  }
  for (const [mode, f] of MODES) if (mode.includes(process.env.MODE ?? "")) note(mode, name, await runs(f(p)));
  if (answers.size !== 1) throw new Error(`${name}: 答えがちがう ${[...answers].join(" / ")}`);
}

// ---- 手分け (CPU for / GPU for) ----
if (!only || only.includes("par")) for (const [mode, f] of [MODES[0], MODES[2]]) for (const [what, def] of [["ふつうの for", "for"], ["CPU for", "cpu_for"], ["GPU for", "gpu_for"]]) {
  const p = program((b, top) => top(b("main"), b("cpp_line", { line: "vector<double> a(400000, 1.0);" }), b("raw_cpp", { code: START }), b(def, { cond: "i < 400000" }, [b("cpp_line", { line: "double t = i * 0.001; for (int k = 0; k < 20; k++) { t = sin(t) * 1.5 + cos(t * 0.5); } a[i] = t;" })]), b("raw_cpp", { code: END }), b("cpp_line", { line: "cout << \"答え \" << (int)(a[777] * 1000) << endl;" })));
  note(`${what} (${mode})`, "重い計算 40万回", await runs({ ...f(p), gpuGl: true }, 3));
}

// ---- 画面 ---- 60 枚分を捨ててから、200 枚にかかった時間。1 秒 60 回の上限はなくす
const png = "data:image/png;base64," + "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFUlEQVR4nGP4z8DwHx9mGBkKKGQYAABTkl+hq8GZJQAAAABJRU5ErkJggg==";
const DRAW: [string, string, string?][] = [
  ["何もかかない", ""],
  ["四角 2,000個", "for (int i = 0; i < 2000; i++) { fill_rect(i * 7 % 640, (i * 13 + f) % 480, 20, 20, 0x3366FFFF); }"],
  ["丸 2,000個", "for (int i = 0; i < 2000; i++) { fill_circle(i * 7 % 640, (i * 13 + f) % 480, 10, 0xFF3366FF); }"],
  ["線 2,000本", "for (int i = 0; i < 2000; i++) { draw_line(i * 7 % 640, 0, (i * 13 + f) % 640, 480, 2, 0x33AA66FF); }"],
  ["文字 200個", "for (int i = 0; i < 200; i++) { draw_text(\"SCORE \" + to_string(i + f), i * 37 % 560, i * 23 % 460, 16, 0x000000FF); }"],
  ["1px の四角 1万個", "for (int i = 0; i < 10000; i++) { fill_rect(i % 640, i / 640, 1, 1, ((i + f) * 256) | 255); }"],
  ["1px の四角 10万個", "for (int i = 0; i < 100000; i++) { fill_rect(i % 640, i / 640, 1, 1, ((i + f) * 256) | 255); }"],
  ["1px の四角で全部うめる (307,200個)", "for (int y = 0; y < 480; y++) { for (int x = 0; x < 640; x++) { fill_rect(x, y, 1, 1, ((y * 640 + x + f) * 256) | 255); } }"],
  ["点を全部ぬる (640x480)", "for (int i = 0; i < 640 * 480; i++) { px[i] = (i + f) * 256 + 255; } put_pixels(px);", "vector<unsigned int> px(640 * 480, 255);"],
];
if (!only || only.includes("draw")) for (const [name, body, before] of DRAW) {
  if (process.env.CASE && !name.includes(process.env.CASE)) continue;
  const p = program((b, top) => top(b("main"), ...(before ? [b("cpp_line", { line: before })] : []), b("raw_cpp", { code: "auto t0_ = std::chrono::steady_clock::now();" }),
    b("for", { name: "f", cond: "f < 260", step: "f++" }, [b("raw_cpp", { code: "if (f == 60) t0_ = std::chrono::steady_clock::now();" }), b("clear_all"), ...(body ? [b("cpp_line", { line: body })] : []), b("wait_frame")]), b("raw_cpp", { code: `${END} std::exit(0);` })));
  for (const [mode, f] of [MODES[0], MODES[1], MODES[2]]) note(mode, name, (await runs({ ...f(p), turbo: true }, name.includes("うめる") ? 1 : 2)) / 200);
}
await pchReady();
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(out, null, 1));
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
