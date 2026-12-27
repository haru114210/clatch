// 作業場のコメント (付せん) の表示と操作。位置の計算は core/notes.ts
import { blockById, eachBlock, freshId } from "../core/edit.ts";
import type { Workspace } from "../core/edit.ts";
import type { Blk, Note } from "../core/model.ts";
import { NOTE_BAR, NOTE_MIN, noteBoxes, noteOf, setNoteOf } from "../core/notes.ts";
import type { NoteBox } from "../core/notes.ts";
import type { Hit } from "../core/scene.ts";

interface Deps {
  root: HTMLElement; // 置き場。拡大縮小とスクロールは、ここに任せる
  ws(): Workspace;
  hits(): Hit[];
  held(): { stack: Blk[]; hits: Hit[]; pos: { x: number; y: number } } | null; // つかんでいるブロック
  zoom(): number;
  edited(): boolean; // 最後の履歴から変わったか
  commit(): void;
  changed(): void;
  closeEditor(): void;
  menu(x: number, y: number, items: [string, () => void][]): void;
  status(s: string): void;
}
interface Els { el: HTMLElement; title: HTMLElement; fold: HTMLElement; text: HTMLTextAreaElement; box: NoteBox }

export function createNotes(d: Deps) {
  const NS = "http://www.w3.org/2000/svg";
  const lines = document.createElementNS(NS, "svg");
  lines.setAttribute("class", "stickyLines");
  const layer = document.createElement("div");
  layer.className = "stickies";
  d.root.append(lines, layer);
  const shown = new Map<string, Els>(); // 書いている途中で作り直さないように、同じものを使い続ける
  let front = 1;

  const boxes = (): NoteBox[] => {
    const out = noteBoxes(d.ws(), d.hits()), h = d.held();
    if (h) out.push(...noteBoxes({ scripts: [{ id: "held", ...h.pos, blocks: h.stack }] }, h.hits.map((q) => ({ ...q, x: q.x + h.pos.x, y: q.y + h.pos.y }))));
    return out;
  };
  const current = (key: string): Note | undefined => {
    const free = d.ws().notes?.find((n) => n.id === key), b = free ? undefined : blockById(d.ws(), key);
    return free ?? (b && noteOf(b));
  };
  function patch(key: string, p: Partial<Note>) {
    const ws = d.ws(), at = ws.notes?.findIndex((n) => n.id === key) ?? -1;
    if (at >= 0) { ws.notes![at] = { ...ws.notes![at], ...p }; return; }
    const b = blockById(ws, key), n = b && noteOf(b);
    if (n) setNoteOf(b, { ...n, ...p });
  }
  function toggle(key: string) {
    const n = current(key);
    if (!n) return;
    const { folded, ...rest } = n;
    drop(key);
    put(key, folded ? rest : { ...rest, folded: true });
    d.commit();
  }
  function drop(key: string) {
    const ws = d.ws(), b = blockById(ws, key);
    if (ws.notes?.some((n) => n.id === key)) ws.notes = ws.notes.filter((n) => n.id !== key);
    else if (b) setNoteOf(b, undefined);
  }
  function put(key: string, n: Note) {
    const ws = d.ws(), b = blockById(ws, key);
    if (b) setNoteOf(b, n); else (ws.notes ??= []).push({ ...n, id: key });
  }
  function remove(key: string) {
    drop(key);
    d.commit();
    d.status("コメントを削除しました (Ctrl+Z で戻せます)");
  }
  const focus = (key: string) => shown.get(key)?.text.focus();
  function add(x: number, y: number, from?: Note) {
    const key = freshId(d.ws(), "n");
    put(key, { w: 200, h: 150, text: "", ...from, x: Math.round(x), y: Math.round(y) });
    d.commit();
    focus(key);
  }
  function attach(id: string) {
    const b = blockById(d.ws(), id);
    if (!b) return;
    if (!noteOf(b)) { setNoteOf(b, { x: 40, y: 0, w: 200, h: 150, text: "" }); d.commit(); }
    focus(id);
  }

  // 帯をつかんで動かす・角をつかんで大きさを変える
  function grip(handle: HTMLElement, key: string, move: (s: NoteBox, dx: number, dy: number) => Partial<Note>) {
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const start = shown.get(key)!.box, sx = e.clientX, sy = e.clientY;
      let moved = false;
      const onMove = (m: PointerEvent) => {
        if (!moved && Math.hypot(m.clientX - sx, m.clientY - sy) < 3) return;
        moved = true;
        patch(key, move(start, (m.clientX - sx) / d.zoom(), (m.clientY - sy) / d.zoom()));
        render();
      };
      const onEnd = () => {
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onEnd);
        handle.removeEventListener("pointercancel", onEnd);
        if (moved) d.commit();
      };
      handle.setPointerCapture(e.pointerId);
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onEnd);
      handle.addEventListener("pointercancel", onEnd);
    });
  }

  function make(box: NoteBox): Els {
    const key = box.key;
    const mk = <T extends keyof HTMLElementTagNameMap>(tag: T, cls: string) => { const e = document.createElement(tag); e.className = cls; return e; };
    const el = mk("div", "sticky"), bar = mk("div", "stickyBar"), fold = mk("button", "stickyBtn"), title = mk("span", "stickyTitle"), del = mk("button", "stickyBtn"), text = mk("textarea", "stickyText"), size = mk("div", "stickySize");
    del.textContent = "✕";
    del.title = "コメントを削除";
    text.placeholder = "コメントを書く";
    text.spellcheck = false;
    for (const b of [fold, del]) b.addEventListener("pointerdown", (e) => e.stopPropagation()); // 押しても、動かし始めない
    fold.addEventListener("click", () => toggle(key));
    del.addEventListener("click", () => remove(key));
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return; // 中ボタンは、置き場を動かす
      e.stopPropagation();
      d.closeEditor();
      el.style.zIndex = String(++front);
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const n = current(key), at = shown.get(key)?.box;
      if (!n || !at) return;
      d.menu(e.clientX, e.clientY, [
        [n.folded ? "開く" : "折りたたむ", () => toggle(key)],
        ["複製", () => add(at.x + 24, at.y + 24, { x: 0, y: 0, w: n.w, h: n.h, text: n.text })],
        ["コメントを削除", () => remove(key)],
      ]);
    });
    text.addEventListener("input", () => { patch(key, { text: text.value }); d.changed(); });
    text.addEventListener("blur", () => { if (d.edited()) d.commit(); }); // 書き終わったら、1回分として元に戻せるようにする
    text.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); text.blur(); } });
    grip(bar, key, (s, dx, dy) => ({ x: Math.round(s.note.x + dx), y: Math.round(s.note.y + dy) }));
    grip(size, key, (s, dx, dy) => ({ w: Math.round(Math.max(NOTE_MIN.w, s.note.w + dx)), h: Math.round(Math.max(NOTE_MIN.h, s.note.h + dy)) }));
    bar.append(fold, title, del);
    el.append(bar, text, size);
    layer.append(el);
    return { el, title, fold, text, box };
  }

  function render() {
    const list = boxes(), keys = new Set(list.map((b) => b.key));
    for (const [k, v] of shown) if (!keys.has(k)) { shown.delete(k); v.el.remove(); }
    lines.textContent = "";
    for (const b of list) {
      let v = shown.get(b.key);
      if (!v) shown.set(b.key, v = make(b));
      v.box = b;
      const { note } = b, st = v.el.style;
      v.el.className = note.folded ? "sticky folded" : "sticky";
      st.left = `${b.x}px`; st.top = `${b.y}px`; st.width = `${b.w}px`; st.height = `${b.h}px`;
      v.fold.textContent = note.folded ? "▸" : "▾";
      v.fold.title = note.folded ? "開く" : "折りたたむ";
      v.title.textContent = note.folded ? note.text.trim().split("\n")[0] || "コメント" : "";
      if (v.text.value !== note.text) v.text.value = note.text;
      if (b.from) {
        const p = document.createElementNS(NS, "path");
        p.setAttribute("d", `M ${b.from.x} ${b.from.y} L ${b.x + b.w / 2 < b.from.x ? b.x + b.w : b.x} ${b.y + NOTE_BAR / 2}`);
        lines.append(p);
      }
    }
  }
  // 書いている途中で、ほかの所を押したとき (ブロックを押しても、欄から出たことにならないので)
  document.addEventListener("pointerdown", (e) => {
    const t = document.activeElement as HTMLElement | null;
    if (t?.className === "stickyText" && t !== e.target) t.blur();
  }, true);

  const has = (stack: Blk[]) => { let n = false; eachBlock(stack, (b) => { n ||= !!noteOf(b); }); return n; };
  return { render, boxes, add, attach, remove, has };
}
