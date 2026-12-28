// IRテキスト -> C++ -> 実行ファイル -> 実行。同梱コンパイラ(試作では手元の g++)を呼ぶ薄い層。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const runtimeDir = join(dirname(fileURLToPath(import.meta.url)), "..", "runtime");

import { toCpp as toCpp0 } from "./pipeline.ts";
import type { Compiled } from "./pipeline.ts";
import { splitCpp } from "./split.ts";
export type { Compiled } from "./pipeline.ts";

// CLATCH_WATCH=1 でテストを動かすと、「止めて、今の値を見る」ための仕掛けを入れた C++ で、同じ答えになるかを確かめる
const WATCH = process.env.CLATCH_WATCH === "1";
// CLATCH_FAST=1 なら、「速い」「とても速い」で裏で使う C++ (runtime/rt_fast.hpp) で、同じ答えになるかを確かめる
const QUICKER = process.env.CLATCH_FAST === "1";
// CLATCH_SPLIT=1 なら、文をばらばらに 3 つのスプライトへ入れて、.hpp と .cpp に分けてビルドしても、同じ答えになるかを確かめる
const SPLIT = process.env.CLATCH_SPLIT;
export function toCpp(src: string): Compiled {
  const r = toCpp0(src, { watch: WATCH, fast: QUICKER });
  if (r.ok && QUICKER) return { ...r, cpp: r.fast ?? r.cpp };
  return r.ok && WATCH ? { ...r, cpp: r.watch ?? "#error 仕掛けを入れると、行の数が変わる" } : r;
}

// 仕掛けを入れるときは、エディタの「実行」と同じように、先に作った部品 (pch.cjs) も使う。部品は、最初に使うときに作って、一時フォルダに残す
const { quickHead, slim, partFlags, userFlags, QUICK } = createRequire(import.meta.url)("../pch.cjs") as { quickHead(head: string, light: boolean): string; slim(text: string): string; partFlags(f: string[]): string[]; userFlags(f: string[]): string[]; QUICK: string };
const { FAST, OWN_NEW } = createRequire(import.meta.url)("../runner.cjs") as { FAST: string[]; OWN_NEW: RegExp };
export const FAST_FLAGS = process.arch === "x64" ? FAST : [];
const ready = new Map<string, string | null>();
function quickParts(cpp: string, flags: string[]): string | null {
  const head = `${[...cpp.slice(0, cpp.indexOf('#include "rt.hpp"')).matchAll(/^#define RT_\w+/gm)].map((m) => m[0]).sort().join("\n")}\n#include "rt.hpp"\n`, key = [head, ...flags].join(" "), light = flags.includes("-O0");
  const old = ready.get(key);
  if (old !== undefined) return old;
  const files = readdirSync(runtimeDir).map((f) => { const s = statSync(join(runtimeDir, f)); return `${f} ${s.size} ${s.mtimeMs}`; });
  const dir = join(tmpdir(), `clatch-quick-${createHash("sha256").update([key, ...userFlags(flags), quickHead(head, light), slim.toString(), ...files].join("\n")).digest("hex").slice(0, 16)}`), tmp = `${dir}.${process.pid}`;
  let at: string | null = dir;
  if (!existsSync(dir)) {
    mkdirSync(join(tmp, "rt"), { recursive: true });
    for (const f of readdirSync(runtimeDir)) if (/\.(h|hpp)$/.test(f)) writeFileSync(join(tmp, "rt", f), slim(readFileSync(join(runtimeDir, f), "utf8")));
    writeFileSync(join(tmp, "pre.hpp"), quickHead(head, light));
    writeFileSync(join(tmp, "parts.cpp"), `#define RT_PART\n${head}`);
    const run = (args: string[]) => { const r = spawnSync("g++", args, { encoding: "utf8" }); if (r.status !== 0) throw new Error(`先に作る部品のビルドに失敗: ${r.stderr}`); };
    run([...partFlags(flags), QUICK, "-I", runtimeDir, "-c", "-o", join(tmp, "parts.o"), join(tmp, "parts.cpp")]);
    run([...userFlags(flags), QUICK, "-I", join(tmp, "rt"), "-x", "c++-header", "-o", join(tmp, "pre.hpp.gch"), join(tmp, "pre.hpp")]);
    try { renameSync(tmp, dir); } catch { if (existsSync(dir)) rmSync(tmp, { recursive: true, force: true }); else at = tmp; } // 同時に動いているテストが、先に作った
  }
  ready.set(key, at);
  return at;
}

