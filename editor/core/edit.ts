// ワークスペースの編集操作 (画面に依存しない純粋な処理)。ドラッグ・吸着の判定もここ。
import { DEFAULT_ARGS, MIGRATE } from "./defs.ts";
import type { Arg, Blk, BlockDef, Note, Part, Script } from "./model.ts";
import { FUNC_DEFS, NS_FUNCS, OPERATOR_DEFS, TEMPLATE_CLASSES, TEMPLATE_FUNCS, TEMPLATE_METHODS, foldsBelow, isFolded, noBelow, tparamText } from "./model.ts";
import { readNote, setNoteOf } from "./notes.ts";
import type { Hit } from "./scene.ts";
import { IDENT, parseParams, splitDims, stdArrayText } from "./typesyntax.ts";

export interface Workspace {
  scripts: Script[];
  nextId: number; // ブロック・スクリプトの不変IDを振る連番 (保存する)
  notes?: (Note & { id: string })[]; // 何もない所に置いたコメント。ブロックに付けたものは、ブロックの extra.note
}
export const newWorkspace = (): Workspace => ({ scripts: [], nextId: 1 });
export const freshId = (ws: Workspace, prefix = "b") => `${prefix}${ws.nextId++}`;

const headParts = (d: BlockDef, b: Blk): Part[] => (typeof d.head === "function" ? d.head(b) : d.head);
const isValue = (d: BlockDef) => d.shape === "reporter" || d.shape === "bool";

// ---- 作る ----
export function createBlock(ws: Workspace, defs: Record<string, BlockDef>, defId: string, extra?: Record<string, unknown>): Blk {
  const d = defs[defId];
  if (!d) throw new Error(`未定義のブロック: ${defId}`);
  const b: Blk = { id: freshId(ws), def: defId, args: {} };
  const dflt = DEFAULT_ARGS[defId] ?? {};
  if (extra) b.extra = { ...extra };
  for (const p of headParts(d, b)) if (p.k !== "label") b.args[p.name] = { lit: dflt[p.name] ?? "" };
  for (const [k, v] of Object.entries(dflt)) if (!(k in b.args)) b.args[k] = { lit: v };
  if (d.shape === "c" || d.mouths) b.bodies = Object.fromEntries((d.mouths ?? [{}]).map((_, i) => [`body${i}`, [] as Blk[]]));
  return b;
}

// ---- 探す ----
export type Loc =
  | { kind: "stack"; script: Script; list: Blk[]; index: number }
  | { kind: "slot"; script: Script; owner: Blk; arg: string; blk: Blk };

export function findBlock(ws: Workspace, id: string): Loc | undefined {
  const inList = (script: Script, list: Blk[]): Loc | undefined => {
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b.id === id) return { kind: "stack", script, list, index: i };
      const r = inBlock(script, b);
      if (r) return r;
    }
    return undefined;
  };
  const inBlock = (script: Script, b: Blk): Loc | undefined => {
    for (const [arg, a] of Object.entries(b.args)) {
      if (a && "blk" in a) {
        if (a.blk.id === id) return { kind: "slot", script, owner: b, arg, blk: a.blk };
        const r = inBlock(script, a.blk);
        if (r) return r;
      }
    }
    for (const list of Object.values(b.bodies ?? {})) {
      const r = inList(script, list);
      if (r) return r;
    }
    return undefined;
  };
  for (const s of ws.scripts) {
    const r = inList(s, s.blocks);
    if (r) return r;
  }
  return undefined;
}
export const blockById = (ws: Workspace, id: string): Blk | undefined => {
  const l = findBlock(ws, id);
  return l ? (l.kind === "stack" ? l.list[l.index] : l.blk) : undefined;
};

