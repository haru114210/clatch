// でたらめなプログラムを自動で作って、codes に出す C++・裏で速く書きかえた C++・値を見る C++ の答えが、全部同じになるかを確かめる。
// 値を見る C++ は、1 ブロックずつ進めたときに見える値も、いつも書き戻す版 (still: "each") と比べる。
// 実行: node tests/fuzz.ts [種 (省くと 1)] [回数 (省くと 2)] (g++ が必要)。落ちたら、その関数の中身を表示する。種を変えると、ちがうプログラムになる
import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { dir, program, runtimeDir, useStill } from "../bench/kit.ts";
process.env.CLATCH_WATCH = "1";
const { compile, FAST_FLAGS } = await import("../src/build.ts");

const first = Number(process.argv[2] ?? 1), rounds = Number(process.argv[3] ?? 2), FUNCS = 30;
let state = 0;
const rnd = (n: number) => { state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) | 0; return ((state ^ (state >>> 13)) >>> 0) % n; };
const pick = <T>(xs: T[]): T => xs[rnd(xs.length)];

// int はいつも ±10006 の中におさめて、あふれ (C++ では何が起きてもよい) を起こさない
function make(): string {
  let left = 14 + rnd(12), loops = 0;
  const nums = ["n", "a", "b"], reals = ["x", "y"], own: string[] = []; // own: くり返しの番号。0 から
  const int = (d = 2): string => d === 0 || !rnd(3) ? pick([...nums, ...own, String(rnd(20) - 5)]) : pick([
    () => `(${int(0)} * ${pick([2, 3, 7, 16, 73])} ${pick(["+", "-"])} ${rnd(99)}) % ${pick([3, 7, 10, 100, 1000, 10007])}`, () => `(${int(d - 1)} + ${int(d - 1)}) % 10007`, () => `(${int(0)} * ${int(0)}) % 9973`,
    () => `${int(d - 1)} / ${2 + rnd(9)}`, () => `${int(0)} % (1 + abs(${int(0)}))`, () => `${pick(nums)} % ${own.length ? `(${pick(own)} + 1)` : "9"}`, () => at("v"), () => "(int)v.size()", () => `abs(${int(d - 1)})`, () => `min(${int(d - 1)}, ${int(0)})`, () => `(int)${real(0)}`, () => `(${cond()} ? ${int(0)} : ${int(0)})`, () => `index_of(w, ${int(0)})`, () => "(int)s.size() % 50"])();
  const small = () => pick([`abs(${int(0)}) % 7`, String(rnd(7)), ...own.map((i) => `${i} % 7`)]);
  const at = (v: string) => `${v}[${small()}]`; // v と w は、7 個より短くしない
  const real = (d = 2): string => d === 0 || !rnd(3) ? pick([...reals, `${rnd(40) / 8}`]) : pick([
    () => `(${real(d - 1)} * ${pick([2, 0.5, 0.25, 3, 1.1])} + ${real(d - 1)})`, () => `(${real(d - 1)} * 3 + ${int(0)}) / ${pick([2, 4, 3])}`, () => `fmod(${real(d - 1)}, ${pick([1000, 7, 360])})`, () => `2 * ${real(0)} * ${real(0)} - ${real(0)}`,
    () => `sqrt(fabs(${real(d - 1)}))`, () => at("w"), () => `floor(${real(d - 1)})`, () => `${int(d - 1)} * 0.5`, () => `${real(d - 1)} / (1 + fabs(${real(0)}))`, () => `(${real(0)} - ${real(0)})`])();
  const cond = (): string => pick([() => `${int(1)} ${pick(["<", ">", "==", "!=", ">="])} ${int(0)}`, () => `${real(1)} ${pick(["<", ">"])} ${real(0)}`, () => `(${int(0)} > 0 ${pick(["&&", "||"])} ${int(0)} % 2 == 0)`, () => `contains(v, ${int(0)})`, () => `s[${small()}] == 'a'`])();
  function block(depth: number, inLoop: boolean): string {
    const hide = [nums.length, reals.length, own.length];
    let t = "";
    for (let k = 2 + rnd(4); k > 0 && left > 0; k--) t += stmt(depth, inLoop);
    if (inLoop && !rnd(5)) t += `if (${cond()}) { ${pick(["break;", "continue;"])} }`;
    nums.length = hide[0]; reals.length = hide[1]; own.length = hide[2];
    return t;
  }
  function stmt(depth: number, inLoop: boolean): string {
    left--;
    const deep = depth < 3 && loops < 5;
    const set = () => pick([() => `${pick(nums)} = ${"("}${int()}) % 10007;`, () => `${pick(nums)} ${pick(["+=", "-="])} ${int(1)}; ${nums.map((v) => `${v} %= 10007;`).join(" ")}`, () => `${pick(reals)} = fmod(${real()}, 100000);`, () => `${at("v")} = ${int(1)};`, () => `${at("w")} = fmod(${real(1)}, 1000);`, () => `gn = (gn * 3 + ${int(0)}) % 10007;`])();
    const kind = rnd(deep ? 13 : 7);
    if (kind < 4) return set();
    if (kind === 4) { const id = `t${left}`; const isInt = !rnd(2), t = isInt ? `int ${id} = (${int()}) % 10007;` : `double ${id} = fmod(${real()}, 100000);`; (isInt ? nums : reals).push(id); return t; }
    if (kind === 6 && rnd(2)) return pick([`if (${at("w")} ${pick(["<", ">"])} x) { x = ${at("w")}; }`, `x += ${rnd(9) + 1}; if (x > 50) { x -= 100; }`, `w.insert(w.begin() + ${small()}, ${real(0)}); if (w.size() > 30) { w.erase(w.begin() + ${small()}); }`]); // RT_RARE と rt_put
    if (kind === 5) return pick([`v.push_back(${int(0)});`, `w.push_back(${real(0)});`, `s += ${pick(['"b"', "'a'", '"cde"', "to_string(n)"])};`, `if ((int)v.size() > 20) { v.erase(v.begin() + ${small()}); }`, `v.insert(v.begin() + ${small()}, ${int(0)});`]);
    if (kind === 6) return pick([`n = (n + helper(a, v)) % 10007;`, `if (${cond()}) { ${set()} }`, `bump(b);`, `n = (n + v[${int(0)} % 3 + ${rnd(8)}]) % 10007;`]); // 最後のものは、範囲外になることもある
    if (kind < 9) return `if (${cond()}) { ${block(depth + 1, inLoop)} } else { ${block(depth + 1, inLoop)} }`;
    loops++;
    const id = `i${left}`, limit = pick([3, 5, 9, 17]), body = () => { own.push(id); const t = block(depth + 1, true); return t; };
    if (kind === 9) { // i % 3 などで分かれる短い計算 (rt_by)
      const from = pick([0, 0, 1, 2, 9]), end = pick([String(from + rnd(30)), `m${id}`]), by = pick([[2], [3], [3, 5, 15], [4, 2], [7], [16], [6, 4]]);
      own.push(id);
      const t = `int m${id} = abs(n) % 40 - 3; for (int ${id} = ${from}; ${id} ${pick(["<", "<="])} ${end}; ${id}++) { ${rnd(2) ? set() : ""} if (${id} % ${pick(by)} == ${rnd(3)}) { ${set()} ${rnd(4) ? "" : "continue;"} } else if (${id} % ${pick(by)} ${pick(["==", "<", ">"])} ${rnd(3)}${rnd(3) ? "" : ` && ${cond()}`}) { ${set()} } else { ${set()} } ${rnd(2) ? set() : ""} }`;
      own.pop();
      return t;
    }
    if (kind < 11) return `for (int ${id} = 0; ${id} < ${limit}; ${id}++) { ${body()} }`;
    if (kind === 11) return `int ${id} = 0; while (${id} < ${limit} && ${cond()}) { ${id}++; ${body()} }`;
    return `for (int ${id} : w2) { ${body()} }`;
  }
  const body = Array.from({ length: 3 }, () => { loops++; const id = `k${left}`; own.push(id); const t = `for (int ${id} = 0; ${id} < ${pick([4, 11, 80])}; ${id}++) { ${block(1, true)} }`; own.pop(); return t; }).join(" ");
  return `int a = n * 3; int b = 5; double x = n * 0.5; double y = 1.25; vector<int> v = {4, 0, 7, 2, 9, 1, 3, 8}; vector<double> w = {1.5, 0.25, 3, 8, -2, 0.1, 7, 6}; vector<int> w2 = {3, 1, 2}; string s = "abcabcab"; ${body} stringstream o; o << hexfloat << n << ' ' << a << ' ' << b << ' ' << x << ' ' << y << ' ' << s << ' ' << v << w; return o.str();`;
}

