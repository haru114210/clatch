// costumes のお絵描き。1枚の絵は「点」「図形」「CSS」のレイヤーの重なり (editor/core/paint.ts)。
// 描いた結果は、いつも1枚の PNG (dataUrl) にもするので、実行する側はレイヤーのことを知らなくてよい。
import {
  IDENTITY, MAX_LAYERS, MAX_SIZE, boundsOf, clampSize, cssBoxes, cssSelectors, cssToSvg, dragHandle, dragShape, ellipseRows, floodFill, geoOf, handlesOf, hitShape, inkBounds, isLine, lineCells,
  matInv, matMove, matRotate, matThen, moveShapeBy, parseColor, shapeBounds, simplify, tidyShape, toColor, transformHits, transformShape,
} from "../core/paint.ts";
import type { Box, CssLayer, GeoOp, Layer, Mat, Picture, Pt, VecLayer, VShape } from "../core/paint.ts";
import type { HitGroup } from "../core/hitbox.ts";
import { uniqueName } from "../core/edit.ts";

export interface PaintItem { id: string; name: string; dataUrl: string; hits?: HitGroup[]; pic?: Picture; }
type Canvas = HTMLCanvasElement;
// 編集中のデータ。どれも作ったら書きかえない (変えるときは新しく作る) ので、元に戻すときは、前のものをそのまま使える
interface Bit { kind: "bit"; name: string; visible: boolean; opacity: number; px: Canvas; }
type RLayer = Bit | VecLayer | CssLayer;
interface Doc { w: number; h: number; layers: RLayer[]; }
// hits: ここへ移るときに、ヒットボックスを動かす行列。was: 動かす前のヒットボックス (小さくすると丸めるので、逆の計算では元に戻らない)。seen: 動かした直後の形。そのままなら was に戻す
interface Step { doc: Doc; li: number; hits?: Mat; was?: HitGroup[]; seen?: string; }
interface Session { c: PaintItem; doc: Doc; li: number; past: Step[]; next: Step[]; tag: string; tagAt: number; crisp: boolean; zoom: number; cssLast: Map<number, Canvas>; }
type Tool = "select" | "pen" | "eraser" | "fill" | "pick" | "line" | "rect" | "ellipse";
interface BitSel { box: Box; px: Canvas; lifted?: { base: Canvas; float: Canvas }; } // px がいまのレイヤーと違えば、持ち上げた分は使えない

const TOOLS: [Tool, string, string, string][] = [
  ["select", "⬚", "選ぶ", "S"], ["pen", "✎", "ペン", "B"], ["eraser", "▱", "消しゴム", "E"], ["fill", "◪", "塗る", "G"], ["pick", "⌖", "色を取る", "I"],
  ["line", "╱", "直線", "L"], ["rect", "▭", "四角", "R"], ["ellipse", "◯", "円", "O"],
];
const PALETTE = ["#000000", "#475569", "#94a3b8", "#ffffff", "#ef4444", "#f97316", "#facc15", "#22c55e", "#14b8a6", "#38bdf8", "#2563eb", "#8b5cf6", "#ec4899", "#f9a8d4", "#fcd9bd", "#92400e"];
const KIND: Record<RLayer["kind"], string> = { bit: "点", vec: "図形", css: "CSS" };
const CSS_SAMPLE = `/* クラスを書くと、その名前の箱ができます。
   大きさと場所は % や px で決めます */
.ball {
  left: 15%; top: 15%;
  width: 70%; height: 70%;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 30%, #fff, #38bdf8 35%, #1e3a8a);
}
.ball .shine {
  left: 22%; top: 14%;
  width: 26%; height: 16%;
  border-radius: 50%;
  background: #ffffffaa;
  transform: rotate(-25deg);
}
`;
const NS = "http://www.w3.org/2000/svg";

const newCanvas = (w: number, h: number): Canvas => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
const g2 = (c: Canvas) => c.getContext("2d", { willReadFrequently: true })!;
const copyOf = (c: Canvas): Canvas => { const n = newCanvas(c.width, c.height); g2(n).drawImage(c, 0, 0); return n; };
const loadImage = (url: string) => new Promise<HTMLImageElement>((ok, ng) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ng(new Error("画像として読めませんでした")); i.src = url; });
const pngCache = new WeakMap<Canvas, string>();
const pngOf = (c: Canvas) => { let u = pngCache.get(c); if (!u) pngCache.set(c, (u = c.toDataURL("image/png"))); return u; };
const encode = (c: Canvas) => new Promise<void>((ok, ng) => c.toBlob((b) => {
  if (!b) return ng(new Error("PNG にできません"));
  const r = new FileReader();
  r.onload = () => { pngCache.set(c, r.result as string); ok(); };
  r.onerror = () => ng(r.error);
  r.readAsDataURL(b);
}, "image/png"));
export const blankPng = (w: number, h: number) => newCanvas(w, h).toDataURL("image/png");

// ---------- 描く ----------
function pathOf(s: VShape): Path2D {
  const p = new Path2D();
  if (s.k !== "path") {
    if (s.k === "ellipse") p.ellipse(s.cx, s.cy, s.w / 2, s.h / 2, s.rot, 0, Math.PI * 2);
    else { const [a, ...r] = handlesOf(s); p.moveTo(...a); r.forEach((q) => p.lineTo(...q)); p.closePath(); }
  }
  else if (s.pts.length === 1) { p.moveTo(...s.pts[0]); p.lineTo(s.pts[0][0] + 0.01, s.pts[0][1]); }
  else if (!s.smooth || s.pts.length < 3) { s.pts.forEach((q, i) => (i ? p.lineTo(...q) : p.moveTo(...q))); if (s.closed) p.closePath(); }
  else {
    const n = s.pts.length, mid = (a: Pt, b: Pt): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (s.closed) { p.moveTo(...mid(s.pts[n - 1], s.pts[0])); s.pts.forEach((q, i) => p.quadraticCurveTo(...q, ...mid(q, s.pts[(i + 1) % n]))); p.closePath(); }
    else { p.moveTo(...s.pts[0]); for (let i = 1; i < n - 1; i++) p.quadraticCurveTo(...s.pts[i], ...(i === n - 2 ? s.pts[n - 1] : mid(s.pts[i], s.pts[i + 1]))); }
  }
  return p;
}
function drawShape(g: CanvasRenderingContext2D, s: VShape) {
  const p = pathOf(s);
  if (s.fill) { g.fillStyle = s.fill; g.fill(p); }
  if (s.stroke && s.sw > 0) { g.strokeStyle = s.stroke; g.lineWidth = s.sw; g.lineCap = "round"; g.lineJoin = s.k === "rect" ? "miter" : "round"; g.stroke(p); }
}
const solid = (c: string) => c.slice(0, 7);
const alpha = (c: string) => parseColor(c)[3] / 255;
// ドット用: にじまない点
function dab(g: CanvasRenderingContext2D, x: number, y: number, size: number) {
  const a = Math.round(x + 0.5 - size / 2), b = Math.round(y + 0.5 - size / 2);
  if (size < 3) g.fillRect(a, b, size, size);
  else for (const [rx, ry, l] of ellipseRows(a, b, size, size)) g.fillRect(rx, ry, l, 1);
}
function crispShape(w: number, h: number, s: VShape): Canvas {
  const c = newCanvas(w, h), g = g2(c);
  if (s.k === "path") {
    const t = newCanvas(w, h), q = g2(t), sw = Math.max(1, Math.round(s.sw)), at = (p: Pt): Pt => [Math.floor(p[0]), Math.floor(p[1])];
    q.fillStyle = solid(s.stroke);
    for (const [x, y] of lineCells(...at(s.pts[0]), ...at(s.pts[s.pts.length - 1]))) dab(q, x, y, sw);
    g.globalAlpha = alpha(s.stroke);
    g.drawImage(t, 0, 0);
    return c;
  }
  const x = Math.round(s.cx - s.w / 2), y = Math.round(s.cy - s.h / 2), bw = Math.round(s.w), bh = Math.round(s.h), sw = Math.max(1, Math.round(s.sw));
  const rows = (d: number) => (bw - 2 * d < 1 || bh - 2 * d < 1 ? [] : s.k === "rect" ? [] : ellipseRows(x + d, y + d, bw - 2 * d, bh - 2 * d));
  const put = (d: number, clear: boolean) => {
    const f = (a: number, b: number, l: number, m: number) => (clear ? g.clearRect(a, b, l, m) : g.fillRect(a, b, l, m));
    if (s.k === "rect") { if (bw - 2 * d > 0 && bh - 2 * d > 0) f(x + d, y + d, bw - 2 * d, bh - 2 * d); }
    else for (const [a, b, l] of rows(d)) f(a, b, l, 1);
  };
  if (s.stroke) { g.fillStyle = s.stroke; put(0, false); put(sw, true); }
  if (s.fill) { g.fillStyle = s.fill; put(s.stroke ? sw : 0, false); }
  return c;
}

