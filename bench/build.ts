// ビルドの速さを測る。「▶ 実行」を押してから、プログラムができるまでの時間 (秒)。
// 実行: node bench/build.ts [結果を書くファイル.json] (g++ と SDL3 が必要)
// 一部だけ測る: ONLY=プログラムの名前の一部、MODE=設定の名前の一部
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { joinSprites } from "../editor/core/edit.ts";
import { hitsToIr } from "../editor/core/hitbox.ts";
import { compileWs, dir, makeRunner, pch, pchReady, program, runtimeDir } from "./kit.ts";
import { countBlocks, makeWs, median } from "./make.ts";

const { exportGame } = createRequire(import.meta.url)("../exporter.cjs");
const { execFile } = await import("node:child_process");
const out: Record<string, Record<string, number>> = {}, only = process.env.ONLY ?? "";
const note = (what: string, at: string, v: number) => { (out[what] ??= {})[at] = Math.round(v * 100) / 100; console.log(`${what} [${at}] ${v.toFixed(2)}`); };
const time = async (f: () => Promise<any>) => { const t = performance.now(), r = await f(); if (!r.ok) throw new Error(r.log.slice(0, 1500)); return (performance.now() - t) / 1000; };

interface Prog { cpp: string; watch?: string; assets?: { path: string; dataUrl: string }[] }
const progs: Record<string, () => Prog> = {
  "文字を出すだけ": () => program((b, top) => top(b("main"), b("print", { value: '"こんにちは"' }))),
  "コインジャンプ": () => {
    const p = JSON.parse(readFileSync(new URL("../examples/coin_jump.clatch.json", import.meta.url), "utf8")), all = p.sprites.map((s: any) => ({ id: s.id, ws: s.ws })), cs = p.sprites.flatMap((s: any) => s.costumes ?? []), ss = p.sprites.flatMap((s: any) => s.sounds ?? []);
    const x = compileWs(joinSprites(all).ws, (ir) => `${ir}${cs.map((c: any, i: number) => `costume _#cst${i} name ${JSON.stringify(c.name)} "c${i}.png"${hitsToIr(c.hits)}\n`).join("")}${ss.map((s: any, i: number) => `sound _#snd${i} name ${JSON.stringify(s.name)} "s${i}.wav"\n`).join("")}`);
    return { ...x, assets: cs.map((c: any, i: number) => ({ path: `c${i}.png`, dataUrl: c.dataUrl })) };
  },
};
for (const n of [1000, 3000]) { const ws = makeWs(n); progs[`ブロック ${countBlocks(ws)}個`] = () => compileWs(ws); }

const fast = makeRunner(true), plain = makeRunner(true, false), send = () => {};
for (const [name, get] of Object.entries(progs)) {
  if (only && !name.includes(only)) continue;
  const p = get(), modes: [string, any][] = [["確認用 (はじめの設定)", { ...p, opt: "O0" }], ["確認用・値を見ない", { ...p, watch: undefined, opt: "O0" }], ["速い (O2)", { ...p, watch: undefined, opt: "O2" }], ["とても速い (O3)", { ...p, watch: undefined, opt: "O3" }]];
  for (const [mode, req] of modes) {
    if (process.env.MODE && !mode.includes(process.env.MODE)) continue;
    if (mode === modes[0][0]) note(`${mode}: 部品を作る前`, name, await time(() => plain.build(req, send)));
    const t = performance.now();
    await fast.build(req, send); // なければ、ここで裏で作り始める
    await pchReady();
    if (mode === modes[0][0]) note("(裏で部品を作り終わるまで)", name, (performance.now() - t) / 1000);
    const v: number[] = [];
    for (let i = 0; i < 3; i++) v.push(await time(() => fast.build(req, send)));
    note(mode, name, median(v));
    if (mode === modes[0][0]) { // コンパイルと、つなぐ (リンク) 時間に分ける
      const sdl = p.cpp.includes("rt_stage_enable("), flags = ["-std=c++20", "-O0", "-foptimize-sibling-calls", ...(sdl ? ["-DRT_SDL3"] : []), "-DRT_WATCH"], use = await pch.use(p.cpp, flags), o = join(dir, "x.o"), src = join(dir, "x.cpp");
      writeFileSync(src, p.watch!);
      const one = (a: string[]) => { const s: number[] = []; for (let i = 0; i < 3; i++) { const q = performance.now(); execFileSync("g++", a); s.push((performance.now() - q) / 1000); } return median(s); };
      note("  うち、C++ を読んで訳す", name, one([...(use?.args ?? []), ...flags, "-pipe", "-c", "-I", runtimeDir, "-o", o, src]));
      note("  うち、つないで exe にする", name, one([o, ...(use?.objs ?? []), "-o", join(dir, "x.exe"), ...(sdl ? ["-lSDL3"] : ["-static"]), "-Wl,--stack,8388608"]));
    }
  }
  if (name === "コインジャンプ") for (const [as, single] of [["書き出し (フォルダ)", false], ["書き出し (exe 1個)", true]] as const) note(as, name, await time(() => exportGame({ execFile, tmpDir: join(dir, "e"), runtimeDir }, { cpp: p.cpp, assets: p.assets }, join(dir, single ? "one" : "many"), "game", single)));
}
const size = (d: string): number => readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(join(d, e.name)) : statSync(join(d, e.name)).size), 0);
note("(残しておく部品の大きさ MB)", "全部", size(process.env.B_PCH ?? join(dir, "pch")) / 1e6);
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(out, null, 1));
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
