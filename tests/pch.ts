// ビルドを速くする仕掛け (pch.cjs) のテスト。本物の g++ を使う。
// 実行: node tests/pch.ts
import { execFile } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { toCpp } from "../src/pipeline.ts";

const { createPch, headOf, slim } = createRequire(import.meta.url)("../pch.cjs");
let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); } };
const cppOf = (ir: string) => { const r = toCpp(ir); if (!r.ok) throw new Error(r.errors.join("\n")); return r.cpp; };
const root = mkdtempSync(join(tmpdir(), "clatch-pch-test-"));
const runtimeDir = join(root, "runtime"), dir = join(root, "pch");
cpSync(fileURLToPath(new URL("../runtime", import.meta.url)), runtimeDir, { recursive: true });
const run = (cmd: string, args: string[]) => new Promise<{ code: number; out: string }>((res) => execFile(cmd, args, { encoding: "utf8" }, (e, o, x) => res({ code: e ? 1 : 0, out: `${o}${x}`.replace(/\r/g, "") })));
try {
  const cpp = cppOf('main {\n  print("こんにちは")\n  print(sqrt(2.0))\n}\n');
  ok("先頭: rt.hpp までを取り出す", headOf(cpp)?.endsWith('#include "rt.hpp"\n') === true && !headOf(cpp)!.includes("//"));
  ok("先頭: ほかのものが混ざっていたら使わない", headOf(`int a;\n${cpp}`) === null && headOf("int main() {}") === null);
  { // 作品のほうに読ませる部品は、何行もある関数の中身を抜く
    const t = slim("RT_PART int f(int a) { // 説明\n  return a;\n}\nRT_PART int g() { return 1; }\nRT_PART S& h() { static S& s = *new S; return s; }\n[[noreturn]] RT_PART void k(const char* m) {\n  std::exit(1);\n}\nint z;").split("\n");
    ok("部品: 中身を抜いても、行の数は同じ", t.length === 9 && t[0] === "int f(int a);" && t[1] === "" && t[2] === "" && t[8] === "int z;", t);
    ok("部品: 1 行の関数は残す。static の変数があるものは、2 つできないように抜く", t[3] === "RT_PART int g() { return 1; }" && t[4] === "S& h();" && t[5] === "[[noreturn]] void k(const char* m);", t);
    for (const f of readdirSync(join(import.meta.dirname, "../runtime")).filter((f) => f.endsWith(".hpp"))) {
      const from = readFileSync(join(import.meta.dirname, "../runtime", f), "utf8"), to: string = slim(from);
      if (from.split(/\r?\n/).length !== to.split("\n").length || /^(\[\[.*\]\] )?RT_(PART|DRAW) (?!.*\}( *\/\/.*)?$)/m.test(to)) ok(`部品: ${f} の中身を抜けていない所がある`, false, /^.*RT_(PART|DRAW) (?!.*\}( *\/\/.*)?$).*/m.exec(to)?.[0]);
    }
  }
  const flags = ["-std=c++20", "-O0"], pch = createPch({ execFile, dir, runtimeDir });
  const done = async () => { while (pch.busy()) await new Promise((r) => setTimeout(r, 50)); };
  const list = () => (existsSync(dir) ? readdirSync(dir) : []);
  ok("1 回目: まだないので使わず、裏で作る", (await pch.use(cpp, flags)) === null && pch.busy());
  await pch.use(cpp, flags);
  await done();
  ok("作るのは 1 つだけで、作りかけを残さない", list().length === 1 && !list()[0].endsWith(".tmp"), list().join());
  const use = await pch.use(cpp, flags);
  ok("2 回目: 使う", !!use);
  if (use) {
    const src = join(root, "a.cpp"), bad = join(root, "b.cpp"), exe = (n: string) => join(root, `${n}.exe`);
    writeFileSync(src, cpp);
    writeFileSync(bad, cpp.replace("namespace u {", "namespace u {\nint x = y;"));
    const common = [...flags, "-I", runtimeDir];
    const [p, q, e1, e2] = await Promise.all([run("g++", [...use.args, "-Winvalid-pch", "-Werror", ...use.swap(common), "-o", exe("p"), src, ...use.objs]), run("g++", [...common, "-o", exe("q"), src]), run("g++", [...use.args, ...use.swap(common), "-o", exe("e1"), bad]), run("g++", [...common, "-o", exe("e2"), bad])]);
    ok("ビルド: g++ が受け付ける", p.code === 0 && q.code === 0, p.out);
    const [x, y] = [await run(exe("p"), []), await run(exe("q"), [])];
    ok("ビルド: 使っても使わなくても、同じ結果", x.code === 0 && x.out === y.out && x.out.includes("こんにちは"), x.out);
    const at = (s: string) => /b\.cpp:\d+:\d+: error: .*/.exec(s)?.[0];
    ok("エラー: 行と文が変わらない", !!at(e1.out) && at(e1.out) === at(e2.out), e1.out);
  }
  { // 部品を先に作っても、エラーになった C++ の行を知らせる (rt_debug.hpp は、-O0 のときだけ働く)
    const src = join(root, "c.cpp"), out = join(root, "c.exe");
    writeFileSync(src, cpp.replace('#include "rt.hpp"', '#include "rt.hpp"\n#include "rt_debug.hpp"').replace(/int main\([^)]*\) \{/, (m) => `${m} std::vector<int> v(1); try { std::cout << v.at(5); } catch (...) { std::cout << "行 " << rt_cur_line << std::endl; }`));
    const b = await run("g++", [...use!.args, "-Werror", ...use!.swap(flags), "-I", runtimeDir, "-o", out, src, ...use!.objs]);
    ok("エラーの行: 先に作った部品を使っても分かる", b.code === 0 && /行 [1-9]/.test((await run(out, [])).out), b.out);
  }
  { // 速い new と delete (rt_alloc.hpp)。同じものを 2 回 delete したら知らせる
    const src = join(root, "d.cpp"), out = join(root, "d.exe");
    writeFileSync(src, `#include "rt.hpp"\nint main(int n, char**) { int* p = new int(n); int* q = p; std::cout << *p << std::endl; delete p; if (n > 1) delete q; std::cout << "おわり" << std::endl; }\n`);
    const b = await run("g++", ["-std=c++20", "-DRT_FAST_NEW=2", "-static", "-I", runtimeDir, "-o", out, src]), one = await run(out, []), two = await run(out, ["x"]);
    ok("new と delete: 1 回ずつなら、ふつうに終わる", b.code === 0 && one.code === 0 && one.out.includes("おわり"), b.out + one.out);
    ok("new と delete: 2 回 delete すると、エラーで知らせる", two.code !== 0 && two.out.includes("2 回 delete") && !two.out.includes("おわり"), two.out);
  }
  appendFileSync(join(runtimeDir, "rt.hpp"), "\n// 変えた\n");
  ok("部品が変わったら、古いものは使わない", (await pch.use(cpp, flags)) === null);
  for (let i = 0; i < 3; i++) { const d = join(dir, `pch-${String(i).repeat(16)}`); mkdirSync(d); utimesSync(d, new Date(2020, 0, i + 1), new Date(2020, 0, i + 1)); }
  mkdirSync(join(dir, "ほか"));
  await done();
  ok("片付け: 最近の 3 つだけ残し、関係のないものは消さない", list().filter((n) => n.startsWith("pch-")).length === 3 && !list().includes("pch-0000000000000000") && list().includes("ほか"), list().join());
} finally { rmSync(root, { recursive: true, force: true }); }
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
