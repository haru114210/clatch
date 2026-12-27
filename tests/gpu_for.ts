// CPU for と GPU for のテスト。同じ計算を両方でさせて答えを比べ、GPU で計算できない形では理由が出ることを確かめる。
// 実行: node tests/gpu_for.ts (g++ と SDL3 が必要)。OpenGL 4.3 が使えない PC では、GPU で動かす分だけ飛ばす。CPP=1 で C++ も出す
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { toCpp } from "../src/build.ts";
import { convertWorkspace } from "../editor/core/convert.ts";
import { DEFS } from "../editor/core/defs.ts";
import { createBlock, newWorkspace } from "../editor/core/edit.ts";

let good = 0, n = 0;
const ok = (name: string, cond: boolean, detail = "") => { n++; if (cond) good++; else console.log(`NG  ${name} ${detail}`); };
function make(build: (b: any) => any[]): { cpp: string; error: string } {
  const ws = newWorkspace();
  const b = (def: string, args: Record<string, string> = {}, ...bodies: any[][]) => {
    const x = createBlock(ws, DEFS, def);
    for (const [k, v] of Object.entries(args)) x.args[k] = { lit: v };
    bodies.forEach((l, i) => { x.bodies![`body${i}`] = l; });
    return x;
  };
  ws.scripts.push({ id: "s", x: 0, y: 0, blocks: [b("main"), ...build(b)] } as any);
  const c = convertWorkspace(ws, DEFS);
  if (c.diags.length) return { cpp: "", error: c.diags.map((d) => d.msg).join(" | ") };
  const r = toCpp(c.text);
  return r.ok ? { cpp: r.cpp, error: "" } : { cpp: "", error: r.errors.join(" | ") };
}
// 中身を読んで exe にして動かす
const dir = join(tmpdir(), "clatch-gpu-test"), runtime = fileURLToPath(new URL("../runtime", import.meta.url));
mkdirSync(dir, { recursive: true });
// Windows のほかでは、エディタと同じように SDL3 を探す (同梱したもの → パソコンに入っているもの)
const { createSdlFinder } = createRequire(import.meta.url)("../toolcheck.cjs");
const sdl: { flags: string[]; libs: string[] } = (process.platform !== "win32" && await createSdlFinder({ execFile, exists: async (p: string) => existsSync(p), dir: fileURLToPath(new URL("../vendor/sdl3-linux-x64", import.meta.url)) })()) || { flags: [], libs: ["-lSDL3"] };
function run(name: string, cpp: string, flags: string[]) {
  const src = join(dir, `${name}.cpp`), exe = join(dir, `${name}.exe`);
  writeFileSync(src, cpp);
  const g = spawnSync("g++", ["-std=c++20", "-O0", "-Wall", ...flags, ...(flags.includes("-DRT_SDL3") ? sdl.flags : []), "-I", runtime, "-o", exe, src, ...(flags.includes("-DRT_SDL3") ? sdl.libs : process.platform === "win32" ? ["-static"] : ["-pthread"])], { encoding: "utf8" });
  if (g.status !== 0) return { out: "", err: g.stderr.split("\n").filter((l) => /error/.test(l)).slice(0, 5).join("\n"), code: -99 };
  const x = spawnSync(exe, ["3"], { encoding: "utf8", timeout: 15000 });
  return { out: x.stdout, err: x.stderr, code: x.status };
}
const GPU = ["-DRT_SDL3", "-DRT_GPU_GL"];