// foreign: ほかのスプライトや作品のブロック。関数の呼び出しは番号で結ばれているので、一緒に写していない関数は、
// ここにある同じ名前の関数につなぐ。なければ「名前(引数)」の文字にする (ほかのスプライトの関数も、名前で呼べる)
export function cloneBlockTree(ws: Workspace, blocks: Blk[], foreign = false): Blk[] {
  const ids = new Map<string, string>();
  const clone = (b: Blk): Blk => {
    const id = freshId(ws);
    ids.set(b.id, id);
    const args = Object.fromEntries(Object.entries(b.args).map(([k, a]) =>
      [k, a && "blk" in a ? { blk: clone(a.blk) } : a ? { lit: a.lit } : undefined]));
    const bodies = b.bodies && Object.fromEntries(Object.entries(b.bodies).map(([k, list]) => [k, list.map(clone)]));
    const { mark: _, ...extra } = b.extra ?? {}; // 「ここで止まる」印は、写したほうには付けない
    return { id, def: b.def, args, ...(bodies ? { bodies } : {}), ...(b.shadow ? { shadow: { ...b.shadow } } : {}), ...(Object.keys(extra).length ? { extra } : {}) };
  };
  const copies = blocks.map(clone);
  const remapCalls = (b: Blk) => {
    if (typeof b.extra?.fid === "string" && ids.has(b.extra.fid)) b.extra.fid = ids.get(b.extra.fid);
    Object.values(b.args).forEach((a) => a && "blk" in a && remapCalls(a.blk));
    Object.values(b.bodies ?? {}).forEach((list) => list.forEach(remapCalls));
  };
  if (!foreign) { copies.forEach(remapCalls); return copies; }
  const funcs = collectFuncs(ws);
  const move = (b: Blk): Blk | string => {
    for (const [k, a] of Object.entries(b.args)) if (a && "blk" in a) { const r = move(a.blk); b.args[k] = typeof r === "string" ? { lit: r } : { blk: r }; }
    for (const [k, l] of Object.entries(b.bodies ?? {})) b.bodies![k] = l.map(whole);
    if (typeof b.extra?.fid !== "string") return b;
    const inside = ids.get(b.extra.fid);
    if (inside) { b.extra.fid = inside; return b; }
    const { fid: _, ...extra } = b.extra, argc = Number(extra.argc ?? 0), name = String(extra.title ?? "");
    const f = funcs.find((q) => q.name === name && q.params.length === argc);
    if (f) { b.extra.fid = f.id; return b; }
    b.extra = extra;
    const args = Array.from({ length: argc }, (_x, i) => b.args[`a${i}`]);
    while (args.length > argc - Number(extra.optional ?? 0) && !litText(b, `a${args.length - 1}`).trim() && !(args.at(-1) && "blk" in args.at(-1)!)) args.pop(); // 省略した引数
    if (!/^[\p{L}_][\p{L}\p{N}_:]*$/u.test(name) || !args.every((a) => a && "lit" in a && a.lit.trim())) return b;
    return `${name}(${args.map((a) => (a as { lit: string }).lit.trim()).join(", ")})`;
  };
  const whole = (b: Blk): Blk => {
    const r = move(b);
    if (typeof r !== "string") return r;
    if (b.def !== "call") return b;
    const { note, disabled, mark } = b.extra ?? {}, extra = { ...(note ? { note } : {}), ...(disabled ? { disabled } : {}), ...(mark ? { mark } : {}) };
    return { id: b.id, def: "cpp_line", args: { line: { lit: r } }, ...(Object.keys(extra).length ? { extra } : {}) };
  };
  return copies.map(whole);
}

// ---- 取り出す (ドラッグの開始) ----
// 積んだブロックは、そのブロックから下を全部持っていく。値のブロックは1つだけ。
// only なら、そのブロックだけを抜いて、下はつなげたまま残す
export function removeFromWorkspace(ws: Workspace, id: string, only = false): Blk[] {
  const loc = findBlock(ws, id);
  if (!loc) return [];
  if (loc.kind === "slot") {
    // はめる前に書いてあった文字に戻す
    const old = loc.owner.shadow?.[loc.arg];
    if (old === undefined) delete loc.owner.args[loc.arg];
    else { loc.owner.args[loc.arg] = { lit: old }; delete loc.owner.shadow![loc.arg]; }
    return [loc.blk];
  }
  const taken = only ? loc.list.splice(loc.index, 1) : loc.list.splice(loc.index);
  if (loc.list === loc.script.blocks && loc.list.length === 0) ws.scripts = ws.scripts.filter((s) => s !== loc.script);
  return taken;
}

// ---- 吸着の判定 ----
export type Target =
  | { kind: "free" }
  | { kind: "below"; id: string }
  | { kind: "above"; id: string }
  | { kind: "mouth"; id: string; key: string }
  | { kind: "slot"; id: string; arg: string };
export interface Snap {
  target: Target;
  ind?: { x: number; y: number; w: number; h: number }; // 吸着の位置を示す矩形 (描画用)
}

export const SNAP_RADIUS = 28;

