// fps の設定どおりの速さで動くかを、本物の SDL3 の窓で測る。
// 実行: node tests/fps.ts (g++ と SDL3 が必要。窓が 4 秒ほど開く)
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile, runExe, toCpp } from "../src/build.ts";
import { convertWorkspace } from "../editor/core/convert.ts";
import { DEFS } from "../editor/core/defs.ts";
import { createBlock, newWorkspace } from "../editor/core/edit.ts";

let good = 0, n = 0;
const ok = (name: string, cond: boolean, detail = "") => { n++; if (cond) good++; else console.log(`NG  ${name} ${detail}`); };
const ws = newWorkspace(), b = (def: string, args: Record<string, string> = {}, body?: any[]) => { const x: any = createBlock(ws, DEFS, def); for (const [k, v] of Object.entries(args)) x.args[k] = { lit: v }; if (body) x.bodies.body0 = body; return x; };
const measure = () => [b("repeat", { count: "5" }, [b("wait_frame")]), b("decl", { type: "double", name: "t", value: "time_ms()" }), b("decl", { type: "int", name: "c", value: "0" }), b("while", { cond: "time_ms() - t < 500" }, [b("clear_all"), b("wait_frame"), b("inc", { target: "c" })]), b("print", { value: "c * 1000 / (time_ms() - t)" })];
ws.scripts.push({ id: "s1", x: 0, y: 0, blocks: [b("main"), b("scope", {}, measure()), b("for_each", { name: "f", list: "vector<int>{30, 60, 120, 240, 0}" }, [b("set_fps", { fps: "f" }), ...measure()]), b("exit", { code: "0" })] });
const c = convertWorkspace(ws, DEFS), r = toCpp(`${c.text}\nstage 320 240 "fps" fps 144\n`);
if (c.diags.length || !r.ok) { console.log(c.diags.map((d) => d.msg).join(" | "), r.ok ? "" : r.errors.join(" | ")); process.exit(1); }
ok("設定の fps が C++ に出る", r.cpp.includes('rt_set_fps(144, "");'));
const x = compile(r.cpp, { outDir: join(tmpdir(), "clatch-fps"), name: "fps", sdl: true });
if (!x.ok) { console.log(x.log); process.exit(1); }
const o = runExe(x.exe), got = o.stdout.trim().split("\n").map(Number);
[144, 30, 60, 120, 240].forEach((want, i) => ok(`${want} fps`, Math.abs(got[i] - want) <= want * 0.06, `${got[i]?.toFixed(1)}`));
ok("上限なし: 240 より速い", got[5] > 300, String(got[5]));
if (process.env.SHOW) console.log(got.map((v) => v.toFixed(1)).join(" "));
const bad = toCpp(`${c.text}\nstage 320 240 fps 5000\n`);
ok("大きすぎる fps はエラー", !bad.ok && bad.errors.join().includes("1〜1000"), bad.ok ? "" : bad.errors.join());

console.log(`${good}/${n} 件が期待どおり`);
process.exit(good === n ? 0 : 1);
