// bench/build.ts と bench/run.ts で使うもの。エディタの「実行」と同じ道具 (runner.cjs・pch.cjs) でビルドする。
import "../tests/tmp.ts";
import { execFile, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { convertWorkspace } from "../editor/core/convert.ts";
import { DEFS } from "../editor/core/defs.ts";
import { createBlock, newWorkspace } from "../editor/core/edit.ts";
import type { Workspace } from "../editor/core/edit.ts";
import type { Blk } from "../editor/core/model.ts";
import { toCpp } from "../src/pipeline.ts";

const require = createRequire(import.meta.url);
const { createRunner } = require("../runner.cjs"), { createPch } = require("../pch.cjs");
export const runtimeDir = fileURLToPath(new URL("../runtime", import.meta.url)), dir = mkdtempSync(join(tmpdir(), "clatch-bench-"));
export const pch = createPch({ execFile, dir: process.env.B_PCH ?? join(dir, "pch"), runtimeDir }) // B_PCH: 作った部品を残しておく所。何回も測るとき、作り直さずにすむ;
export const pchReady = async () => { while (pch.busy()) await new Promise((r) => setTimeout(r, 50)); };
// idle: ビルドだけして、できたプログラムは動かさない
let last = "";
export const lastError = () => last; // 最後に失敗した g++ の、終わり方
const watched = ((cmd: string, args: string[], o: any, cb: any) => execFile(cmd, args, o, (e: any, x: any, y: any) => { if (e && cmd === "g++") last = `${e.code} ${e.signal} ${e.killed} 出力 ${String(x).length}+${String(y).length}`; cb(e, x, y); })) as unknown;
export const makeRunner = (idle: boolean, usePch = true) => createRunner({ reuse: false, execFile: watched, tmpDir: join(dir, idle ? "b" : "r"), runtimeDir, pch: usePch ? pch : undefined,
  spawn: idle ? () => { const p: any = new EventEmitter(); for (const k of ["stdout", "stderr"]) { p[k] = new EventEmitter(); p[k].setEncoding = () => {}; } p.stdin = null; p.kill = () => {}; setImmediate(() => p.emit("close", 0)); return p; } : spawn });

export type B = (def: string, args?: Record<string, string>, ...bodies: Blk[][]) => Blk;
export function program(f: (b: B, top: (...x: Blk[]) => void) => void): { cpp: string; watch?: string; fast?: string } {
  const ws = newWorkspace();
  f((def, args = {}, ...bodies) => {
    const x = createBlock(ws, DEFS, def);
    for (const [k, v] of Object.entries(args)) { if (!(k in x.args)) throw new Error(`${def} に欄 ${k} はありません`); x.args[k] = { lit: v }; }
    bodies.forEach((l, i) => { x.bodies![`body${i}`] = l; });
    return x;
  }, (...blocks) => void ws.scripts.push({ id: `s${ws.scripts.length}`, x: 0, y: 0, blocks }));
  return compileWs(ws);
}
let still: "each" | undefined;
export function useStill<T>(how: "each", f: () => T): T { still = how; try { return f(); } finally { still = undefined; } } // 値を見る C++ を、くり返しの中でもいつも書き戻す形にする (tests/fuzz.ts)
export function compileWs(ws: Workspace, more: (ir: string) => string = (ir) => ir): { cpp: string; watch?: string; fast?: string } {
  const c = convertWorkspace(ws, DEFS), bad = c.diags.filter((d) => d.sev === "error");
  if (bad.length) throw new Error(bad.map((d) => d.msg).join(" | "));
  const r = toCpp(more(c.text), { watch: true, fast: true, still });
  if (!r.ok) throw new Error(r.errors.join(" | "));
  return { cpp: r.cpp, watch: r.watch, fast: r.fast };
}
