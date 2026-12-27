// ビルドと実行の管理 (runner.cjs) のテスト。偽の g++・偽の実行プログラムで、Electron なしに確かめる。
// 実行: node tests/runner.ts
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { CMD_APT, CMD_MSYS, CMD_PACKAGES, CMD_PATH, toolSteps } from "../editor/core/tools.ts";

const { userFlags } = createRequire(import.meta.url)("../pch.cjs");
const { createRunner } = createRequire(import.meta.url)("../runner.cjs");
let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); } };
const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));

// auto: g++ が数ms で終わる / manual: 自分で finish() するまで終わらない
function fakes(mode: "auto" | "manual", platform = "linux", gpp: { err?: any; log?: string } = {}, more: Record<string, unknown> = {}) {
  const exec: any[] = [], spawned: any[] = [];
  const execFile = (cmd: string, args: string[], opts: any, cb?: any) => {
    const done = typeof opts === "function" ? opts : cb;
    if (cmd === "taskkill") { exec.push({ cmd, args }); done?.(null, "", ""); return {}; }
    const rec: any = { cmd, args, killed: false, finish: (err: any = null, out = "", errOut = "") => done(err, out, errOut) };
    rec.proc = { pid: 4321, kill: () => { rec.killed = true; setTimeout(() => rec.finish(Object.assign(new Error("killed"), { killed: true })), 1); } };
    exec.push(rec);
    if (mode === "auto") setTimeout(() => rec.finish(gpp.err ?? null, "", gpp.log ?? ""), 5);
    return rec.proc;
  };
  const spawn = (exe: string, args: string[], opts: any) => {
    const p: any = new EventEmitter();
    p.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
    p.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
    p.pid = 9876;
    p.killed = false;
    p.kill = () => { p.killed = true; };
    spawned.push({ exe, args, opts, proc: p });
    return p;
  };
  const runner = createRunner({ execFile, spawn, tmpDir: join(tmpdir(), "clatch-runner-test"), runtimeDir: "/rt", platform, ...more });
  return { exec, spawned, runner };
}
const collect = () => { const ev: [string, unknown][] = []; return { ev, send: (t: string, d: unknown) => void ev.push([t, d]) }; };