export function computeSnap(
  ws: Workspace,
  defs: Record<string, BlockDef>,
  dragged: Blk[],
  pos: { x: number; y: number }, // ドラッグ中の先頭ブロックの左上
  size: { w: number; h: number }, // ドラッグ中の積み全体の大きさ
  pointer: { x: number; y: number },
  hits: Hit[], // ドラッグ中のものを除いたワークスペースの当たり判定
  radius = SNAP_RADIUS,
): Snap {
  if (dragged.length === 0) return { target: { kind: "free" } };
  const top = defs[dragged[0].def];
  const last = defs[dragged[dragged.length - 1].def];
  let best: Snap = { target: { kind: "free" } };
  let bestD = radius;
  const consider = (d: number, s: Snap) => {
    if (d < bestD) { bestD = d; best = s; }
  };

  // 値のブロック: 空の穴にはめる (bool の穴には bool だけ)
  if (isValue(top)) {
    if (dragged.length !== 1) return best;
    for (const h of hits) {
      if (h.kind !== "slot") continue;
      const inside = pointer.x >= h.x - 6 && pointer.x <= h.x + h.w + 6 && pointer.y >= h.y - 6 && pointer.y <= h.y + h.h + 6;
      if (!inside) continue;
      const [bid, arg] = h.id.split(":");
      const owner = blockById(ws, bid);
      if (!owner) continue;
      const part = headParts(defs[owner.def], owner).find((p) => p.k === "in" && p.name === arg);
      if (!part || part.k !== "in") continue;
      if (part.exp === "bool" && top.shape !== "bool") continue;
      consider(Math.hypot(pointer.x - (h.x + h.w / 2), pointer.y - (h.y + h.h / 2)), {
        target: { kind: "slot", id: bid, arg },
        ind: { x: h.x, y: h.y, w: h.w, h: h.h },
      });
    }
    return best;
  }

  const lastIsCap = last.shape === "cap";
  for (const h of hits) {
    // 遠いものは、先に外す。ブロックを探す (findBlock) のは遅いので、近いものだけにする
    const near = h.kind === "block" ? Math.min(Math.hypot(pos.x - h.x, pos.y - (h.y + h.h)), Math.hypot(pos.x - h.x, pos.y + size.h - h.y)) : Math.hypot(pos.x - h.x, pos.y - h.y);
    if (near >= bestD) continue;
    if (h.kind === "block") {
      const loc = findBlock(ws, h.id);
      if (!loc || loc.kind !== "stack") continue; // 値のブロック・スクリプト全体の判定は対象外
      const d = defs[loc.list[loc.index].def];
      if (isValue(d)) continue; // 値のブロックは文の列の一部にならない (上下にはつなげない)
      // 下に付ける (帽子は下に付かない。終端ブロックの下には付かない)
      const shut = foldsBelow(d) && isFolded(loc.list[loc.index]) && loc.list.length > 1; // 折りたたんだ関数の中には、見えないので入れない
      const isLabel = top.id === "label_def"; // goto の飛び先だけは、return や goto の下にも置ける
      if (top.shape !== "hat" && (!noBelow(d) || (isLabel && d.shape === "cap")) && !shut) {
        const hasFollowers = loc.index < loc.list.length - 1 && loc.list[loc.index + 1].def !== "label_def";
        if (!(lastIsCap && hasFollowers)) {
          consider(Math.hypot(pos.x - h.x, pos.y - (h.y + h.h)), { target: { kind: "below", id: h.id }, ind: { x: h.x, y: h.y + h.h, w: h.w, h: 4 } });
        }
      }
      // スクリプトの先頭の上に付ける (先頭が帽子のときは不可)
      if (loc.index === 0 && loc.list === loc.script.blocks && d.shape !== "hat" && !lastIsCap) {
        consider(Math.hypot(pos.x - h.x, pos.y + size.h - h.y), { target: { kind: "above", id: h.id }, ind: { x: h.x, y: h.y - 4, w: h.w, h: 4 } });
      }
    } else if (h.kind === "mouth") {
      const [bid, key] = h.id.split(":");
      const owner = blockById(ws, bid);
      if (top.shape === "hat") continue; // 帽子のブロックは、何かの中には入らない
      const body = owner?.bodies?.[key] ?? [];
      if (lastIsCap && body.length > 0) continue;
      consider(Math.hypot(pos.x - h.x, pos.y - h.y), { target: { kind: "mouth", id: bid, key }, ind: { x: h.x, y: h.y, w: h.w, h: 4 } });
    }
  }
  return best;
}

// ---- 置く ----
export function applySnap(ws: Workspace, dragged: Blk[], snap: Snap, pos: { x: number; y: number }, size: { w: number; h: number }): void {
  const t = snap.target;
  if (dragged.length === 0) return;
  if (t.kind === "free") {
    ws.scripts.push({ id: freshId(ws, "s"), x: Math.round(pos.x), y: Math.round(pos.y), blocks: dragged });
    return;
  }
  if (t.kind === "slot") {
    const owner = blockById(ws, t.id);
    if (!owner) return;
    const old = owner.args[t.arg];
    if (old && "lit" in old && old.lit) owner.shadow = { ...owner.shadow, [t.arg]: old.lit };
    owner.args[t.arg] = { blk: dragged[0] };
    return;
  }
  if (t.kind === "mouth") {
    const owner = blockById(ws, t.id);
    if (owner?.bodies) owner.bodies[t.key] = [...dragged, ...(owner.bodies[t.key] ?? [])];
    return;
  }
  const loc = findBlock(ws, t.id);
  if (!loc || loc.kind !== "stack") return;
  if (t.kind === "below") {
    loc.list.splice(loc.index + 1, 0, ...dragged);
  } else {
    loc.script.blocks.unshift(...dragged);
    loc.script.y -= size.h; // 先頭が上に伸びる分、スクリプトの位置を上げる
  }
}