// ---- 1. GPU で動く形。a・c は double、f は float、m は int、u は unsigned int のリスト (2000 個) ----
const same: [string, string][] = [
  ["外の変数を読む", "a[i] = k * i + w;"],
  ["外の定数と bool", "a[i] = on ? W : 0;"],
  ["リストの大きさ", "a[i] = a.size() - i;"],
  ["C の書き方の型変換", "m[i] = (int)(a[i] * 3.7);"],
  ["static_cast", "m[i] = static_cast<int>(a[i] * -3.7); a[i] = static_cast<double>(m[i]) / 2;"],
  ["整数に小数を入れる", "m[i] = a[i] * 2.5;"],
  ["整数への小数の +=", "m[i] += 1.7;"],
  ["float のリスト", "f[i] = f[i] * 1.5f + 0.25f;"],
  ["float の変数", "float q = f[i] / 3.0f; f[i] = q * q;"],
  ["float と double を混ぜる", "f[i] = f[i] * 0.1 + a[i];"],
  ["float の関数", "f[i] = sqrt(f[i]) + fabs(f[i] - 3.0f);"],
  ["unsigned", "u[i] = u[i] * 2654435761u ^ (u[i] >> 3);"],
  ["色を作る", "u[i] = rgba(i % 256, (i / 8) % 256, 128, 255);"],
  ["負の数の割り算と余り", "m[i] = (i - 1000) / 7 * 100 + (i - 1000) % 7;"],
  ["整数の計算があふれる", "m[i] = i * 123456789;"],
  ["ビットの計算", "m[i] = (i << 3 | 5) & ~2 ^ (i >> 1);"],
  ["min と max", "a[i] = min(a[i], 5.0) + max(i, 700);"],
  ["min に3つ", "a[i] = min({a[i], 7.0, 900.0 - i});"],
  ["clamp と abs", "a[i] = clamp(a[i], 2.0, 9.0) + abs(i - 1000) + abs(a[i] - 50);"],
  ["四捨五入", "a[i] = round((i - 1000) * 0.5) + floor(-a[i]) + ceil(a[i]) + trunc(-a[i]);"],
  ["三角関数", "a[i] = sin(i * 0.01) + cos(i * 0.02) * tan(i * 0.0005);"],
  ["三角関数 (大きい角度)", "a[i] = sin(i * 37.7 - 30000) + cos(-i * 91.3);"],
  ["float の三角関数", "f[i] = sin(f[i] * 0.01f) * 10;"],
  ["float の三角関数 (大きい角度と負の角度)", "f[i] = sin(i * 1.9f - 1900.0f) + cos((i - 1000) * 37.0f) * 2;"],
  ["逆三角関数 (float)", "f[i] = asin(i / 2000.0f) + acos(i / -2000.0f) + atan(f[i]) + atan2(1000.0f - i, i - 500.0f);"],
  ["逆三角関数", "a[i] = asin(i / 2000.0) + acos(i / 2000.0) + atan(a[i]) + atan2(i - 1000, i - 500);"],
  ["指数と対数", "a[i] = exp(i * 0.001) + log(i + 1.0) + log2(i + 1.0) + log10(i + 1.0);"],
  ["pow (負の数も)", "a[i] = pow(i - 1000, 2) + pow(i - 1000, 3) * 0.001 + pow(-1.01, i % 50) + pow(a[i] + 1, 0.5);"],
  ["hypot と fmod と lerp", "a[i] = hypot(i, 3.0) + fmod(i - 1000.5, 7.0) + lerp(1.0, 9.0, i / 2000.0);"],
  ["度とラジアン", "a[i] = to_rad(i) + to_deg(i * 0.001);"],
  ["if と else if", "if (i % 3 == 0) { a[i] = 1; } else if (a[i] > 40 && i > 10) { a[i] = 2; } else { a[i] = 3; }"],
  ["空の if と else", "if (i > 5) { } else { a[i] = 4; }"],
  ["二重ループ", "double s = 0; for (int j = 0; j < 20; j++) { s += c[(i + j) % 2000] * j; } a[i] = s;"],
  ["三重ループと continue", "int s = 0; for (int y = 0; y < 5; y++) { for (int x = 5; x > 0; x -= 2) { if (x == 3) { continue; } s += x * y + i; } } m[i] = s;"],
  ["中の for に変数が2つ", "int s = 0; for (int p = 0, q = 9; p < q; p++, q--) { s += p * q; } m[i] = s + i;"],
  ["break (マンデルブロ)", "double zx = 0; double zy = 0; int t = 0; for (int j = 0; j < 50; j++) { double nx = zx * zx - zy * zy + i * 0.001 - 1.5; zy = 2 * zx * zy + 0.1; zx = nx; if (zx * zx + zy * zy > 4) { break; } t++; } m[i] = t;"],
  ["continue (この番号を終わりにする)", "if (i % 3 == 0) { continue; } a[i] = i; for (int j = 0; j < 4; j++) { if (j == 1) { continue; } if (i % 5 == 0) { break; } m[i] = m[i] + j; } if (i % 2 == 0) { continue; } a[i] = -1;"],
  ["グリッドの端をとばす", "int x = i % 50; int y = i / 50; if (x == 0 || x == 49 || y == 0 || y == 39) { continue; } a[i] = (c[i - 1] + c[i + 1] + c[i - 50] + c[i + 50]) / 4;"],
  ["while (コラッツ)", "int x = i + 1; int t = 0; while (x != 1 && t < 500) { if (x % 2 == 0) { x /= 2; } else { x = x * 3 + 1; } t++; if (t == 77) { continue; } if (t > 400) { break; } } m[i] = t;"],
  ["do while", "int x = i; int t = 0; do { x /= 3; t++; } while (x > 0); m[i] = t;"],
  ["C の配列", "arr[i % 10] = i % 10; a[i] = tbl[i % 4];"],
  ["2次元の配列", "grid[i / 50][i % 50] = i * 2; a[i] = grid2[i % 3][i % 2];"],
  ["at()", "a.at(i) = c.at(1999 - i);"],
  ["メモ", "// これはメモ\na[i] = 3;"],
  ["何回も読む変数", "int t = i; t += 3; t *= 2; t--; ++t; m[i] = t;"],
];
const SETUP = [
  "vector<double> a(2000, 0.0);", "vector<double> c(2000, 0.0);", "vector<float> f(2000, 0.0f);", "vector<int> m(2000, 0);", "vector<unsigned int> u(2000, 0u);",
  "double k = 2.5;", "const int W = 640;", "int w = 7;", "bool on = true;", "double tbl[4] = {1.5, 2.5, 3.5, 4.5};",
];
{
  const reset = "for (int i = 0; i < 2000; i++) { a[i] = i * 0.03; c[i] = i * 0.5 + 1; f[i] = i * 0.25f; m[i] = i * 3; u[i] = i * 77u; arr[i % 10] = 0; grid[i / 50][i % 50] = 0; }";
  const body = (b: any, src: string) => src.split("\n").map((l) => (l.startsWith("//") ? b("cpp_comment", { text: l.slice(3) }) : b("cpp_line", { line: l })));
  const ws = make((b) => [
    ...SETUP.map((line) => b("cpp_line", { line })),
    b("cpp_line", { line: "array<int, 10> arr = {}; array<array<int, 50>, 40> grid = {}; array<array<double, 2>, 3> grid2 = {};" }),
    b("cpp_line", { line: "grid2[1][1] = 5.5; fill_circle(1, 1, 1, 0xFFFFFFFF);" }),
    ...same.flatMap(([, src], i) => [
      b("cpp_line", { line: reset }), b("cpu_for", { cond: "i < 2000" }, body(b, src)),
      b("cpp_line", { line: `vector<double> a_${i} = a; vector<float> f_${i} = f; vector<int> m_${i} = m; vector<unsigned int> u_${i} = u; auto arr_${i} = arr; auto grid_${i} = grid;` }),
      b("cpp_line", { line: reset }), b("gpu_for", { cond: "i < 2000" }, body(b, src)),
      b("cpp_line", { line: `double e_${i} = 0; int at_${i} = -1; for (int i = 0; i < 2000; i++) { double d = max(fabs(a[i] - a_${i}[i]) / (1 + fabs(a[i])), fabs(f[i] - f_${i}[i]) / (1 + fabs(f[i]))); if (m[i] != m_${i}[i] || u[i] != u_${i}[i] || arr[i % 10] != arr_${i}[i % 10] || grid[i / 50][i % 50] != grid_${i}[i / 50][i % 50]) { d = 1; } if (d > e_${i}) { e_${i} = d; at_${i} = i; } }` }),
      b("cpp_line", { line: `cout << e_${i} << " " << at_${i} << endl;` }),
    ]),
  ]);
  ok("同じ計算: C++ にできる", !ws.error, ws.error.slice(0, 600));
  if (process.env.CPP) console.log(ws.cpp.slice(ws.cpp.lastIndexOf("#include")));
  if (ws.cpp) {
    const names = same.map((x) => x[0]);
    const r = run("same", ws.cpp, GPU), rows = r.out.trim().split("\n"), said = r.err.split("\n").filter((l) => l.startsWith("GPU for:"));
    if (said[0]?.includes("OpenGL 4.3 が使えません")) console.log("(この PC では OpenGL 4.3 が使えないので、GPU で動かす分は飛ばしました)");
    else {
      ok("同じ計算: 最後まで動く", r.code === 0 && rows.length === names.length, `${r.code} ${rows.length}/${names.length} ${r.err.slice(-600)}`);
      names.forEach((x, i) => {
        ok(`${x}: GPU で動く`, !!said[i]?.includes("GPU で計算しました"), said[i] ?? "(知らせなし)");
        ok(`${x}: CPU と同じ答え`, Number(rows[i]?.split(" ")[0]) < 1e-5, `ずれ ${rows[i]}`);
      });
    }
  }
}

