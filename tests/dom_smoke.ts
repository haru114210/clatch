// 画面のつなぎ (renderer.ts) を、偽のDOMの上で通しで動かす確認。本物のウィンドウではない。
// 実行: node tests/dom_smoke.ts
import { readFileSync } from "node:fs";
import { DEFS } from "../editor/core/defs.ts";
import { projectFromJson } from "../editor/core/edit.ts";
import { estimateWidth, layoutScripts } from "../editor/core/layout.ts";
import { toCpp } from "../src/pipeline.ts";

// ---------- 偽のDOM ----------
type Fn = (e: any) => void;
class El {
  id = ""; tag: string; children: El[] = []; listeners: Record<string, Fn[]> = {}; attrs: Record<string, string> = {};
  style: any = { setProperty: (k: string, v: string) => { this.style[k] = v; vars[k] = v; } };
  dataset: Record<string, string> = {}; parent?: El; value = ""; className = ""; type = ""; removed = false;
  scrollLeft = 0; scrollTop = 0; hidden = false; selectionStart = 0; checked: any = false;
  private _text = "";
  private _html = "";
  get innerHTML(): string { return this._html + this.children.map((c) => c.innerHTML).join(""); }
  set innerHTML(v: string) { this._html = v; this.children = []; }
  classes = new Set<string>();
  classList = { add: (c: string) => void this.classes.add(c), remove: (c: string) => void this.classes.delete(c), contains: (c: string) => this.classes.has(c), toggle: (c: string, f?: boolean) => { const on = f ?? !this.classes.has(c); on ? this.classes.add(c) : this.classes.delete(c); return on; } };
  constructor(tag = "div") { this.tag = tag; }
  get tagName() { return this.tag.toUpperCase(); }
  get textContent() { return this._text; }
  set textContent(v: string) { this._text = v; if (v === "") this.children = []; }
  get clientWidth() { return rectOf(this.id).right - rectOf(this.id).left; }
  get clientHeight() { return rectOf(this.id).bottom - rectOf(this.id).top; }
  append(...n: El[]) { for (const e of n) e.parent = this; this.children.push(...n); }
  insertBefore(n: El, at: El | null) { n.parent?.drop(n); const i = at ? this.children.indexOf(at) : -1; this.children.splice(i < 0 ? this.children.length : i, 0, n); n.parent = this; }
  drop(n: El) { this.children = this.children.filter((c) => c !== n); }
  replaceChildren(...n: El[]) { this.children = [...n]; }
  querySelector(sel: string): El | null {
    const cls = sel.split(".").filter(Boolean);
    return this.find((e) => cls.every((c) => e.className.split(/\s+/).includes(c) || e.classes.has(c))) ?? null;
  }
  scrollIntoView() {}
  setSelectionRange() {}
  remove() { this.removed = true; this.parent?.drop(this); }
  addEventListener(t: string, f: Fn) { (this.listeners[t] ??= []).push(f); }
  removeEventListener(t: string, f: Fn) { this.listeners[t] = (this.listeners[t] ?? []).filter((x) => x !== f); }
  dispatch(t: string, e: any = {}) { for (const f of [...(this.listeners[t] ?? [])]) f({ preventDefault() {}, stopPropagation() {}, target: this, ...e }); }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  getBoundingClientRect() {
    if (this.id === "zoomControls") {
      const r = rectOf("workspace");
      const width = 300;
      return { left: r.right - 8 - width, top: r.top + 8, right: r.right - 8, bottom: r.top + 40, width, height: 32 };
    }
    const r = rectOf(this.id);
    if (this.id === "wsInner" || this.id === "wsLayer") {
      const t = viewTransform();
      const left = RECTS.work.left + t.x - els.work.scrollLeft;
      const top = RECTS.work.top + t.y - els.work.scrollTop;
      const width = (r.right - r.left) * t.scale;
      const height = (r.bottom - r.top) * t.scale;
      return { left, top, right: left + width, bottom: top + height, width, height };
    }
    return { ...r, width: r.right - r.left, height: r.bottom - r.top };
  }
  setPointerCapture() {} focus() {} select() {}
  contains(n: unknown) { return n === this; }
  getContext() { return { font: "", measureText: (s: string) => ({ width: estimateWidth(s, 14) }) }; }
  find(pred: (e: El) => boolean): El | undefined { if (pred(this)) return this; for (const c of this.children) { const r = c.find(pred); if (r) return r; } return undefined; }
  findAll(pred: (e: El) => boolean): El[] { return [...(pred(this) ? [this] : []), ...this.children.flatMap((c) => c.findAll(pred))]; }
}
const vars: Record<string, string> = {};
const R = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
const RECTS: Record<string, ReturnType<typeof R>> = {
  main: R(0, 84, 1280, 700), cats: R(0, 84, 76, 700), flyout: R(76, 84, 316, 700), flyLayer: R(76, 130, 316, 700),
  backpack: R(0, 700, 1280, 860), workspace: R(322, 84, 1100, 700), work: R(322, 84, 1100, 700), wsLayer: R(322, 84, 1100, 700), wsInner: R(322, 84, 1100, 700), right: R(1106, 84, 1280, 700),
};
const rectOf = (id: string) => RECTS[id] ?? R(0, 0, 100, 100);

const html = readFileSync(new URL("../editor/app/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../editor/app/style.css", import.meta.url), "utf8");
const els: Record<string, El> = {};
for (const m of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)) {
  const e = new El();
  e.id = m[1];
  for (const c of /\bclass="([^"]*)"/.exec(m[0])?.[1].split(/\s+/).filter(Boolean) ?? []) e.classes.add(c); // HTML に書かれた初期のクラス (hidden など)
  els[m[1]] = e;
}
const tabs = ["blocks", "costumes", "sounds", "codes"].map((t) => { const e = new El("button"); e.dataset.tab = t; return e; });
const bodyKids: El[] = [];
const winL: Record<string, Fn[]> = {}, docL: Record<string, Fn[]> = {};
const store: Record<string, string> = { "blocklab.dark": "0" }; // 前の版で、明るい画面のまま使っていた人
let saved = "", loadText = "", peekText = "";
const g = globalThis as any;
const rootEl = new El("html"), rootClasses = rootEl.classList;
g.document = {
  getElementById: (id: string) => els[id] ?? (id === "tip" ? bodyKids.find((e) => e.id === "tip" && !e.removed) : null) ?? null,
  createElement: (t: string) => new El(t),
  createElementNS: (_n: string, t: string) => new El(t),
  querySelectorAll: (sel: string) => (sel === ".tab" ? tabs : []),
  addEventListener: (t: string, f: Fn) => void (docL[t] ??= []).push(f),
  body: { append: (e: El) => void bodyKids.push(e) },
  documentElement: { classList: rootClasses, style: { setProperty: (k: string, v: string) => void (vars[k] = v) } },
};
let commands = "", confirmAnswer = true, lastBuild: any = null, runCb: ((ev: any) => void) | null = null;
g.window = {
  innerWidth: 1280,
  innerHeight: 720,
  addEventListener: (t: string, f: Fn) => void (winL[t] ??= []).push(f),
  confirm: () => confirmAnswer,
  prompt: () => null,
  api: {
    saveProject: async (text: string) => { saved = text; return { ok: true, path: "/tmp/x.clatch.json" }; },
    peekProject: async () => (peekText ? { ok: true, text: peekText, path: "C:/x/友だち.clatch.json" } : { ok: false }),
    loadProject: async () => ({ ok: true, text: loadText, path: "/tmp/データ.blocklab.json" }),
    compileIr: async (ir: string, more?: boolean) => { const r = toCpp(ir, { watch: more, fast: more }); return r.ok ? { ok: true, cpp: r.cpp, watch: r.watch, fast: r.fast, diags: r.diags, usesStage: r.usesStage, names: r.names } : { ok: false, diags: r.diags, names: r.names }; },
    runBuild: async (req: any) => { lastBuild = req; return { ok: true, log: "", watch: !!req.watch }; },
    runCommand: async (c: string) => { commands += c; return true; },
    stopRun: async () => {},
    onRunEvent: (cb: (ev: any) => void) => { runCb = cb; },
  },
};
g.localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => void (store[k] = v) };
const win = (t: string, e: any = {}) => { let stop = false; for (const f of winL[t] ?? []) { f({ preventDefault() {}, stopPropagation() { stop = true; }, stopImmediatePropagation() { stop = true; }, ...e }); if (stop) break; } };
// 置き場の絵。塊ごとに分かれているので、文字の位置を、置き場の座標に直してつなぐ。後ろは、手前に出す枠や印
const wsHtml = () => els.wsLayer.children.map((c) => {
  const [vx, vy] = /viewBox="(\S+) (\S+)/.exec(c.innerHTML)!.slice(1).map(Number), dx = parseFloat(c.style.left) - vx, dy = parseFloat(c.style.top) - vy;
  return c.innerHTML.replace(/<text x="([-\d.]+)" y="([-\d.]+)"/g, (_m, x, y) => `<text x="${Number(x) + dx}" y="${Number(y) + dy}"`);
}).join("") + els.wsInner.innerHTML;
const tick = () => new Promise((r) => setTimeout(r, 0));

let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); } };
const project = () => {
  try {
    const raw = JSON.parse(saved);
    if (raw?.version === 2 && Array.isArray(raw.sprites) && raw.sprites.length > 0) {
      const sp = raw.sprites.find((x: any) => x.id === raw.activeSpriteId) ?? raw.sprites[0];
      return projectFromJson(JSON.stringify({ version: 1, nextId: sp.ws?.nextId ?? 1, scripts: sp.ws?.scripts ?? [], notes: sp.ws?.notes }), DEFS).ws;
    }
  } catch { /* fallback to v1 */ }
  return projectFromJson(saved, DEFS).ws;
};
const doSave = async () => { els.btnSave.dispatch("click"); await tick(); return project(); };
const decls = (ws: ReturnType<typeof project>) => ws.scripts.flatMap((s) => s.blocks.map((b) => b.def));
// 置き場の座標 -> 画面の座標
const toClient = (x: number, y: number) => {
  const t = viewTransform();
  return { clientX: RECTS.work.left + x * t.scale + t.x - els.work.scrollLeft, clientY: RECTS.work.top + y * t.scale + t.y - els.work.scrollTop };
};
const sceneOf = (ws: ReturnType<typeof project>) => layoutScripts({ defs: DEFS, measure: estimateWidth }, ws.scripts);
const viewTransform = () => {
  const m = /translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([\d.]+)\)/.exec(els.wsInner.style.transform);
  if (!m) throw new Error(`Unexpected workspace transform: ${els.wsInner.style.transform}`);
  return { x: Number(m[1]), y: Number(m[2]), scale: Number(m[3]) };
};
const workspacePointAt = (x: number, y: number) => {
  const t = viewTransform();
  return { x: (els.work.scrollLeft + x - t.x) / t.scale, y: (els.work.scrollTop + y - t.y) / t.scale };
};
const pointOnScreen = (p: { x: number; y: number }) => {
  const t = viewTransform();
  return { x: p.x * t.scale + t.x - els.work.scrollLeft, y: p.y * t.scale + t.y - els.work.scrollTop };
};