const CLASS_DEFS = ["struct_def", "class_def", "class_extends", "struct_extends", "union_def", ...TEMPLATE_CLASSES];
const INNER_CLASS = ["inner_struct", "inner_class", "inner_extends", "inner_union"], INNER = [...INNER_CLASS, "inner_enum", "inner_using"];
// クラスの中の型を順に見る (Outer::Inner の形の名前で)
function eachInner(b: Blk, name: string, f: (x: Blk, name: string, mark: string) => void): void {
  for (const c of b.bodies?.body0 ?? []) for (const x of c.def.startsWith("class_") ? c.bodies?.body0 ?? [] : [c]) {
    const n = litText(x, "name").trim();
    if (!INNER.includes(x.def) || !n) continue;
    f(x, `${name}::${n}`, c.def);
    eachInner(x, `${name}::${n}`, f);
  }
}
const litText = (b: Blk, k: string): string => { const a = b.args[k] as Arg | undefined; return a && "lit" in a ? a.lit : ""; };
// 型の名前 -> ID (引数の型を読むため)
function typeNames(ws: Workspace, f?: Blk): Map<string, string> {
  const m = new Map<string, string>();
  for (const s of ws.scripts) {
    const b = s.blocks[0];
    if (b && (CLASS_DEFS.includes(b.def) || b.def === "enum_def" || b.def === "using_def")) { const n = litText(b, "name").trim(); if (n) { m.set(n, b.id); eachInner(b, n, (x, k) => m.set(k, x.id)); } }
  }
  if (f && [...TEMPLATE_FUNCS, ...TEMPLATE_METHODS, "template_operator_def"].includes(f.def)) for (const t of tparamText(f).split(",")) m.set(/[\p{L}\p{N}_]*$/u.exec(t.trim())![0], f.id);
  m.set("auto", "auto");
  return m;
}
export function eachBlock(list: Blk[], f: (b: Blk) => void): void {
  for (const b of list) {
    f(b);
    for (const a of Object.values(b.args)) if (a && "blk" in a) eachBlock([a.blk], f);
    for (const l of Object.values(b.bodies ?? {})) eachBlock(l, f);
  }
}

export interface FuncEntry { id: string; name: string; params: { type: string; name: string; def?: string }[]; ret: string }
// ---- 関数の一覧 (パレットに「呼び出し」ブロックを並べるため) ----
export function collectFuncs(ws: Workspace): FuncEntry[] {
  const out: FuncEntry[] = [];
  const push = (b: Blk, name: string) => { if (name) out.push({ id: b.id, name, params: parseParams(litText(b, "params").replace(/([\p{L}_][\p{L}\p{N}_:]*)(\s*<[^<>]*>)?\s+auto(?![\p{L}\p{N}_])/gu, (m, w: string) => (w === "const" ? m : "auto")), typeNames(ws, b)).params, ret: litText(b, "ret").trim() || "void" }); };
  for (const s of ws.scripts) {
    const f = s.blocks[0];
    if (f && (FUNC_DEFS.includes(f.def) || TEMPLATE_FUNCS.includes(f.def))) { const n = litText(f, "name").trim(); if (!/::|\./.test(n)) push(f, n || "関数"); } // 「クラス名::名前」は、オブジェクトから呼ぶ
    if (f?.def === "namespace_def") for (const x of f.bodies?.body0 ?? []) if (NS_FUNCS.includes(x.def)) push(x, `${litText(f, "name").trim()}::${litText(x, "name").trim()}`);
    if (f && CLASS_DEFS.includes(f.def) && !TEMPLATE_CLASSES.includes(f.def)) eachBlock(f.bodies?.body0 ?? [], (x) => { if (x.def === "method_static_def" || x.def === "method_tmpl_static_def") push(x, `${litText(f, "name").trim()}::${litText(x, "name").trim()}`); });
  }
  return out;
}
export const callExtra = (f: FuncEntry): Record<string, unknown> => ({ fid: f.id, title: f.name, argc: f.params.length, optional: f.params.filter((p) => p.def !== undefined || p.type.endsWith("...")).length, labels: f.params.map((p) => (p.type.endsWith("...") ? `${p.name}...` : p.name)) });