// ---- 2. リストの中身を回す GPU for と、構造体の項目・const のリスト・関数の引数 ----
{
  const ws = newWorkspace();
  const mk = (def: string, args: Record<string, string> = {}, ...bodies: any[][]) => { const x = createBlock(ws, DEFS, def); for (const [k, v] of Object.entries(args)) x.args[k] = { lit: v }; bodies.forEach((l, i) => { x.bodies![`body${i}`] = l; }); return x; };
  const C = (line: string) => mk("cpp_line", { line });
  const top = (...blocks: any[]) => void ws.scripts.push({ id: `s${ws.scripts.length}`, x: 0, y: 0, blocks } as any);
  top(mk("struct_def", { name: "Pos" }, [mk("decl_uninit", { type: "double", name: "x" }), mk("decl_uninit", { type: "float", name: "y" })]));
  top(mk("func_def", { ret: "void", name: "scale", params: "const vector<double>& from, vector<double>& to, double k" }), mk("gpu_for", { cond: "i < 3000" }, [C("to[i] = from[i] * k;")]));
  top(mk("main"), C("fill_circle(1, 1, 1, 0xFFFFFFFF);"), C("vector<double> a(3000, 2.0); vector<double> z(3000, 0.0); vector<int> n(3000, 5); Pos p = {1.5, 0.25f};"),
    mk("gpu_for_each", { name: "&x", list: "a" }, [C("x = x * 3 + p.x + p.y;")]), C("cout << a[0] << \" \" << a[2999] << endl;"),
    C("scale(a, z, 10); cout << z[0] << \" \" << z[2999] << endl;"),
    C("scale(z, z, 2); cout << z[0] << \" \" << z[2999] << endl;"),
    mk("gpu_for", { start: "2999", cond: "i >= 1", step: "i -= 2" }, [C("n[i] = i;")]), C("cout << n[2999] << \" \" << n[2998] << \" \" << n[1] << \" \" << n[0] << endl;"),
    mk("gpu_for", { cond: "i < 0" }, [C("n[i] = 1;")]), C("cout << n[0] << endl;"));
  const c = convertWorkspace(ws, DEFS), r = c.diags.length ? null : toCpp(c.text);
  ok("いろいろな形: C++ にできる", !!r?.ok, c.diags.map((d) => d.msg).join(" | ") || (r && !r.ok ? r.errors.join(" | ") : ""));
  if (r?.ok) {
    const want = "7.75 7.75/77.5 77.5/155 155/2999 5 1 5/5", got = run("shape", r.cpp, GPU), off = run("off", r.cpp, ["-DRT_SDL3"]);
    const text = (x: { out: string }) => x.out.trim().replace(/\r?\n/g, "/");
    ok("いろいろな形: GPU の設定で正しい答え", text(got) === want, `${text(got)} ${got.err.slice(0, 400)}`);
    ok("いろいろな形: 設定がオフでも同じ答え", text(off) === want, `${text(off)} ${off.err.slice(0, 400)}`);
    ok("設定がオフなら、そう知らせる", off.err.includes("CPU で計算しました。設定の「GPU for を本当に GPU で計算する」がオフです"), off.err);
    if (!got.err.includes("OpenGL 4.3 が使えません")) {
      ok("GPU で動いた数", got.err.split("GPU で計算しました").length - 1 === 3, got.err);
      ok("同じリストを2つの名前で渡したら CPU で", got.err.includes("同じリストを、2つの名前で使っています"), got.err);
    }
  }
}