// 0. 細切れに届いた文字
{
  const f = fakes("auto", "linux"), c = collect();
  await f.runner.build({ cpp: "int main(){}", opt: "O0", projectDir: tmpdir() }, c.send);
  const p = f.spawned[0].proc;
  for (const d of ["実行時エ", "ラー: 0で割りました (L", "3)\n次の", "行"]) p.stderr.emit("data", d);
  ok("細切れ: エラーの文は、行がそろってから届く", JSON.stringify(c.ev) === JSON.stringify([["stderr", "実行時エラー: 0で割りました (L3)\n"]]), JSON.stringify(c.ev));
  p.stdout.emit("data", "名前は? ");
  ok("細切れ: ふつうの出力は、改行がなくてもすぐ届く", c.ev.at(-1)![1] === "名前は? ");
  p.emit("exit", 3);
  p.stdout.emit("data", "最後\n");
  p.emit("close", 3);
  ok("細切れ: 残りを全部届けてから、終了を 1 回だけ伝える", JSON.stringify(c.ev.slice(2)) === JSON.stringify([["stdout", "最後\n"], ["stderr", "次の行"], ["exit", 3]]), JSON.stringify(c.ev));
}
// 1. 普通のビルドと実行
{
  const f = fakes("auto", "linux", { log: "warn\n" });
  const c = collect();
  const r = await f.runner.build({ cpp: "int main(){}", opt: "O2", projectDir: tmpdir() }, c.send);
  ok("通常: ビルドして、プログラムを起動する", r.ok && r.log === "warn\n" && f.spawned.length === 1 && f.spawned[0].opts.cwd === tmpdir());
  ok("通常: g++ の引数 (C++20, 最適化, runtime)", f.exec[0].args.includes("-std=c++20") && f.exec[0].args.includes("-O2") && !f.exec[0].args.includes("-fwrapv") && f.exec[0].args.includes("/rt"));
  ok("通常: ステージを使わなければ SDL3 なし。Linux では -static もなし", !f.exec[0].args.includes("-lSDL3") && !f.exec[0].args.includes("-static"));
  f.spawned[0].proc.stdout.emit("data", "hello\n");
  f.spawned[0].proc.stderr.emit("data", "err\n");
  f.spawned[0].proc.emit("close", 0);
  ok("通常: 出力と終了が届く", JSON.stringify(c.ev) === JSON.stringify([["stdout", "hello\n"], ["stderr", "err\n"], ["exit", 0]]));
}
// 2. ステージを使うコードは SDL3、Windows では静的リンク
{
  const f = fakes("auto");
  await f.runner.build({ cpp: "rt_stage_enable(640, 480);", opt: "O0" }, () => {});
  ok("SDL3: ステージを使うコードは -DRT_SDL3 と -lSDL3 (-lSDL3 はファイルの後ろ)", f.exec[0].args.includes("-DRT_SDL3") && f.exec[0].args.at(-1) === "-lSDL3");
  const w = fakes("auto", "win32");
  await w.runner.build({ cpp: "int main(){}", opt: "O0" }, () => {});
  ok("Windows: SDL3 を使わないときは -static、実行ファイルは .exe", w.exec[0].args.includes("-static") && w.spawned[0].exe.endsWith("prog.exe"));
  const bad = fakes("auto");
  await bad.runner.build({ cpp: "", opt: "O9" }, () => {});
  ok("最適化の指定が不正なら -O0", bad.exec[0].args.includes("-O0"));
}
// 2b. 先に作った部品があるとき、「確認用」は軽く最適化する。終わらなければ、なしでやり直す
{
  const pch = { use: async () => ({ args: ["-DP"], objs: ["parts.o"], swap: userFlags, drop: async () => {} }) }, o1 = (e: any) => e.args.includes("-O1");
  const f = fakes("auto", "linux", {}, { pch });
  await f.runner.build({ cpp: "int main(){}", opt: "O0" }, () => {});
  await f.runner.build({ cpp: "int main(){}", opt: "O2" }, () => {});
  ok("軽い最適化: 「確認用」だけ", f.exec.map(o1).join() === "true,false" && !f.exec[0].args.includes("-O0") && f.exec[1].args.includes("-O2") && f.exec[1].args.includes("-fpeel-loops") && f.exec[1].args.includes("-ftree-partial-pre") && !f.exec[0].args.includes("-fpeel-loops"), JSON.stringify(f.exec.map((e) => e.args)));
  const g = fakes("manual", "linux", {}, { pch, limit: 30 }), p = g.runner.build({ cpp: "int main(){}", opt: "O0" }, () => {});
  await wait(150);
  ok("軽い最適化: 終わらなければ止めて、なしでやり直す", g.exec.length === 2 && g.exec[0].killed && o1(g.exec[0]) && !o1(g.exec[1]) && g.exec[1].args.includes("-O0") && g.exec[1].args.includes("parts.o"), JSON.stringify(g.exec.map((e) => e.args)));
  g.exec[1].finish();
  ok("軽い最適化: やり直したものが動く", (await p).ok && g.spawned.length === 1);
  const q = g.runner.build({ cpp: "int main(){}", opt: "O0" }, () => {});
  await wait();
  ok("軽い最適化: 一度終わらなかったら、次からは使わない", g.exec.length === 3 && !o1(g.exec[2]));
  g.exec[2].finish();
  await q;
  const h = fakes("manual", "linux", {}, { pch, limit: 30 }), s = h.runner.build({ cpp: "int main(){}", opt: "O0" }, () => {});
  await wait(10);
  h.runner.stop();
  await wait(100);
  ok("軽い最適化: 途中で「停止」したら、やり直さない", (await s).cancelled === true && h.exec.length === 1);
  const x = fakes("auto", "linux", {}, { arch: "x64" }), a = fakes("auto", "linux", {}, { arch: "arm64" });
  for (const r of [x, a]) await r.runner.build({ cpp: "int main(){}", opt: "O2" }, () => {});
  ok("CPU の命令の指定は、x64 のときだけ", x.exec[0].args.includes("-march=native") && !a.exec[0].args.includes("-march=native"));
}
// 2c. 何も変えずにもう一度「実行」したら、ビルドしないで動かす
{
  const rt = join(tmpdir(), `clatch-reuse-${process.pid}`), out = join(tmpdir(), "clatch-runner-test", "prog");
  mkdirSync(rt, { recursive: true }); mkdirSync(join(out, ".."), { recursive: true }); writeFileSync(join(rt, "rt.hpp"), "1"); writeFileSync(out, "exe");
  const f = fakes("auto", "linux", { log: "warn\n" }, { runtimeDir: rt }), go = (more = {}) => f.runner.build({ cpp: "int main(){}", opt: "O0", ...more }, () => {});
  await go(); const again = await go();
  ok("もう一度: 同じなら、ビルドしないで動かす", f.exec.filter((e) => e.cmd === "g++").length === 1 && f.spawned.length === 2 && again.ok && again.log === "warn\n");
  const builds = async (more = {}) => { const n = f.exec.length; await go(more); return f.exec.length - n; };
  ok("もう一度: C++ や最適化を変えたら、ビルドする", await builds({ cpp: "int main(){ }" }) === 1 && await builds({ opt: "O2" }) === 1 && await builds({ opt: "O2" }) === 0 && await builds({ opt: "O2", watch: "int main(){};" }) === 1);
  writeFileSync(join(rt, "rt.hpp"), "22"); ok("もう一度: ランタイムが変わったら、ビルドする", await builds() === 1 && await builds() === 0);
  writeFileSync(out, "ほかのもの"); ok("もう一度: 実行ファイルが変わっていたら、ビルドする", await builds() === 1);
  const n = fakes("auto", "linux", { err: new Error("だめ") }, { runtimeDir: rt });
  for (let i = 0; i < 2; i++) await n.runner.build({ cpp: "x", opt: "O0" }, () => {});
  ok("もう一度: 失敗したものは、残さない", n.exec.length === 2 && !n.spawned.length);
  rmSync(rt, { recursive: true, force: true }); rmSync(out, { force: true });
}
// 3. ビルド中に「停止」: 起動しない (今回のバグ)
{
  const f = fakes("manual");
  const c = collect();
  const p = f.runner.build({ cpp: "int main(){}", opt: "O0" }, c.send);
  await wait();
  ok("停止(ビルド中): g++ が走っている", f.exec.length === 1 && !f.exec[0].killed);
  f.runner.stop();
  ok("停止(ビルド中): g++ を止める", f.exec[0].killed);
  const r = await p;
  ok("停止(ビルド中): 取り消しとして終わり、プログラムは起動しない", r.cancelled === true && r.ok === false && f.spawned.length === 0);
}
// 4. 止めたつもりの g++ が、そのあと成功で終わっても (Windows の孫プロセス等)、起動しない
{
  const f = fakes("manual");
  const p = f.runner.build({ cpp: "int main(){}", opt: "O0" }, () => {});
  await wait();
  f.runner.stop();
  f.exec[0].finish(null, "", ""); // 遅れて、成功で終わった
  const r = await p;
  ok("停止(ビルド中): 遅れて成功で終わっても、起動しない", r.cancelled === true && f.spawned.length === 0);
}
// 5. 実行中に「停止」
{
  const f = fakes("auto");
  const c = collect();
  await f.runner.build({ cpp: "int main(){}", opt: "O0" }, c.send);
  f.runner.stop();
  ok("停止(実行中): プログラムを止める", f.spawned[0].proc.killed);
  f.spawned[0].proc.stdout.emit("data", "late\n");
  f.spawned[0].proc.emit("close", 1);
  ok("停止(実行中): 止めたあとの出力と終了は、画面に送らない", c.ev.length === 0);
}
// 6. 実行中に、もう一度ビルド: 古いプログラムを止め、古い出力は捨てる
{
  const f = fakes("auto");
  const c = collect();
  await f.runner.build({ cpp: "A", opt: "O0" }, c.send);
  await f.runner.build({ cpp: "B", opt: "O0" }, c.send);
  ok("再実行: 古いプログラムが止まり、新しいのが起動する", f.spawned[0].proc.killed && f.spawned.length === 2 && !f.spawned[1].proc.killed);
  f.spawned[0].proc.stdout.emit("data", "old\n");
  f.spawned[1].proc.stdout.emit("data", "new\n");
  ok("再実行: 古い出力は捨てて、新しい出力だけ届く", JSON.stringify(c.ev) === JSON.stringify([["stdout", "new\n"]]));
}
// 7. ビルド中に、もう一度ビルド (停止せずに押し直した場合): 古いビルドは取り消される
{
  const f = fakes("manual");
  const p1 = f.runner.build({ cpp: "A", opt: "O0" }, () => {});
  await wait();
  const p2 = f.runner.build({ cpp: "B", opt: "O0" }, () => {});
  await wait();
  f.exec[1].finish(null, "", ""); // 新しいほうが成功
  const r2 = await p2;
  const r1 = await p1;
  ok("ビルドの重なり: 古いビルドは取り消され、新しいものだけが起動する", r1.cancelled === true && r2.ok === true && f.spawned.length === 1);
}
// 8. g++ がない / コンパイルエラー
{
  const f = fakes("auto", "linux", { err: Object.assign(new Error("x"), { code: "ENOENT" }) });
  const r = await f.runner.build({ cpp: "x", opt: "O0" }, () => {});
  ok("g++ がない: 分かりやすいメッセージ", !r.ok && r.log.includes("g++ が見つかりません") && f.spawned.length === 0);
  const g = fakes("auto", "linux", { err: new Error("failed"), log: "error: expected ';'\n" });
  const r2 = await g.runner.build({ cpp: "x", opt: "O0" }, () => {});
  ok("コンパイルエラー: g++ の出力を返し、起動しない", !r2.ok && r2.log.includes("expected ';'") && g.spawned.length === 0);
}
// 9. Windows: g++ の子プロセスまで止める
{
  const f = fakes("manual", "win32");
  const p = f.runner.build({ cpp: "x", opt: "O0" }, () => {});
  await wait();
  f.runner.stop();
  ok("Windows: 停止は taskkill /T /F で、子プロセスごと止める", f.exec.some((e) => e.cmd === "taskkill" && e.args.join(" ") === "/pid 4321 /T /F"));
  f.exec[0].finish(new Error("killed"));
  await p;
}
// 10. g++ と SDL3 の確認
{
  const { checkTools, createSdlFinder } = createRequire(import.meta.url)("../toolcheck.cjs");
  // have: 見つかるライブラリ (null なら g++ がない) / files: あるファイル
  const check = (have: string[] | null, files: string[] = [], platform = "win32") => checkTools({
    platform,
    exists: async (p: string) => files.some((f) => p.endsWith(f)),
    execFile: (_c: string, args: string[], _o: any, cb: any) => {
      if (!have) return cb(Object.assign(new Error("x"), { code: "ENOENT" }), "");
      const name = args[0].split("=")[1];
      cb(null, name ? (have.includes(name) ? `C:/lib/${name}\r\n` : `${name}\r\n`) : "16.1.0\r\n");
    },
  });
  const all = await check(["libSDL3.dll.a"], ["bash.exe"]);
  ok("確認: 両方ある", all.ok && all.gpp === "16.1.0" && all.sdl);
  const noSdl = await check([], ["bash.exe"]);
  ok("確認: SDL3 だけない", !noSdl.ok && noSdl.gpp === "16.1.0" && !noSdl.sdl && noSdl.msys);
  const none = await check(null);
  ok("確認: 何もない", !none.ok && none.gpp === null && !none.msys && !none.gppOffPath);
  const off = await check(null, ["bash.exe", "g++.exe"]);
  ok("確認: g++ はあるが PATH にない", !off.ok && off.gppOffPath);
  // Linux: 小さなプログラムを本当にビルドして確かめる。good: 成功するリンクの引数
  const linux = (good: string | null, bundled = true) => {
    const tried: string[][] = [];
    const execFile = (_c: string, args: string[], _o: any, cb: any) => {
      if (args[0] === "-dumpfullversion") return cb(null, "13.3.0\n");
      tried.push(args);
      cb(good !== null && args.some((a) => a.endsWith(good)) ? null : new Error("x"), "");
    };
    const findSdl = createSdlFinder({ execFile, exists: async () => bundled, dir: "/v" });
    return { tried, execFile, findSdl, check: () => checkTools({ execFile, exists: async () => false, findSdl, platform: "linux" }) };
  };
  const own = linux("libSDL3.so.0"), sys = linux("-lSDL3"), old = linux("-lSDL3", false), no = linux(null);
  ok("Linux: 同梱の SDL3 を先に使う", (await own.check()).ok && own.tried.length === 1 && (await own.findSdl()).flags[0] === "-I");
  ok("Linux: 同梱のものが使えなければ、入っているものを使う", (await sys.check()).ok && sys.tried.length === 2 && (await sys.findSdl()).libs.join() === "-lSDL3");
  ok("Linux: 同梱がなくても、入っていれば使える", (await old.check()).ok && old.tried.length === 1);
  const noT = await no.check();
  ok("Linux: どちらもなければ、ないと言う", !noT.ok && !noT.sdl && noT.gpp === "13.3.0" && !toolSteps(noT)[0].cmd);
  await no.check();
  ok("Linux: 見つからなかったときは、次も調べ直す", no.tried.length === 4);
  ok("Linux: g++ がなければ、apt のコマンドを出す", toolSteps({ ...noT, gpp: null })[0].cmd === CMD_APT);
  {
    const seen: string[][] = [];
    const run = createRunner({ platform: "linux", tmpDir: join(tmpdir(), "clatch-runner-test"), runtimeDir: "/rt", findSdl: own.findSdl,
      execFile: (_c: string, args: string[], _o: any, cb: any) => { seen.push(args); setTimeout(() => cb(new Error("x"), "", "x"), 1); return { kill() {} }; }, spawn: () => ({}) });
    await run.build({ cpp: "rt_stage_enable(1, 1);", opt: "O0" }, () => {});
    await run.build({ cpp: "int main(){}", opt: "O0" }, () => {});
    ok("Linux: 実行のビルドも、同梱の SDL3 を使う", seen[0].some((a) => a.endsWith("libSDL3.so.0")) && seen[0].includes("-I") && !seen[0].includes("-lSDL3"));
    ok("Linux: 画面を使わないビルドには、SDL3 を付けない", !seen[1].some((a) => a.includes("SDL3")));
  }
  const cmds = (t: any) => toolSteps(t).map((s) => s.cmd).filter(Boolean);
  ok("案内: 足りないものだけを順に出す", !toolSteps(all).length && cmds(noSdl).join() === CMD_PACKAGES && cmds(none).join() === [CMD_MSYS, CMD_PACKAGES, CMD_PATH].join() && cmds(off).join() === CMD_PATH);
  for (const log of ["rt_stage.hpp:87:10: fatal error: SDL3/SDL.h: No such file or directory", "ld.exe: cannot find -lSDL3: No such file or directory"]) {
    const f = fakes("auto", "win32", { err: new Error("failed"), log });
    const r = await f.runner.build({ cpp: "rt_stage_enable(1, 1);", opt: "O0" }, () => {});
    ok("SDL3 がない: 英語のエラーの代わりに日本語で出す", !r.ok && r.missing === "sdl" && r.log.startsWith("SDL3 が見つかりません") && !f.spawned.length);
  }
}
// 11. 先に作った部品 (pch) を使うビルド
{
  const make = (fail: string | null) => {
    const f: any = { exec: [], dropped: false };
    f.runner = createRunner({
      platform: "linux", tmpDir: join(tmpdir(), "clatch-runner-test"), runtimeDir: "/rt", spawn: () => Object.assign(new EventEmitter(), { stdout: Object.assign(new EventEmitter(), { setEncoding() {} }), stderr: Object.assign(new EventEmitter(), { setEncoding() {} }), kill() {} }),
      pch: { use: async () => ({ args: ["-include", "/p/pre.hpp"], drop: async () => { f.dropped = true; } }) },
      execFile: (_c: string, args: string[], _o: any, cb: any) => { f.exec.push(args); const bad = fail !== null && args.includes("-include"); setTimeout(() => cb(bad ? new Error("x") : null, "", bad ? fail : ""), 1); return { kill() {} }; },
    });
    return f;
  };
  const a = make(null), b = make("cc1plus.exe: fatal error: had to relocate PCH"), c = make("prog.cpp:5:1: error: expected ';'");
  const [ra, rb, rc] = [await a.runner.build({ cpp: "x", opt: "O0" }, () => {}), await b.runner.build({ cpp: "x", opt: "O0" }, () => {}), await c.runner.build({ cpp: "x", opt: "O0" }, () => {})];
  ok("部品: あれば使う", ra.ok && a.exec.length === 1 && a.exec[0].includes("-include"));
  ok("部品: 部品のせいで失敗したら、捨てて、使わずにやり直す", rb.ok && b.dropped && b.exec.length === 2 && !b.exec[1].includes("-include"));
  ok("部品: 普通のエラーでは、やり直さない", !rc.ok && !c.dropped && c.exec.length === 1);
}
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
