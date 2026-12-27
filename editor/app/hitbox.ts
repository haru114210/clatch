// ヒットボックスを作る窓。画像の上をドラッグして、四角と円をグループごとに置く
import { contains, handlesOf, moveShape, normShape, resizeShape, shapeFromDrag } from "../core/hitbox.ts";
import type { HitGroup, HitShapeItem } from "../core/hitbox.ts";
import { uniqueName } from "../core/edit.ts";

const COLORS = ["#e11d48", "#2563eb", "#16a34a", "#d97706", "#9333ea", "#0891b2", "#db2777", "#65a30d"];
const NS = "http://www.w3.org/2000/svg";
type Tool = "rect" | "circle" | "pick";

export function openHitEditor(dlg: HTMLElement, title: string, dataUrl: string, groups: HitGroup[], onChange: (g: HitGroup[]) => void) {
  let data: HitGroup[] = structuredClone(groups);
  if (!data.length) data.push({ name: "体", shapes: [] });
  let gi = 0, si = -1; // 選んでいるグループと形
  let tool: Tool = "rect";
  let undo: string[] = [], redo: string[] = [];
  let imgW = 0, imgH = 0, unit = 1; // unit: 画面の 1px が画像の何ピクセルか
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const button = (text: string, run: () => void, cls = "") => { const b = el("button", cls, text); b.addEventListener("click", run); return b; };
  const mark = () => { undo.push(JSON.stringify(data)); redo = []; };
  const commit = () => { onChange(structuredClone(data)); render(); };
  // 欄に入力したとき: 次に押したボタンが作り直されて消えないよう、窓は作り直さない
  const commitField = () => { onChange(structuredClone(data)); undoBtn.disabled = false; redoBtn.disabled = true; renderShapes(); };
  const step = (from: string[], to: string[]) => {
    const s = from.pop();
    if (!s) return;
    to.push(JSON.stringify(data));
    data = JSON.parse(s);
    gi = Math.min(gi, data.length - 1);
    si = -1;
    commit();
  };
  const sel = (): HitShapeItem | undefined => data[gi]?.shapes[si];
  const close = () => { window.removeEventListener("keydown", onKey, true); dlg.classList.add("hidden"); dlg.textContent = ""; };
  const removeShape = () => { if (!sel()) return; mark(); data[gi].shapes.splice(si, 1); si = -1; commit(); };

  const box = el("div", "dlg hitDlg");
  let undoBtn = el("button"), redoBtn = el("button");
  const tools = el("div", "hitTools"), stage = el("div", "hitStage"), side = el("div", "hitSide"), hint = el("p", "note"), body = el("div", "hitBody"), btns = el("div", "btns");
  const svg = document.createElementNS(NS, "svg");
  stage.append(svg);
  body.append(stage, side);
  btns.append(button("閉じる", close, "primary"));
  box.append(el("h3", "", `「${title}」のヒットボックス`), tools, body, hint, btns);
  dlg.textContent = "";
  dlg.classList.remove("hidden");
  dlg.append(box);

  function render() {
    tools.textContent = "";
    for (const [t, label] of [["rect", "▭ 四角をかく"], ["circle", "◯ 円をかく"], ["pick", "↖ 選ぶ・動かす"]] as [Tool, string][])
      tools.append(button(label, () => { tool = t; render(); }, tool === t ? "on" : ""));
    tools.append(el("span", "grow"));
    undoBtn = button("元に戻す", () => step(undo, redo));
    redoBtn = button("やり直す", () => step(redo, undo));
    undoBtn.disabled = !undo.length;
    redoBtn.disabled = !redo.length;
    tools.append(undoBtn, redoBtn);
    hint.textContent = tool === "rect" ? "画像の上を、角から角へドラッグします。" : tool === "circle" ? "円の中心から外へドラッグします。" : "形をドラッグで動かします。Delete で消せます。";
    renderSide();
    renderShapes();
  }

  function renderSide() {
    side.textContent = "";
    side.append(el("h4", "", "グループ"));
    data.forEach((g, i) => {
      const row = el("div", "hitGroup" + (i === gi ? " sel" : ""));
      const dot = el("span", "dot");
      dot.style.background = COLORS[i % COLORS.length];
      const inp = el("input");
      inp.type = "text";
      inp.value = g.name;
      inp.title = "ブロックで使うグループの名前";
      inp.addEventListener("change", () => {
        const want = inp.value.trim();
        if (!want || want === g.name) { inp.value = g.name; return; }
        mark();
        g.name = uniqueName(want, data.filter((x) => x !== g).map((x) => x.name));
        inp.value = g.name;
        commitField();
      });
      row.addEventListener("pointerdown", () => { if (gi === i) return; gi = i; si = -1; for (const [k, r] of [...side.querySelectorAll(".hitGroup")].entries()) r.classList.toggle("sel", k === i); renderShapes(); renderNums(); });
      const del = button("×", () => {
        mark();
        data.splice(i, 1);
        if (!data.length) data.push({ name: "体", shapes: [] });
        gi = Math.min(gi, data.length - 1);
        si = -1;
        commit();
      });
      del.title = "グループを消す";
      row.append(dot, inp, el("span", "count", `${g.shapes.length}個`), del);
      side.append(row);
    });
    side.append(button("+ グループを追加", () => { mark(); data.push({ name: uniqueName("グループ", data.map((x) => x.name)), shapes: [] }); gi = data.length - 1; si = -1; commit(); }));
    side.append(nums);
    renderNums();
  }

  const nums = el("div", "hitNums");
  function renderNums() {
    nums.textContent = "";
    const s = sel();
    if (!s) return;
    nums.append(el("h4", "", s.k === "circle" ? "選んだ円" : "選んだ四角"));
    const fields: [string, string][] = s.k === "circle" ? [["x", "中心 x"], ["y", "中心 y"], ["r", "半径"]] : [["x", "左 x"], ["y", "上 y"], ["w", "幅"], ["h", "高さ"]];
    for (const [k, label] of fields) {
      const l = el("label", "", label), inp = el("input");
      inp.type = "number";
      inp.step = "0.5";
      inp.value = String((s as any)[k]);
      inp.addEventListener("change", () => {
        const now = sel();
        if (!now || now.k !== s.k) return;
        if (inp.value.trim() === "") { inp.value = String((now as any)[k]); return; }
        mark();
        const next = normShape({ ...now, [k]: Number(inp.value) } as HitShapeItem);
        data[gi].shapes[si] = next;
        inp.value = String((next as any)[k]);
        commitField();
      });
      l.append(inp);
      nums.append(l);
    }
    nums.append(button("この形を消す", removeShape));
  }

  const shapeEl = (s: HitShapeItem, color: string, strong: boolean) => {
    const e = document.createElementNS(NS, s.k === "circle" ? "circle" : "rect");
    const at: Record<string, number> = s.k === "circle" ? { cx: s.x, cy: s.y, r: s.r } : { x: s.x, y: s.y, width: s.w, height: s.h };
    for (const [k, v] of Object.entries(at)) e.setAttribute(k, String(v));
    e.setAttribute("fill", color);
    e.setAttribute("fill-opacity", strong ? "0.35" : "0.18");
    e.setAttribute("stroke", color);
    e.setAttribute("stroke-width", strong ? "2.5" : "1.5");
    e.setAttribute("vector-effect", "non-scaling-stroke");
    return e;
  };
  const layer = document.createElementNS(NS, "g");
  function renderShapes() {
    layer.textContent = "";
    data.forEach((g, i) => g.shapes.forEach((s, j) => layer.append(shapeEl(s, COLORS[i % COLORS.length], i === gi && j === si))));
    const s = sel();
    if (s) for (const [x, y] of handlesOf(s)) {
      const h = document.createElementNS(NS, "rect"), z = 9 * unit;
      for (const [k, v] of Object.entries({ x: x - z / 2, y: y - z / 2, width: z, height: z, fill: "#fff", stroke: COLORS[gi % COLORS.length], "stroke-width": 2, "vector-effect": "non-scaling-stroke" })) h.setAttribute(k, String(v));
      layer.append(h);
    }
  }

  const at = (e: PointerEvent): [number, number] => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM()!.inverse());
    return [p.x, p.y];
  };
  svg.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !imgW) return;
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.(); // 入力中の欄を先に決定する
    const [x0, y0] = at(e);
    const before = JSON.stringify(data);
    let live: ((x: number, y: number) => void) | null = null;
    const cur = sel();
    const handle = cur ? handlesOf(cur).findIndex(([x, y]) => Math.abs(x - x0) <= 8 * unit && Math.abs(y - y0) <= 8 * unit) : -1;
    if (cur && handle >= 0) live = (x, y) => { data[gi].shapes[si] = resizeShape(cur, handle, x, y); };
    else if (tool === "pick") {
      // 上にある形から探す。重なっているときは、選んでいるグループを先に見る
      const order = [gi, ...data.map((_, i) => i).filter((i) => i !== gi).reverse()];
      const g = order.find((i) => data[i].shapes.some((s) => contains(s, x0, y0)));
      si = -1;
      if (g !== undefined) {
        gi = g;
        si = data[g].shapes.map((s) => contains(s, x0, y0)).lastIndexOf(true);
        const orig = sel()!;
        live = (x, y) => { data[gi].shapes[si] = moveShape(orig, x - x0, y - y0); };
      }
      render();
    } else {
      const k = tool, list = data[gi].shapes, base = list.length;
      si = -1;
      live = (x, y) => { const s = shapeFromDrag(k, x0, y0, x, y); list.length = base; if (s) list.push(s); si = s ? base : -1; };
    }
    if (!live) return;
    svg.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => { live!(...at(m)); renderShapes(); renderNums(); };
    const end = (m: PointerEvent) => {
      svg.removeEventListener("pointermove", move);
      svg.removeEventListener("pointerup", end);
      svg.removeEventListener("pointercancel", end);
      if (m.type === "pointercancel") { data = JSON.parse(before); si = -1; }
      if (JSON.stringify(data) !== before) { undo.push(before); redo = []; commit(); } else render();
    };
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
  });

  // 窓が開いている間のキー。後ろのブロックには届かせない
  function onKey(e: KeyboardEvent) {
    if (dlg.classList.contains("hidden")) { window.removeEventListener("keydown", onKey, true); return; }
    const typing = (e.target as HTMLElement).tagName === "INPUT", key = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); (document.activeElement as HTMLElement | null)?.blur?.(); close(); return; }
    if (typing) { if (e.key === "Enter" && !e.isComposing) (e.target as HTMLElement).blur(); if (!mod || key === "z" || key === "y") e.stopPropagation(); return; }
    if (mod && (key === "z" || key === "y")) { e.preventDefault(); e.stopPropagation(); if (key === "y" || e.shiftKey) step(redo, undo); else step(undo, redo); return; }
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); e.stopPropagation(); removeShape(); }
  }
  window.addEventListener("keydown", onKey, true);

  const img = el("img");
  img.onload = () => {
    imgW = img.naturalWidth || 100;
    imgH = img.naturalHeight || 100;
    const pad = Math.max(1, Math.max(imgW, imgH) * 0.12), W = imgW + pad * 2, H = imgH + pad * 2; // 画像の外にも少しはみ出して置ける
    const scale = Math.min(520 / W, Math.max(240, Math.min(440, window.innerHeight - 330)) / H);
    unit = 1 / scale;
    svg.setAttribute("viewBox", `${-pad} ${-pad} ${W} ${H}`);
    svg.setAttribute("width", String(W * scale));
    svg.setAttribute("height", String(H * scale));
    const pic = document.createElementNS(NS, "image");
    for (const [k, v] of Object.entries({ href: dataUrl, x: 0, y: 0, width: imgW, height: imgH })) pic.setAttribute(k, String(v));
    if (scale > 2) pic.style.imageRendering = "pixelated";
    const frame = document.createElementNS(NS, "rect");
    for (const [k, v] of Object.entries({ x: 0, y: 0, width: imgW, height: imgH, fill: "none", stroke: "#94a3b8", "stroke-dasharray": "4 4", "vector-effect": "non-scaling-stroke" })) frame.setAttribute(k, String(v));
    svg.append(pic, frame, layer);
    render();
  };
  img.src = dataUrl;
  render();
}