{ // 準備したものを取っておいて、次から使う。壊れていたら、ふつうに準備しなおす
  const r = make((b) => [b("cpp_line", { line: "fill_circle(1, 1, 1, 0xFFFFFFFF); vector<double> a(20000, 1.5);" }), b("gpu_for", { cond: "i < 20000" }, [b("cpp_line", { line: "a[i] = a[i] * i + 0.25;" })]), b("cpp_line", { line: "cout << a[3] << endl;" })]);
  const at = join(dir, "keep"), files = () => { try { return readdirSync(join(at, "clatch-gpu")); } catch { return []; } };
  rmSync(at, { recursive: true, force: true });
  mkdirSync(at, { recursive: true });
  process.env.CLATCH_GPU_CACHE = at;
  const first = r.cpp ? run("keep", r.cpp, GPU) : null, made = files();
  ok("準備を取っておく: 1 回目の答え", first?.out.trim() === "4.75", r.error || `${first?.out} ${first?.err}`);
  if (first?.err.includes("GPU で計算しました") && made.length) {
    const again = (name: string) => { const x = spawnSync(join(dir, "keep.exe"), ["3"], { encoding: "utf8", timeout: 15000 }); ok(`準備を取っておく: ${name}`, x.stdout.trim() === "4.75" && x.stderr.includes("GPU で計算しました"), `${x.stdout} ${x.stderr}`); };
    const file = join(at, "clatch-gpu", made[0]), whole = readFileSync(file);
    ok("準備を取っておく: ファイルは 1 つで、書きかけは残らない", made.length === 1 && made[0].endsWith(".bin"), made.join());
    again("2 回目は、それを読んで同じ答え");
    const bad = Buffer.from(whole); bad[bad.length >> 1] ^= 0xff; writeFileSync(file, bad);
    again("中身が壊れていても同じ答え");
    ok("準備を取っておく: 壊れたものは、作り直す", !readFileSync(file).equals(bad));
    writeFileSync(file, whole.subarray(0, 20));
    again("途中で切れていても同じ答え");
  }
  delete process.env.CLATCH_GPU_CACHE;
}
{ // サンプル「はてしない島」の GPU for が、2 つとも GPU 用にできる
  const p = JSON.parse(readFileSync(new URL("../examples/endless_island.clatch.json", import.meta.url), "utf8")), c = convertWorkspace(p.sprites[0].ws, DEFS), r = c.diags.length ? null : toCpp(c.text);
  ok("サンプル「はてしない島」: GPU 用にできる", !!r?.ok && r.cpp.split("#version 430").length - 1 === 2 && p.stage.gpu && p.stage.fast, c.diags.map((d) => d.msg).join(" | ") || (r && !r.ok ? r.errors.join(" | ") : ""));
}
// ---- 3. おかしな計算は、GPU でも、手分けした CPU でも、いつものエラーで止まる (固まらない) ----
for (const [name, line, want, why] of [
  ["範囲外の番号", "a[i] = a[i + 1];", "範囲外アクセス: 番号 20000 / 長さ 20000", "範囲外の番号があった"],
  ["負の数の log", "a[i] = log(a[i] - 5);", "log の引数は正の数", "計算できない値"],
] as const) {
  for (const k of ["cpu_for", "gpu_for"]) {
    const r = make((b) => [b("cpp_line", { line: "fill_circle(1, 1, 1, 0xFFFFFFFF); vector<double> a(20000, 1.0);" }), b(k, { cond: "i < 20000" }, [b("cpp_line", { line })])]);
    const x = r.cpp ? run("bad", r.cpp, GPU) : null;
    ok(`エラー: ${k} ${name}`, !!x && x.code === 1 && x.err.includes(want), r.error || `${x?.code} ${x?.err}`);
    if (k === "gpu_for" && !x?.err.includes("OpenGL 4.3 が使えません")) ok(`CPU でやり直した理由: ${name}`, !!x?.err.includes(why), x?.err);
  }
}
{ // 手分けの中の手分けと、たくさんのループ
  const r = make((b) => [b("cpp_line", { line: "vector<int> a(4000000, 0); int s = 0;" }),
    ...Array.from({ length: 5 }, () => b("cpu_for", { cond: "i < 2000" }, [b("cpu_for", { name: "j", cond: "j < 2000", step: "j++" }, [b("cpp_line", { line: "a[i * 2000 + j] += i ^ j;" })])])),
    b("cpp_line", { line: "for (int i = 0; i < 4000000; i++) { if (a[i] != ((i / 2000) ^ (i % 2000)) * 5) { s++; } } cout << s << endl;" })]);
  const x = r.cpp ? run("nest", r.cpp, []) : null;
  ok("CPU for の中の CPU for", x?.out.trim() === "0", r.error || `${x?.code} ${x?.out} ${x?.err}`);
}