export function createPaint(root: HTMLElement, opt: { changed(c: PaintItem): void; status(s: string): void; active(): boolean }) {
  const sessions = new WeakMap<PaintItem, Session>();
  const dirty = new Set<Session>();
  let s: Session | null = null, wanted: PaintItem | null = null;
  let tool: Tool = "pen", slot: "main" | "edge" = "main", main = "#2563ebff", edge = "", width = 4, tol = 24;
  let bitSel: BitSel | null = null, picked: number[] = [];
  let clip: { kind: "bit"; px: Canvas; x: number; y: number } | { kind: "vec"; shapes: VShape[] } | null = null;
  let live: RLayer | null = null; // ドラッグ中だけ、いまのレイヤーの代わりに見せるもの
  let cancelDrag: (() => void) | null = null;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const button = (text: string, title: string, run: () => void, cls = "") => { const b = el("button", cls, text); b.type = "button"; b.title = title; b.addEventListener("click", run); return b; };
  const layer = () => s!.doc.layers[s!.li];
  const swap = (l: RLayer, i = s!.li): Doc => ({ ...s!.doc, layers: s!.doc.layers.map((x, k) => (k === i ? l : x)) });

  // ---------- CSS のレイヤーを絵にする (少し時間がかかるので、できたらかき直す) ----------
  const cssCache = new Map<string, Canvas | "wait" | "bad">();
  function cssCanvas(l: CssLayer, w: number, h: number): Canvas | undefined {
    const key = JSON.stringify([l.css, l.w, l.h, l.m, w, h]), got = cssCache.get(key);
    if (got) return got === "wait" ? undefined : got === "bad" ? newCanvas(w, h) : got;
    cssCache.set(key, "wait");
    if (cssCache.size > 60) for (const [k, v] of cssCache) { if (v !== "wait") { cssCache.delete(k); break; } }
    const done = (v: Canvas | "bad") => { cssCache.set(key, v); render(); for (const x of dirty) later(x); };
    loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(cssToSvg(l, w, h))}`).then((img) => { const c = newCanvas(w, h); g2(c).drawImage(img, 0, 0); done(c); }, () => done("bad"));
    return undefined;
  }
  // 1つのレイヤーをかく。CSS がまだできていなければ false
  function drawLayer(g: CanvasRenderingContext2D, l: RLayer, d: Doc, fallback?: Canvas): boolean {
    g.globalAlpha = l.opacity;
    let ok = true;
    if (l.kind === "bit") g.drawImage(l.px, 0, 0);
    else if (l.kind === "css") { const c = cssCanvas(l, d.w, d.h); ok = !!c; if (c ?? fallback) g.drawImage((c ?? fallback)!, 0, 0); }
    else if (l.opacity === 1) l.shapes.forEach((x) => drawShape(g, x));
    else { const c = newCanvas(d.w, d.h); l.shapes.forEach((x) => drawShape(g2(c), x)); g.drawImage(c, 0, 0); }
    g.globalAlpha = 1;
    return ok;
  }
  const flats = new WeakMap<Doc, Canvas>(); // 重ねたもの。Doc は書きかえないので、1 回作れば使い回せる
  function flatten(d: Doc): Canvas | null {
    const only = d.layers[0], old = flats.get(d);
    if (old) return old;
    if (d.layers.length === 1 && only.kind === "bit" && only.visible && only.opacity === 1 && only.px.width === d.w && only.px.height === d.h) return only.px;
    const c = newCanvas(d.w, d.h), g = g2(c);
    let ok = true;
    for (const l of d.layers) if (l.visible && !drawLayer(g, l, d)) ok = false;
    if (ok) flats.set(d, c);
    return ok ? c : null;
  }

  // ---------- 保存する形にする ----------
  const timers = new Map<Session, ReturnType<typeof setTimeout>>();
  function later(x: Session) { dirty.add(x); clearTimeout(timers.get(x)); const t = setTimeout(() => void prepare(x, t), 250); timers.set(x, t); }
  // 大きい絵は、PNG にする間に画面が固まらないように、裏で PNG にしてから store する (途中で flush が来たら、store がその場で全部やる)
  async function prepare(x: Session, t: ReturnType<typeof setTimeout>) {
    const { doc } = x, flat = doc.w * doc.h > 1e6 ? flatten(doc) : null;
    if (flat) {
      const list = new Set([flat, ...(doc.layers.length > 1 ? doc.layers.flatMap((l) => (l.kind === "bit" ? [l.px] : [])) : [])]);
      try { await Promise.all([...list].filter((c) => !pngCache.has(c)).map(encode)); } catch { /* store がその場でやる */ }
    }
    if (timers.get(x) === t) store(x); // 待っている間に、また変わったり、消されたりしていないとき
  }
  function store(x: Session) {
    clearTimeout(timers.get(x));
    timers.delete(x);
    const flat = flatten(x.doc), only = x.doc.layers[0];
    if (x.doc.layers.length === 1 && only.kind === "bit" && only.visible && only.opacity === 1) delete x.c.pic; // 点のレイヤー1枚だけなら、PNG だけで足りる
    else x.c.pic = {
      w: x.doc.w, h: x.doc.h,
      layers: x.doc.layers.map((l): Layer => l.kind === "bit" ? { kind: "bit", name: l.name, visible: l.visible, opacity: l.opacity, data: pngOf(l.px) } : l.kind === "vec" ? { ...l, shapes: l.shapes.map(tidyShape) } : l),
    };
    if (flat) { x.c.dataUrl = pngOf(flat); dirty.delete(x); }
    opt.changed(x.c);
  }
  const flush = () => { for (const x of [...dirty]) if (timers.has(x)) store(x); };

  // ---------- 変える・元に戻す ----------
  // tag があるときは、続けて変えた分 (つまみを動かしている間など) を、1回にまとめる
  function commit(doc: Doc, o: { li?: number; hits?: Mat; tag?: string } = {}) {
    if (!s) return;
    const now = Date.now();
    if (!(o.tag && s.tag === o.tag && now - s.tagAt < 900)) {
      s.past.push({ doc: s.doc, li: s.li, hits: o.hits && matInv(o.hits), ...(o.hits ? moved(o.hits) : {}) });
      // 大きな絵で、メモリを使いすぎないようにする
      const cap = Math.max(12, Math.min(80, Math.floor(6e7 / (doc.w * doc.h))));
      if (s.past.length > cap) s.past.splice(0, s.past.length - cap);
      s.next = [];
    }
    s.tag = o.tag ?? "";
    s.tagAt = now;
    s.doc = doc;
    s.li = Math.min(doc.layers.length - 1, Math.max(0, o.li ?? s.li));
    if (o.hits && s.c.hits) s.c.hits = transformHits(s.c.hits, o.hits);
    later(s);
    if (o.tag) { render(); renderHistory(); } else renderAll();
  }
  const moved = (m: Mat) => (s?.c.hits ? { was: s.c.hits, seen: JSON.stringify(transformHits(s.c.hits, m)) } : {});
  function step(from: Step[], to: Step[]) {
    if (!s) return;
    const e = from.pop();
    if (!e) return;
    const back = !!e.was && JSON.stringify(s.c.hits) === e.seen, now = s.c.hits;
    const here = { doc: s.doc, li: s.li };
    const resized = e.doc.w !== s.doc.w || e.doc.h !== s.doc.h;
    s.doc = e.doc;
    s.li = e.li;
    s.tag = "";
    if (e.hits && s.c.hits) s.c.hits = back ? e.was : transformHits(s.c.hits, e.hits);
    to.push({ ...here, hits: e.hits && matInv(e.hits), ...(e.hits && now ? { was: now, seen: JSON.stringify(s.c.hits) } : {}) });
    dropSel();
    later(s);
    if (resized) fit(); else renderAll();
  }
  const undo = () => s && step(s.past, s.next);
  const redo = () => s && step(s.next, s.past);
  const dropSel = () => { bitSel = null; picked = []; };

  // 画像全体の回転・反転・サイズ変更・切り抜き
  function geo(op: GeoOp) {
    if (!s) return;
    const { m, w, h } = geoOf(op, s.doc.w, s.doc.h), smooth = !(s.crisp && op.k === "scale");
    dropSel();
    commit({
      w, h,
      layers: s.doc.layers.map((l): RLayer => {
        if (l.kind === "vec") return { ...l, shapes: l.shapes.map((x) => transformShape(x, m)) };
        if (l.kind === "css") return { ...l, m: matThen(l.m, m) };
        const px = newCanvas(w, h), g = g2(px);
        g.imageSmoothingEnabled = smooth;
        g.imageSmoothingQuality = "high";
        g.setTransform(...m);
        g.drawImage(l.px, 0, 0);
        return { ...l, px };
      }),
    }, { hits: m });
    fit();
  }

  // ---------- 画面の部品 ----------
  root.textContent = "";
  const topRow = el("div", "ptRow"), optRow = el("div", "ptRow"), mid = el("div", "ptMid"), stage = el("div", "ptStage"), side = el("div", "ptSide"), botRow = el("div", "ptRow"), sizeBox = el("div", "ptSize hidden");
  const paper = el("div", "ptPaper"), view = newCanvas(1, 1), grid = el("div", "ptGrid"), over = document.createElementNS(NS, "svg"), empty = el("div", "placeholder");
  view.className = "ptView";
  over.setAttribute("class", "ptOver");
  paper.append(view, grid, over);
  stage.append(paper);
  mid.append(stage, side);
  const box = el("div", "ptBox");
  box.append(topRow, optRow, mid, botRow, sizeBox);
  root.append(empty, box);

  const toolBtns = new Map<Tool, HTMLButtonElement>();
  for (const [t, icon, label, key] of TOOLS) { const b = button("", `${label} (${key})`, () => setTool(t), "ptTool"); b.append(el("span", "ico", icon), el("span", "", label)); toolBtns.set(t, b); topRow.append(b); }
  const undoBtn = button("↶ 元に戻す", "元に戻す (Ctrl+Z)", undo), redoBtn = button("↷ やり直す", "やり直す (Ctrl+Y)", redo);
  topRow.append(el("span", "grow"), undoBtn, redoBtn);
  const renderHistory = () => { undoBtn.disabled = !s?.past.length; redoBtn.disabled = !s?.next.length; };
  function setTool(t: Tool) { cancelDrag?.(); tool = t; if (t !== "select") dropSel(); renderAll(); }

  // ---------- 色・太さなどの行 ----------
  const look = () => ({ fill: main, stroke: edge, sw: width });
  // 選んでいる図形にも、色や太さをつける
  function restyle(tag: string) {
    const l = s && layer();
    if (!l || l.kind !== "vec" || tool !== "select" || !picked.length) return;
    commit(swap({ ...l, shapes: l.shapes.map((x, i): VShape => {
      if (!picked.includes(i)) return x;
      if (tag === "width") return { ...x, sw: width };
      const open = x.k === "path" && !x.closed;
      if (tag === "main") return open ? { ...x, stroke: main || x.stroke } : { ...x, fill: main };
      return open ? x : { ...x, stroke: edge, sw: x.stroke ? x.sw : width };
    }) }), { tag: `look-${tag}` });
  }
  const getColor = () => (slot === "main" ? main : edge);
  function setColor(c: string, redraw = true) { if (slot === "main") main = c; else edge = c; restyle(slot); if (redraw) renderOptions(); else paintSlots(); }
  let paintSlots = () => {};
  const range = (label: string, min: number, max: number, val: number, unit: string, set: (v: number) => void) => {
    const w = el("label", "ptRange", label), r = el("input"), n = el("span", "num", `${val}${unit}`);
    r.type = "range"; r.min = String(min); r.max = String(max); r.value = String(val);
    r.addEventListener("input", () => { n.textContent = `${r.value}${unit}`; set(Number(r.value)); });
    w.append(r, n);
    return w;
  };
  function renderOptions() {
    optRow.textContent = "";
    if (!s) return;
    const l = layer(), shapes = l.kind === "vec" ? picked.map((i) => l.shapes[i]).filter(Boolean) : [];
    const boxy = tool === "rect" || tool === "ellipse" || shapes.some((x) => x.k !== "path" || x.closed);
    if (l.kind === "css") { optRow.append(el("span", "ptHint", "CSS のレイヤーです。右の欄に CSS を書くと、絵が変わります。ペンなどを使うには、「点」か「図形」のレイヤーを選んでください。")); return; }
    if (tool === "select") {
      const what = l.kind === "bit" ? (bitSel ? "選んだ範囲" : "このレイヤーの絵") : shapes.length ? "選んだ図形" : "全部の図形";
      optRow.append(button("⊹ 中央へ", `${what}を、画像のまん中に合わせる (C)`, () => center(true, true)), button("↔ 横だけ", `${what}を、左右のまん中に合わせる`, () => center(true, false)), button("↕ 縦だけ", `${what}を、上下のまん中に合わせる`, () => center(false, true)));
    }
    if (tool === "select" && !shapes.length) {
      if (l.kind === "bit" && bitSel) {
        optRow.append(button("コピー", "Ctrl+C", copySel), button("切り取り", "Ctrl+X", () => { copySel(); deleteSel(); }), button("消す", "Delete", deleteSel), button("この範囲で切り抜く", "選んだ範囲だけを残して、画像を小さくする", cropSel));
      }
      if (clip) optRow.append(button("貼り付け", "Ctrl+V", paste));
      optRow.append(el("span", "ptHint", l.kind === "bit" ? (bitSel ? "中をドラッグすると動きます。" : "動かしたい所を、四角く囲んでください。") : "図形をクリックで選びます。何もない所からドラッグすると、まとめて選べます。"));
      return;
    }
    if (tool === "pick") { optRow.append(el("span", "ptHint", "絵の上をクリックすると、その色になります。")); return; }
    if (tool !== "eraser") {
      if (!boxy) slot = "main";
      const slots: ["main" | "edge", string][] = boxy ? [["main", "中の色"], ["edge", "枠の色"]] : [["main", "色"]];
      const chips = slots.map(([k, label]) => { const b = button("", `${label}を変える`, () => { slot = k; renderOptions(); }, "ptSlot"), c = el("i"); b.append(c, el("span", "", label)); return { k, b, c }; });
      paintSlots = () => chips.forEach(({ k, b, c }) => { const v = k === "main" ? main : edge; c.style.background = v ? `linear-gradient(${v}, ${v}), var(--check)` : ""; c.className = v ? "" : "none"; b.classList.toggle("on", slots.length > 1 && slot === k); });
      paintSlots();
      optRow.append(...chips.map((x) => x.b));
      const cur = getColor(), pick = el("input");
      pick.type = "color";
      pick.title = "好きな色を選ぶ";
      pick.value = cur ? solid(cur) : "#000000";
      pick.addEventListener("input", () => setColor(pick.value + (getColor() || "#000000ff").slice(7), false));
      optRow.append(pick);
      const pal = el("div", "ptPal");
      for (const c of PALETTE) { const b = button("", c, () => setColor(c + (getColor() || "#000000ff").slice(7))); b.style.background = c; pal.append(b); }
      if (boxy) pal.append(button("なし", slot === "main" ? "中を塗らない" : "枠をつけない", () => setColor(""), "none"));
      optRow.append(pal, range("濃さ", 0, 100, cur ? Math.round(alpha(cur) * 100) : 100, "%", (v) => { const [r, g, b] = parseColor(getColor() || "#000000ff"); setColor(toColor(r, g, b, (v / 100) * 255), false); }));
    }
    if (tool === "fill") { if (l.kind === "bit") optRow.append(range("似た色も塗る", 0, 128, tol, "", (v) => { tol = v; })); }
    else if (!(tool === "eraser" && l.kind === "vec")) optRow.append(range("太さ", 1, 64, width, "px", (v) => { width = v; restyle("width"); }));
    if (tool === "eraser" && l.kind === "vec") optRow.append(el("span", "ptHint", "図形のレイヤーでは、なぞった図形がまるごと消えます。"));
    if (l.kind === "bit") {
      const w = el("label", "ptCheck"), c = el("input");
      c.type = "checkbox";
      c.checked = s.crisp;
      c.addEventListener("change", () => { s!.crisp = c.checked; });
      w.title = "線のふちをぼかさない。ドット絵に使います";
      w.append(c, "ドット絵 (ふちをぼかさない)");
      optRow.append(w);
    }
    if (shapes.length) optRow.append(button("手前へ", "ほかの図形より手前にする", () => orderShapes(1)), button("奥へ", "ほかの図形より奥にする", () => orderShapes(-1)), button("消す", "Delete", deleteSel));
  }

  // ---------- 選んだものを使う ----------
  const union = (l: VecLayer): Box => boundsOf(picked.flatMap((i) => { const b = shapeBounds(l.shapes[i]); return [[b.x, b.y], [b.x + b.w, b.y + b.h]] as Pt[]; }));
  function cut(px: Canvas, b: Box): { base: Canvas; float: Canvas } {
    const base = copyOf(px), float = newCanvas(b.w, b.h);
    g2(float).drawImage(px, -b.x, -b.y);
    g2(base).clearRect(b.x, b.y, b.w, b.h);
    return { base, float };
  }
  const lift = (l: Bit) => (bitSel!.lifted && bitSel!.px === l.px ? bitSel!.lifted : cut(l.px, bitSel!.box));
  const joined = (p: { base: Canvas; float: Canvas }, x: number, y: number) => { const c = copyOf(p.base); g2(c).drawImage(p.float, x, y); return c; };
  function copySel() {
    const l = s && layer();
    if (!l) return;
    if (l.kind === "bit" && bitSel) clip = { kind: "bit", px: lift(l).float, x: bitSel.box.x, y: bitSel.box.y };
    else if (l.kind === "vec" && picked.length) clip = { kind: "vec", shapes: [...picked].sort((a, b) => a - b).map((i) => l.shapes[i]) };
    else return;
    opt.status("コピーしました (Ctrl+V で貼り付け。ほかの画像にも貼れます)");
    renderOptions();
  }
  function deleteSel() {
    const l = s && layer();
    if (!l) return;
    if (l.kind === "bit" && bitSel) { const { base } = lift(l); bitSel = null; commit(swap({ ...l, px: base })); }
    else if (l.kind === "vec" && picked.length) { const gone = picked; picked = []; commit(swap({ ...l, shapes: l.shapes.filter((_, i) => !gone.includes(i)) })); }
  }
  function paste() {
    if (!s || !clip) return;
    const { w, h } = s.doc;
    let l = layer(), doc = s.doc, li = s.li;
    if (l.kind !== clip.kind) { // 種類の合うレイヤーがなければ、上に作る
      if (doc.layers.length >= MAX_LAYERS) return opt.status(`レイヤーは ${MAX_LAYERS} 枚までです`);
      const name = uniqueName("レイヤー", doc.layers.map((x) => x.name));
      l = clip.kind === "bit" ? { kind: "bit", name, visible: true, opacity: 1, px: newCanvas(w, h) } : { kind: "vec", name, visible: true, opacity: 1, shapes: [] };
      doc = { ...doc, layers: [...doc.layers.slice(0, li + 1), l, ...doc.layers.slice(li + 1)] };
      li++;
    }
    tool = "select";
    const put = (n: RLayer) => commit({ ...doc, layers: doc.layers.map((x, i) => (i === li ? n : x)) }, { li });
    if (clip.kind === "bit" && l.kind === "bit") {
      const f = clip.px, x = Math.min(clip.x + 4, Math.max(0, w - f.width)), y = Math.min(clip.y + 4, Math.max(0, h - f.height)), base = l.px;
      const px = joined({ base, float: f }, x, y);
      bitSel = { box: { x, y, w: f.width, h: f.height }, px, lifted: { base, float: f } };
      put({ ...l, px });
    } else if (clip.kind === "vec" && l.kind === "vec") {
      const add = clip.shapes.map((x) => moveShapeBy(x, 6, 6)), from = l.shapes.length;
      picked = add.map((_, i) => from + i);
      clip = { kind: "vec", shapes: add };
      put({ ...l, shapes: [...l.shapes, ...add] });
    }
  }
  function cropSel() {
    if (!bitSel || !s) return;
    const b = bitSel.box, x = Math.max(0, b.x), y = Math.max(0, b.y), w = Math.min(s.doc.w, b.x + b.w) - x, h = Math.min(s.doc.h, b.y + b.h) - y;
    if (w > 0 && h > 0) geo({ k: "canvas", w, h, dx: -x, dy: -y });
  }
  function selectAll() {
    if (!s) return;
    const l = layer();
    tool = "select";
    if (l.kind === "bit") bitSel = { box: { x: 0, y: 0, w: s.doc.w, h: s.doc.h }, px: l.px };
    else if (l.kind === "vec") picked = l.shapes.map((_, i) => i);
    renderAll();
  }
  // 画像のまん中に合わせる。何も選んでいなければ、レイヤーの中身をまとめて動かす
  function center(horizontal: boolean, vertical: boolean) {
    const l = s && layer();
    if (!s || !l || l.kind === "css") return;
    const { w, h } = s.doc, all = l.kind === "vec" ? !picked.length : !bitSel;
    if (l.kind === "vec" && all) picked = l.shapes.map((_, i) => i);
    const b = l.kind === "vec" ? (picked.length ? union(l) : null) : bitSel?.box ?? inkBounds(g2(l.px).getImageData(0, 0, w, h).data, w, h);
    if (!b) return opt.status("このレイヤーには、まだ何もかいていません");
    const fix = (v: number) => (l.kind === "bit" ? Math.floor(v) : v); // 点は、マス目からずらさない
    const dx = horizontal ? fix((w - b.w) / 2) - b.x : 0, dy = vertical ? fix((h - b.h) / 2) - b.y : 0;
    if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
      if (l.kind === "bit" && all) { const px = newCanvas(w, h); g2(px).drawImage(l.px, dx, dy); commit(swap({ ...l, px })); }
      else nudge(dx, dy, "");
    } else opt.status("もう中央に合っています");
    if (l.kind === "vec" && all) { picked = []; renderAll(); }
  }
  function nudge(dx: number, dy: number, tag = "nudge") {
    const l = s && layer();
    if (!l) return;
    if (l.kind === "vec" && picked.length) commit(swap({ ...l, shapes: l.shapes.map((x, i) => (picked.includes(i) ? moveShapeBy(x, dx, dy) : x)) }), { tag });
    else if (l.kind === "bit" && bitSel) {
      const p = lift(l), b = { ...bitSel.box, x: bitSel.box.x + dx, y: bitSel.box.y + dy }, px = joined(p, b.x, b.y);
      bitSel = { box: b, px, lifted: p };
      commit(swap({ ...l, px }), { tag });
    }
  }
  function orderShapes(d: 1 | -1) {
    const l = s && layer();
    if (!l || l.kind !== "vec") return;
    const mine = l.shapes.filter((_, i) => picked.includes(i)), rest = l.shapes.filter((_, i) => !picked.includes(i));
    picked = mine.map((_, i) => (d > 0 ? rest.length + i : i));
    commit(swap({ ...l, shapes: d > 0 ? [...rest, ...mine] : [...mine, ...rest] }));
  }

  // ---------- 画面にかく ----------
  let queued = false;
  function render() { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; paintNow(); }); } }
  function paintNow() {
    if (!s) return;
    const { doc: d, zoom: z } = s;
    if (view.width !== d.w || view.height !== d.h) { view.width = d.w; view.height = d.h; }
    const g = g2(view);
    g.clearRect(0, 0, d.w, d.h);
    d.layers.forEach((l0, i) => {
      const l = i === s!.li && live ? live : l0;
      if (!l.visible) return;
      drawLayer(g, l, d, s!.cssLast.get(i));
      if (l.kind === "css") { const c = cssCanvas(l, d.w, d.h); if (c) s!.cssLast.set(i, c); }
    });
    for (const e of [view, grid, over]) { e.style.width = `${d.w * z}px`; e.style.height = `${d.h * z}px`; }
    paper.style.width = `${d.w * z}px`;
    paper.style.height = `${d.h * z}px`;
    view.style.imageRendering = z >= 2 || s.crisp ? "pixelated" : "auto";
    grid.style.display = z >= 8 ? "" : "none";
    grid.style.backgroundSize = `${z}px ${z}px`;
    over.setAttribute("viewBox", `0 0 ${d.w} ${d.h}`);
    drawOver();
  }
  const mark = (tag: string, at: Record<string, string | number>) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries({ fill: "none", stroke: "#2563eb", "stroke-width": 1.5, "vector-effect": "non-scaling-stroke", ...at })) e.setAttribute(k, String(v)); over.append(e); return e; };
  let band: Box | null = null; // 囲んでいる途中の四角
  let guide = { x: false, y: false }; // ドラッグ中、中央に合っている向き
  // 動かしている途中で、まん中に近づいたら吸いつける (Alt を押している間は吸いつかない)
  function snapMove(b: Box, dx: number, dy: number, free: boolean, grid1: boolean): Pt {
    const { w, h } = s!.doc, near = 6 / s!.zoom, fix = (v: number) => (grid1 ? Math.floor(v) : v);
    const tx = fix((w - b.w) / 2) - b.x, ty = fix((h - b.h) / 2) - b.y;
    guide = { x: !free && Math.abs(dx - tx) <= near, y: !free && Math.abs(dy - ty) <= near };
    return [guide.x ? tx : dx, guide.y ? ty : dy];
  }
  const ROT = 22; // 回すつまみまでの距離 (画面の px)
  const rotAt = (x: VShape): Pt => { const [a, b, c] = handlesOf(x), k = ROT / s!.zoom, l = Math.hypot(b[0] - c[0], b[1] - c[1]) || 1; return x.k === "path" ? [(a[0] + b[0]) / 2, a[1] - k] : [(a[0] + b[0]) / 2 + ((b[0] - c[0]) / l) * k, (a[1] + b[1]) / 2 + ((b[1] - c[1]) / l) * k]; };
  function drawOver() {
    over.textContent = "";
    if (!s) return;
    const l = live ?? layer(), z = 9 / s.zoom, rect = (b: Box, at = {}) => mark("rect", { x: b.x, y: b.y, width: b.w, height: b.h, ...at });
    const { w, h } = s.doc;
    if (guide.x) mark("line", { x1: w / 2, y1: 0, x2: w / 2, y2: h, stroke: "#db2777" });
    if (guide.y) mark("line", { x1: 0, y1: h / 2, x2: w, y2: h / 2, stroke: "#db2777" });
    if (band) rect(band, { fill: "#2563eb22", "stroke-dasharray": "4 3" });
    if (l.kind === "bit" && bitSel) { rect(bitSel.box, { stroke: "#fff" }); rect(bitSel.box, { "stroke-dasharray": "4 4" }); }
    if (l.kind === "vec" && tool === "select") {
      const one = picked.length === 1 ? l.shapes[picked[0]] : undefined;
      if (one) {
        const hs = handlesOf(one);
        mark("path", { d: `M ${hs.map((p) => p.join(" ")).join(" L ")}${isLine(one) ? "" : " Z"}` });
        if (!isLine(one)) { const r = rotAt(one); mark("circle", { cx: r[0], cy: r[1], r: z / 2, fill: "#fff" }); }
        for (const [x, y] of hs) rect({ x: x - z / 2, y: y - z / 2, w: z, h: z }, { fill: "#fff" });
      } else for (const i of picked) if (l.shapes[i]) rect(shapeBounds(l.shapes[i]));
    }
  }

  // ---------- 拡大・縮小 ----------
  const zoomText = button("100%", "ちょうどよい大きさにする", () => fit());
  function setZoom(z: number, at?: { x: number; y: number }) {
    if (!s) return;
    const r0 = view.getBoundingClientRect(), v = stage.getBoundingClientRect(), p = at ?? { x: v.left + v.width / 2, y: v.top + v.height / 2 }, old = s.zoom;
    s.zoom = Math.min(48, Math.max(0.05, z));
    zoomText.textContent = `${Math.round(s.zoom * 100)}%`;
    paintNow();
    const r1 = view.getBoundingClientRect(), k = s.zoom / old;
    stage.scrollLeft += r1.left + (p.x - r0.left) * k - p.x;
    stage.scrollTop += r1.top + (p.y - r0.top) * k - p.y;
  }
  function fit() {
    if (!s) return;
    s.zoom ||= 1;
    renderAll(); // かくれていた画面を出してから、大きさを測る
    const z = Math.min((stage.clientWidth - 70) / s.doc.w, (stage.clientHeight - 70) / s.doc.h);
    setZoom(z >= 2 ? Math.floor(z) : Math.max(0.05, z));
  }

  // ---------- 下の行: 画像全体 ----------
  const sizeText = el("span", "ptHint");
  botRow.append(
    sizeText, button("サイズ…", "画像の大きさを変える", () => { sizeBox.classList.toggle("hidden"); renderSize(); }),
    button("⟲ 左に回す", "画像全体を左に 90 度回す", () => geo({ k: "left" })), button("⟳ 右に回す", "画像全体を右に 90 度回す", () => geo({ k: "right" })),
    button("⇋ 左右反転", "画像全体を左右反転する", () => geo({ k: "flipH" })), button("⥮ 上下反転", "画像全体を上下反転する", () => geo({ k: "flipV" })),
    el("span", "grow"), button("−", "縮小 (Ctrl+ホイール)", () => s && setZoom(s.zoom / 1.5)), zoomText, button("＋", "拡大 (Ctrl+ホイール)", () => s && setZoom(s.zoom * 1.5)),
  );
  function renderSize() {
    sizeBox.textContent = "";
    if (!s || sizeBox.classList.contains("hidden")) return;
    const { w, h } = s.doc, num = (v: number) => { const i = el("input"); i.type = "number"; i.min = "1"; i.max = String(MAX_SIZE); i.value = String(v); return i; };
    const a = num(w), b = num(h), keep = el("input"), kl = el("label", "ptCheck");
    keep.type = "checkbox";
    keep.checked = true;
    kl.append(keep, "縦横の割合を保つ");
    a.addEventListener("input", () => { if (keep.checked) b.value = String(clampSize((Number(a.value) * h) / w)); });
    b.addEventListener("input", () => { if (keep.checked) a.value = String(clampSize((Number(b.value) * w) / h)); });
    const go = (k: "scale" | "canvas") => {
      const nw = clampSize(a.value, w), nh = clampSize(b.value, h);
      sizeBox.classList.add("hidden");
      if (nw !== w || nh !== h) geo(k === "scale" ? { k, w: nw, h: nh } : { k, w: nw, h: nh, dx: Math.floor((nw - w) / 2), dy: Math.floor((nh - h) / 2) });
    };
    const la = el("label", "", "幅 "), lb = el("label", "", "高さ ");
    la.append(a);
    lb.append(b);
    sizeBox.append(la, lb, kl, button("絵ごと変える", "絵ものびちぢみする", () => go("scale"), "primary"), button("紙だけ変える", "絵の大きさはそのままで、まわりを広げる・けずる", () => go("canvas")), button("やめる", "", () => sizeBox.classList.add("hidden")));
  }

  // ---------- 右の欄: レイヤー ----------
  const layerList = el("div", "ptLayers"), layerBtns = el("div", "ptLayerBtns"), cssBox = el("div", "ptCss"), cssText = el("textarea"), cssNote = el("div", "ptHint"), addRow = el("div", "ptAdd"), opRow = el("div");
  addRow.append(button("＋ 点", "ペンや塗りつぶしで描くレイヤーを足す", () => addLayer("bit")), button("＋ 図形", "あとから動かせる図形のレイヤーを足す", () => addLayer("vec")), button("＋ CSS", "CSS を書いて絵を作るレイヤーを足す", () => addLayer("css")));
  cssText.spellcheck = false;
  cssText.addEventListener("input", () => { const l = s && layer(); if (l && l.kind === "css") { commit(swap({ ...l, css: cssText.value }), { tag: `css-${s!.li}` }); renderCssNote(); } });
  cssText.addEventListener("keydown", (e) => { // Tab は字下げ
    if (e.key !== "Tab" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    document.execCommand("insertText", false, "  ");
  });
  cssBox.append(el("h4", "", "CSS"), cssText, cssNote);
  side.append(el("h4", "", "レイヤー"), addRow, layerList, opRow, layerBtns, cssBox);
  function renderCssNote() {
    const l = s && layer();
    if (!l || l.kind !== "css") return;
    const { error } = cssSelectors(l.css), none = !error && !cssBoxes(l.css).length && !/\.pic\b/.test(l.css);
    cssNote.textContent = error ? `書きまちがい: ${error}` : none ? "「.名前 { … }」と書くと、箱が1つできます。" : ".名前 で箱、.a .b で箱の中の箱。絵全体は .pic です。";
    cssNote.classList.toggle("bad", !!error);
  }
  function addLayer(kind: RLayer["kind"]) {
    if (!s) return;
    const { w, h, layers } = s.doc;
    if (layers.length >= MAX_LAYERS) return opt.status(`レイヤーは ${MAX_LAYERS} 枚までです`);
    const base = { name: uniqueName(kind === "css" ? "CSS" : kind === "vec" ? "図形" : "点", layers.map((l) => l.name)), visible: true, opacity: 1 };
    const l: RLayer = kind === "bit" ? { kind, ...base, px: newCanvas(w, h) } : kind === "vec" ? { kind, ...base, shapes: [] } : { kind, ...base, css: CSS_SAMPLE, w, h, m: [...IDENTITY] };
    dropSel();
    s.cssLast.clear();
    commit({ ...s.doc, layers: [...layers.slice(0, s.li + 1), l, ...layers.slice(s.li + 1)] }, { li: s.li + 1 });
  }
  function reorder(to: number) {
    if (!s || to < 0 || to >= s.doc.layers.length) return;
    const list = [...s.doc.layers], [l] = list.splice(s.li, 1);
    list.splice(to, 0, l);
    s.cssLast.clear();
    commit({ ...s.doc, layers: list }, { li: to });
  }
  const notReady = () => opt.status("CSS の絵を作っています。もう一度押してください");
  // 図形や CSS を、点のレイヤーに変える。withBelow なら、下のレイヤーと1枚にまとめる
  function toBit(withBelow: boolean) {
    if (!s) return;
    const d = s.doc, i = s.li, l = d.layers[i], c = newCanvas(d.w, d.h), g = g2(c);
    dropSel();
    s.cssLast.clear();
    if (withBelow) {
      const low = d.layers[i - 1];
      for (const x of [low, l]) if (x.visible && !drawLayer(g, x, d)) return notReady();
      commit({ ...d, layers: [...d.layers.slice(0, i - 1), { kind: "bit", name: low.name, visible: true, opacity: 1, px: c }, ...d.layers.slice(i + 1)] }, { li: i - 1 });
    } else {
      if (!drawLayer(g, { ...l, opacity: 1 }, d)) return notReady();
      commit(swap({ kind: "bit", name: l.name, visible: l.visible, opacity: l.opacity, px: c }));
    }
  }
  function renderLayers() {
    layerList.textContent = opRow.textContent = layerBtns.textContent = "";
    if (!s) return;
    const d = s.doc, cur = layer();
    [...d.layers.entries()].reverse().forEach(([i, l]) => {
      const row = el("div", "ptLayer" + (i === s!.li ? " sel" : "")), eye = button(l.visible ? "👁" : "–", l.visible ? "かくす" : "見せる", () => { const now = s!.doc.layers[i]; commit(swap({ ...now, visible: !now.visible }, i)); }, "eye"), name = el("span", "name", l.name);
      eye.addEventListener("click", (e) => e.stopPropagation());
      row.title = "クリックで選ぶ / ダブルクリックで名前を変える";
      row.append(eye, name, el("span", `kind ${l.kind}`, KIND[l.kind]));
      row.addEventListener("click", () => { if (!s || s.li === i) return; cancelDrag?.(); s.li = i; dropSel(); renderAll(); });
      name.addEventListener("dblclick", () => {
        const inp = el("input");
        inp.type = "text";
        inp.value = l.name;
        name.replaceWith(inp);
        inp.select();
        inp.focus();
        const end = () => { const v = inp.value.trim(); const now = s?.doc.layers[i]; if (v && now?.name === l.name && v !== l.name) commit(swap({ ...now, name: v }, i)); else renderLayers(); };
        inp.addEventListener("keydown", (e) => { if (e.isComposing) return; if (e.key === "Enter") inp.blur(); if (e.key === "Escape") { inp.value = l.name; inp.blur(); } });
        inp.addEventListener("blur", end, { once: true });
      });
      layerList.append(row);
    });
    opRow.append(range("濃さ", 0, 100, Math.round(cur.opacity * 100), "%", (v) => commit(swap({ ...layer(), opacity: v / 100 }), { tag: `op-${s!.li}` })));
    const add = (text: string, title: string, run: () => void, on: boolean) => { const b = button(text, title, run); b.disabled = !on; layerBtns.append(b); };
    add("↑ 上へ", "手前にする", () => reorder(s!.li + 1), s.li < d.layers.length - 1);
    add("↓ 下へ", "奥にする", () => reorder(s!.li - 1), s.li > 0);
    add("複製", "同じレイヤーをもう1枚作る", () => { const all = s!.doc.layers, i = s!.li + 1; s!.cssLast.clear(); commit({ ...s!.doc, layers: [...all.slice(0, i), { ...layer(), name: uniqueName(layer().name, all.map((l) => l.name)) }, ...all.slice(i)] }, { li: i }); }, d.layers.length < MAX_LAYERS);
    add("下とまとめる", "下のレイヤーと1枚にする (点になります)", () => toBit(true), s.li > 0);
    add("点に変える", "ペンや塗りつぶしを使えるようにする (図形や CSS としては直せなくなります)", () => toBit(false), cur.kind !== "bit");
    add("消す", "このレイヤーを消す", () => { dropSel(); s!.cssLast.clear(); commit({ ...s!.doc, layers: s!.doc.layers.filter((_, i) => i !== s!.li) }, { li: Math.max(0, s!.li - 1) }); }, d.layers.length > 1);
    cssBox.classList.toggle("hidden", cur.kind !== "css");
    if (cur.kind === "css") { if (cssText.value !== cur.css) cssText.value = cur.css; renderCssNote(); }
  }

  function renderAll() {
    box.classList.toggle("hidden", !s);
    empty.classList.toggle("hidden", !!s);
    if (!s) return;
    const n = layer().kind === "vec" ? (layer() as VecLayer).shapes.length : 0;
    picked = picked.filter((i) => i < n);
    for (const [t, b] of toolBtns) b.classList.toggle("on", t === tool);
    sizeText.textContent = `${s.doc.w} × ${s.doc.h}`;
    zoomText.textContent = `${Math.round(s.zoom * 100)}%`;
    stage.dataset.tool = layer().kind === "css" && tool !== "pick" ? "none" : tool;
    renderHistory();
    renderOptions();
    renderLayers();
    renderSize();
    render();
  }

  // ---------- ドラッグ ----------
  const at = (e: PointerEvent | MouseEvent): Pt => { const r = view.getBoundingClientRect(); return [(e.clientX - r.left) / s!.zoom, (e.clientY - r.top) / s!.zoom]; };
  interface Drag { move(p: Pt, e: PointerEvent): void; end(): void; }
  function beginPen(l: Bit | VecLayer, p: Pt): Drag {
    if (l.kind === "vec") {
      const pts = [p], make = (q: Pt[]): VecLayer => ({ ...l, shapes: [...l.shapes, { k: "path", pts: q, closed: false, smooth: true, fill: "", stroke: main, sw: width }] });
      live = make(pts);
      return { move: (q) => { pts.push(q); live = make(pts); }, end: () => commit(swap(make(simplify(pts, 0.8 / Math.max(1, s!.zoom))))) };
    }
    const erase = tool === "eraser", crisp = s!.crisp, { w, h } = s!.doc, line = newCanvas(w, h), g = g2(line), work = newCanvas(w, h), wg = g2(work);
    g.fillStyle = g.strokeStyle = erase ? "#000000" : solid(main);
    g.lineWidth = width;
    g.lineCap = g.lineJoin = "round";
    let last = p, midp = p;
    const dot = (q: Pt) => { g.beginPath(); g.arc(q[0], q[1], width / 2, 0, Math.PI * 2); g.fill(); };
    const show = () => {
      wg.globalCompositeOperation = "copy";
      wg.globalAlpha = 1;
      wg.drawImage(l.px, 0, 0);
      wg.globalCompositeOperation = erase ? "destination-out" : "source-over";
      wg.globalAlpha = erase ? 1 : alpha(main);
      wg.drawImage(line, 0, 0);
      live = { ...l, px: work };
    };
    if (crisp) dab(g, Math.floor(p[0]), Math.floor(p[1]), width); else dot(p);
    show();
    return {
      move: (q) => {
        if (crisp) for (const [x, y] of lineCells(Math.floor(last[0]), Math.floor(last[1]), Math.floor(q[0]), Math.floor(q[1]))) dab(g, x, y, width);
        else { const m: Pt = [(last[0] + q[0]) / 2, (last[1] + q[1]) / 2]; g.beginPath(); g.moveTo(...midp); g.quadraticCurveTo(...last, ...m); g.stroke(); midp = m; }
        last = q;
        show();
      },
      end: () => { if (!crisp) { g.beginPath(); g.moveTo(...midp); g.lineTo(...last); g.stroke(); } show(); commit(swap({ ...l, px: work })); },
    };
  }
  function beginShape(l: Bit | VecLayer, k: "line" | "rect" | "ellipse", p: Pt): Drag {
    const crisp = l.kind === "bit" && s!.crisp, style = k === "line" ? { fill: "", stroke: main, sw: width } : look();
    let made: RLayer | null = null, newShape: VShape | null = null;
    return {
      move: (q, e) => {
        let a = p, b = q;
        if (crisp) { // 点のマス目に合わせる。始めと終わりのマスの両方が入る
          a = [Math.floor(p[0]), Math.floor(p[1])];
          b = [Math.floor(q[0]), Math.floor(q[1])];
          if (k === "line") { a = [a[0] + 0.5, a[1] + 0.5]; b = [b[0] + 0.5, b[1] + 0.5]; }
          else { if (b[0] >= a[0]) b[0]++; else a[0]++; if (b[1] >= a[1]) b[1]++; else a[1]++; }
        }
        newShape = dragShape(k, a, b, e.shiftKey, style);
        made = null;
        if (newShape && l.kind === "vec") made = { ...l, shapes: [...l.shapes, newShape] };
        else if (newShape && l.kind === "bit") { const px = copyOf(l.px); if (crisp) g2(px).drawImage(crispShape(px.width, px.height, newShape), 0, 0); else drawShape(g2(px), newShape); made = { ...l, px }; }
        live = made;
      },
      end: () => { if (!made) return; if (made.kind === "vec") { tool = "select"; picked = [made.shapes.length - 1]; } commit(swap(made)); },
    };
  }
  function beginBitSelect(l: Bit, p: Pt): Drag {
    const b = bitSel?.box;
    if (b && p[0] >= b.x && p[0] < b.x + b.w && p[1] >= b.y && p[1] < b.y + b.h) {
      const old = bitSel!, parts = lift(l);
      return {
        move: (q, m) => { const [dx, dy] = snapMove(b, Math.round(q[0] - p[0]), Math.round(q[1] - p[1]), m.altKey, true), x = b.x + dx, y = b.y + dy, px = joined(parts, x, y); live = { ...l, px }; bitSel = { box: { ...b, x, y }, px, lifted: parts }; },
        end: () => { if (bitSel && (bitSel.box.x !== b.x || bitSel.box.y !== b.y)) commit(swap({ ...l, px: bitSel.px })); else bitSel = old; },
      };
    }
    bitSel = null;
    const { w, h } = s!.doc, cx = (v: number) => Math.min(w, Math.max(0, v)), cy = (v: number) => Math.min(h, Math.max(0, v));
    return {
      move: (q) => { const x0 = Math.floor(cx(Math.min(p[0], q[0]))), y0 = Math.floor(cy(Math.min(p[1], q[1]))), x1 = Math.ceil(cx(Math.max(p[0], q[0]))), y1 = Math.ceil(cy(Math.max(p[1], q[1]))); band = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; },
      end: () => { if (band && band.w > 0 && band.h > 0) bitSel = { box: band, px: l.px }; },
    };
  }
  function beginVecSelect(l: VecLayer, p: Pt, e: PointerEvent): Drag {
    const near = (q: Pt) => Math.hypot(q[0] - p[0], q[1] - p[1]) <= 9 / s!.zoom;
    const change = (f: (x: VShape, i: number) => VShape) => { live = { ...l, shapes: l.shapes.map((x, i) => (picked.includes(i) ? f(x, i) : x)) }; };
    const end = () => { if (live) commit(swap(live)); };
    const one = picked.length === 1 ? l.shapes[picked[0]] : undefined;
    if (one) {
      const h = handlesOf(one).findIndex(near);
      if (h >= 0) return { move: (q, m) => change((x) => dragHandle(x, h, q, m.shiftKey)), end };
      if (!isLine(one) && near(rotAt(one))) {
        const b = shapeBounds(one), c: Pt = one.k === "path" ? [b.x + b.w / 2, b.y + b.h / 2] : [one.cx, one.cy], from = Math.atan2(p[1] - c[1], p[0] - c[0]), base = one.k === "path" ? 0 : one.rot;
        return { move: (q, m) => { let r = Math.atan2(q[1] - c[1], q[0] - c[0]) - from; if (m.shiftKey) r = Math.round((base + r) / (Math.PI / 12)) * (Math.PI / 12) - base; change((x) => transformShape(x, matRotate(r, ...c))); }, end };
      }
    }
    const i = l.shapes.map((x) => hitShape(x, p, 4 / s!.zoom)).lastIndexOf(true);
    if (i >= 0) {
      if (e.shiftKey) picked = picked.includes(i) ? picked.filter((x) => x !== i) : [...picked, i];
      else if (!picked.includes(i)) picked = [i];
      // 選んだ図形の色と太さを、上の欄に出す
      const x = l.shapes[i];
      if (x.k === "path" && !x.closed) main = x.stroke || main; else { main = x.fill; edge = x.stroke; }
      width = Math.min(64, Math.max(1, Math.round(x.sw)));
      const b = picked.length ? union(l) : null;
      return { move: (q, m) => { if (b && (Math.hypot(q[0] - p[0], q[1] - p[1]) * s!.zoom > 2 || live)) { const d = snapMove(b, q[0] - p[0], q[1] - p[1], m.altKey, false); change((y) => transformShape(y, matMove(...d))); } }, end };
    }
    if (!e.shiftKey) picked = [];
    return {
      move: (q) => { band = boundsOf([p, q]); },
      end: () => { if (!band) return; const a = band; picked = [...new Set([...picked, ...l.shapes.flatMap((x, k) => { const b = shapeBounds(x); return b.x + b.w >= a.x && b.x <= a.x + a.w && b.y + b.h >= a.y && b.y <= a.y + a.h ? [k] : []; })])]; },
    };
  }
  function begin(p: Pt, e: PointerEvent): Drag | null {
    const l = layer(), { w, h } = s!.doc, inside = p[0] >= 0 && p[1] >= 0 && p[0] < w && p[1] < h;
    if (tool === "pick") {
      const take = (q: Pt) => { if (q[0] < 0 || q[1] < 0 || q[0] >= w || q[1] >= h) return; const c = g2(view).getImageData(Math.floor(q[0]), Math.floor(q[1]), 1, 1).data; if (!c[3]) return opt.status("そこは透明です"); main = toColor(c[0], c[1], c[2], c[3]); opt.status(`色を取りました: ${main.slice(0, 7)}`); };
      take(p);
      return { move: take, end: () => setTool(l.kind === "css" ? "pick" : "pen") };
    }
    if (l.kind === "css") { opt.status("CSS のレイヤーには描けません。「点」か「図形」のレイヤーを選ぶか、「＋ 点」で足してください"); return null; }
    if (!l.visible) { opt.status("かくしているレイヤーです。👁 を押して見せてから描いてください"); return null; }
    if (tool === "select") return l.kind === "bit" ? beginBitSelect(l, p) : beginVecSelect(l, p, e);
    if (tool === "eraser" && l.kind === "vec") {
      let left = l.shapes;
      const rub = (q: Pt) => { const i = left.map((x) => hitShape(x, q, 3 / s!.zoom)).lastIndexOf(true); if (i >= 0) { left = left.filter((_, k) => k !== i); live = { ...l, shapes: left }; } };
      rub(p);
      return { move: rub, end: () => { if (left !== l.shapes) commit(swap({ ...l, shapes: left })); } };
    }
    if (tool === "fill") {
      if (l.kind === "vec") {
        const i = l.shapes.map((x) => hitShape(x, p, 4 / s!.zoom)).lastIndexOf(true);
        if (i < 0) opt.status("図形の上をクリックしてください");
        else commit(swap({ ...l, shapes: l.shapes.map((x, k) => (k !== i ? x : x.k === "path" && !x.closed ? { ...x, stroke: main || x.stroke } : { ...x, fill: main })) }));
      } else if (inside) {
        const px = copyOf(l.px), d = g2(px).getImageData(0, 0, w, h);
        if (floodFill(d.data, w, h, Math.floor(p[0]), Math.floor(p[1]), parseColor(main), tol)) { g2(px).putImageData(d, 0, 0); commit(swap({ ...l, px })); }
      }
      return null;
    }
    if (tool === "rect" || tool === "ellipse") {
      if (!main && !edge) { opt.status("中の色も枠の色も「なし」です。どちらかの色を選んでください"); return null; }
      return beginShape(l, tool, p);
    }
    if (!main && tool !== "eraser") { main = "#000000ff"; renderOptions(); }
    return tool === "line" ? beginShape(l, "line", p) : beginPen(l, p);
  }
  stage.addEventListener("pointerdown", (e) => {
    if (!s || cancelDrag) return;
    const r = stage.getBoundingClientRect();
    if (e.clientX > r.left + stage.clientWidth || e.clientY > r.top + stage.clientHeight) return; // スクロールバー
    (document.activeElement as HTMLElement | null)?.blur?.();
    e.preventDefault();
    let d: Drag | null;
    const keep = { bitSel, picked }, mine = s;
    if (e.button === 1) { // まん中のボタン: 見る場所を動かす
      const from = { x: e.clientX + stage.scrollLeft, y: e.clientY + stage.scrollTop };
      d = { move: (_, m) => { stage.scrollLeft = from.x - m.clientX; stage.scrollTop = from.y - m.clientY; }, end: () => {} };
    } else if (e.button === 0) d = begin(at(e), e);
    else return;
    if (!d) { renderAll(); return; }
    stage.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => { if (m.pointerId !== e.pointerId) return; const all = m.getCoalescedEvents?.() ?? []; for (const q of all.length && tool !== "select" ? all : [m]) d!.move(at(q), m); render(); };
    const stop = (ok: boolean) => {
      stage.removeEventListener("pointermove", move);
      stage.removeEventListener("pointerup", up);
      stage.removeEventListener("pointercancel", off);
      cancelDrag = null;
      if (ok && s === mine) d!.end(); else ({ bitSel, picked } = keep);
      live = null;
      band = null;
      guide = { x: false, y: false };
      renderAll();
    };
    const up = (m: PointerEvent) => { if (m.pointerId === e.pointerId) stop(true); }, off = () => stop(false);
    cancelDrag = off;
    stage.addEventListener("pointermove", move);
    stage.addEventListener("pointerup", up);
    stage.addEventListener("pointercancel", off);
    render();
  });
  stage.addEventListener("wheel", (e) => { if (!s || !(e.ctrlKey || e.metaKey)) return; e.preventDefault(); setZoom(s.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2), { x: e.clientX, y: e.clientY }); }, { passive: false });

  // ---------- キー ----------
  // costumes を開いている間は、見えていないブロックのほうにキーを届かせない
  window.addEventListener("keydown", (e) => {
    if (!opt.active()) return;
    const t = e.target as HTMLInputElement, tag = t.tagName, mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
    if (tag === "TEXTAREA" || tag === "SELECT" || (tag === "INPUT" && !["range", "color", "checkbox"].includes(t.type))) return;
    const on = (run?: () => void) => { e.preventDefault(); e.stopPropagation(); if (run && s) run(); };
    if (cancelDrag) { if (e.key === "Escape") on(cancelDrag); else if (mod || e.key === "Delete") on(); return; }
    if (mod && key === "z") return on(e.shiftKey ? redo : undo);
    if (mod && key === "y") return on(redo);
    if (mod && key === "c") return on(copySel);
    if (mod && key === "x") return on(() => { copySel(); deleteSel(); });
    if (mod && key === "v") return on(paste);
    if (mod && key === "a") return on(selectAll);
    if (mod && key === "0") return on(fit);
    if (mod && ["d", "/", "+", "=", ";", "-"].includes(key)) return on(key === "d" || key === "/" ? undefined : () => setZoom(s!.zoom * (key === "-" ? 1 / 1.5 : 1.5)));
    if (mod || e.altKey) return;
    if (e.key === "Delete" || e.key === "Backspace") return on(deleteSel);
    if (e.key === "Escape") return on(() => { dropSel(); sizeBox.classList.add("hidden"); renderAll(); });
    const arrow = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, Pt>)[e.key];
    if (arrow) { if (tag !== "INPUT") on(() => nudge(arrow[0] * (e.shiftKey ? 10 : 1), arrow[1] * (e.shiftKey ? 10 : 1))); return; }
    if (key === "c" && tool === "select") return on(() => center(true, true));
    const hot = TOOLS.find((x) => x[3].toLowerCase() === key);
    if (hot) return on(() => setTool(hot[0]));
    if (e.key === "F2" || e.key === "Enter") e.stopPropagation();
  }, true);

  // ---------- 開く ----------
  async function open(c: PaintItem | null) {
    if (c && c === wanted && (s?.c === c || !sessions.has(c))) { if (s?.c === c && s.doc) return; }
    wanted = c;
    cancelDrag?.();
    dropSel();
    sizeBox.classList.add("hidden");
    if (!c) { s = null; empty.textContent = "「＋ 新しく描く」で白紙から描くか、「＋ 画像を追加」で PNG / JPG などを入れてください。"; renderAll(); return; }
    let x = sessions.get(c);
    if (!x) {
      s = null;
      empty.textContent = "開いています…";
      renderAll();
      try {
        const bit = async (url: string, w?: number, h?: number) => { const i = await loadImage(url), px = newCanvas(w ?? (i.naturalWidth || 100), h ?? (i.naturalHeight || 100)); if (px.width > MAX_SIZE || px.height > MAX_SIZE) throw new Error(`大きすぎて編集できません (${MAX_SIZE} × ${MAX_SIZE} まで)`); g2(px).drawImage(i, 0, 0); return px; };
        const p = c.pic;
        const doc: Doc = p
          ? { w: p.w, h: p.h, layers: await Promise.all(p.layers.map(async (l): Promise<RLayer> => (l.kind === "bit" ? { kind: "bit", name: l.name, visible: l.visible, opacity: l.opacity, px: await bit(l.data, p.w, p.h) } : l))) }
          : await bit(c.dataUrl).then((px): Doc => ({ w: px.width, h: px.height, layers: [{ kind: "bit", name: "点", visible: true, opacity: 1, px }] }));
        x = { c, doc, li: doc.layers.length - 1, past: [], next: [], tag: "", tagAt: 0, crisp: Math.max(doc.w, doc.h) <= 64, zoom: 0, cssLast: new Map() };
        sessions.set(c, x);
      } catch (e) {
        if (wanted === c) { empty.textContent = `この画像は編集できません: ${(e as Error).message}`; wanted = null; }
        return;
      }
      if (wanted !== c) return; // 開いている間に、別の画像が選ばれた
    }
    s = x;
    if (x.zoom) renderAll(); else fit();
  }
  return { open, flush, forget(c: PaintItem) { const x = sessions.get(c); if (x) { clearTimeout(timers.get(x)); timers.delete(x); dirty.delete(x); sessions.delete(c); } } };
}