// 1 ブロックずつ進めて、見える値を全部集める
const { createRunner } = createRequire(import.meta.url)("../runner.cjs");
async function trace(name: string, cpp: string, watch: string, max: number): Promise<string[]> {
  const got: string[] = [], runner = createRunner({ execFile, spawn, tmpDir: join(dir, name), runtimeDir });
  return new Promise((done) => {
    const end = () => { runner.stop(); done(got); }, late = setTimeout(end, 20000); // 時間切れなら、そこまで
    void runner.build({ cpp, watch, step: true, opt: "O0" }, (type: string, data: any) => {
      if (type === "exit") { clearTimeout(late); return done(got); }
      if (type !== "watch") return;
      const x = JSON.parse(data);
      if (x.why === "live") return;
      got.push(JSON.stringify([x.at, x.why, x.fns, x.globals]));
      if (got.length >= max) { clearTimeout(late); return end(); }
      runner.command("s");
    }).then((b: any) => { if (!b.ok || !b.watch) { got.push(`だめ: ${b.log?.slice(0, 800)}`); clearTimeout(late); done(got); } });
  });
}
const run = (cmd: string, args: string[]) => new Promise<string>((done) => execFile(cmd, args, { encoding: "utf8", maxBuffer: 1 << 26, timeout: 100000 }, (e, a, b) => done(e && !a ? `だめ: ${(b || String(e)).slice(0, 1500)}` : a.replace(/\r/g, ""))));
let failed = 0, total = 0, made = 0;
for (let r = 0; r < rounds; r++) {
  state = (first + r) * 7919;
  const bodies: string[] = [];
  while (bodies.length < FUNCS) { // 変換できない形 (同じ名前など) になったら、作り直す
    const text = make(); made++;
    try { program((b, top) => { top(b("func_def", { ret: "string", name: "f", params: "int n" }), b("cpp_line", { line: text.replace(/helper\(a, v\)/g, "1").replace(/bump\(b\);/g, "").replace(/\bgn\b/g, "n") })); top(b("main")); }); bodies.push(text); } catch (e) { if (made > (r + 1) * FUNCS * 4) throw e; }
  }
  const whole = (list: string[]) => program((b, top) => {
    top(b("decl", { type: "int", name: "gn", value: "1" }));
    top(b("func_def", { ret: "int", name: "helper", params: "int k, const vector<int>& q" }), b("cpp_line", { line: "gn = (gn + k) % 10007; int c = 0; for (int i = 0; i < 6; i++) { c += q[i] * i % 11; } return c % 100;" }));
    top(b("func_def", { ret: "void", name: "bump", params: "int& k" }), b("cpp_line", { line: "k = (k * 5 + 1) % 10007;" }));
    list.forEach((line, i) => top(b("func_def", { ret: "string", name: `f${i}`, params: "int n" }), b("cpp_line", { line })));
    top(b("main"), b("cpp_line", { line: list.map((_, i) => `for (int q = 1; q < 4; q++) { try { cout << f${i}(q) << ' ' << gn << endl; } catch (const exception& e) { cout << "error " << gn << endl; } }`).join(" ") }));
  });
  const p = whole(bodies);
  total++;
  if (!p.watch || !p.fast) { failed++; console.log(`NG  種 ${first + r}: 行の数が変わる (watch ${!!p.watch}, fast ${!!p.fast})`); if (!p.watch || !p.fast) continue; }
  const builds: [string, string, string[]][] = [["元の C++", p.cpp, ["-O2", ...FAST_FLAGS]], ["速い", p.fast, ["-O2", "-fpeel-loops", "-ftree-partial-pre", ...FAST_FLAGS]], ["とても速い", p.fast, ["-O3", ...FAST_FLAGS]]];
  const got = await Promise.all(builds.map(async ([, cpp, flags], i) => {
    const src = join(dir, `z${i}.cpp`), exe = join(dir, `z${i}.exe`); writeFileSync(src, cpp);
    const log = await run("g++", ["-std=c++20", ...flags, "-I", runtimeDir, "-o", exe, src, ...(process.platform === "win32" ? ["-static"] : ["-pthread"])]);
    return log ? log : run(exe, []);
  }));
  const w = compile(p.watch, { outDir: dir, name: "zw" });
  builds.push(["値を見る", p.watch, []]); got.push(w.ok ? await run(w.exe, []) : `だめ: ${w.log.slice(0, 1500)}`);
  const want = got[0].split("\n");
  if (want.length !== FUNCS * 3 + 1) { failed++; console.log(`NG  種 ${first + r}: 元の C++ が動かない ${got[0].slice(-1500)}`); continue; }
  if (process.env.SHOW) console.log(`エラーで終わった数 ${want.filter((l) => l.startsWith("error")).length} / ${want.length - 1}`);
  got.slice(1).forEach((g, i) => { total++; const l = g.split("\n"), k = want.findIndex((x, j) => x !== l[j]); if (k >= 0) { failed++; console.log(`NG  種 ${first + r}: ${builds[i + 1][0]}: f${Math.floor(k / 3)}(${k % 3 + 1}) は ${(l[k] ?? g.slice(0, 1200)).slice(0, 300)} / 元は ${want[k].slice(0, 300)}\n${bodies[Math.floor(k / 3)]}`); } });
  const some = bodies.slice(0, 6).map((x) => x.replace(/< 80;/g, "< 5;")), hot = whole(some), each = useStill("each", () => whole(some));
  const [a, z] = await Promise.all([trace("ta", hot.cpp, hot.watch!, 2500), trace("tz", each.cpp, each.watch!, 2500)]), m = Math.min(a.length, z.length), k = z.slice(0, m).findIndex((x, i) => x !== a[i]);
  total++;
  if (process.env.SHOW) console.log(`止まった数 ${a.length}, ${z.length}。くり返しの仕掛け ${["RT_HOT", "RT_COLD", "RT_SYNC", "RT_ROOM", "RT_WHEN", "rt_view", "rt_lcg", "RT_FIND", "rt_by<", "RT_RARE", "rt_put"].map((x) => `${x} ${p.watch!.split(x).length - 1}`).join(", ")}`);
  if (k >= 0 || m < 100) { failed++; console.log(`NG  種 ${first + r}: ${k + 1} 回目に止まったときの値がちがう (${a.length}, ${z.length})\n  速い形 ${a[k]?.slice(0, 900)}\n  元は   ${z[k]?.slice(0, 900)}\n  1 つ前 ${z[k - 1]?.slice(0, 60)}\n${hot.watch!.split("\n").filter((l) => l.includes(`// ${JSON.parse(z[Math.max(0, k)]?.startsWith("[") ? z[Math.max(0, k)] : "[0]")[0]}`)).join("\n")}`); }
}
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
