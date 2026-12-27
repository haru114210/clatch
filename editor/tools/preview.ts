// 確認用: サンプルのブロックを配置して PNG にする (ImageMagick の convert が必要。開発用のみ)。
// 使い方: node editor/tools/preview.ts [出力.png] [テーマ.json]
import { spawnSync } from "node:child_process";
import { DEFS } from "../core/defs.ts";
import { estimateWidth, layoutScripts } from "../core/layout.ts";
import type { Arg, Blk, Script } from "../core/model.ts";
import type { Scene } from "../core/scene.ts";
import { readFileSync } from "node:fs";
import { DEFAULT_THEME, parseTheme } from "../core/theme.ts";

export function renderPng(sc: Scene, out: string, bg = "#f1f5f9", font = process.env.PREVIEW_FONT ?? "Noto-Sans-CJK-JP"): void {
  const args = ["-density", "72", "-size", `${Math.ceil(sc.w)}x${Math.ceil(sc.h)}`, `xc:${bg}`, "-font", font];
  for (const it of sc.items) {
    if (it.t === "path") {
      args.push("-fill", it.fill, "-stroke", it.stroke ?? "none", "-strokewidth", String(it.sw ?? 1), "-draw", `path '${it.d}'`);
    } else {
      const s = it.s.replace(/\\/g, "\\\\").replace(/%/g, "%%");
      args.push("-stroke", "none", "-fill", it.fill, "-pointsize", String(it.size), "-annotate", `+${it.x}+${it.y}`, s);
    }
  }
  args.push(out);
  const r = spawnSync("convert", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`convert に失敗しました: ${r.stderr}`);
}

// ---- サンプル (モックにあった内容) ----
let n = 0;
const id = (p = "b") => `${p}${++n}`;
const lit = (s: string): Arg => ({ lit: s });
const B = (def: string, args: Record<string, Arg | string | Blk> = {}, bodies?: Record<string, Blk[]>, extra?: Record<string, unknown>): Blk => ({
  id: id(),
  def,
  args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "string" ? lit(v) : "def" in v ? { blk: v } : v])),
  bodies,
  extra,
});

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("preview.ts")) {
  const hp = B("set", { target: "hp", value: "xs[12]" });
  const scripts: Script[] = [
    { id: id("s"), x: 30, y: 24, blocks: [
      B("main"),
      B("decl", { name: "px", type: "int", value: "320" }),
      B("decl", { name: "vx", type: "double", value: "1.5" }),
      B("forever", {}, { body0: [
        B("add_to", { target: "px", value: "vx" }),
        B("fill_circle", { x: "px", y: "240", r: "8", color: B("rgba", { r: "255", g: "80", b: "80", a: "255" }) }),
        B("wait_frame"),
      ] }),
    ] },
    { id: id("s"), x: 30, y: 380, blocks: [
      B("func_def", { name: "探す", pt0: "list<int>", pn0: "xs", pt1: "int", pn1: "目標", ret: "int" }, undefined, { params: [{ name: "xs", type: "list<int>" }, { name: "目標", type: "int" }], ret: "int" }),
      B("decl", { name: "i", type: "int", value: "0" }),
      B("repeat", { count: B("op_len", { x: "xs" }) }, { body0: [
        B("if", { cond: "xs[i] == 目標" }, { body0: [B("return", { value: "i" })] }),
        B("add_to", { target: "i", value: "1" }),
      ] }),
      B("return", { value: "-1" }),
    ] },
    { id: id("s"), x: 700, y: 40, blocks: [hp] },
    { id: id("s"), x: 700, y: 170, blocks: [
      B("if_else", { cond: B("op_and", { a: B("key_held", { key: '"Space"' }), b: B("op_lt", { a: B("op_add", { a: "px", b: B("op_mul", { a: "vx", b: "2" }) }), b: "640" }) }) }, {
        body0: [B("print", { value: '"ok"' })],
        body1: [B("clear_all"), B("break")],
      }),
    ] },
  ];
  let theme = DEFAULT_THEME;
  if (process.argv[3]) {
    const r = parseTheme(readFileSync(process.argv[3], "utf8"));
    r.problems.forEach((m) => console.log(`テーマ: ${m}`));
    theme = r.theme;
  }
  const sc = layoutScripts({ defs: DEFS, measure: estimateWidth, theme, errors: new Map([[hp.id, "変数「hp」は未宣言です"]]) }, scripts);
  sc.w = Math.max(sc.w, 1250);
  sc.h = Math.max(sc.h, 700);
  const out = process.argv[2] ?? "/tmp/preview.png";
  renderPng(sc, out, theme.background);
  console.log(`${out} に出力しました (${sc.items.length} 個の描画要素, ${sc.hits.length} 個の当たり判定)`);
}
