// 速さを測るための作品を作る。blocks 個くらいのブロックで、ふつうのゲームに近い形 (関数・変数・if・くり返し・計算) にする。
import { DEFS } from "../editor/core/defs.ts";
import { createBlock, eachBlock, newWorkspace } from "../editor/core/edit.ts";
import type { Workspace } from "../editor/core/edit.ts";
import type { Blk } from "../editor/core/model.ts";

export function makeWs(blocks: number): Workspace {
  const ws = newWorkspace();
  let made = 0;
  const b = (def: string, args: Record<string, string | Blk> = {}, ...bodies: Blk[][]): Blk => {
    const x = createBlock(ws, DEFS, def);
    made++;
    for (const [k, v] of Object.entries(args)) {
      if (!(k in x.args)) throw new Error(`${def} に欄 ${k} はありません`);
      x.args[k] = typeof v === "string" ? { lit: v } : { blk: v };
    }
    bodies.forEach((l, i) => { x.bodies![`body${i}`] = l; });
    return x;
  };
  const put = (list: Blk[]) => { const n = ws.scripts.length; ws.scripts.push({ id: `s${ws.nextId++}`, x: 60 + (n % 8) * 620, y: 60 + Math.floor(n / 8) * 900, blocks: list }); };
  put([b("decl", { name: "score", type: "int", value: "0" }), b("decl", { name: "px", type: "double", value: "320" })]);
  put([b("main"), b("cpp_comment", { text: "はじまり" }), b("decl", { name: "start", type: "int", value: "12345" }), b("forever", {}, [b("clear_all"), b("fill_circle", { x: "px", y: "240", r: "10" }), b("wait_frame")])]);
  for (let i = 0; made < blocks; i++) {
    put([
      b("func_def", { name: `step${i}`, params: "int n, double v", ret: "int" }),
      b("cpp_comment", { text: `敵 ${i} を動かす` }),
      b("decl", { name: "sum", type: "int", value: "0" }),
      b("decl", { name: "pos", type: "double", value: b("op_add", { a: "v", b: b("op_mul", { a: "px", b: "0.5" }) }) }),
      b("for", { name: "i", start: "0", cond: "i < n", step: "i += 1" }, [
        b("add_to", { target: "sum", value: b("op_mul", { a: "i", b: "2" }) }),
        b("if", { cond: b("op_gt", { a: b("op_mod", { a: "sum", b: "7" }), b: "3" }) }, [b("add_to", { target: "score", value: "1" }), b("set", { target: "pos", value: b("op_add", { a: "pos", b: "1.5" }) })]),
        b("if_else", { cond: b("op_lt", { a: "pos", b: "100" }) }, [b("add_to", { target: "pos", value: "v" })], [b("sub_to", { target: "pos", value: "v" })]),
      ]),
      b("fill_rect", { x: "pos", y: b("op_add", { a: "sum", b: "10" }), w: "32", h: "32" }),
      b("if", { cond: b("op_and", { a: "sum > 10", b: "pos < 640" }) }, [b("print", { value: "sum" })]),
      b("return", { value: "sum" }),
    ]);
  }
  return ws;
}
export function countBlocks(ws: Workspace): number { let n = 0; for (const s of ws.scripts) eachBlock(s.blocks, () => { n++; }); return n; }
export const project = (ws: Workspace, costumes: unknown[] = [], sounds: unknown[] = []) => ({ version: 2, activeSpriteId: "stage", stage: { w: 640, h: 480, title: "", full: false }, sprites: [{ id: "stage", name: "ステージ", ws, costumes, sounds }] });
export const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN; };