// ---- 4. GPU で計算できない形は、理由が C++ に入る ----
const kernel = (line: string) => make((b) => [...SETUP.map((l) => b("cpp_line", { line: l })), b("cpp_line", { line: "vector<vector<double>> g(9, vector<double>(9)); vector<bool> bo(2000); vector<char> ch(2000);" }), b("gpu_for", { cond: "i < 9" }, [b("cpp_line", { line })])]);
for (const [line, want] of [
  ["g[i][0] = 1;", "2次元のリスト"], ["a[i] = bo[i] ? 1 : 0;", "bool のリスト"], ["ch[i] = 'a';", "リストの中身は int"], ["a[i] = random_int(1, 6);", "random_int() は GPU で使えません"],
  ["double t = a[i];", "代入していない"], ["a[i] = (long long)i;", "long long"], ["switch (i) { case 0: a[i] = 1; }", "switch は GPU で使えません"],
] as const) {
  const r = kernel(line);
  ok(`理由: ${line}`, r.cpp.includes("rt_gpu_cpu(") && r.cpp.includes(want), r.error || /rt_gpu_cpu\(.*/.exec(r.cpp)?.[0] || "GPU に載っています");
}
// ---- 5. 手分けすると壊れる書き方は、CPU for でも GPU for でもエラー ----
for (const k of ["cpu_for", "gpu_for"]) {
  const at = (line: string) => make((b) => [...SETUP.map((l) => b("cpp_line", { line: l })), b(k, { cond: "i < 9" }, [b("cpp_line", { line })])]);
  for (const [line, want] of [["k = 1;", "外側の変数への代入"], ["for (int j = 0; j < 3; i++) { a[i] = 1; }", "外側の変数への代入"], ["break;", "break"], ["a.push_back(1);", "外側の変数への .push_back()"], ["sort(a);", "関数の呼び出し"]] as const)
    ok(`${k}: ${line} はエラー`, at(line).error.includes(want), at(line).error || "エラーが出ません");
  for (const line of ["for (int j = 0; j < 3; j++) { if (j == 1) { continue; } if (j == 2) { break; } a[i] = min(a[i], 2.0); }", "a[i] = clamp(abs(a[i]), 0.0, max(1.0, k));", "if (i == 2) { continue; } a[i] = 1;"]) ok(`${k}: ${line} は使える`, !at(line).error, at(line).error);
}
// ---- 6. 自分で作った関数を呼ぶ ----
{
  const ws = newWorkspace();
  const mk = (def: string, args: Record<string, string> = {}, ...bodies: any[][]) => { const x = createBlock(ws, DEFS, def); for (const [k, v] of Object.entries(args)) x.args[k] = { lit: v }; bodies.forEach((l, i) => { x.bodies![`body${i}`] = l; }); return x; };
  const C = (line: string) => mk("cpp_line", { line }), top = (...blocks: any[]) => void ws.scripts.push({ id: `s${ws.scripts.length}`, x: 0, y: 0, blocks } as any);
  const fn = (ret: string, name: string, params: string, ...lines: string[]) => top(mk("func_def", { ret, name, params }), ...lines.map(C));
  top(mk("decl", { type: "double", name: "k", value: "3" }), mk("decl", { type: "vector<double>", name: "field", value: "vector<double>(5000)" }));
  top(mk("struct_def", { name: "Vec" }, [mk("decl_uninit", { type: "double", name: "x" }), mk("decl_uninit", { type: "double", name: "y" })]));
  fn("double", "sq", "double v", "return v * v;");
  fn("double", "len", "double x, double y", "return sqrt(sq(x) + sq(y)) * k;"); // グローバルの k を読む
  fn("int", "steps", "double cx, double cy, int most = 60", "double x = 0; double y = 0; int t = 0;", "while (x * x + y * y < 4 && t < most) { double nx = x * x - y * y + cx; y = 2 * x * y + cy; x = nx; t++; }", "return t;");
  fn("void", "put", "int i, double v", "if (i % 2 == 0) { return; }", "field[i] = v;");
  fn("int", "fact", "int n", "if (n <= 1) { return 1; }", "return n * fact(n - 1);");
  fn("void", "bump", "double& v, double d", "v += d;");
  fn("double", "viaVec", "double a", "Vec v = {a, 2.0};", "v.x += 1;", "return v.x * v.y;");
  const loops = ["a[i] = len(i, 2) + sq(sq(0.5));", "a[i] += steps(i * 0.0006 - 2, 0.3);", "put(i, len(i, i));", "a[i] = a[i] + fact(i % 6);", "a[i] += viaVec(i);", "double t = i; bump(t, 0.5); bump(a[i], t);"];
  top(mk("main"), C("fill_circle(1, 1, 1, 0xFFFFFFFF); vector<double> a(5000, 0.0); int k = 1000;"), // main の k で、グローバルの k が隠れる
    ...loops.map((l) => mk("gpu_for", { cond: "i < 5000" }, [C(l)])),
    C("vector<double> z(5000, 0.0);"), ...loops.map((l) => mk("for", { cond: "i < 5000" }, [C(l.replaceAll("a[i]", "z[i]").replace("put(i, len(i, i))", "field[i] -= i % 2 == 0 ? 0 : len(i, i)"))])),
    C("double e = 0; for (int i = 0; i < 5000; i++) { e = max(e, max(fabs(a[i] - z[i]), fabs(field[i]))); } cout << (e < 1e-3 ? \"ok\" : \"ng\") << \" \" << k << endl;"));
  const c = convertWorkspace(ws, DEFS), r = c.diags.length ? null : toCpp(c.text);
  ok("関数: C++ にできる", !!r?.ok, c.diags.map((d) => d.msg).join(" | ") || (r && !r.ok ? r.errors.join(" | ") : ""));
  if (r?.ok) {
    const x = run("func", r.cpp, GPU), y = run("func2", r.cpp, ["-DRT_SDL3"]);
    ok("関数: GPU の設定で正しい答え", x.out.trim() === "ok 1000", `${x.code} ${x.out} ${x.err.slice(0, 600)}`);
    ok("関数: 設定がオフでも正しい答え", y.out.trim() === "ok 1000", `${y.code} ${y.out} ${y.err.slice(0, 600)}`);
    if (!x.err.includes("OpenGL 4.3 が使えません")) ok("関数: GPU で動いた数と、動かなかった理由", x.err.split("GPU で計算しました").length - 1 === 3 && x.err.includes("関数 fact() は自分を呼ぶ") && x.err.includes("CPU で計算しました。GPU で使える"), x.err);
  }
}
{ // 手分けすると壊れる関数は、理由を付けてエラー
  const at = (fn: [string, string, string[]], line: string, more: any = {}) => {
    const ws = newWorkspace();
    const mk = (def: string, args: Record<string, string> = {}, ...bodies: any[][]) => { const x = createBlock(ws, DEFS, def); for (const [k, v] of Object.entries(args)) x.args[k] = { lit: v }; bodies.forEach((l, i) => { x.bodies![`body${i}`] = l; }); return x; };
    ws.scripts.push({ id: "g", x: 0, y: 0, blocks: [mk("decl", { type: "int", name: "total", value: "0" })] } as any, { id: "s", x: 0, y: 0, blocks: [mk("struct_def", { name: "P" }, [mk("decl_uninit", { type: "int", name: "x" })])] } as any);
    ws.scripts.push({ id: "f", x: 0, y: 0, blocks: [mk("func_def", { ret: fn[0], name: "f", params: fn[1] }), ...fn[2].map((line) => mk("cpp_line", { line }))] } as any);
    ws.scripts.push({ id: "m", x: 0, y: 0, blocks: [mk("main"), mk("cpp_line", { line: "vector<int> a(9); P p = {1};" }), mk("cpu_for", { cond: "i < 9", ...more }, [mk("cpp_line", { line })])] } as any);
    const c = convertWorkspace(ws, DEFS), r = toCpp(c.text);
    return c.diags.map((d) => d.msg).join(" | ") + (r.ok ? "" : r.errors.join(" | "));
  };
  const one: [string, string, string[]] = ["int", "int v", ["return v;"]];
  for (const [f, line, want] of [
    [["int", "int v", ["total += v;", "return v;"]], "a[i] = f(i);", "関数 f() の中の外側の変数への代入"],
    [["int", "int v", ["cout << v << endl;", "return v;"]], "a[i] = f(i);", "関数 f() の中の"],
    [["int", "int& v", ["v++;", "return v;"]], "a[i] = f(total);", "& の引数「v」"],
    [["int", "int v", ["static int c = 0;", "c++;", "return c;"]], "a[i] = f(i);", "static の変数"],
    [one, "p.x = i;", "外側の変数への代入"],
    [one, "return;", "return"],
  ] as [[string, string, string[]], string, string][]) ok(`壊れる関数: ${f[2].join(" ")} / ${line}`, at(f, line).includes(want), at(f, line) || "エラーが出ません");
  for (const line of ["a[i] = f(a[i]);", "int t = i; f(t); a[i] = t;"]) ok(`使える: & の引数に ${line}`, !at(["int", "int& v", ["v++;", "return v;"]], line), at(["int", "int& v", ["v++;", "return v;"]], line));
  for (const line of ["a[i] = f(i);", "P q = {i}; q.x = 3; a[i] = q.x;", "vector<int> t(3); t[1] = i; a[i] = t[1];", "int j = 0; while (true) { j++; if (j > 3) { break; } } a[i] = j;", "a[i] = random_int(1, 6);"]) ok(`使える: ${line}`, !at(one, line), at(one, line));
}
{ // 回数が少なくても、1 回分にくり返しがあれば手分けする。乱数も、同時に使って壊れない
  const r = make((b) => [b("cpp_line", { line: "vector<int> a(16, 0); vector<int> hit(7, 0); vector<int> d(60000, 0);" }),
    b("cpu_for", { cond: "i < 16" }, [b("cpp_line", { line: "for (int j = 0; j < 30000000; j++) { a[i] += j & 1; }" })]), b("cpp_line", { line: "cout << a[0] << endl;" }),
    b("cpu_for", { cond: "i < 60000" }, [b("cpp_line", { line: "d[i] = random_int(1, 6);" })]), b("cpp_line", { line: "for (int i = 0; i < 60000; i++) { hit[d[i]]++; } bool fair = true; for (int v = 1; v <= 6; v++) { if (hit[v] < 9000 || hit[v] > 11000) { fair = false; } } cout << fair << endl;" })]);
  const x = r.cpp ? run("few", r.cpp, []) : null;
  ok("CPU for: 16 回だけの重いくり返しと、乱数", x?.out.trim().replace(/\r?\n/g, "/") === "15000000/1", r.error || `${x?.code} ${x?.out} ${x?.err}`);
  ok("CPU for: 重い中身は、少ない回数でも手分けの印が付く", r.cpp.includes("}, true);"));
}
// ---- 7. for の形ごとに、ふつうの for と同じ答えになるか。手分けできない形は、順番に回す ----
{
  const forms: [string, string, string, string, boolean][] = [ // 型・はじめ・条件・増やし方・手分けするか
    ["int", "0", "i < 9", "i++", true], ["int", "40", "i >= 3", "i -= 4", true], ["size_t", "0", "i < a.size()", "i++", true], ["unsigned int", "3", "i <= 40u", "i += 4", true],
    ["long long", "40", "i > 2", "i -= 3", true], ["size_t", "0", "i < n", "++i", true], ["size_t", "0", "i < zero", "i++", true],
    ["int", "0", "i < 4.5", "i++", false], ["int", "9", "i > 0.5", "i--", false], ["int", "0", "i < n - i", "i++", false], ["int", "0", "i < 20", "i += i + 1", false], ["int", "0", "i != 9", "i++", false],
  ];
  const text = (k: string) => make((b) => [b("cpp_line", { line: "fill_circle(1, 1, 1, 0xFFFFFFFF); vector<int> a(50, 0); int n = 9; int zero = 0;" }),
    ...forms.flatMap(([type, start, cond, step]) => [b(k, { type, start, cond, step }, [b("cpp_line", { line: "a[i] += static_cast<int>(i) + 1;" })]), b("cpp_line", { line: "for (int& v : a) { cout << v << ','; v = 0; } cout << endl;" })])]);
  const [f, c, g] = ["for", "cpu_for", "gpu_for"].map(text), rows = (r: { cpp: string }, name: string) => { const x = r.cpp ? run(name, r.cpp, GPU) : null; return { rows: x?.out.trim().split(/\r?\n/) ?? [], err: x?.err ?? "" }; };
  const F = rows(f, "form_f"), C = rows(c, "form_c"), G = rows(g, "form_g");
  ok("for の形: 全部動く", !f.error && !c.error && !g.error && F.rows.length === forms.length, `${f.error} ${c.error} ${g.error} ${F.err} ${C.err}`.slice(0, 600));
  forms.forEach((x, i) => ok(`for の形: ${x.slice(0, 4).join("; ")}`, !!F.rows[i] && F.rows[i] === C.rows[i] && F.rows[i] === G.rows[i], `\n  ${F.rows[i]}\n  ${C.rows[i]}\n  ${G.rows[i]}`));
  ok("for の形: 手分けした数", c.cpp.split("rt_parallel_for(rt_n").length - 1 === forms.filter((x) => x[4]).length, String(c.cpp.split("rt_parallel_for(rt_n").length - 1));
}
// ---- 8. 構造体のメソッドとコンストラクタ、中で作ったリスト。辞書と bool のリストは、手分けすると壊れるのでエラー ----
{
  const at = (lines: string[], loop: string[], after: string[] = []) => {
    const ws = newWorkspace();
    const mk = (def: string, args: Record<string, string> = {}, ...bodies: any[][]) => { const x = createBlock(ws, DEFS, def); for (const [k, v] of Object.entries(args)) x.args[k] = { lit: v }; bodies.forEach((l, i) => { x.bodies![`body${i}`] = l; }); return x; };
    const C = (line: string) => mk("cpp_line", { line }), top = (...blocks: any[]) => void ws.scripts.push({ id: `s${ws.scripts.length}`, x: 0, y: 0, blocks } as any);
    top(mk("decl", { type: "int", name: "made", value: "0" }));
    top(mk("struct_def", { name: "Ball" }, [mk("decl_uninit", { type: "double", name: "x" }), mk("decl_uninit", { type: "double", name: "v" }),
      mk("method_const_def", { ret: "double", name: "far", params: "double k" }, [C("return sqrt(x * x + v * v) * k;")]),
      mk("method_def", { ret: "void", name: "move", params: "double dt" }, [C("x += v * dt;"), C("if (far(1) > 50) { v = -v; }")]),
      mk("method_def", { ret: "double", name: "twice", params: "" }, [C("return far(1) * 2;")]), // const の付け忘れ
      mk("method_def", { ret: "void", name: "note", params: "" }, [C("made++;")])]));
    top(mk("operator_def", { ret: "Ball", op: "+", params: "Ball a, Ball b" }, [C("return Ball{a.x + b.x, a.v + b.v};")]));
    top(mk("func_def", { ret: "int", name: "nearest", params: "const vector<Ball>& all, double at, double& best" }), C("int id = -1; for (int k = 0; k < all.size(); k++) { Ball b = all[k] + Ball{1, 0}; double d = fabs(b.x - at); if (d < best) { best = d; id = k; } }"), C("return id;")); // 答えを & で返す
    top(mk("main"), ...["vector<Ball> bs(5000, Ball{1, 2}); vector<double> a(5000, 0.0); Ball g = {3, 4}; map<int, int> tab; vector<bool> bo(5000); vector<vector<int>> gg(5000); vector<vector<bool>> gb(5000, vector<bool>(9));", ...lines].map(C), mk("cpu_for", { cond: "i < 5000" }, loop.map(C)), ...after.map(C));
    const c = convertWorkspace(ws, DEFS), r = toCpp(c.text);
    return { cpp: r.ok ? r.cpp : "", error: [...c.diags.map((d) => d.msg), ...(r.ok ? [] : r.errors)].join(" | ") };
  };
  for (const [line, want] of [["tab[i] = 1;", "辞書の [ ]"], ["a[i] = tab[i];", "辞書の [ ]"], ["bo[i] = true;", "bool のリストへの代入"], ["g.move(1);", "外側の変数への .move()"], ["bs[i].note();", "外側の変数への代入"], ["a.push_back(1);", "外側の変数への .push_back()"], ["tab.insert({i, 1});", "外側の変数への"]] as const)
    ok(`メソッド: ${line} はエラー`, at([], [line]).error.includes(want), at([], [line]).error || "エラーが出ません");
  ok("2次元の bool: 1回ごとに別のリストならよい", at([], ["gb[i][2] = true; gb[4999 - i][3] = false;"]).error === "", at([], ["gb[i][2] = true; gb[4999 - i][3] = false;"]).error);
  ok("2次元の bool: 同じリストに書くのはエラー", at([], ["gb[0][i % 9] = true;"]).error.includes("bool のリストへの代入") && at([], ["int k = i / 2; gb[k][0] = true;"]).error.includes("bool のリストへの代入"));
  const r = at(["tab[3] = 5;"], ["for (int t = 0; t < 200; t++) { bs[i].move(0.5); }", "vector<int> mine; for (int j = 0; j < i % 5; j++) { mine.push_back(j); }", "string s; s += 'x'; gg[i].push_back(i); gb[i][2] = true;", "double best = 1e9; vector<Ball> few = {Ball{0, 0}, Ball{4, 0}}; int id = nearest(few, i % 5, best); if (id != (i % 5 < 4 ? 0 : 1) || best != (i % 5 == 0 || i % 5 == 4 ? 1 : i % 5 == 1 ? 0 : i % 5 == 2 ? 1 : 2)) { a[i] = -1; continue; }", "a[i] = g.far(1) + g.twice() - 5 + mine.size() + tab.at(3) + tab.count(i) + s.size();"],
    ["Ball one = {1, 2}; for (int t = 0; t < 200; t++) { one.move(0.5); }", "bool same = true; for (int i = 0; i < 5000; i++) { if (bs[i].x != one.x || a[i] != 16 + i % 5 + (i == 3 ? 1 : 0) || gg[i][0] != i || !gb[i][2]) { same = false; } } cout << same << endl;"]);
  const x = r.cpp ? run("method", r.cpp, []) : null;
  ok("メソッド: 手分けしても正しい答え", x?.out.trim() === "1" && r.cpp.includes("rt_parallel_for(rt_n"), r.error || `${x?.code} ${x?.out} ${x?.err}`);
}
console.log(`${good}/${n} 成功`);
process.exit(good === n ? 0 : 1);