// ---- 関数の呼び出しブロックを、定義ブロックの今の名前・引数に合わせる ----
export function syncCalls(ws: Workspace): void {
  const funcs = new Map(collectFuncs(ws).map((f) => [f.id, f]));
  ws.scripts.forEach((s) => eachBlock(s.blocks, (b) => {
    if ((b.def !== "call" && b.def !== "call_value") || typeof b.extra?.fid !== "string") return;
    const f = funcs.get(b.extra.fid);
    b.extra = f ? { ...b.extra, ...callExtra(f) } : { ...b.extra, title: "(削除された関数)" };
  }));
}

// ---- 無効にしたブロックを除いた写し (変換用)。IDは元のまま ----
export const isDisabled = (b: Blk): boolean => b.extra?.disabled === true;
export function withoutDisabled(ws: Workspace): Workspace {
  const list = (bs: Blk[]): Blk[] => bs.filter((b) => !isDisabled(b)).map((b) => (b.bodies ? { ...b, bodies: Object.fromEntries(Object.entries(b.bodies).map(([k, l]) => [k, list(l)])) } : b));
  return { ...ws, scripts: ws.scripts.filter((s) => !(s.blocks[0] && isDisabled(s.blocks[0]))).map((s) => ({ ...s, blocks: list(s.blocks) })) };
}

// 名前 -> 宣言されている場所 (「ここからは使えません」のエラー文用)
export function allDeclNames(ws: Workspace): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const d of collectDecls(ws)) if (d.owner !== "グローバル" && !(m.get(d.name) ?? []).includes(d.owner)) m.set(d.name, [...(m.get(d.name) ?? []), d.owner]);
  return m;
}
// まだ使われていない名前にする (x -> x2 -> x3)
export function uniqueName(base: string, used: Iterable<string>): string {
  const u = new Set(used);
  if (!u.has(base)) return base;
  const stem = base.replace(/\d+$/, "");
  for (let i = 2; ; i++) if (!u.has(`${stem}${i}`)) return `${stem}${i}`;
}

// ---- スプライトを 1 つにつなぐ (変換用) ----
// ステージ以外の ID には、前にスプライトの ID を付ける。orig は、つないだあとの ID → 元のブロック
export function joinSprites(list: { id: string; ws: Workspace }[]): { ws: Workspace; orig: Map<string, { spriteId: string; blockId: string }> } {
  const orig = new Map<string, { spriteId: string; blockId: string }>(), ws = newWorkspace();
  for (const sp of list) {
    const key = (id: string) => (sp.id === "stage" ? id : `${sp.id}__${id}`);
    const copy = (b: Blk): Blk => {
      const id = key(String(b.id));
      orig.set(id, { spriteId: sp.id, blockId: String(b.id) });
      return { ...b, id, args: Object.fromEntries(Object.entries(b.args).map(([k, a]) => [k, a && "blk" in a ? { blk: copy(a.blk) } : a])),
        ...(b.bodies ? { bodies: Object.fromEntries(Object.entries(b.bodies).map(([k, l]) => [k, l.map(copy)])) } : {}),
        ...(b.extra ? { extra: { ...b.extra, ...(typeof b.extra.fid === "string" ? { fid: key(b.extra.fid) } : {}) } } : {}) };
    };
    ws.nextId = Math.max(ws.nextId, sp.ws.nextId);
    for (const s of sp.ws.scripts) ws.scripts.push({ ...s, blocks: s.blocks.map(copy) });
  }
  return { ws, orig };
}

// ---- 折りたたみと、「ここで止まる」印 ----
function setFlag(b: Blk, key: "folded" | "mark", on: boolean): void {
  if (on) b.extra = { ...b.extra, [key]: true };
  else if (b.extra) { delete b.extra[key]; if (!Object.keys(b.extra).length) delete b.extra; }
}
export const setFolded = (b: Blk, on: boolean): void => setFlag(b, "folded", on);
export const setMarked = (b: Blk, on: boolean): void => setFlag(b, "mark", on);
// そのブロックが見えるように、外側の折りたたみを開く。開いたら true
export function unfoldTo(ws: Workspace, id: string): boolean {
  let opened = false;
  const open = (b: Blk) => { if (isFolded(b)) { setFolded(b, false); opened = true; } };
  const has = (b: Blk): boolean => {
    if (b.id === id) return true;
    if (Object.values(b.args).some((a) => !!a && "blk" in a && has(a.blk))) return true;
    const inside = Object.values(b.bodies ?? {}).some((l) => l.some(has));
    if (inside) open(b);
    return inside;
  };
  for (const s of ws.scripts) { const at = s.blocks.findIndex(has); if (at > 0) open(s.blocks[0]); if (at >= 0) break; }
  return opened;
}