export interface BuildOptions {
  outDir: string;
  name: string;
  opt?: string; // "O0"(確認用) / "O2" / "O3"
  sdl?: boolean; // SDL3 のウィンドウで実行する (なければウィンドウなしの確認用)
}

export function compile(cpp: string, o: BuildOptions): { ok: boolean; exe: string; log: string } {
  mkdirSync(o.outDir, { recursive: true });
  const exe = join(o.outDir, o.name + (process.platform === "win32" ? ".exe" : ""));
  const cppPath = join(o.outDir, o.name + ".cpp");
  writeFileSync(cppPath, cpp, "utf8");
  const files = SPLIT ? splitCpp(cpp, (row) => ["Player", "敵", "ステージ"][(row * 2654435761 * Number(SPLIT) >>> 7) % 3]) : [], dir = join(o.outDir, `${o.name}_split`);
  if (files.length > 1) { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir); for (const f of files) writeFileSync(join(dir, f.name), f.text, "utf8"); }
  const sources = files.length > 1 ? files.filter((f) => f.name.endsWith(".cpp")).map((f) => join(dir, f.name)) : [cppPath];
  const flags = ["-std=c++20", `-${o.opt ?? "O0"}`, ...(o.opt === "O2" ? ["-fpeel-loops", "-ftree-partial-pre"] : []), ...(WATCH ? ["-DRT_WATCH"] : []), ...(o.sdl ? ["-DRT_SDL3"] : []), ...(process.platform !== "win32" ? ["-pthread"] : [])];
  if (WATCH) flags.push(...(flags[1] === "-O0" ? ["-foptimize-sibling-calls"] : []), ...(process.arch === "x64" ? FAST : []), ...(/\berrno\b/.test(cpp) ? [] : ["-fno-math-errno"])); // runner.cjs と同じ
  if (QUICKER && process.arch === "x64") flags.push(...FAST);
  const quickNew = WATCH && !OWN_NEW.test(cpp);
  if (quickNew) flags.push(`-DRT_FAST_NEW=${flags[1] === "-O0" ? 2 : 1}`);
  const quick = (WATCH || SPLIT) && cpp.includes('#include "rt.hpp"') ? quickParts(cpp, flags) : null;
  const args = [...(quick ? [QUICK, "-include", join(quick, "pre.hpp"), "-I", join(quick, "rt")] : []), ...(quick ? userFlags(flags) : flags), "-I", runtimeDir, "-o", exe, ...sources, ...(quick ? [join(quick, "parts.o")] : [])];
  if (o.sdl) args.push(...(quickNew && process.platform === "win32" ? ["-static", "-l:libSDL3.dll.a"] : ["-lSDL3"])); // SDL3 は DLL を使う
  else if (process.platform === "win32") args.push("-static"); // DLLなしで単体で動くように
  if (process.platform === "win32") args.push("-Wl,--stack,8388608"); // runner.cjs と同じ
  const r = spawnSync("g++", args, { encoding: "utf8", timeout: 120000 });
  if (r.error) return { ok: false, exe, log: `g++ を起動できませんでした: ${r.error.message}` };
  return { ok: r.status === 0, exe, log: (r.stdout ?? "") + (r.stderr ?? "") };
}

export function runExe(exe: string, frames?: number, cwd?: string) {
  const args = frames === undefined ? [] : [String(frames)];
  const r = spawnSync(exe, args, { encoding: "utf8", cwd }); // 実行時の作業フォルダ = プロジェクトフォルダ
  // Windows の改行 (\r\n) をそろえて、どの環境でも同じ結果と比べられるようにする
  const lf = (t: string | null) => (t ?? "").replace(/\r\n/g, "\n");
  return { code: r.status ?? -1, stdout: lf(r.stdout), stderr: lf(r.stderr) };
}