// ---------- 起動 ----------
await import("../editor/app/renderer.ts");
ok("起動: プログラムカテゴリに int main() が出る", els.flyLayer.innerHTML.includes("int main()"));
ok("起動: カテゴリが13個並ぶ", els.cats.children.length === 13);
// 変数は、宣言された場所 (グローバル / main() / 関数名()) ごとのグループの中に並ぶ
const varRows = () => els.vars.children.flatMap((c: any) => [c, ...c.children]);
ok("起動: 変数パネルの見出し", els.vars.children[0]?.textContent === "変数");
ok("ズーム操作: controls はスクロール領域の外側の workspace overlay にある", /<div id="workspace">\s*<div id="work">[\s\S]*<\/div>\s*<div id="zoomControls"/.test(html));
ok("ズーム操作: workspace overlay が基準で controls は右上に固定", /#workspace\s*\{[^}]*position:\s*relative/.test(css) && /#zoomControls\s*\{[^}]*position:\s*absolute[^}]*top:\s*8px[^}]*right:\s*8px/.test(css));
ok("ズーム操作: スクロール領域は workspace overlay 内に収まる", /#work\s*\{[^}]*position:\s*absolute[^}]*inset:\s*0[^}]*overflow:\s*auto/.test(css));

// ---------- パレットから置き場へドラッグ (自由配置) ----------
els.flyLayer.dispatch("pointerdown", { button: 0, clientX: 106, clientY: 170 }); // パレットの最初のブロック (int main()) の中
win("pointermove", { clientX: 200, clientY: 200 });
ok("ドラッグ: 4px 以上動くと、ゴーストが出る", bodyKids.length === 1 && !bodyKids[0].removed);
win("pointermove", { clientX: 522, clientY: 234 });
win("pointerup", { clientX: 522, clientY: 234 });
ok("ドラッグ: 離すとゴーストが消える", bodyKids[0].removed);
ok("置く: 置き場にmain() ブロックが出る", wsHtml().includes("int main()"));
let p = await doSave();
ok("保存: スクリプトが1つ、main() ブロック", p.scripts.length === 1 && decls(p).join() === "main");
const hat = p.scripts[0];
const hatH = 14 + 36;

// ---------- 変数カテゴリから、main() の下に吸着 ----------
els.cats.children.find((c) => c.children[1]?.textContent === "変数")!.dispatch("click");
ok("カテゴリ: 変数のブロックがパレットに出る", els.flyLayer.innerHTML.includes("int") && els.flyLayer.innerHTML.includes("x"));
els.flyLayer.dispatch("pointerdown", { button: 0, clientX: 106, clientY: 186 }); // 最初のブロック (変数宣言)
win("pointermove", { clientX: 300, clientY: 300 });
win("pointermove", toClient(hat.x + 16 + 3, hat.y + hatH + 18 + 3));
ok("吸着: 近づくと、吸着の目印が出る", els.ind.children.length === 1);
win("pointerup", toClient(hat.x + 16 + 3, hat.y + hatH + 18 + 3));
p = await doSave();
ok("吸着: main() の下に変数宣言がつながった", p.scripts.length === 1 && decls(p).join() === "main,decl");
ok("変数パネル: 宣言した x (int) が並ぶ", varRows().some((c) => c.children[0]?.textContent === "x" && c.children[1]?.textContent === "int"));

// ---------- 値の穴をクリックして式を入力 ----------
const decl = p.scripts[0].blocks[1];
const slot = sceneOf(p).hits.find((h) => h.id === `${decl.id}:value`)!;
els.wsLayer.dispatch("pointerdown", { button: 0, ...toClient(slot.x + slot.w / 2, slot.y + slot.h / 2) });
win("pointerup", toClient(slot.x + 2, slot.y + 2));
const input = els.wsInner.children.find((c) => c.tag === "input");
ok("入力: 穴をクリックすると入力欄が開く", !!input && input.value === "0");
if (input) {
  input.value = "320 + 1";
  input.dispatch("keydown", { key: "Enter" });
  p = await doSave();
  ok("入力: Enterで確定すると、ブロックに式が入る", (p.scripts[0].blocks[1].args.value as any).lit === "320 + 1");
}
// 名前の欄 (ブロックの変数名) も編集できる
{
  const f = sceneOf(p).hits.find((h) => h.id === `${decl.id}:name`)!;
  els.wsLayer.dispatch("pointerdown", { button: 0, ...toClient(f.x + 4, f.y + 4) });
  win("pointerup", toClient(f.x + 4, f.y + 4));
  const inp = els.wsInner.children.filter((c) => c.tag === "input" && !c.removed).pop()!;
  inp.value = "px";
  inp.dispatch("keydown", { key: "Enter" });
  p = await doSave();
  ok("入力: 名前の欄も編集できる。変数パネルにも反映", (p.scripts[0].blocks[1].args.name as any).lit === "px" && varRows().some((c) => c.children[0]?.textContent === "px"));
}
// Escape は取り消し
{
  const s = sceneOf(p).hits.find((h) => h.id === `${decl.id}:value`)!;
  els.wsLayer.dispatch("pointerdown", { button: 0, ...toClient(s.x + 4, s.y + 4) });
  win("pointerup", toClient(s.x + 4, s.y + 4));
  const inp = els.wsInner.children.filter((c) => c.tag === "input" && !c.removed).pop()!;
  inp.value = "999";
  inp.dispatch("keydown", { key: "Escape" });
  inp.dispatch("blur");
  p = await doSave();
  ok("入力: Escape で取り消し (blur が続いても保存されない)", (p.scripts[0].blocks[1].args.value as any).lit === "320 + 1");
}

// ---------- 元に戻す / やり直す ----------
win("keydown", { key: "z", ctrlKey: true, shiftKey: false, target: { tagName: "DIV" } });
p = await doSave();
ok("元に戻す: 名前の変更が戻る", (p.scripts[0].blocks[1].args.name as any).lit === "x");
win("keydown", { key: "y", ctrlKey: true, target: { tagName: "DIV" } });
p = await doSave();
ok("やり直す: 名前の変更が再び入る", (p.scripts[0].blocks[1].args.name as any).lit === "px");

// ---------- 置き場の中でドラッグして動かす / 外に離すと元に戻る ----------
{
  const sc = sceneOf(p);
  const h = sc.hits.find((q) => q.id === p.scripts[0].blocks[0].id && q.kind === "block")!;
  els.wsLayer.dispatch("pointerdown", { button: 0, ...toClient(h.x + 6, h.y + 30) }); // main() ブロックの余白
  win("pointermove", { clientX: 700, clientY: 400 });
  win("pointermove", { clientX: 700, clientY: 420 });
  win("pointerup", { clientX: 700, clientY: 420 });
  p = await doSave();
  ok("移動: スクリプトごと動く (まだ1つ、2ブロック)", p.scripts.length === 1 && p.scripts[0].blocks.length === 2 && p.scripts[0].x !== hat.x);
  const moved = JSON.stringify(p.scripts);
  const h2 = sceneOf(p).hits.find((q) => q.id === p.scripts[0].blocks[0].id && q.kind === "block")!;
  els.wsLayer.dispatch("pointerdown", { button: 0, ...toClient(h2.x + 6, h2.y + 30) });
  win("pointermove", { clientX: 1200, clientY: 400 }); // 右パネルの上
  win("pointermove", { clientX: 1210, clientY: 410 });
  win("pointerup", { clientX: 1210, clientY: 410 });
  p = await doSave();
  ok("置き場の外で離すと、元の場所に戻る", JSON.stringify(p.scripts) === moved);
}
// ---------- 囲んで、まとめて動かす・複製する・消す ----------
{
  const before = JSON.stringify(p.scripts), h = sceneOf(p).hits.find((q) => q.id === p.scripts[0].id && q.kind === "block")!;
  const from = toClient(h.x - 20, h.y - 20), to = toClient(h.x + 30, h.y + 30), on = toClient(h.x + 6, h.y + 30), key = (k: string, ctrlKey = false) => win("keydown", { key: k, ctrlKey, target: { tagName: "DIV" } });
  const around = () => { els.work.dispatch("pointerdown", { button: 0, shiftKey: true, pointerId: 1, target: { closest: () => null }, ...from }); win("pointermove", to); win("pointerup", to); };
  around();
  key("d", true);
  p = await doSave();
  ok("囲む: Ctrl+D で複製", p.scripts.length === 2 && p.scripts[1].x === p.scripts[0].x + 24 && p.scripts[1].blocks[0].id !== p.scripts[0].blocks[0].id, JSON.stringify(p.scripts.map((s) => [s.x, s.y])));
  key("Delete");
  p = await doSave();
  ok("囲む: Delete で、写しだけが消える", JSON.stringify(p.scripts) === before);
  around();
  els.wsLayer.dispatch("pointerdown", { button: 0, ...on });
  win("pointermove", { clientX: on.clientX + 50, clientY: on.clientY + 30 });
  win("pointerup", { clientX: on.clientX + 50, clientY: on.clientY + 30 });
  p = await doSave();
  const was = JSON.parse(before)[0];
  ok("囲む: ドラッグで、まとめて動く", p.scripts.length === 1 && p.scripts[0].x > was.x && p.scripts[0].y > was.y, JSON.stringify([was.x, was.y, p.scripts[0].x, p.scripts[0].y]));
  key("Escape");
  key("z", true);
  p = await doSave();
  ok("囲む: 元に戻せる", JSON.stringify(p.scripts) === before);
}
// ---------- パレットに戻して削除 ----------
{
  const decl2 = p.scripts[0].blocks[1];
  const h = sceneOf(p).hits.find((q) => q.id === decl2.id && q.kind === "block")!;
  els.wsLayer.dispatch("pointerdown", { button: 0, ...toClient(h.x + 4, h.y + 30) });
  win("pointermove", { clientX: 600, clientY: 500 });
  win("pointermove", { clientX: 150, clientY: 300 });
  ok("削除: パレットの上では、パレットが削除の色になる", els.flyout.classes.has("deleting"));
  win("pointerup", { clientX: 150, clientY: 300 });
  p = await doSave();
  ok("削除: パレットに戻すと消える (main() だけ残る)", p.scripts.length === 1 && p.scripts[0].blocks.map((b) => b.def).join() === "main");
  win("keydown", { key: "z", ctrlKey: true, target: { tagName: "DIV" } });
  p = await doSave();
  ok("削除を、元に戻せる", p.scripts[0].blocks.length === 2);
}
// ---------- 検索 ----------
els.search.dispatch("input", { target: { value: "while" } });
ok("検索: 「while」でパレットが絞られる", els.flyLayer.innerHTML.includes("while") && !els.flyLayer.innerHTML.includes("int main()"));
els.search.dispatch("input", { target: { value: "ずっと" } });
ok("検索: 旧「ずっと」ブロックは隠される", !els.flyLayer.innerHTML.includes("ずっとくり返す"));
els.search.dispatch("input", { target: { value: "if_else" } });
ok("検索: 旧 if_else ブロックは隠される", !els.flyLayer.innerHTML.includes("<path"));
els.search.dispatch("input", { target: { value: "zzzzz" } });
ok("検索: 見つからなければ、そう書く", !els.flyLayer.innerHTML.includes("<path") && els.flyLayer.innerHTML.includes("見つかりませんでした"));
els.search.dispatch("input", { target: { value: "四捨五入" } });
ok("検索: 説明の言葉でも見つかる", els.flyLayer.innerHTML.includes("std::round"));
els.search.dispatch("input", { target: { value: "" } });
// ---------- 境目 ----------
{
  els.sp1.dispatch("pointerdown", { pointerId: 1 });
  els.sp1.dispatch("pointermove", { clientX: 76 + 124 });
  els.sp1.dispatch("pointerup", {});
  ok("境目: ドラッグで幅が変わる", vars["--w-pal"] === "124px");
  els.sp1.dispatch("pointerdown", { pointerId: 1 });
  els.sp1.dispatch("pointermove", { clientX: -50 });
  ok("境目: 0 まで寄せられる (最小幅の制限なし)", vars["--w-pal"] === "0px");
  els.sp1.dispatch("contextmenu", {});
  ok("境目: 右クリックで元に戻る", vars["--w-pal"] === "240px");
  els.sp2.dispatch("pointerdown", { pointerId: 1 });
  els.sp2.dispatch("pointermove", { clientX: 1280 - 100 });
  ok("境目: 右パネルの幅", vars["--w-right"] === "100px");
  els.sp3.dispatch("pointerdown", { pointerId: 1 });
  els.sp3.dispatch("pointermove", { clientY: 84 + 200 });
  ok("境目: スプライトと変数の高さ", vars["--h-sprites"] === "200px");
  els.sp3.dispatch("contextmenu", {});
  ok("境目: 高さも右クリックで戻る", vars["--h-sprites"] === "40%");
}
// ---------- ズーム ----------
{
  const center = { x: els.work.clientWidth / 2, y: els.work.clientHeight / 2 };
  const controlBounds = () => {
    const { left, top, right, bottom } = els.zoomControls.getBoundingClientRect();
    return { left, top, right, bottom };
  };
  const initialControls = controlBounds();
  els.work.scrollLeft = 30;
  els.work.scrollTop = 45;
  ok("ズーム操作: controls はスクロールしても viewport-relative の位置を保つ", JSON.stringify(controlBounds()) === JSON.stringify(initialControls));
  const centerPoint = workspacePointAt(center.x, center.y);
  els.zoomIn.dispatch("click");
  ok("ズーム: 拡大ボタンで表示倍率が変わる", Math.abs(viewTransform().scale - 1.2) < 0.001);
  ok("ズーム操作: controls は拡大しても同じ位置", JSON.stringify(controlBounds()) === JSON.stringify(initialControls));
  let atCenter = pointOnScreen(centerPoint);
  ok("ズーム: 拡大ボタンはビューポート中央の位置を保つ", Math.abs(atCenter.x - center.x) < 0.001 && Math.abs(atCenter.y - center.y) < 0.001);
  els.zoomOut.dispatch("click");
  ok("ズーム: 縮小ボタンで倍率を戻せる", Math.abs(viewTransform().scale - 1) < 0.001);
  ok("ズーム操作: controls は縮小しても同じ位置", JSON.stringify(controlBounds()) === JSON.stringify(initialControls));
  atCenter = pointOnScreen(centerPoint);
  ok("ズーム: 縮小ボタンもビューポート中央の位置を保つ", Math.abs(atCenter.x - center.x) < 0.001 && Math.abs(atCenter.y - center.y) < 0.001);
  const cursor = { x: 123, y: 244 };
  const cursorPoint = workspacePointAt(cursor.x, cursor.y);
  els.work.dispatch("wheel", { ctrlKey: true, deltaY: -10, clientX: RECTS.work.left + cursor.x, clientY: RECTS.work.top + cursor.y });
  ok("ズーム: Ctrl+ホイールで拡大する", Math.abs(viewTransform().scale - 1.1) < 0.001);
  const atCursor = pointOnScreen(cursorPoint);
  ok("ズーム: Ctrl+ホイールはカーソル下の位置を保つ", Math.abs(atCursor.x - cursor.x) < 0.001 && Math.abs(atCursor.y - cursor.y) < 0.001);
  const resetPoint = workspacePointAt(center.x, center.y);
  els.zoomReset.dispatch("click");
  ok("ズーム: リセットで100%に戻る", Math.abs(viewTransform().scale - 1) < 0.001);
  ok("ズーム操作: controls はリセット後も同じ位置", JSON.stringify(controlBounds()) === JSON.stringify(initialControls));
  atCenter = pointOnScreen(resetPoint);
  ok("ズーム: リセットはビューポート中央の位置を保つ", Math.abs(atCenter.x - center.x) < 0.001 && Math.abs(atCenter.y - center.y) < 0.001);
  const beforeFit = project().scripts.map((s) => ({ x: s.x, y: s.y }));
  const blocks = sceneOf(project()).hits.filter((h) => h.kind === "block");
  const left = Math.min(...blocks.map((h) => h.x));
  const top = Math.min(...blocks.map((h) => h.y));
  const right = Math.max(...blocks.map((h) => h.x + h.w));
  const bottom = Math.max(...blocks.map((h) => h.y + h.h));
  els.zoomFit.dispatch("click");
  const fit = viewTransform();
  ok("ズーム: 全体表示が利用できる", fit.scale >= 0.4 && fit.scale <= 2.5);
  const fitCenter = pointOnScreen({ x: (left + right) / 2, y: (top + bottom) / 2 });
  ok("ズーム: 全体表示はブロック全体をビューポート中央に置く", Math.abs(fitCenter.x - center.x) < 6 && Math.abs(fitCenter.y - center.y) < 6, JSON.stringify({ fitCenter, center }));
  ok("ズーム: 表示操作でスクリプト座標は変わらない", JSON.stringify(project().scripts.map((s) => ({ x: s.x, y: s.y }))) === JSON.stringify(beforeFit));
  els.zoomReset.dispatch("click");
  // 何もない所を見ているときに「100%」を押しても、近くのブロックが見える
  const seen = () => sceneOf(project()).hits.filter((h) => h.kind === "block").some((h) => {
    const a = pointOnScreen({ x: h.x, y: h.y }), b = pointOnScreen({ x: h.x + h.w, y: h.y + h.h });
    return b.x > 0 && b.y > 0 && a.x < els.work.clientWidth && a.y < els.work.clientHeight;
  });
  els.zoomFit.dispatch("click");
  els.work.scrollLeft = els.work.scrollTop = 1500;
  const lost = !seen();
  els.zoomReset.dispatch("click");
  ok("ズーム: ブロックのない所で「100%」を押すと、近くのブロックが見える", lost && seen(), JSON.stringify(viewTransform()));
  els.work.scrollLeft = els.work.scrollTop = 0;
  els.zoomFit.dispatch("click");
  els.zoomReset.dispatch("click");
}
// ---------- タブ・バックパック・ポップアップ ----------
tabs[3].dispatch("click");
ok("タブ: codes に切り替わる", els["view-blocks"].classes.has("hidden") && !els["view-codes"].classes.has("hidden") && els["view-sounds"].classes.has("hidden"));
tabs[0].dispatch("click");
ok("タブ: blocks に戻る", !els["view-blocks"].classes.has("hidden"));
els.bpBar.dispatch("click");
ok("バックパック: クリックで開く", els.backpack.classes.has("open"));
els.bpBar.dispatch("click");
ok("バックパック: もう一度で閉じる", !els.backpack.classes.has("open"));
{
  // ブロックをバックパックへドラッグすると、写しをしまう
  const packs = () => JSON.parse(store["blocklab.backpack"] ?? "[]"), before = JSON.stringify((await doSave()).scripts), n = packs().length;
  const h = sceneOf(project()).hits.find((q) => q.id === project().scripts[0].blocks[0].id && q.kind === "block")!, over = { clientX: 600, clientY: 715 };
  els.wsLayer.dispatch("pointerdown", { button: 0, ...toClient(h.x + 6, h.y + 30) });
  win("pointermove", { clientX: 500, clientY: 400 });
  win("pointermove", over);
  ok("バックパック: 上に持っていくと、色が変わる", els.backpack.classes.has("packing"));
  win("pointerup", over);
  const got = packs().at(-1);
  ok("バックパック: ドラッグでしまえて、開く", packs().length === n + 1 && got.blocks.length === project().scripts[0].blocks.length && got.blocks[0].def === project().scripts[0].blocks[0].def && els.backpack.classes.has("open") && !els.backpack.classes.has("packing"));
  ok("バックパック: 元のブロックは、そのまま残る", JSON.stringify((await doSave()).scripts) === before);
  els.flyLayer.dispatch("pointerdown", { button: 0, clientX: 106, clientY: 170 });
  win("pointermove", { clientX: 200, clientY: 200 });
  win("pointermove", over);
  win("pointerup", over);
  ok("バックパック: パレットからも、直にしまえる", packs().length === n + 2 && JSON.stringify((await doSave()).scripts) === before);
  // しまったものを、ドラッグで出す
  const pic = () => els.bpBody.children[n].children[0], view = workspacePointAt(0, 0);
  const pull = (to: { clientX: number; clientY: number }) => { pic().dispatch("pointerdown", { button: 0, clientX: 14, clientY: 14 }); win("pointermove", { clientX: 400, clientY: 500 }); win("pointermove", to); win("pointerup", to); };
  pull(over);
  ok("バックパック: 出しかけて戻しても、増えない", packs().length === n + 2 && JSON.stringify((await doSave()).scripts) === before);
  const s0 = project().scripts.length, to = { clientX: 700, clientY: 640 };
  pull(to);
  const out = (await doSave()).scripts, made = out.at(-1)!, z = viewTransform().scale;
  const wantX = view.x + (to.clientX - RECTS.work.left) / z - 10, wantY = view.y + (to.clientY - RECTS.work.top) / z - 10;
  ok("バックパック: ドラッグで、離した所に出せる", out.length === s0 + 1 && Math.abs(made.x - wantX) <= 1 && Math.abs(made.y - wantY) <= 1 && made.blocks.length === got.blocks.length, JSON.stringify([out.length, s0, made.x, made.y, wantX, wantY]));
  const ids: string[] = []; JSON.stringify(out, (k, v) => { if (k === "id") ids.push(v); return v; });
  ok("バックパック: 出したブロックの番号は、ほかと重ならない。札は残る", new Set(ids).size === ids.length && packs().length === n + 2);
  win("keydown", { key: "z", ctrlKey: true, target: new El("div") });
  ok("バックパック: Ctrl+Z で、出す前に戻る", JSON.stringify((await doSave()).scripts) === before);
  pic().dispatch("pointerdown", { button: 0, clientX: 14, clientY: 14 });
  win("pointerup", { clientX: 14, clientY: 14 });
  ok("バックパック: 押すだけでも出せる", (await doSave()).scripts.length === s0 + 1);
  win("keydown", { key: "z", ctrlKey: true, target: new El("div") });
  els.bpBar.dispatch("click");
}
els.btnCompile.dispatch("click");
ok("コンパイル: クリックで展開", !els.compileMenu.classes.has("hidden"));
for (const f of docL.click ?? []) f({ target: els.vars });
ok("コンパイル: 外をクリックで閉じる", els.compileMenu.classes.has("hidden"));
// ---------- 色の設定 ----------
{
  els.miTheme.dispatch("click");
  ok("色の設定: ダイアログが開き、色の欄が 24 個 (種類13 + 型10 + 背景1)", !els.themeDlg.classes.has("hidden") && els.themeDlg.findAll((e) => e.type === "color").length === 24);
  const first = els.themeDlg.find((e) => e.type === "color")!; // イベントの色
  first.value = "#112233";
  first.dispatch("input");
  ok("色の設定: 変えるとすぐ保存される", JSON.parse(store["blocklab.theme"]).cats.event === "#112233");
  ok("色の設定: パレットにも反映される", els.cats.children[0].children[0].style.background === "#112233");
  const reset = els.themeDlg.find((e) => e.tag === "button" && e.textContent === "標準に戻す")!;
  reset.dispatch("click");
  ok("暗い画面: 初めて開いたときは暗い (前の版の「明るい」は使わない)。置き場もパレットも、ブロックの中が暗い", rootClasses.contains("dark") && store["clatch.dark"] === undefined && vars["--ws-bg"] === "#0d0f12" && wsHtml().includes('fill="#22262e"') && els.flyLayer.innerHTML.includes('fill="#22262e"'), vars["--ws-bg"]);
  els.btnDark.dispatch("click");
  ok("暗い画面: 押すと明るくなって覚える", !rootClasses.contains("dark") && store["clatch.dark"] === "0" && vars["--ws-bg"] === "#f6f7f9" && !wsHtml().includes('fill="#22262e"'), vars["--ws-bg"]);
  els.btnDark.dispatch("click");
  ok("暗い画面: もう一度押すと、暗い画面に戻る", rootClasses.contains("dark") && store["clatch.dark"] === "1" && vars["--ws-bg"] === "#0d0f12", vars["--ws-bg"]);
  ok("色の設定: 標準に戻す", JSON.parse(store["blocklab.theme"]).cats.event === "#3d4757");
  const ta = els.themeDlg.find((e) => e.tag === "textarea")!;
  ta.value = '{"version":1,"cats":{"op":"#abcdef"}}';
  els.themeDlg.find((e) => e.tag === "button" && e.textContent === "貼り付けた設定を読み込む")!.dispatch("click");
  ok("色の設定: 貼り付けたテーマを読み込める", JSON.parse(store["blocklab.theme"]).cats.op === "#abcdef");
}
// ---------- 読み込み ----------
{
  loadText = JSON.stringify({ version: 1, nextId: 5, scripts: [{ id: "s1", x: 30, y: 30, blocks: [{ id: "b1", def: "forever", args: {}, bodies: { body0: [{ id: "b2", def: "wait_frame", args: {} }] } }] }] });
  els.btnLoad.dispatch("click");
  await tick();
  ok("読み込み: プロジェクト名が出る", els.projName.textContent === "project: データ");
  ok("読み込み: 旧プロジェクトのブロックが置き場に出る", wsHtml().includes("ずっと") && wsHtml().includes("次のフレームまで待つ"));
  win("keydown", { key: "z", ctrlKey: true, target: { tagName: "DIV" } });
  p = await doSave();
  ok("読み込み後は、読み込む前に戻れない (履歴は新しく始まる)", p.scripts.length === 1 && p.scripts[0].blocks[0].def === "forever");
}
// ---------- パレットから出して、そのまま捨てても、元に戻す履歴は増えない ----------
{
  els.cats.children.find((c) => c.children[1]?.textContent === "制御")!.dispatch("click");
  els.flyLayer.dispatch("pointerdown", { button: 0, clientX: 106, clientY: 186 });
  win("pointermove", { clientX: 400, clientY: 400 });
  win("pointermove", toClient(300, 300));
  win("pointerup", toClient(300, 300)); // 置き場に置く (本当の変更が1回)
  p = await doSave();
  const n = p.scripts.length;
  els.flyLayer.dispatch("pointerdown", { button: 0, clientX: 106, clientY: 186 });
  win("pointermove", { clientX: 400, clientY: 400 });
  win("pointermove", { clientX: 150, clientY: 300 });
  win("pointerup", { clientX: 150, clientY: 300 }); // すぐ捨てる
  win("keydown", { key: "z", ctrlKey: true, target: { tagName: "DIV" } });
  p = await doSave();
  ok("履歴: 出して捨てた操作は、元に戻す1回に数えない", p.scripts.length === n - 1);
}
// ---------- コンパイル・実行・codes ----------
let releases: ((v: any) => void)[] = [];
const load = async (scripts: unknown[]) => { loadText = JSON.stringify({ version: 1, nextId: 50, scripts }); els.btnLoad.dispatch("click"); await tick(); };
const press = async (b: El) => { b.dispatch("click"); for (let i = 0; i < 6; i++) await tick(); };
const con = () => els.conText.textContent;
const codes = () => (els.codesText as El).value;
{
  els.conClear.dispatch("click");
  await load([{ id: "s1", x: 20, y: 20, blocks: [{ id: "b1", def: "main", args: {} }, { id: "b2", def: "print", args: { value: { lit: '"hello"' } } }] }]);
  ok("コンパイル前: codes は空", codes() === "");
  await press(els.btnDoCompile);
  ok("コンパイル: codes に C++ が出る", codes().includes('std::cout << "hello"') && codes().includes("// L2"), codes().slice(0, 80));
  ok("コンパイル: コンソールに結果が出る (コンソールが開く)", con().includes("コンパイルしました") && !els.console.classes.has("hidden"));
  ok("codes: 生成直後は「ブロックから作ったコード」", els.codesState.textContent.startsWith("ブロックから作ったコード"));

  // 実行: codes のコードをそのまま渡す
  await press(els.btnRun);
  ok("実行: codes のコードが、選んだモードでビルドに渡る", lastBuild?.cpp === codes() && lastBuild?.opt === "O0" && lastBuild?.projectDir === "/tmp");
  ok("実行: 実行中は「停止」が出て「実行」が隠れる", els.btnRun.classes.has("hidden") && !els.btnStop.classes.has("hidden"));
  runCb!({ type: "stdout", data: "hello\n" });
  for (const d of ["名前は", "? ", "太郎\n"]) runCb!({ type: "stdout", data: d });
  ok("出力: 行の途中で切れて届いても、改行を足さない", con().includes("hello\n名前は? 太郎\n"), con());
  ok("実行: 出力がコンソールに出る", con().includes("hello"));
  runCb!({ type: "stderr", data: "実行時エラー: 範囲外アクセス: 添字 5 / 長さ 1 (L2)\n" });
  ok("実行時エラー: 元のブロックを教える", con().includes('元のブロック: 「表示 "hello"」ブロック'), con().slice(-120));
  runCb!({ type: "exit", data: 1 });
  ok("実行: 終了で「実行」に戻り、終了コードが出る", !els.btnRun.classes.has("hidden") && els.btnStop.classes.has("hidden") && con().includes("終了コード 1"));
  win("keydown", { key: "F5", target: { tagName: "DIV" } });
  for (let i = 0; i < 6; i++) await tick();
  ok("実行: F5 でも実行できる", !els.btnStop.classes.has("hidden"));
  els.btnStop.dispatch("click");
  runCb!({ type: "exit", data: -1 });

  // 編集したコードがあるとき: 確認 (y/n)
  (els.codesText as El).value = "// 手で直したコード";
  els.codesText.dispatch("input");
  ok("codes: 編集すると「編集済み」と表示", els.codesState.textContent.startsWith("手で編集したコード"));
  confirmAnswer = false;
  await press(els.btnDoCompile);
  ok("上書き確認: キャンセルなら、編集内容がそのまま", codes() === "// 手で直したコード" && con().includes("取り消しました"));
  confirmAnswer = true;
  await press(els.btnDoCompile);
  ok("上書き確認: OK なら、ブロックから作り直したコードに書き換わる", codes().includes("std::cout") && els.codesState.textContent.startsWith("ブロックから作ったコード"));
  // 編集していなければ確認は出ない
  let asked = 0;
  g.window.confirm = () => { asked++; return true; };
  await press(els.btnDoCompile);
  ok("上書き確認: 編集していないときは聞かない", asked === 0);
  // 編集したコードを実行 (ブロックからは作り直さない)
  (els.codesText as El).value = "// 手で直した2";
  els.codesText.dispatch("input");
  await press(els.btnRun);
  ok("実行: 編集したコードをそのまま実行する (コンパイルし直さない)", lastBuild.cpp === "// 手で直した2");
  runCb!({ type: "exit", data: 0 });
}
{
  // ビルド中に「停止」を押したとき: 遅れて終わったビルドが、実行を始めてはいけない
  const orig = g.window.api.runBuild;
  g.window.api.runBuild = (req: any) => new Promise((res) => { lastBuild = req; releases.push(res); });
  (els.codesText as El).value = "// 停止の確認";
  els.codesText.dispatch("input");
  const lenBefore = con().length;
  await press(els.btnRun);
  ok("ビルド中: 「停止」が出る", !els.btnStop.classes.has("hidden") && con().includes("--- ビルド中 ---"));
  els.btnStop.dispatch("click");
  ok("停止: すぐ「実行」に戻る", !els.btnRun.classes.has("hidden") && els.btnStop.classes.has("hidden"));
  releases[0]({ ok: true, log: "" }); // 停止したあとで、ビルドが終わった
  for (let i = 0; i < 6; i++) await tick();
  ok("停止: 遅れて終わったビルドでは、「実行中」にならず、実行も始まらない", !els.btnRun.classes.has("hidden") && !con().slice(lenBefore).includes("--- 実行 ("));
  // main が「取り消された」と返した場合も、何も表示しない
  await press(els.btnRun);
  els.btnStop.dispatch("click");
  const len2 = con().length;
  releases[1]({ ok: false, cancelled: true, log: "" });
  for (let i = 0; i < 6; i++) await tick();
  ok("停止: 取り消されたビルドは、エラーも出さない", !els.btnRun.classes.has("hidden") && !con().slice(len2).includes("失敗"));
  // 停止してすぐ、もう一度実行: 古いビルドの結果が、新しい実行を壊さない
  await press(els.btnRun); // 実行1 (releases[2])
  els.btnStop.dispatch("click");
  await press(els.btnRun); // 実行2 (releases[3])
  releases[2]({ ok: true, log: "" }); // 古いほうが先に終わる
  for (let i = 0; i < 6; i++) await tick();
  ok("停止後の再実行: 古いビルドが終わっても、新しい実行は実行中のまま", !els.btnStop.classes.has("hidden") && !con().slice(len2).includes("--- 実行 ("));
  releases[3]({ ok: true, log: "" });
  for (let i = 0; i < 6; i++) await tick();
  ok("停止後の再実行: 新しいビルドが終わると、実行が始まる (1回だけ)", con().slice(len2).split("--- 実行 (").length === 2);
  runCb!({ type: "exit", data: 0 });
  g.window.api.runBuild = orig;
  releases = [];
}
{
  // ブロックのエラーは、その場に出る
  await load([{ id: "s1", x: 20, y: 20, blocks: [{ id: "b1", def: "main", args: {} }, { id: "b2", def: "set", args: { target: { lit: "hp" }, value: { lit: "1" } } }] }]);
  els.conClear.dispatch("click");
  (els.codesText as El).value = "";
  await press(els.btnDoCompile);
  ok("エラー: 未宣言の変数のブロックに赤い枠が出る", wsHtml().includes("#dc2626") && wsHtml().includes("未宣言"));
  ok("エラー: コンソールにも出る。codes は出力されない", con().includes("「hp」は未宣言") && con().includes("コンパイルできません") && codes() === "");
  await load([{ id: "s1", x: 20, y: 20, blocks: [{ id: "b1", def: "main", args: {} }, ...[1, 2, 3, 4, 5].map((i) => ({ id: `c${i}`, def: "set", args: { target: { lit: "hp" }, value: { lit: `${i}` } } }))] }]);
  els.conClear.dispatch("click");
  await press(els.btnDoCompile);
  ok("エラー: ブロックの中身も書く。同じ文は3つまでで、残りは数を出す", con().includes("「hp = 3」ブロック") && !con().includes("「hp = 4」") && con().includes("ほかに 2 か所"), con());
  await load([{ id: "s1", x: 20, y: 20, blocks: [{ id: "b1", def: "main", args: {} }, { id: "b2", def: "cpu_for", args: { type: { lit: "int" }, name: { lit: "i" }, start: { lit: "0" }, cond: { lit: "i != 9" }, step: { lit: "i++" } }, bodies: { body0: [] } }] }]);
  els.conClear.dispatch("click");
  await press(els.btnDoCompile);
  ok("警告: 手分けできない形の CPU for は、知らせてからコンパイルする", con().includes("警告: 「CPU for (int i = 0; i != 9; i++)」ブロック") && con().includes("順番に回します") && con().includes("コンパイルしました"), con());
  // 算術型の変換は C++ の初期化と同じく許可される
  await load([{ id: "s1", x: 20, y: 20, blocks: [{ id: "b1", def: "main", args: {} }, { id: "b2", def: "decl", args: { name: { lit: "px" }, type: { lit: "int" }, value: { lit: "1.5" } } }] }]);
  els.conClear.dispatch("click");
  await press(els.btnDoCompile);
  ok("型変換: double を int に初期化でき、C++ コードを生成する", !wsHtml().includes("#dc2626") && con().includes("コンパイルしました") && codes().includes("int px"), con());
  // 編集するとエラー表示は消える
  await load([{ id: "s1", x: 20, y: 20, blocks: [{ id: "b1", def: "main", args: {} }, { id: "b2", def: "set", args: { target: { lit: "hp" }, value: { lit: "1" } } }] }]);
  await press(els.btnDoCompile);
  const hits0 = sceneOf(await doSave());
  const slot = hits0.hits.find((h) => h.id === "b2:value")!;
  els.wsLayer.dispatch("pointerdown", { button: 0, ...toClient(slot.x + 4, slot.y + 4) });
  win("pointerup", toClient(slot.x + 4, slot.y + 4));
  const inp = els.wsInner.children.filter((c) => c.tag === "input" && !c.removed).pop()!;
  inp.value = "2";
  inp.dispatch("keydown", { key: "Enter" });
  ok("エラー: ブロックを編集すると、赤い枠は消える", !wsHtml().includes("#dc2626"));
}
{
  // 関数の呼び出しブロックが、パレットに関数ごとに出る
  await load([{ id: "s1", x: 20, y: 20, blocks: [{ id: "b1", def: "func_def", args: { name: { lit: "ふやす" }, params: { lit: "int a, int b" }, ret: { lit: "int" } } }, { id: "b2", def: "return", args: { value: { lit: "a + b" } } }] }]);
  els.cats.children.find((c) => c.children[1]?.textContent === "関数")!.dispatch("click");
  ok("関数: パレットに定義ブロックと、定義済みの関数の呼び出しブロックが並ぶ", els.flyLayer.innerHTML.includes("ふやす(") && els.flyLayer.innerHTML.includes("template") && els.flyLayer.innerHTML.includes(">, b<"));
}
{
  // 右クリック操作は選んだブロック以下の接続も含めて行う
  await load([{ id: "s1", x: 20, y: 20, blocks: [
    { id: "b1", def: "main", args: {} },
    { id: "b2", def: "print", args: { value: { lit: "1" } } },
    { id: "b3", def: "wait_frame", args: {} },
  ] }]);
  const h = sceneOf(await doSave()).hits.find((q) => q.id === "b2" && q.kind === "block")!;
  els.wsLayer.dispatch("contextmenu", { ...toClient(h.x + 5, h.y + 5) });
  const menu = bodyKids.find((e) => e.id === "blockMenu" && !e.removed)!;
  menu.find((e) => e.tag === "button" && e.textContent === "複製")!.dispatch("click");
  p = await doSave();
  ok("右クリック: 複製で下につながるブロックも含め、新しいIDで複製する",
    p.scripts.length === 2 && p.scripts[1].blocks.length === 2 && p.scripts[1].blocks[0].id !== "b2" && p.scripts[1].blocks[1].id !== "b3");

  await load([{ id: "s1", x: 20, y: 20, blocks: [
    { id: "b1", def: "main", args: {} },
    { id: "b2", def: "print", args: { value: { lit: "1" } } },
    { id: "b3", def: "wait_frame", args: {} },
  ] }]);
  const h2 = sceneOf(await doSave()).hits.find((q) => q.id === "b2" && q.kind === "block")!;
  els.wsLayer.dispatch("contextmenu", { ...toClient(h2.x + 5, h2.y + 5) });
  const menu2 = bodyKids.filter((e) => e.id === "blockMenu").pop()!;
  menu2.find((e) => e.tag === "button" && e.textContent === "削除")!.dispatch("click");
  p = await doSave();
  ok("右クリック: 削除で対象ブロック以下の接続も削除する", p.scripts.length === 1 && p.scripts[0].blocks.map((b) => b.def).join() === "main");

  await load([{ id: "s1", x: 20, y: 20, blocks: [
    { id: "b1", def: "main", args: {} },
    { id: "b2", def: "decl", args: { name: { lit: "n" }, type: { lit: "int" }, value: { lit: "2" } } },
  ] }]);
  const h3 = sceneOf(await doSave()).hits.find((q) => q.id === "b2" && q.kind === "block")!;
  els.wsLayer.dispatch("contextmenu", { ...toClient(h3.x + 5, h3.y + 5) });
  const menu3 = bodyKids.filter((e) => e.id === "blockMenu").pop()!;
  menu3.find((e) => e.tag === "button" && e.textContent === "… … (最初の値なし)")!.dispatch("click");
  p = await doSave();
  ok("右クリック: 互換性のある初期値なし宣言へ変換する", p.scripts[0].blocks[1].def === "decl_uninit");
}
{
  // コンパイラ診断のC++行コメントからIR行とブロックへ移動する
  await load([{ id: "s1", x: 20, y: 20, blocks: [
    { id: "b1", def: "main", args: {} },
    { id: "b2", def: "print", args: { value: { lit: "1" } } },
  ] }]);
  await press(els.btnDoCompile);
  const orig = g.window.api.runBuild;
  g.window.api.runBuild = async (req: any) => {
    const line = req.cpp.split(/\r?\n/).findIndex((s: string) => s.includes("// L2")) + 1;
    return { ok: false, log: `fake.cpp:${line}:1: error: deliberate test failure` };
  };
  await press(els.btnRun);
  ok("C++エラー: 元ブロックに移動してエラー理由を表示する",
    wsHtml().includes("deliberate test failure") && els.status.textContent.includes("該当ブロック"));
  g.window.api.runBuild = orig;
}
{
  // ゲームの書き出し
  const api = g.window.api;
  let req: any = null;
  api.exportGame = async (q: any) => { req = q; return { ok: true, log: "", dir: "D:\\out\\データ" }; };
  await press(els.btnExportGame);
  ok("書き出し: 今の C++ と名前を渡し、場所を知らせる", req?.cpp.includes("int main(") && req.name === "データ" && req.as === "folder" && con().includes("書き出しました: D:\\out\\データ"));
  await press(els.btnExportZip);
  ok("書き出し: zip は、zip として頼み、展開するように伝える", req.as === "zip" && con().includes("展開してから"));
  await press(els.btnExportExe);
  ok("書き出し: exe 1個として頼む", req.as === "exe" && con().includes("この exe だけ"));
  els.conClear.dispatch("click");
  api.exportGame = async () => ({ ok: false, cancelled: true, log: "" });
  await press(els.btnExportGame);
  ok("書き出し: 場所を選ばなければ、やめる", con().includes("やめました") && !con().includes("書き出せません"));
}
{
  // g++ や SDL3 がないとき: 入れ方の案内を出す
  const api = g.window.api, orig = api.runBuild;
  api.checkTools = async () => ({ ok: false, gpp: "16.1.0", sdl: false, platform: "win32", msys: true, gppOffPath: false });
  els.conClear.dispatch("click");
  api.runBuild = async () => ({ ok: false, missing: "sdl", log: "SDL3 が見つかりません" });
  await press(els.btnRun);
  ok("SDL3 がない: 実行すると、案内とコマンドが出る", !els.toolsDlg.classes.has("hidden") && !!els.toolsDlg.find((e) => e.tag === "code" && e.textContent.includes("pacman")));
  ok("SDL3 がない: 実行は終わっていて、ブロックのせいにはしない", !els.btnRun.classes.has("hidden") && !con().includes("コンパイルに失敗"));
  api.checkTools = async () => ({ ok: true, gpp: "16.1.0", sdl: true, platform: "win32", msys: true, gppOffPath: false });
  await press(els.miTools);
  ok("確認: そろっていれば、使えると出る", !!els.toolsDlg.find((e) => e.textContent.includes("使えます")) && !els.toolsDlg.find((e) => e.tag === "code"));
  els.toolsDlg.find((e) => e.textContent === "閉じる")!.dispatch("click");
  ok("確認: 閉じる", els.toolsDlg.classes.has("hidden"));
  api.runBuild = orig;
}
{
  // codes の色分け: 入力欄の後ろに、同じ文字を色付きで重ねる
  const color = () => els.codesColor.innerHTML, plain = (h: string) => h.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  await load([{ id: "s1", x: 20, y: 20, blocks: [{ id: "b1", def: "main", args: {} }, { id: "b2", def: "print", args: { value: { lit: '"a<b"' } } }] }]);
  await press(els.btnDoCompile);
  ok("色分け: コンパイルすると、入力欄と同じ文字に色が付く", plain(color()) === codes() && color().includes('<span class="hS">"a&lt;b"</span>'), color().slice(-200));
  (els.codesText as El).value = "int x; // 手で直した";
  els.codesText.dispatch("input");
  ok("色分け: 打つと、すぐ色も変わる", color() === '<span class="hT">int</span> x; <span class="hC">// 手で直した</span>');
  els.codesText.scrollTop = 40; els.codesText.scrollLeft = 12;
  els.codesText.dispatch("scroll");
  ok("色分け: スクロールすると、行番号も色も付いてくる", els.codesLines.scrollTop === 40 && els.codesColor.style.transform === "translate(-12px, -40px)");
  els.codesText.scrollTop = 0; els.codesText.scrollLeft = 0;
  await press(els.codesTabs.children[1]);
  ok("色分け: IR のタブでは、IR に色が付く", plain(color()) === codes() && color().includes('<span class="hK">main</span>'), color().slice(0, 200));
  await press(els.codesTabs.children[0]);
  ok("色分け: main.cpp に戻すと、直したコードに戻る", plain(color()) === "int x; // 手で直した");
}
{
  // 上のお知らせ: ふつうの文は消える。エラーの文は残る。時計を差し替えて、待たずに確かめる
  const real = g.setTimeout, realClear = g.clearTimeout;
  let timers: { f: () => void; ms: number }[] = [];
  g.setTimeout = (f: () => void, ms = 0, ...a: unknown[]) => { if (ms < 5000) return real(f, ms, ...a); const t = { f, ms }; timers.push(t); return t; };
  g.clearTimeout = (t: any) => { timers = timers.filter((x) => x !== t); realClear(t); };
  await doSave();
  const shown = els.status.textContent;
  ok("お知らせ: 消す予約は 1 つだけ", shown.startsWith("保存しました") && timers.length === 1, `${shown} ${timers.length}`);
  timers[0]?.f();
  ok("お知らせ: 時間がたつと消える", els.status.textContent === "");
  await load([{ id: "s1", x: 20, y: 20, blocks: [{ id: "b1", def: "main", args: {} }, { id: "b2", def: "print", args: { value: { lit: "nai" } } }] }]);
  await press(els.btnDoCompile);
  ok("お知らせ: エラーの場所を知らせる文は、消えずに残る", els.status.textContent.includes("該当ブロック") && timers.length === 0, `${els.status.textContent} ${timers.length}`);
  g.setTimeout = real; g.clearTimeout = realClear;
}
{
  // 折りたたみ・関数の一覧・使っている場所
  const T = (v: string) => ({ lit: v });
  await load([
    { id: "s1", x: 40, y: 20, blocks: [{ id: "b1", def: "main", args: {} }, { id: "b2", def: "decl", args: { type: T("int"), name: T("点数"), value: T("0") } }, { id: "b3", def: "print", args: { value: T("点数 + 1") } }, { id: "b4", def: "call", args: {}, extra: { fid: "b9", title: "ふえる", argc: 0 } }] },
    { id: "s2", x: 40, y: 300, blocks: [{ id: "b9", def: "func_def", args: { ret: T("void"), name: T("ふえる"), params: T("") } }, { id: "b10", def: "print", args: { value: T("2") } }] },
  ]);
  const rows = () => varRows().filter((r: any) => r.className === "var structMember").map((r: any) => r.children[0].textContent);
  ok("関数の一覧: main と関数が並ぶ", rows().slice(0, 2).join() === "main(),ふえる()", rows().join());
  const at = (id: string, dx = 6, dy = 6) => { const h = sceneOf(cur()).hits.find((q) => q.id === id && q.kind === "block")!; return { button: 0, ...toClient(h.x + dx, h.y + dy) }; };
  let now = await doSave();
  const cur = () => now;
  const menu = () => bodyKids.filter((e) => e.id === "blockMenu" && !e.removed).at(-1)!;
  const item = (t: string) => menu().children.find((c) => c.tag === "button" && c.textContent.startsWith(t));
  els.wsLayer.dispatch("contextmenu", at("b2"));
  ok("メニュー: 変数のブロックに「使っている場所」が出る", !!item("使っている場所"));
  item("使っている場所")!.dispatch("click");
  ok("使っている場所: 数と、場所が分かる", menu().children[0].textContent.includes("(1 か所)") && !!item("main(): "), menu().children.map((c) => c.textContent).join("|"));
  item("main(): ")!.dispatch("click");
  ok("使っている場所: 選ぶと、そこへ移動する", els.status.textContent.includes("点数"));
  els.wsLayer.dispatch("contextmenu", at("b3", 4, 4));
  ok("メニュー: 使っている変数の定義へ行ける", !!item("「点数」の定義へ"), menu().children.map((c) => c.textContent).join("|"));
  els.wsLayer.dispatch("contextmenu", at("b4", 4, 4));
  ok("メニュー: 呼び出しから、関数の定義へ行ける", !!item("「ふえる」の定義へ"));

  const h = sceneOf(now).hits.find((q) => q.id === "b9")!;
  els.wsLayer.dispatch("pointerdown", { button: 0, ...toClient(h.x - 12, h.y + 42) }); // 左の ▾
  ok("折りたたみ: 印を押すと、下が隠れる", wsHtml().includes("… 1 個") && wsHtml().includes('fill="#8ab4ff"'));
  now = await doSave();
  ok("折りたたみ: 保存される", now.scripts[1].blocks[0].extra?.folded === true);
  await press(els.btnDoCompile);
  ok("折りたたみ: C++ には全部出る", codes().includes("<< 2"), codes().slice(-300));
  win("keydown", { key: "z", ctrlKey: true, target: { tagName: "DIV" } });
  ok("折りたたみ: 元に戻せる", !wsHtml().includes("… 1 個"));
}
{
  // ビルドのエラーの行・codes の検索と字下げ
  const ta = els.codesText as any, orig = g.window.api.runBuild;
  ta.setSelectionRange = (a: number, b: number) => { ta.selectionStart = a; ta.selectionEnd = b; };
  ta.dispatchEvent = (e: any) => ta.dispatch(e.type);
  ta.value = "int main() {\n  nai;\n}\n"; ta.dispatch("input");
  g.window.api.runBuild = async () => ({ ok: false, log: "C:\\t\\prog.cpp:2:3: error: 'nai' was not declared" });
  await press(els.btnRun);
  ok("エラーの行: 手で直したコードなら、codes のその行へ", !els["view-codes"].classes.has("hidden") && els.status.textContent.startsWith("2 行目のエラー") && ta.selectionStart === 13);
  ok("エラーの行: 赤い印が付く", els.codesMark.innerHTML.includes("errLine"));
  ta.setSelectionRange(12, 12);
  ta.dispatch("keydown", { key: "Enter" });
  ok("字下げ: Enter で { の中に入る", ta.value.startsWith("int main() {\n  \n  nai;") && ta.selectionStart === 15, JSON.stringify(ta.value));
  ok("エラーの行: 直し始めたら、印を消す", !els.codesMark.innerHTML.includes("errLine"));
  ta.dispatch("compositionstart");
  const during = els.codesArea.classes.has("composing");
  ta.dispatch("compositionend");
  ok("変換中: 入力欄の文字を見せ、終わったら色分けに戻す", during && !els.codesArea.classes.has("composing"));
  ta.setSelectionRange(0, 0);
  win("keydown", { key: "f", ctrlKey: true, target: { tagName: "TEXTAREA" } });
  els.codesFindInput.value = "n"; els.codesFindInput.dispatch("input");
  ok("検索: codes では、コードの中を探す", !els.codesFind.classes.has("hidden") && els.codesFindCount.textContent === "1 / 3" && els.codesMark.innerHTML.includes('class="cur"'), els.codesFindCount.textContent);
  els.codesFindInput.dispatch("keydown", { key: "Enter" });
  ok("検索: Enter で次へ", els.codesFindCount.textContent === "2 / 3");
  els.codesFindInput.dispatch("keydown", { key: "Escape" });
  ok("検索: Esc で閉じて、印も消える", els.codesFind.classes.has("hidden") && !els.codesMark.innerHTML);
  g.window.api.runBuild = orig;
}
{
  // 最近使ったファイルと、サンプル
  const api = g.window.api, menu = () => bodyKids.filter((e) => e.id === "blockMenu" && !e.removed).at(-1)!;
  const text = JSON.stringify({ version: 1, nextId: 5, scripts: [{ id: "s1", x: 20, y: 20, blocks: [{ id: "b1", def: "main", args: {} }] }] });
  let asked = "";
  api.listProjects = async () => ({ recent: [{ name: "前の", path: "D:\\g\\前の.blocklab.json" }], samples: [{ name: "star", path: "D:\\app\\examples\\star.clatch.json" }] });
  api.openProject = async (p: string) => { asked = p; return p.endsWith("star.clatch.json") ? { ok: true, text } : { ok: false }; };
  await press(els.btnRecent);
  ok("最近: 一覧にサンプルも出る", menu().children.map((c) => c.textContent).join("|").includes("前の  (D:\\g)|"), menu().children.map((c) => c.textContent).join("|"));
  await press(menu().children.find((c) => c.textContent === "star")!);
  ok("サンプル: 開くと、名前が付く", asked.endsWith("star.clatch.json") && els.projName.textContent === "project: star" && g.document.title === "star - CLatch", els.projName.textContent);
  {
    const build = api.runBuild; let dir = "";
    api.runBuild = async (r: any) => { dir = r.projectDir; return { ok: true, log: "" }; };
    await press(els.btnRun);
    for (let i = 0; i < 6; i++) await tick();
    ok("サンプル: ファイルは、サンプルのフォルダから探す", dir === "D:\\app\\examples", String(dir));
    runCb!({ type: "stderr", data: "実行時エラー: ファイル「a.txt」を開けません (L2)\n" });
    ok("ファイルを開けないときは、探した場所を教える", els.conText.textContent.includes("このフォルダから探します: D:\\app\\examples"), els.conText.textContent.slice(-200));
    runCb!({ type: "exit", data: 1 });
    api.runBuild = build;
  }
  {
    // 作品ごとの「いつも速く動かす」と「GPU で計算する」。設定は変えない
    const build = api.runBuild; let got: any = null;
    api.runBuild = async (r: any) => { got = r; return { ok: true, log: "" }; };
    for (const [stage, opt, gpu] of [[{ fast: true, gpu: true }, "O2", true], [{}, "O0", false]] as const) {
      api.openProject = async () => ({ ok: true, text: JSON.stringify({ version: 2, activeSpriteId: "a", sprites: [{ id: "a", name: "ステージ", ws: JSON.parse(text), costumes: [], sounds: [] }], stage: { w: 640, h: 480, title: "", full: false, ...stage } }) });
      await press(els.btnRecent);
      await press(menu().children.find((c) => c.textContent === "star")!);
      await press(els.btnRun);
      for (let i = 0; i < 6; i++) await tick();
      ok(`作品ごとの速さ: ${JSON.stringify(stage)}`, got?.opt === opt && !!got.gpuGl === gpu && !!got.watch === (opt === "O0") && els.conText.textContent.split("--- ビルド中 ---").at(-1)!.includes("「いつも速く動かす」がオン") === (opt === "O2"), `${got?.opt} ${got?.gpuGl} ${!!got?.watch} ${els.conText.textContent.slice(-150)}`);
      runCb!({ type: "exit", data: 0 });
      got = null;
    }
    api.openProject = async (p: string) => { asked = p; return p.endsWith("star.clatch.json") ? { ok: true, text } : { ok: false }; };
    api.runBuild = build;
  }
  await press(els.btnRecent);
  await press(menu().children.find((c) => c.textContent.startsWith("前の"))!);
  ok("最近: 開けなければ、そう書いて、今のものを残す", els.status.textContent.includes("開けませんでした") && els.projName.textContent === "project: star");
  const drop = async (name: string, t: string) => { win("drop", { dataTransfer: { files: [{ name, text: async () => t }] } }); for (let i = 0; i < 6; i++) await tick(); };
  await drop("落とした.blocklab.json", text);
  ok("落とす: プロジェクトが開く", els.projName.textContent === "project: 落とした");
  await drop("x.json", "[1]");
  ok("落とす: 関係のない JSON は開かない", els.status.textContent.includes("プロジェクトではありません") && els.projName.textContent === "project: 落とした");
}
{
  // コメント (付せん)
  const menu = () => bodyKids.filter((e) => e.id === "blockMenu" && !e.removed).at(-1)!, item = (t: string) => menu().children.find((c) => c.textContent === t);
  const all = () => els.wsInner.findAll((e) => /^sticky( folded)?$/.test(e.className) && !e.removed), part = (n: El, cls: string) => n.find((e) => e.className === cls)!;
  const saveNow = async () => JSON.parse(JSON.stringify(await doSave()));
  const p0 = await saveNow(), scr = p0.scripts[0], n0 = all().length;
  els.wsLayer.dispatch("contextmenu", { ...toClient(900, 700), target: els.wsLayer });
  ok("コメント: 何もない所のメニューで追加できる", !!item("コメントを追加"));
  item("コメントを追加")!.dispatch("click");
  const n = all().at(-1)!, text = part(n, "stickyText");
  ok("コメント: 押した所に出る", all().length === n0 + 1 && n.style.left === "900px" && n.style.top === "700px", `${n.style.left} ${n.style.top}`);
  text.value = "ここは\nあとで直す"; text.dispatch("input");
  ok("コメント: 書いている途中でも、保存に入る", (await saveNow()).notes?.[0]?.text === "ここは\nあとで直す");
  text.dispatch("blur");
  const bar = part(n, "stickyBar");
  bar.dispatch("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 1 }); bar.dispatch("pointermove", { clientX: -50, clientY: 30 }); bar.dispatch("pointerup");
  const z = viewTransform().scale, moved = (await saveNow()).notes[0];
  ok("コメント: 帯をつかんで動かせる", moved.x === Math.round(900 - 50 / z) && moved.y === Math.round(700 + 30 / z), JSON.stringify(moved));
  const size = part(n, "stickySize");
  size.dispatch("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 1 }); size.dispatch("pointermove", { clientX: -5000, clientY: 40 * z }); size.dispatch("pointerup");
  const sized = (await saveNow()).notes[0];
  ok("コメント: 角をつかんで大きさを変えられる。小さくしすぎない", sized.w === 110 && sized.h === 190, JSON.stringify(sized));
  n.findAll((e) => e.className === "stickyBtn")[0].dispatch("click");
  ok("コメント: たたむと、最初の行が帯に出る", all().at(-1)!.className === "sticky folded" && part(all().at(-1)!, "stickyTitle").textContent === "ここは");
  const undo = () => win("keydown", { key: "z", ctrlKey: true, target: new El("div") });
  undo(); undo(); undo(); undo();
  ok("コメント: Ctrl+Z で、書いた文字まで1つずつ戻る", all().length === n0 + 1 && part(all().at(-1)!, "stickyText").value === "", String(all().length));
  undo();
  ok("コメント: Ctrl+Z で、追加する前に戻る", all().length === n0);
  // ブロックに付ける
  const at = sceneOf(p0).hits.find((h) => h.id === scr.blocks[0].id && h.kind === "block")!;
  const onBlock = () => els.wsLayer.dispatch("contextmenu", { ...toClient(at.x + 6, at.y + at.h - 6), target: els.wsLayer });
  onBlock(); item("コメントを付ける")!.dispatch("click");
  const b = all().at(-1)!, x0 = parseFloat(b.style.left);
  ok("コメント: ブロックに付けると、右に出て線でつながる", all().length === n0 + 1 && x0 > at.x + at.w && els.wsInner.findAll((e) => e.tag === "path").length >= 1, `${x0}`);
  part(b, "stickyText").value = "付けた"; part(b, "stickyText").dispatch("input"); part(b, "stickyText").dispatch("blur");
  const from = toClient(at.x + 6, at.y + at.h - 6);
  els.wsLayer.dispatch("pointerdown", { button: 0, ...from });
  win("pointermove", { clientX: from.clientX + 40, clientY: from.clientY + 30 });
  win("pointermove", { clientX: from.clientX + 80, clientY: from.clientY + 50 });
  ok("コメント: ブロックをつかんでいる間も、ついてくる", Math.abs(parseFloat(all().at(-1)!.style.left) - (x0 + 80 / z)) < 1, all().at(-1)?.style.left);
  win("pointerup", { clientX: from.clientX + 80, clientY: from.clientY + 50 });
  const p1 = await saveNow();
  ok("コメント: ブロックを動かしても、付いたまま", p1.scripts.some((s: any) => s.blocks[0].extra?.note?.text === "付けた") && all().length === n0 + 1);
  undo(); onBlock();
  item("コメントを削除")!.dispatch("click");
  ok("コメント: ブロックのメニューから外せる", all().length === n0 && !(await saveNow()).scripts.some((s: any) => s.blocks.some((x: any) => x.extra?.note)));
}
{
  // 置き場は、左と上にも動かせて、0 より外にもブロックを置ける
  const work = els.work, area = () => ["l", "t", "w", "h"].map((k) => parseFloat(els.wsInner.style[`--ws-${k}`]));
  els.zoomReset.dispatch("click");
  const hits = sceneOf(await doSave()).hits, minX = Math.min(...hits.map((h) => h.x)), minY = Math.min(...hits.map((h) => h.y)), t = viewTransform();
  ok("スクロール: いちばん左上のブロックより、さらに左と上へ、ほぼ1画面ぶん動かせる", t.x + minX >= work.clientWidth - 80 && t.y + minY >= work.clientHeight - 80, JSON.stringify([t, minX, minY]));
  ok("スクロール: 広さの左上と、置き場のずれが合っている", Math.abs(area()[0] + t.x) < 1 && Math.abs(area()[1] + t.y) < 1, JSON.stringify(area()));
  work.scrollLeft = work.scrollTop = 0; // 左上の端
  const n = project().scripts.length, corner = workspacePointAt(0, 0);
  els.flyLayer.dispatch("pointerdown", { button: 0, clientX: 106, clientY: 170 });
  win("pointermove", { clientX: 200, clientY: 200 });
  const drop = { clientX: RECTS.work.left + 120, clientY: RECTS.work.top + 90 };
  win("pointermove", drop);
  win("pointerup", drop);
  const put = (await doSave()).scripts, last = put.at(-1)!;
  ok("スクロール: 0 より左と上にも、離した所に置ける", put.length === n + 1 && last.x < 0 && last.y < 0 && last.x > corner.x && last.y > corner.y, JSON.stringify([last?.x, last?.y, corner]));
  const now = workspacePointAt(0, 0);
  ok("スクロール: 置いても、見ている所は動かない", Math.abs(now.x - corner.x) < 0.001 && Math.abs(now.y - corner.y) < 0.001, JSON.stringify([now, corner]));
  ok("スクロール: 置くと、その先へもまた動かせる", work.scrollLeft > 0 && work.scrollTop > 0, `${work.scrollLeft} ${work.scrollTop}`);
  tabs[3].dispatch("click"); tabs[0].dispatch("click");
  const back = workspacePointAt(0, 0);
  ok("スクロール: ほかのタブから戻っても、同じ所が見える", Math.abs(back.x - corner.x) < 0.001 && Math.abs(back.y - corner.y) < 0.001);
  win("keydown", { key: "z", ctrlKey: true, target: new El("div") });
}
{
  // sounds タブ: 入れる・名前・削除・保存・候補・実行に渡す
  const wave = Float32Array.from({ length: 4410 }, (_, i) => Math.sin(i / 10) / 2);
  g.OfflineAudioContext = class { async decodeAudioData(b: ArrayBuffer) { if (new Uint8Array(b)[0] === 0) throw new Error("bad"); return { length: 4410, duration: 0.1, sampleRate: 44100, numberOfChannels: 1, getChannelData: () => wave }; } };
  const file = (name: string, first = 1, size = 3) => ({ name, type: "", size, arrayBuffer: async () => Uint8Array.of(first, 2, 3).buffer });
  const wait = async () => { for (let i = 0; i < 12; i++) await tick(); };
  const add = async (...files: any[]) => { els.soundFile.dispatch("change", { target: { files, value: "x" } }); await wait(); };
  const rows = () => els.soundList.findAll((e) => e.className === "soundRow"), names = () => els.soundList.findAll((e) => e.className === "soundName").map((e) => e.value);
  const savedNow = async () => { await doSave(); const p = JSON.parse(saved); return p.sprites.find((x: any) => x.id === p.activeSpriteId).sounds; };
  tabs[2].dispatch("click");
  ok("音: タブが開いて、最初は空の案内が出る", !els["view-sounds"].classes.has("hidden") && els["view-blocks"].classes.has("hidden") && !rows().length && !!els.soundList.find((e) => e.className === "placeholder"));
  await add(file("ピッ.mp3"), file("ピッ.wav"), file("こわれた.ogg", 0));
  ok("音: 入れると並び、同じ名前は変わる。読めないものは入らない", names().join() === "ピッ,ピッ2" || (names().length === 2 && names()[0] === "ピッ" && names()[1] !== "ピッ"), names().join());
  ok("音: 読めないものは、理由が出る", els.status.textContent.includes("こわれた.ogg"), els.status.textContent);
  ok("音: 長さと波の形が出る", els.soundList.findAll((e) => e.className === "soundTime")[0].textContent === "0.10 秒" && els.soundList.findAll((e) => e.className === "soundPic")[0].innerHTML.includes("<path"));
  await add(file("大きい.wav", 1, 40 * 1024 * 1024));
  ok("音: 大きすぎるものは入らない", rows().length === 2 && els.status.textContent.includes("30MB"));
  const inp = els.soundList.findAll((e) => e.className === "soundName")[1];
  inp.value = "ピッ"; inp.dispatch("change");
  ok("音: 同じ名前には変えられない", inp.value !== "ピッ", inp.value);
  inp.value = "曲"; inp.dispatch("change");
  const s = await savedNow();
  ok("音: 入れたファイルのまま保存される", s.length === 2 && s[1].name === "曲" && s[0].dataUrl === "data:audio/mpeg;base64,AQID" && s[1].dataUrl.startsWith("data:audio/wav;"), JSON.stringify(s));
  const proj = JSON.parse(saved), at = proj.sprites.findIndex((x: any) => x.id === proj.activeSpriteId);
  for (const x of proj.sprites) x.ws = { nextId: 9, scripts: [] };
  proj.sprites[at].ws = { nextId: 9, scripts: [{ id: "s1", x: 40, y: 40, blocks: [{ id: "b1", def: "main", args: {} }, { id: "b2", def: "sound_play", args: { name: { lit: '"曲"' } } }] }] };
  proj.sprites[at].sounds.push({ name: "だめ" }, null);
  loadText = JSON.stringify(proj);
  els.btnLoad.dispatch("click"); await wait();
  tabs[2].dispatch("click"); await wait();
  ok("音: 開き直しても残る。形のおかしいものは捨てる", names().join() === "ピッ,曲", names().join());
  lastBuild = null;
  els.btnDoCompile.dispatch("click"); await wait(); // 前のテストで codes を書きかえているので、先に作り直す
  els.btnRun.dispatch("click"); await wait(); await wait();
  const as = lastBuild?.assets ?? [];
  ok("音: 実行には WAV に直して渡す", lastBuild?.cpp.includes("rt_sounds_load") && lastBuild.cpp.includes("RT_SOUNDS") && as.map((x: any) => x.path).join() === "s0.wav,s1.wav" && Buffer.from(as[1].dataUrl.split(",")[1], "base64").length === 44 + 8820, JSON.stringify(as.map((x: any) => [x.path, x.dataUrl.slice(0, 30)])));
  runCb?.({ type: "exit", data: 0 });
  {
    // 名前を変えると、使っているブロックも変わる。パレットには、今ある音の名前が入る
    const nm = () => els.soundList.findAll((e) => e.className === "soundName")[1], lit = async () => (await doSave()).scripts[0].blocks[1].args.name as any;
    nm().value = "BGM \"1\""; nm().dispatch("change"); const said = els.status.textContent;
    ok("音の名前: 変えると、ブロックも変わる", (await lit()).lit === JSON.stringify('BGM "1"') && said.includes("1 個も変えました"), said);
    tabs[0].dispatch("click");
    els.cats.children.find((c) => c.children[1]?.textContent === "音" || c.textContent.includes("音"))?.dispatch("click");
    ok("音の名前: パレットのブロックに、今ある音の名前が入る", !els.flyLayer.innerHTML.includes("pop") && els.flyLayer.innerHTML.includes("ピッ"), els.flyLayer.innerHTML.slice(0, 200));
    win("keydown", { key: "z", ctrlKey: true, target: new El("div") });
    ok("音の名前: Ctrl+Z で戻しても、前の名前のブロックは出てこない", !JSON.stringify((await doSave()).scripts).includes(JSON.stringify('"曲"')));
    win("keydown", { key: "y", ctrlKey: true, target: new El("div") });
    ok("音の名前: やり直しても、今の名前のまま", (await lit()).lit === JSON.stringify('BGM "1"'));
    tabs[2].dispatch("click"); await wait();
    nm().value = "曲"; nm().dispatch("change");
    ok("音の名前: もう一度変えても、ついてくる", (await lit()).lit === '"曲"');
    const old = g.window.confirm; let asked = ""; g.window.confirm = (s: string) => { asked = s; return false; };
    els.soundList.findAll((e) => e.className === "costumeDel")[1].dispatch("click"); g.window.confirm = old;
    ok("音の削除: 使っているブロックの数を知らせる", asked.includes("1 個あり") && names().length === 2, asked);
  }
  {
    // 編集: 範囲を選ぶ・消す・元に戻す・保存・実行。偽の画面では、波の幅は 100
    const by = (c: string) => els.soundList.findAll((e) => e.className.split(" ").includes(c)), tool = (s: string) => by("soundTools")[0].findAll((e) => e.tag === "button" && e.textContent === s)[0] as any;
    const press = (key: string, o = {}) => win("keydown", { key, target: new El("div"), ...o }), secs = () => by("soundTime").map((e) => e.textContent).join();
    els.themeDlg.classes.add("hidden"); // 前のテストで開いた窓
    by("soundEditBtn")[1].dispatch("click"); await wait();
    ok("音の編集: 開く。範囲がないと、消すは押せない", by("soundEdit").length === 1 && tool("消す").disabled && tool("元に戻す").disabled && !tool("大きく").disabled);
    const big = by("soundBig")[0];
    big.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 25 }); big.dispatch("pointermove", { clientX: 75 }); big.dispatch("pointerup", {});
    ok("音の編集: ドラッグで範囲を選べる", by("soundNum").map((e) => e.value).join() === "0.03,0.08" && !tool("消す").disabled && by("soundSel")[0].style.width === "50%", JSON.stringify([by("soundNum").map((e) => e.value), by("soundSel")[0].style.width]));
    const blocksBefore = JSON.stringify((await doSave()).scripts);
    press("Delete");
    ok("音の編集: Delete で選んだ所だけが消える", secs() === "0.10 秒,0.05 秒" && (await savedNow())[1].edits.length === 1, secs());
    tool("大きく").dispatch("click"); tool("だんだん小さく").dispatch("click");
    ok("音の編集: 直し方を順番に覚える", (await savedNow())[1].edits.map((x: any) => x.k).join() === "cut,gain,fadeOut");
    press("z", { ctrlKey: true }); press("z", { ctrlKey: true });
    ok("音の編集: Ctrl+Z は音に効いて、ブロックは変わらない", (await savedNow())[1].edits.length === 1 && JSON.stringify((await doSave()).scripts) === blocksBefore);
    press("y", { ctrlKey: true });
    ok("音の編集: やり直す", (await savedNow())[1].edits.map((x: any) => x.k).join() === "cut,gain");
    els.btnRun.dispatch("click"); await wait(); await wait();
    ok("音の編集: 実行には、直したあとの音を渡す", Buffer.from(lastBuild.assets[1].dataUrl.split(",")[1], "base64").length === 44 + (4410 - 2205) * 2 && Buffer.from(lastBuild.assets[0].dataUrl.split(",")[1], "base64").length === 44 + 8820, String(lastBuild.assets.map((x: any) => x.dataUrl.length)));
    runCb?.({ type: "exit", data: 0 });
    loadText = saved; els.btnLoad.dispatch("click"); await wait(); tabs[2].dispatch("click"); await wait();
    by("soundEditBtn")[1].dispatch("click"); await wait();
    ok("音の編集: 開き直しても、元に戻せる", secs() === "0.10 秒,0.05 秒" && !tool("元に戻す").disabled, secs());
    tool("最初の音に戻す").dispatch("click");
    ok("音の編集: 最初の音に戻す", secs() === "0.10 秒,0.10 秒" && !("edits" in (await savedNow())[1]) && !tool("やり直す").disabled);
    tool("消す").dispatch("click"); // 範囲なし = 全部
    ok("音の編集: 全部は消えない", secs() === "0.10 秒,0.10 秒" && els.status.textContent.includes("全部は消せません"));
    by("soundNum")[0].value = "0.05"; by("soundNum")[0].dispatch("change"); tool("ここだけ残す").dispatch("click");
    ok("音の編集: 数字で範囲を決めて、ここだけ残す", secs() === "0.10 秒,0.05 秒", secs());
    by("soundEditBtn")[1].dispatch("click"); await wait();
    ok("音の編集: 閉じる", !by("soundEdit").length);
  }
  els.soundList.findAll((e) => e.className === "costumeDel")[0].dispatch("click"); await wait();
  ok("音: 消せる", names().join() === "曲" && (await savedNow()).length === 1);
  win("drop", { dataTransfer: { files: [file("落とした.flac")] } }); await wait();
  ok("音: ファイルを窓に落としても入る", names().join() === "曲,落とした", names().join());
  tabs[0].dispatch("click");
}
{
  // 消したものを戻す: 画像・音・スプライト・バックパック
  const wait = async () => { for (let i = 0; i < 12; i++) await tick(); }, cz = () => win("keydown", { key: "z", ctrlKey: true, target: new El("div") });
  const png = "data:image/png;base64,iVBORw0KGgo=", snd = "data:audio/wav;base64,AQID";
  const blk = (id: string, def: string, name: string) => ({ id, def, args: { name: { lit: JSON.stringify(name) } } });
  loadText = JSON.stringify({ version: 2, activeSpriteId: "stage", sprites: [
    { id: "stage", name: "ステージ", ws: { nextId: 9, scripts: [] }, costumes: ["a", "b", "c"].map((n) => ({ id: "c" + n, name: n, dataUrl: png })), sounds: ["x", "y"].map((n) => ({ id: "s" + n, name: n, dataUrl: snd })) },
    { id: "p1", name: "敵", ws: { nextId: 9, scripts: [{ id: "s1", x: 0, y: 0, blocks: [{ id: "b1", def: "main", args: {} }, blk("b2", "stamp", "e")] }] }, costumes: [{ id: "ce", name: "e", dataUrl: png }], sounds: [] }] });
  els.btnLoad.dispatch("click"); await wait();
  const state = async () => { await doSave(); const p = JSON.parse(saved); return p.sprites as any[]; }, imgs = async (i = 0) => (await state())[i].costumes.map((c: any) => c.name).join(), snds = async () => (await state())[0].sounds.map((c: any) => c.name).join();
  const dels = (list: string) => els[list].findAll((e) => e.className === "costumeDel"), old = g.window.confirm; let asked: string[] = []; g.window.confirm = (q: string) => { asked.push(q); return true; };
  tabs[1].dispatch("click"); await wait();
  ok("戻す: 何も消していなければ、ボタンは出ない", ["btnBackCostume", "btnBackSound", "btnBackSprite"].every((id) => els[id].classes.has("hidden")));
  dels("costumeGrid")[1].dispatch("click");
  const undoBtn = els.status.children.at(-1)!;
  ok("戻す: 使っていない画像は、聞かずに消えて「元に戻す」が出る", !asked.length && undoBtn?.textContent === "元に戻す" && els.status.textContent.includes("「b」を消しました") && els.btnBackCostume.textContent.includes("(1)"), JSON.stringify([asked, els.status.textContent]));
  undoBtn.dispatch("click");
  ok("戻す: 画像が元の場所に戻る", (await imgs()) === "a,b,c" && els.btnBackCostume.classes.has("hidden"), await imgs());
  dels("costumeGrid")[0].dispatch("click"); dels("costumeGrid")[0].dispatch("click");
  ok("戻す: 続けて消す", (await imgs()) === "c");
  cz(); cz();
  ok("戻す: Ctrl+Z を 2 回で、2 つとも戻る", (await imgs()) === "a,b,c", await imgs());
  tabs[2].dispatch("click"); await wait();
  dels("soundList")[0].dispatch("click"); await wait();
  els.btnBackSound.dispatch("click"); await wait();
  ok("戻す: 音も戻る", (await snds()) === "x,y", await snds());
  dels("soundList")[1].dispatch("click"); await wait();
  tabs[0].dispatch("click"); els.btnBackSprite.dispatch("click"); // スプライトは消していないので、何も起きない
  const list = () => els.spriteList.children, del = (i: number) => list()[i].findAll((e) => e.className === "delBtn")[0].dispatch("click");
  list()[1].dispatch("click"); await wait();
  del(1); await wait();
  ok("戻す: 中身のあるスプライトは、聞いてから消す", asked.length === 1 && asked[0].includes("一緒に消えます") && (await state()).length === 1 && !els.btnBackSprite.classes.has("hidden"));
  tabs[1].dispatch("click"); await wait();
  const nm = els.costumeGrid.findAll((e) => e.className === "costumeName")[0]; nm.value = "e"; nm.dispatch("change"); // 同じ名前の画像を作っておく
  els.btnBackSprite.dispatch("click"); await wait();
  const back = await state(), e2 = back[1]?.costumes[0]?.name;
  ok("戻す: スプライトが、ブロックと画像ごと戻る。名前が重なれば、ブロックも合わせる", back.length === 2 && back[1].name === "敵" && e2 !== "e" && back[1].ws.scripts[0].blocks[1].args.name.lit === JSON.stringify(e2) && back[0].costumes[0].name === "e", JSON.stringify(back[1]?.ws));
  els.btnBackSound.dispatch("click"); await wait();
  ok("戻す: 別のスプライトを見ていても、元のスプライトに戻る", (await snds()) === "x,y" && !els["view-sounds"].classes.has("hidden"), JSON.stringify([(await state()).map((x: any) => [x.name, x.sounds.map((y: any) => y.name)]), els["view-sounds"].classes.has("hidden")]));
  dels("soundList")[0].dispatch("click"); await wait();
  asked = [];
  loadText = saved; els.btnLoad.dispatch("click"); await wait();
  ok("戻す: 別の作品を開いたら、前の作品のものは戻せない", els.btnBackSound.classes.has("hidden"));
  g.window.confirm = old; tabs[0].dispatch("click");
  const n0 = JSON.parse(store["blocklab.backpack"] ?? "[]").length;
  if (!els.bpBody.findAll((e) => e.className === "bpCard").length) els.bpBar.dispatch("click");
  const card = els.bpBody.findAll((e) => e.className === "bpCard")[0];
  if (card) {
    const before = store["blocklab.backpack"];
    card.findAll((e) => e.tag === "button")[0].dispatch("click");
    const less = JSON.parse(store["blocklab.backpack"]).length;
    cz();
    ok("戻す: バックパックも戻る", less === n0 - 1 && store["blocklab.backpack"] === before);
  } else ok("戻す: バックパックのテストに使うブロックがある", false);
}
{
  // 止めて、今の値を見る
  const wait = async () => { for (let i = 0; i < 12; i++) await tick(); }, shown = (id: string) => !els[id].classes.has("hidden"), old = g.window.confirm; g.window.confirm = () => true;
  const blk = (id: string, def: string, args: Record<string, string> = {}, body?: any[]) => ({ id, def, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, { lit: v }])), ...(body ? { bodies: { body0: body } } : {}) });
  loadText = JSON.stringify({ version: 2, activeSpriteId: "stage", sprites: [{ id: "stage", name: "ステージ", ws: { nextId: 20, scripts: [{ id: "s1", x: 40, y: 40, blocks: [blk("b1", "main"), blk("b2", "decl", { type: "int", name: "x", value: "1" }), blk("b3", "while", { cond: "x < 9" }, [blk("b4", "inc", { target: "x" })])] }] }, costumes: [], sounds: [] },
    { id: "p1", name: "ほか", ws: { nextId: 9, scripts: [{ id: "s1", x: 0, y: 0, blocks: [blk("b1", "decl", { type: "int", name: "g", value: "5" })] }] }, costumes: [], sounds: [] }] });
  els.btnLoad.dispatch("click"); await wait(); tabs[0].dispatch("click");
  const key = (k: string, o = {}) => win("keydown", { key: k, target: new El("div"), ...o });
  const send = (r: object) => runCb?.({ type: "watch", data: JSON.stringify({ why: "at", frame: 3, msg: "", globals: [], fns: [], ...r }) });
  const lines = () => els.vars.children.map((e) => (e.className.startsWith("var dv") ? `${e.children[0].textContent}=${e.children[1].textContent}${e.children[1].className.includes("changed") ? "*" : ""}` : e.textContent)).join("|");
  ok("値を見る: 動かしていないときのボタン", shown("btnRun") && shown("btnStep") && !shown("btnPause") && !shown("dbgBar"));
  els.btnStep.dispatch("click"); await wait(); await wait();
  ok("値を見る: 「1 つずつ」は、仕掛け入りで、最初から止める", lastBuild.step === true && lastBuild.watch?.includes("RT_AT") && !lastBuild.cpp.includes("RT_AT") && lastBuild.opt === "O0" && !els.codesText.value.includes("RT_"));
  ok("値を見る: 動いている間のボタン", shown("btnPause") && shown("btnStop") && !shown("btnStep") && !shown("dbgBar"));
  const L = Object.fromEntries([["decl", "int x = 1"], ["while", "while ("], ["inc", "x++"]].map(([k, s]) => [k, `L${/\/\/ L(\d+)/.exec(lastBuild.cpp.split("\n").find((l: string) => l.includes(s) || (k === "inc" && /x \+= 1/.test(l))))?.[1]}`]));
  send({ at: L.while, fns: [{ n: "main", k: [{ n: "x", t: "int", v: "1" }] }], globals: [{ n: "g", t: "int", v: "5" }] });
  ok("値を見る: 止まると、値と操作の帯が出る", shown("dbgBar") && !shown("btnPause") && lines() === "今の値|main( ) の中|x=1|グローバル変数|g=5" && els.dbgAt.textContent.startsWith("⏸ 停止中"), lines());
  ok("値を見る: 画面を使わないプログラムでは、フレームを出さない", !shown("dbgFrame") && els.dbgAt.textContent === "⏸ 停止中");
  ok("値を見る: 今のブロックが光る", /stroke="#(ffb454|e8870c)"/.test(wsHtml()));
  commands = ""; key("F10");
  ok("値を見る: F10 で 1 ブロック。次が届くまで、値は出したまま", commands === "s" && lines().includes("x=1") && shown("dbgBar"));
  send({ at: L.inc, fns: [{ n: "main", k: [{ n: "x", t: "int", v: "2" }] }], globals: [{ n: "g", t: "int", v: "5" }] });
  ok("値を見る: 変わった値だけに色が付く", lines().includes("x=2*") && lines().endsWith("g=5"), lines());
  els.dbgGo.dispatch("click");
  ok("値を見る: 続けると、いつもの一覧に戻る", commands === "sc" && !shown("dbgBar") && shown("btnPause") && lines().includes("関数") && !/stroke="#(ffb454|e8870c)"/.test(wsHtml()), lines());
  key("F8");
  ok("値を見る: F8 で止める", commands === "scp");
  send({ why: "error", msg: "だめ", at: L.inc, fns: [{ n: "main", k: [{ n: "x", t: "int", v: "7" }] }] });
  runCb?.({ type: "exit", data: 1 }); await wait();
  ok("値を見る: エラーで終わっても、そのときの値が残る", lines().startsWith("エラーで止まったときの値|閉じる") && lines().includes("x=7") && shown("btnRun") && !shown("dbgBar"), lines());
  els.vars.children[1].dispatch("click");
  ok("値を見る: 閉じる", lines().includes("関数"));
  els.chkWatch.checked = false as any; els.chkWatch.dispatch("change");
  els.btnRun.dispatch("click"); await wait(); await wait();
  ok("値を見る: 設定で外すと、仕掛けを入れない", lastBuild.watch === undefined && !shown("btnPause") && shown("btnStop"));
  runCb?.({ type: "exit", data: 0 }); await wait();
  els.chkWatch.checked = true as any; els.chkWatch.dispatch("change");
  // 止めずに、今の値を見る
  const live = (x: string, g2 = "5", why = "live") => send({ why, at: why === "live" ? "" : L.inc, fns: [{ n: "f", k: [{ n: "i", t: "int", v: "0" }] }, { n: "main", k: [{ n: "x", t: "int", v: x }] }], globals: [{ n: "g", t: "int", v: g2 }] });
  const box = () => els.vars.children[0], cells = () => box().children.map((e) => (e.className.startsWith("var dv") ? `${e.children[0].textContent}=${e.children[1].textContent}${e.children[1].className.includes("changed") ? "*" : ""}` : e.textContent)).join("|");
  els.btnRun.dispatch("click"); await wait(); await wait();
  ok("動かしたまま: 値が届くまでは、いつもの一覧", lines().startsWith("関数"));
  live("3");
  ok("動かしたまま: いつもの一覧の上に、値が出る。いつもあるものが上", box().className === "dvLive" && cells() === "今の値|グローバル変数|g=5|main( ) の中|x=3|f( ) の中|i=0" && lines().includes("関数") && shown("btnPause") && !shown("dbgBar"), cells());
  const keep = box().children[2];
  live("4", "6");
  ok("動かしたまま: 並びが同じなら、文字だけを書きかえる。色は付けない", cells() === "今の値|グローバル変数|g=6|main( ) の中|x=4|f( ) の中|i=0" && box().children[2] === keep && keep.title === "g = 6", cells());
  box().dispatch("pointerdown"); live("5"); const held = cells(); win("pointerup", {}); live("5");
  ok("動かしたまま: 押している間は、書きかえない", held.includes("x=4") && cells().includes("x=5"));
  live("6", "6", "at");
  ok("動かしたまま: 止めたときは、色を付けずに出す", lines().startsWith("今の値|f( ) の中|i=0|main( ) の中|x=6|") && shown("dbgBar"), lines());
  live("7");
  ok("動かしたまま: 止まっている間に届いた値は、出さない", lines().includes("x=6"));
  send({ why: "go" });
  ok("動かしたまま: ゲームの窓から続けても、値は出したまま", !shown("dbgBar") && box().className === "dvLive" && cells().includes("x=6"));
  live("9"); runCb?.({ type: "exit", data: 0 }); await wait();
  ok("動かしたまま: 終わっても、最後の値が残る。いつもの一覧も使える", cells().startsWith("終わったときの値|閉じる|") && cells().includes("x=9") && lines().includes("関数"), cells());
  box().children[1].dispatch("click");
  ok("動かしたまま: 閉じる", lines().startsWith("関数"));
  // ブロックに乗せると、その変数の今の値が出る。関数ごとに同じ名前の変数があっても、まちがえない
  {
    const save = loadText, two = JSON.parse(save);
    two.sprites[0].ws.scripts.push({ id: "s2", x: 40, y: 700, blocks: [blk("b11", "func_def", { name: "f", params: "", ret: "void" }), blk("b12", "decl", { type: "int", name: "x", value: "50" }), blk("b13", "print", { value: "x + g" })] });
    loadText = JSON.stringify(two); els.btnLoad.dispatch("click"); await wait();
    els.btnRun.dispatch("click"); await wait(); await wait();
    const at = (n: string) => new RegExp(`RT_FN\\("${n}", "(L\\d+)"\\)`).exec(lastBuild.watch)?.[1];
    const both = (a: string, b: string, g2 = "5") => runCb?.({ type: "watch", data: JSON.stringify({ why: "live", frame: 1, at: "", msg: "", globals: [{ n: "g", t: "int", v: g2 }], fns: [{ n: "f", at: at("f"), k: [{ n: "x", t: "int", v: b }] }, { n: "main", at: at("main"), k: [{ n: "x", t: "int", v: a }] }] }) });
    both("3", "77");
    const tips = () => bodyKids.filter((e) => e.id === "tip" && !e.removed).map((e) => e.children.map((c) => c.textContent).join("|")).join("/");
    const hover = async (s: RegExp) => { const m = s.exec(wsHtml())!; els.wsLayer.dispatch("pointermove", { ...toClient(Number(m[1]) + 3, Number(m[2]) - 3), pointerType: "mouse" }); await new Promise((d) => setTimeout(d, 260)); return tips(); };
    ok("値を見る: ブロックに乗せると、値が出る", await hover(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>\+\+/) === "x = 3", tips());
    both("4", "78");
    ok("値を見る: 出している間も、新しい値に変わる", tips() === "x = 4", tips());
    ok("値を見る: 同じ名前でも、その関数の中の値", await hover(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>x \+ g/) === "x = 78|g = 5", tips());
    els.wsLayer.dispatch("pointerleave");
    ok("値を見る: 離れると消える", tips() === "");
    runCb?.({ type: "exit", data: 0 }); await wait();
    loadText = save; els.btnLoad.dispatch("click"); await wait(); tabs[0].dispatch("click");
  }
  // 「ここで止まる」印
  const red = () => (wsHtml().match(/fill="#e5484d"/g) ?? []).length;
  const pickInc = () => { const m = /<text x="([\d.]+)" y="([\d.]+)"[^>]*>\+\+/.exec(wsHtml())!; return toClient(Number(m[1]) + 3, Number(m[2]) - 3); };
  els.wsLayer.dispatch("contextmenu", pickInc());
  const item = (s: string) => bodyKids.filter((e) => e.id === "blockMenu" && !e.removed).at(-1)?.children.find((e) => e.textContent.includes(s));
  item("印を付ける")!.dispatch("click");
  ok("印: 右クリックで付けると、赤い丸が出る", red() === 1);
  els.chkWatch.checked = false as any; els.chkWatch.dispatch("change");
  els.btnRun.dispatch("click"); await wait(); await wait();
  ok("印: 付いていれば、設定で外していても、仕掛けを入れて、行を渡す", lastBuild.marks === L.inc.slice(1) && !!lastBuild.watch, lastBuild.marks);
  live("2", "5", "mark");
  ok("印: 止まったら、そう書く", els.dbgAt.textContent === "⏸ 印の所で停止中");
  commands = ""; key("F9");
  ok("印: F9 で外す。動いている間は、すぐ伝える", red() === 0 && commands === "b\n", commands);
  key("F9");
  ok("印: F9 で付ける", red() === 1 && commands === `b\nb${L.inc.slice(1)}\n`, commands);
  runCb?.({ type: "exit", data: 0 }); await wait();
  win("keydown", { key: "c", ctrlKey: true, target: new El("div") }); win("keydown", { key: "v", ctrlKey: true, target: new El("div") });
  ok("印: 写したほうには付かない", red() === 1);
  win("keydown", { key: "z", ctrlKey: true, target: new El("div") });
  els.wsLayer.dispatch("contextmenu", toClient(1900, 1900));
  item("印を全部外す")?.dispatch("click");
  ok("印: 全部外す", red() === 0);
  els.chkWatch.checked = true as any; els.chkWatch.dispatch("change");
  g.window.confirm = old;
}
{
  // ほかの作品から、スプライトを持ってくる
  const wait = async () => { for (let i = 0; i < 12; i++) await tick(); }, old = g.window.confirm; g.window.confirm = () => true;
  const blk = (id: string, def: string, args: Record<string, string> = {}, extra?: object) => ({ id, def, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, { lit: v }])), ...(extra ? { extra } : {}) });
  const sp = (id: string, name: string, scripts: any[][], o = {}) => ({ id, name, ws: { nextId: 90, scripts: scripts.map((blocks, i) => ({ id: `s${i}`, x: 0, y: i * 300, blocks })) }, costumes: [], sounds: [], ...o });
  const proj = (...sprites: any[]) => JSON.stringify({ version: 2, activeSpriteId: "stage", sprites });
  loadText = proj(sp("stage", "ステージ", [[blk("b1", "main"), blk("b2", "print", { value: "hp" })], [blk("b3", "decl", { type: "int", name: "hp", value: "1" })]]), sp("p1", "てき", [[blk("b1", "func_def", { ret: "void", name: "f", params: "" }), blk("b2", "print", { value: "hp" }), blk("b4", "raw_cpp", { code: "hp++;" })]]));
  els.btnLoad.dispatch("click"); await wait(); tabs[0].dispatch("click");
  // F2 で、ほかのスプライトの分も変わる
  const sprite = (n: string) => els.spriteList.children.find((e) => e.children.some((c) => c.textContent === n))!, now = () => { els.btnSave.dispatch("click"); return JSON.parse(saved).sprites; };
  const lit = (s: any, i: number, j: number, k: string) => s.ws.scripts[i].blocks[j].args[k].lit;
  const h = [...wsHtml().matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>hp</g)].at(-1)!;
  els.wsLayer.dispatch("contextmenu", toClient(Number(h[1]) - 14, Number(h[2]) - 4));
  const menu = () => bodyKids.filter((e) => e.id === "blockMenu" && !e.removed).at(-1);
  menu()!.children.find((e) => e.textContent.startsWith("名前を変える"))!.dispatch("click"); await wait();
  const inp = els.askDlg.find((e) => e.className === "askInput")!; inp.value = "life"; inp.dispatch("keydown", { key: "Enter" }); await wait();
  let s = now();
  ok("名前の変更: ほかのスプライトと、C++ { } の中も変わる", lit(s[0], 0, 1, "value") === "life" && lit(s[0], 1, 0, "name") === "life" && lit(s[1], 0, 1, "value") === "life" && lit(s[1], 0, 2, "code") === "life++;", s);
  sprite("てき").dispatch("click"); win("keydown", { key: "z", ctrlKey: true, target: new El("div") });
  ok("名前の変更: ほかのスプライトの分も、そこで元に戻せる", lit(now()[1], 0, 1, "value") === "hp");
  win("keydown", { key: "y", ctrlKey: true, target: new El("div") }); sprite("ステージ").dispatch("click");
  // 構造体の項目は、その型のものだけが、ほかのスプライトでも変わる
  loadText = proj(sp("stage", "ステージ", [[{ ...blk("b1", "struct_def", { name: "P" }), bodies: { body0: [blk("b2", "decl", { type: "int", name: "xq", value: "1" })] } }], [{ ...blk("b5", "struct_def", { name: "Q" }), bodies: { body0: [blk("b6", "decl", { type: "int", name: "xq", value: "1" })] } }]]), sp("p1", "てき", [[blk("b1", "main"), blk("b2", "decl", { type: "P", name: "p", value: "P{}" }), blk("b3", "decl", { type: "Q", name: "q", value: "Q{}" }), blk("b4", "print", { value: "p.xq + q.xq" })]]));
  els.btnLoad.dispatch("click"); await wait();
  const f2 = async (text: string, to: string) => { const m = [...wsHtml().matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>([^<]*)</g)].find((x) => x[3] === text)!; els.wsLayer.dispatch("contextmenu", toClient(Number(m[1]) - 14, Number(m[2]) - 4)); menu()!.children.find((e) => e.textContent.startsWith("名前を変える"))!.dispatch("click"); await wait(); const i = els.askDlg.find((e) => e.className === "askInput")!; i.value = to; i.dispatch("keydown", { key: "Enter" }); await wait(); };
  await f2("xq", "yq"); s = now();
  ok("名前の変更: 構造体の項目は、その型のものだけ変わる", lit(s[1], 0, 3, "value") === "p.yq + q.xq" && s[0].ws.scripts[0].blocks[0].bodies.body0[0].args.name.lit === "yq", [s, els.status.textContent]);
  await f2("Q", "R"); s = now();
  ok("名前の変更: 型の名前も変えられる", lit(s[1], 0, 2, "type") === "R" && lit(s[1], 0, 2, "value") === "R{}" && lit(s[0], 1, 0, "name") === "R", [s, els.status.textContent]);
  loadText = proj(sp("stage", "ステージ", [[blk("b1", "main")], [blk("b3", "decl", { type: "int", name: "life", value: "1" })]]), sp("p1", "てき", [[blk("b1", "func_def", { ret: "void", name: "f", params: "" })]]));
  els.btnLoad.dispatch("click"); await wait();
  { const st = els.status.textContent; const m = [...wsHtml().matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>life</g)][0]; els.wsLayer.dispatch("contextmenu", toClient(Number(m[1]) - 14, Number(m[2]) - 4)); menu()!.children.find((e) => e.textContent.startsWith("名前を変える"))!.dispatch("click"); await wait(); const i = els.askDlg.find((e) => e.className === "askInput")!; const say = (v: string) => { i.value = v; i.dispatch("input"); i.dispatch("keydown", { key: "Enter" }); return els.askDlg.find((e) => e.className.startsWith("note"))?.textContent ?? "とじた"; };
    ok("名前の変更: 使えない名前は、決定できない", say("f").includes("もう使われて") && say("int").includes("C++ の言葉") && say("1a").includes("数字から") && !els.askDlg.classes.has("hidden"), st); i.dispatch("keydown", { key: "Escape" }); await wait(); }
  // 持ってくる
  const bring = async () => { els.btnRecent.dispatch("click"); await wait(); menu()!.children.find((e) => e.textContent.startsWith("ほかの作品から"))!.dispatch("click"); await wait(); };
  peekText = proj(sp("stage", "ステージ", [[blk("b1", "main"), blk("b2", "print", { value: "life * 2" })], [blk("b3", "decl", { type: "int", name: "life", value: "9" })]]), sp("p1", "からっぽ", []), sp("p9", "てき", [[blk("b7", "func_def", { ret: "void", name: "g", params: "int n" })]], { costumes: [{ id: "c1", name: "ねこ", dataUrl: "data:image/png;base64,AA" }] }));
  await bring();
  const checks = () => els.askDlg.children[0].children.filter((e) => e.className === "bring");
  ok("持ってくる: 中身のあるスプライトだけが並ぶ", checks().map((e) => e.children[1].textContent).join() === "ステージ,てき,同じグローバル変数もまとめる" && checks().map((e) => e.children[0].checked).join() === "true,true,false" && checks()[1].children[2].textContent === "ブロック 1・画像 1", checks().map((e) => e.children.map((c) => c.textContent)));
  els.askDlg.children[0].children.at(-1)!.children[1].dispatch("click"); await wait();
  s = now();
  ok("持ってくる: 名前がぶつからないように足される", s.map((x: any) => x.name).join() === "ステージ,てき,友だち のステージ,てき2" && lit(s[2], 0, 0, "name") === "main2" && lit(s[2], 0, 1, "value") === "life2 * 2" && lit(s[2], 1, 0, "name") === "life2" && s[3].costumes[0].name === "ねこ", s);
  ok("持ってくる: 変えたことを書く", els.conText.textContent.includes("life → life2") && els.conText.textContent.includes("main2"));
  sprite("ステージ").dispatch("click");
  els.search.value = "main2"; els.search.dispatch("input");
  ok("パレット: ほかのスプライトの関数も並ぶ", els.flyLayer.innerHTML.includes("main2()"));
  els.search.value = ""; els.search.dispatch("input");
  await bring(); els.askDlg.children[0].children.at(-1)!.children[0].dispatch("click"); await wait();
  ok("持ってくる: やめると、何も変わらない", now().length === 4 && els.askDlg.classes.has("hidden"));
  peekText = "{}"; await bring();
  ok("持ってくる: 作品ではないファイル", els.status.textContent.includes("持ってこられるスプライトがありません"), els.status.textContent);
  // 作品を守る: 壊れたファイル、ドラッグの途中のキー、手で直した C++
  peekText = "";
  const good = now().map((x: any) => x.name).join();
  for (const [t, why] of [["", "空です"], ['{"version":2,"spri', "壊れています"], ['{"version":3,"sprites":[{"id":"stage"}]}', "新しい CLatch"], ["[1, 2]", "開けません"]]) {
    loadText = t; els.btnLoad.dispatch("click"); await wait();
    ok(`開く: 読めないファイルでは、今の作品を残す (${why})`, now().map((x: any) => x.name).join() === good && els.status.textContent.includes(why), els.status.textContent);
  }
  loadText = proj(sp("stage", "ステージ", [[blk("b1", "main"), blk("b2", "print", { value: "111" }), blk("b3", "print", { value: "222" })]]), sp("p1", "S1", []));
  els.btnLoad.dispatch("click"); await wait();
  const key = (k: string, o = {}) => win("keydown", { key: k, target: new El("div"), ...o });
  const mid = [...wsHtml().matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>表示</g)][1], from = toClient(Number(mid[1]) + 4, Number(mid[2]) - 4);
  const count = () => { const ids: string[] = []; for (const q of now()) for (const t of q.ws.scripts) for (const b of t.blocks) ids.push(`${q.id}/${b.id}`); return [ids.length, new Set(ids).size].join(); };
  els.wsLayer.dispatch("pointerdown", { button: 0, ...from });
  win("pointermove", { clientX: from.clientX + 60, clientY: from.clientY + 160 });
  key("z", { ctrlKey: true }); key("v", { ctrlKey: true }); key("Delete"); key("Escape");
  ok("ドラッグ中: Ctrl+Z や Ctrl+V を押しても、ブロックは増えも消えもしない", count() === "3,3", count());
  g.window.confirm = () => true;
  els.btnDoCompile.dispatch("click"); await wait(); tabs[3].dispatch("click");
  const codes = els.codesText as any;
  ok("codes: コンパイルした C++ が出る", codes.value.includes("222"), codes.value.slice(0, 80));
  codes.value = codes.value.replace("222", "999"); codes.dispatch("input");
  let asked = 0;
  g.window.confirm = () => { asked++; return false; };
  loadText = proj(sp("stage", "ほか", [])); els.btnLoad.dispatch("click"); await wait();
  ok("codes: 直した C++ があるときは、ほかの作品を開く前に聞く", asked === 1 && now()[0].name === "ステージ" && codes.value.includes("999"), String(asked));
  g.window.confirm = () => true;
  els.btnLoad.dispatch("click"); await wait();
  ok("codes: 開いたら、前の作品の C++ は残らない", now()[0].name === "ほか" && !codes.value.includes("999"), codes.value.slice(0, 80));
  {
    // codes で直した C++ は、自動保存に入る。保存を書いている間の変更は、保存済みにしない
    loadText = proj(sp("stage", "自動", [[blk("b1", "main"), blk("b2", "print", { value: "333" })]])); els.btnLoad.dispatch("click"); await wait();
    els.btnDoCompile.dispatch("click"); await wait(); tabs[3].dispatch("click");
    const before = store["blocklab.autosave"] ?? "";
    codes.value = "// HAND\n" + codes.value; codes.dispatch("input");
    await new Promise((r) => setTimeout(r, 1200));
    const box = JSON.parse(store["blocklab.autosave"] ?? "{}");
    ok("codes: 直した C++ は、自動保存に入る", !JSON.parse(before || "{}").codes && box.codes?.cpp.startsWith("// HAND") && !box.codes.made.includes("HAND"), Object.keys(box).join());
  }
  {
    // fps の設定
    const all = (e: any): any[] => [e, ...(e.children ?? []).flatMap(all)], pick = (t: string) => all(els.stageDlg).find((e) => e.textContent === t && !e.children?.length), draw = [blk("b1", "main"), blk("b2", "clear_all")];
    const open = async (stage?: object) => { loadText = JSON.stringify({ version: 2, activeSpriteId: "stage", sprites: [sp("stage", "ステージ", [draw])], ...(stage ? { stage } : {}) }); els.btnLoad.dispatch("click"); await wait(); };
    const made = async () => { els.btnDoCompile.dispatch("click"); await wait(); return /rt_set_fps\((\d+)/.exec(codes.value)?.[1] ?? "なし"; };
    await open();
    const plain = await made();
    els.btnStage.dispatch("click"); pick("120 fps").dispatch("click");
    const up = await made(), marked = pick("120 fps").className;
    pick("上限なし").dispatch("click");
    const free = await made();
    pick("60 fps").dispatch("click");
    const back = await made();
    ok("fps: 画面の設定で選んだ fps が、C++ に入る。60 なら何も足さない", [plain, up, marked, free, back].join() === "なし,120,on,0,なし", [plain, up, marked, free, back].join());
    const got = []; for (const f of [144, 0, 60, 99999, -5, "x", null]) { await open({ w: 640, h: 480, title: "", full: false, fps: f }); got.push(await made()); }
    ok("fps: 保存した作品から読む。おかしな数は、ふつうの 60 にする", got.join() === "144,0,なし,1000,なし,なし,なし", got.join());
    els.stageDlg.classList.add("hidden");
  }
  {
    // スプライトが 2 つ以上なら、codes は、本物の C++ と同じように .hpp と .cpp に分かれる
    const api = g.window.api, oldRun = api.runBuild, names = () => els.codesTabs.children.map((e: any) => e.textContent), tab = (t: string) => els.codesTabs.children.find((e: any) => e.textContent.replace(" ●", "") === t).dispatch("click");
    const two = proj(sp("stage", "ステージ", [[blk("b1", "main"), blk("b2", "print", { value: "twice(4) + score" })]]), sp("p1", "Player", [[blk("b1", "decl", { type: "int", name: "score", value: "7" })], [blk("b2", "func_def", { ret: "int", name: "twice", params: "int x" }), blk("b3", "return", { value: "x * 2" })]]));
    loadText = two; els.btnLoad.dispatch("click"); await wait();
    els.btnDoCompile.dispatch("click"); await wait(); tabs[3].dispatch("click");
    ok("ファイル分け: タブに main.cpp・Player.hpp・Player.cpp と .ir が並ぶ", names().join() === "main.cpp,Player.hpp,Player.cpp,ステージ.ir,Player.ir", names().join());
    tab("Player.hpp");
    ok("ファイル分け: .hpp には宣言だけ", codes.value.startsWith("#pragma once") && codes.value.includes("int twice(int x);") && codes.value.includes("extern int score;") && els.codesState.textContent.startsWith("ブロックから作った"), codes.value);
    els.btnRun.dispatch("click"); await wait();
    ok("ファイル分け: 直していなければ、今までどおり 1 つにまとめた C++ をビルドする", !lastBuild.files && lastBuild.cpp.includes("int main(") && lastBuild.cpp.includes("return (x * 2);"), String(lastBuild?.files));
    runCb?.({ type: "exit", data: 0 }); await wait();
    els.btnDoCompile.dispatch("click"); await wait();
    ok("ファイル分け: コンパイルし直しても、見ていたファイルのまま", codes.value.startsWith("#pragma once"), codes.value.slice(0, 60));
    tab("Player.cpp");
    const row = codes.value.split("\n").findIndex((l: string) => l.includes("x * 2")) + 1;
    codes.value = codes.value.replace("x * 2", "x * 5"); codes.dispatch("input");
    ok("ファイル分け: 直したファイルに ● が付く", names().join() === "main.cpp,Player.hpp,Player.cpp ●,ステージ.ir,Player.ir" && els.codesState.textContent.startsWith("手で編集した"), names().join());
    tab("main.cpp");
    ok("ファイル分け: ほかのタブへ行っても、直したものは残る", codes.value.includes("int main(") && els.codesState.textContent.startsWith("手で編集した") && (tab("Player.cpp"), codes.value.includes("x * 5")), els.codesState.textContent);
    api.runBuild = async (req: any) => { lastBuild = req; return { ok: false, log: `C:/t/files/Player.cpp:${row}:3: error: だめ\n` }; };
    tab("main.cpp");
    els.btnRun.dispatch("click"); await wait();
    ok("ファイル分け: 直したら、全部のファイルを渡してビルドする", lastBuild.files?.map((f: any) => f.name).join() === "main.cpp,Player.hpp,Player.cpp" && lastBuild.files[2].text.includes("x * 5") && lastBuild.head.includes("int main("), JSON.stringify(lastBuild.files?.map((f: any) => f.name)));
    ok("ファイル分け: エラーの行のファイルへ移動する", codes.value.includes("x * 5") && els.status.textContent.startsWith(`Player.cpp の ${row} 行目のエラー: だめ`), els.status.textContent);
    runCb?.({ type: "stderr", data: `[エラー] 範囲外 (C++ ${300000 + row}行目)\n` }); await wait();
    ok("ファイル分け: 動かしている間のエラーも、ファイルの名前と行で出る", els.conText.textContent.includes(`(Player.cpp ${row}行目)`), els.conText.textContent.slice(-200));
    let sent: any; api.exportCode = async (r: any) => { sent = r; return { ok: true, dir: "D:/x" }; };
    els.btnExportCpp.dispatch("click"); await wait();
    ok("ファイル分け: 書き出しは、直したものを全部渡す", sent?.files.length === 3 && sent.files[2].text.includes("x * 5"), JSON.stringify(sent)?.slice(0, 200));
    await new Promise((r) => setTimeout(r, 1200));
    const box = JSON.parse(store["blocklab.autosave"] ?? "{}");
    ok("ファイル分け: 直したものは、自動保存に入る", box.codes?.files?.length === 3 && box.codes.files[2].now.includes("x * 5") && !box.codes.files[2].text.includes("x * 5"), JSON.stringify(box.codes)?.slice(0, 200));
    // 直していないとき: まとめた C++ のエラーの行を、分けたファイルの行に直して見せる
    loadText = two; els.btnLoad.dispatch("click"); await wait();
    ok("ファイル分け: 開き直すと、main.cpp だけに戻る", names()[0] === "main.cpp" && !names().includes("Player.cpp"), names().join());
    const runText = async (req: any) => { lastBuild = req; const n = req.cpp.split("\n").findIndex((l: string) => l.includes("x * 2")) + 1; return { ok: false, log: `C:/t/prog.cpp:${n}:3: error: だめ\n` }; };
    api.runBuild = runText; els.btnRun.dispatch("click"); await wait();
    ok("ファイル分け: まとめた C++ のエラーも、分けたファイルの名前と行で出る", els.conText.textContent.includes(`Player.cpp:${row}:3: error: だめ`), els.conText.textContent.slice(-300));
    api.runBuild = oldRun; delete api.exportCode;
  }
  g.window.confirm = old;
}
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