// ---- 名前をまとめて変える ----
// uses は convertWorkspace が返す「名前が使われている場所」。宣言のブロックと、そこに結びついた場所だけを変える
// raw: 「C++ { }」の中は、名前の結びつきが分からない。true にした塊では、同じ名前なら変える
export function renameUses(ws: Workspace, uses: { blockId: string; name: string; id: string }[], id: string, from: string, to: string, raw: (s: Script) => boolean = () => false): number {
  const blocks = new Set(uses.filter((u) => u.id === id && u.name === from).map((u) => u.blockId));
  let n = 0;
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])${from}(?![\\p{L}\\p{N}_])`, "gu");
  for (const s of ws.scripts) eachBlock(s.blocks, (b) => {
    const cpp = RAW_DEFS.includes(b.def) && raw(s);
    if (!blocks.has(b.id) && !cpp) return;
    for (const [k, a] of Object.entries(b.args)) {
      if (!a || "blk" in a || (NO_NAMES[b.def]?.includes(k) && !cpp) || (b.id === id && k === "name")) continue;
      // " " と ' ' の中と、. や -> の後ろ (項目の名前) は変えない
      const lit = a.lit.split(QUOTED).map((part, i) => (i % 2 ? part : part.replace(re, (w, at: number) => (/(\.|->)\s*$/.test(part.slice(0, at)) ? w : (n++, to))))).join("");
      b.args[k] = { lit };
    }
  });
  return n;
}
// 文字列と文字。1'000 の区切りは、文字ではない
export const QUOTED = /("(?:\\.|[^"\\])*"|(?<![\p{L}\p{N}_])'(?:\\.|[^'\\])+')/u;
const RAW_DEFS = ["raw_cpp", "raw_cpp_expr", "raw_cpp_top"];
const NO_NAMES: Record<string, string[]> = { cpp_comment: ["text"], raw_cpp: ["code"], raw_cpp_expr: ["code"], raw_cpp_top: ["code"], goto: ["label"], label_def: ["label"] }; // 変数や関数の名前ではない欄
// 名前を変えられるブロックなら、[名前の欄, 結びついたID] を返す
export function renameTarget(b: Blk): { arg: string; id: string; name: string } | null {
  const loop = ["for", "cpu_for", "gpu_for", "for_each", "cpu_for_each", "gpu_for_each", "for_each_kv"].includes(b.def);
  if (!loop && !["decl", "decl_uninit", "decl_const", "decl_auto", "decl_static", "decl_array", "decl_std_array", "global_const", "class_new", "unique_new", "shared_new", "lambda_def", ...FUNC_DEFS, ...TEMPLATE_FUNCS].includes(b.def)) return null;
  const name = splitDims(litText(b, "name")).name.replace(/^[&*]\s*/, "");
  return IDENT.test(name) ? { arg: "name", id: loop ? `${b.id}_i` : b.id, name } : null;
}

const typeOfDecl = (b: Blk): string => (b.def === "decl_std_array" ? stdArrayText(litText(b, "type"), litText(b, "size")) : litText(b, "type"));
// ---- 変数の一覧 (変数パネル用) ----
export function collectDecls(ws: Workspace): { id: string; name: string; type: string; owner: string }[] {
  const out: { id: string; name: string; type: string; owner: string }[] = [];
  let owner = "グローバル"; // 変数がどこで宣言されたか (グローバル / main() / 関数名())
  const lit = (b: Blk, k: string) => {
    const a = b.args[k] as Arg | undefined;
    return a && "lit" in a ? a.lit : "";
  };
  const DECLS = ["decl", "decl_uninit", "decl_const", "decl_static", "decl_array", "decl_std_array", "decl_auto", "class_new", "global_const"];
  const walk = (list: Blk[]) => {
    for (const b of list) {
      const put = (name: string, type: string) => { if (name || DECLS.includes(b.def)) out.push({ id: b.id, name: name.trim().replace(/^[&*]\s*/, ""), type, owner }); };
      if (DECLS.includes(b.def)) put(lit(b, "name"), b.def === "class_new" ? lit(b, "cls") : b.def === "decl_auto" ? "auto" : b.def === "decl_array" ? `${lit(b, "type")}[${lit(b, "size")}]` : typeOfDecl(b));
      else if (b.def === "decl_bind") lit(b, "names").split(",").forEach((n) => put(n, "auto"));
      else if (b.def === "unique_new" || b.def === "shared_new") put(lit(b, "name"), `${b.def.slice(0, 6)}_ptr<${lit(b, "type")}>`);
      else if (b.def === "lambda_def") put(lit(b, "name"), "ラムダ");
      else if (/^(cpu_|gpu_)?for$/.test(b.def)) put(lit(b, "name"), lit(b, "type"));
      else if (/^(cpu_|gpu_)?for_each$/.test(b.def)) put(lit(b, "name"), "auto");
      if (CLASS_DEFS.includes(b.def) || INNER.includes(b.def)) continue; // 中のフィールドやメソッドの変数は、一覧に出さない
      for (const a of Object.values(b.args)) if (a && "blk" in a) walk([a.blk]);
      for (const l of Object.values(b.bodies ?? {})) walk(l);
    }
  };
  for (const s of ws.scripts) {
    const first = s.blocks[0];
    if (!first) continue;
    const isOp = OPERATOR_DEFS.includes(first.def), isF = FUNC_DEFS.includes(first.def) || TEMPLATE_FUNCS.includes(first.def) || isOp;
    owner = first.def === "main" ? "main()" : isOp ? `operator ${lit(first, "op")}` : isF ? `${lit(first, "name").trim() || "関数"}()` : first.def === "namespace_def" ? `namespace ${lit(first, "name")}` : "グローバル";
    if (isF) for (const p of parseParams(lit(first, "params"), typeNames(ws, first)).params) out.push({ id: first.id, name: p.name, type: p.type.replace(/#\w+/g, "").replace(/^c?ref<(.*)>$/, "$1&").replace(/^rref<(?:const )?(.*)>$/, "$1&&").replace(/^ptr<(.*)>$/, "$1*"), owner });
    walk(s.blocks);
  }
  return out;
}

const FIELDS = ["decl", "decl_uninit", "decl_static", "decl_const", "decl_array", "decl_std_array"];
export interface StructEntry {
  id: string;
  name: string;
  members: { id: string; name: string; type: string }[];
  kind?: "struct" | "class" | "union";
}

// ---- 構造体の一覧 (変数パネル用) ----
export function collectStructs(ws: Workspace): StructEntry[] {
  const structs = new Map<string, string>();
  for (const s of ws.scripts) {
    const b = s.blocks[0];
    if (!b || !CLASS_DEFS.includes(b.def)) continue;
    const a = b.args.name;
    if (a && "lit" in a && a.lit.trim()) structs.set(a.lit.trim(), b.id);
  }
  const lit = (b: Blk, k: string) => {
    const a = b.args[k] as Arg | undefined;
    return a && "lit" in a ? a.lit : "";
  };
  const out: StructEntry[] = [];
  for (const s of ws.scripts) {
    const b = s.blocks[0];
    if (!b || !CLASS_DEFS.includes(b.def)) continue;
    const name = lit(b, "name").trim();
    if (!name) continue;
    if (!["struct_def", "struct_extends", "union_def"].includes(b.def)) {
      // + は public、- は private (区画の外は private)
      const members: { id: string; name: string; type: string }[] = [];
      const add = (x: Blk, mark: string) => {
        if (FIELDS.includes(x.def)) members.push({ id: x.id, name: mark + lit(x, "name"), type: typeOfDecl(x) });
        else if (/method_|_const_def|pure_virtual/.test(x.def)) members.push({ id: x.id, name: `${mark}${lit(x, "name")}(${lit(x, "params")})`, type: lit(x, "ret") });
        else if (/conv_def$/.test(x.def)) members.push({ id: x.id, name: `${mark}operator ${lit(x, "type")}()`, type: lit(x, "type") });
        else if (x.def.startsWith("ctor_")) members.push({ id: x.id, name: `${mark}${lit(x, "name").startsWith("~") ? "~" : ""}${name}(${lit(x, "params")})`, type: "" });
        else if (x.def === "dtor_def") members.push({ id: x.id, name: `${mark}~${name}()`, type: "" });
      };
      for (const x of b.bodies?.body0 ?? []) {
        const mark = { class_public: "+ ", class_protected: "# ", class_private: "- " }[x.def]; // public / protected / private
        if (mark) (x.bodies?.body0 ?? []).forEach((y) => add(y, mark));
        else add(x, "- ");
      }
      out.push({ id: b.id, name, members, kind: "class" });
      continue;
    }
    const body = b.bodies?.body0 ?? [];
    let members: { id: string; name: string; type: string }[];
    if (body.length) {
      members = body.flatMap((x) => (FIELDS.includes(x.def) ? [{ id: x.id, name: lit(x, "name"), type: typeOfDecl(x) }]
        : /method_|_const_def/.test(x.def) ? [{ id: x.id, name: `${lit(x, "name")}(${lit(x, "params")})`, type: lit(x, "ret") }] : []));
    } else {
      members = parseParams(lit(b, "fields"), structs).params
        .map((field) => ({ id: b.id, name: field.name, type: field.type }));
    }
    out.push({ id: b.id, name, members, ...(b.def === "union_def" ? { kind: "union" as const } : {}) });
  }
  return out;
}

// ---- 保存・読み込み ----
export const PROJECT_VERSION = 1;
export function projectToJson(ws: Workspace): string {
  return JSON.stringify({ version: PROJECT_VERSION, nextId: ws.nextId, scripts: ws.scripts, ...(ws.notes?.length ? { notes: ws.notes } : {}) }, null, 1);
}
export function projectFromJson(text: string, defs: Record<string, BlockDef>): { ws: Workspace; problems: string[] } {
  const ws = newWorkspace();
  const problems: string[] = [];
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ws, problems: ["JSON として読めませんでした"] };
  }
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.scripts)) return { ws, problems: ["プロジェクトの形式ではありません"] };
  if (raw.version !== PROJECT_VERSION) problems.push(`version ${String(raw.version)} は未対応です (${PROJECT_VERSION} だけ)。読める部分だけ使います`);
  const migrateBlock = (b: any): void => {
    if (!b || typeof b !== "object") return;
    if (b.def === "event_flag") b.def = "main";
    const mg = MIGRATE[b.def]; // 前の版のブロックを、今のブロックに置きかえる
    if (mg && b.args && typeof b.args === "object") {
      b.def = mg.def;
      for (const [from, to] of Object.entries(mg.args ?? {})) if (from in b.args && !(to in b.args)) { b.args[to] = b.args[from]; delete b.args[from]; }
      for (const [k, v] of Object.entries(mg.fill ?? {})) b.args[k] ??= { lit: v };
    }
    if (b.def === "func_def" && b.args?.ret && "lit" in b.args.ret && b.args.ret.lit === "") b.args.ret.lit = "void";
    if (defs[b.def]?.mouths && b.args) {
      if (!b.bodies || typeof b.bodies !== "object") b.bodies = {};
      defs[b.def].mouths!.forEach((_, i) => { if (!Array.isArray(b.bodies[`body${i}`])) b.bodies[`body${i}`] = []; });
    }
    if (b.args && typeof b.args === "object") {
      for (const a of Object.values(b.args as Record<string, any>)) if (a && typeof a === "object" && "blk" in a) migrateBlock(a.blk);
    }
    if (b.bodies && typeof b.bodies === "object") {
      for (const body of Object.values(b.bodies as Record<string, any>)) if (Array.isArray(body)) body.forEach(migrateBlock);
    }
  };
  for (const s of raw.scripts) if (Array.isArray(s?.blocks)) s.blocks.forEach(migrateBlock);
  const okBlock = (b: any): boolean => {
    if (!b || typeof b.id !== "string" || typeof b.def !== "string" || typeof b.args !== "object" || b.args === null) return false;
    if (!defs[b.def]) { problems.push(`未知のブロック「${b.def}」を含むスクリプトは読み込みません`); return false; }
    for (const a of Object.values(b.args as Record<string, any>)) {
      if (a && "blk" in a && !okBlock(a.blk)) return false;
      if (a && !("blk" in a) && typeof a.lit !== "string") return false;
    }
    for (const l of Object.values((b.bodies ?? {}) as Record<string, any>)) {
      if (!Array.isArray(l) || !l.every(okBlock)) return false;
    }
    return true;
  };
  let maxN = 0;
  const bump = (id: string) => { const m = /^[a-z](\d+)$/.exec(id); if (m) maxN = Math.max(maxN, Number(m[1])); };
  const bumpBlock = (b: Blk) => {
    bump(b.id);
    if (b.extra && "note" in b.extra) setNoteOf(b, readNote(b.extra.note));
    Object.values(b.args).forEach((a) => a && "blk" in a && bumpBlock(a.blk));
    Object.values(b.bodies ?? {}).forEach((l) => l.forEach(bumpBlock));
  };
  for (const s of raw.scripts) {
    if (typeof s?.id !== "string" || typeof s.x !== "number" || typeof s.y !== "number" || !Array.isArray(s.blocks) || !s.blocks.every(okBlock)) {
      problems.push("壊れたスクリプトを1つ読み飛ばしました");
      continue;
    }
    ws.scripts.push(s as Script);
    bump(s.id);
    (s.blocks as Blk[]).forEach(bumpBlock);
  }
  for (const v of Array.isArray(raw.notes) ? raw.notes : []) {
    const n = readNote(v);
    if (!n || typeof v.id !== "string" || ws.notes?.some((x) => x.id === v.id)) { problems.push("壊れたコメントを1つ読み飛ばしました"); continue; }
    (ws.notes ??= []).push({ id: v.id, ...n });
    bump(v.id);
  }
  ws.nextId = Math.max(typeof raw.nextId === "number" ? raw.nextId : 1, maxN + 1); // IDが重ならないように
  return { ws, problems };
}
