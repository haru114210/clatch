// codes タブの入力欄の道具: 字下げ・コメント・検索・エラーの行の印。計算は editor/core/textedit.ts。
import { closeBrace, findAll, indent, lineRange, newline, toggleComment } from "../core/textedit.ts";
import type { TextEdit } from "../core/textedit.ts";

const $ = (id: string) => document.getElementById(id)!;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export interface CodeTools {
  refresh(): void; // 文字が変わったとき・タブを変えたとき
  openFind(): void;
  goto(line: number): void;
  setErrors(lines: Map<number, string>): void;
}

export function createCodeTools(): CodeTools {
  const ta = $("codesText") as unknown as HTMLTextAreaElement, find = $("codesFindInput") as unknown as HTMLInputElement;
  let hits: number[] = [], at = -1; // 検索で見つかった場所と、今の番号
  let errs = new Map<number, string>(), shown = "";
  const isOpen = () => !$("codesFind").classList.contains("hidden");

  // 元に戻す (Ctrl+Z) が効くように、打ったのと同じ形で書きかえる
  function apply(e: TextEdit) {
    if (ta.value.slice(e.from, e.to) === e.text) { ta.setSelectionRange(e.selStart, e.selEnd); return; } // 変わらない (何も選ばずに delete すると、前の文字が消える)
    ta.setSelectionRange(e.from, e.to);
    const ok = typeof document.execCommand === "function" && document.execCommand(e.text ? "insertText" : "delete", false, e.text);
    if (!ok) { ta.value = ta.value.slice(0, e.from) + e.text + ta.value.slice(e.to); ta.dispatchEvent(new Event("input")); }
    ta.setSelectionRange(e.selStart, e.selEnd);
  }
  ta.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape" && isOpen()) { closeFind(); e.stopPropagation(); return; }
    if (ta.readOnly) return;
    const s = ta.value, a = ta.selectionStart, b = ta.selectionEnd, mod = e.ctrlKey || e.metaKey;
    const edit = e.key === "Tab" && !mod ? indent(s, a, b, e.shiftKey)
      : e.key === "Enter" && !mod && !e.shiftKey ? newline(s, a, b)
      : e.key === "}" ? closeBrace(s, a, b)
      : e.key === "/" && mod ? toggleComment(s, a, b) : null;
    if (!edit) return;
    e.preventDefault();
    e.stopPropagation();
    apply(edit);
  });

  // 日本語の変換中は、入力欄の文字をそのまま見せる (透明のままだと、変換中の文字や下線が見えない)
  ta.addEventListener("compositionstart", () => $("codesArea").classList.add("composing"));
  ta.addEventListener("compositionend", () => $("codesArea").classList.remove("composing"));

  // 見えている文字の後ろに、検索で見つかった所とエラーの行の色を敷く
  function paintMarks() {
    const s = ta.value, n = find.value.length;
    let html = "";
    if (isOpen() && hits.length) {
      let p = 0;
      hits.forEach((h, i) => { if (h < p) return; html += `${esc(s.slice(p, h))}<mark${i === at ? ' class="cur"' : ""}>${esc(s.slice(h, h + n))}</mark>`; p = h + n; });
      html += esc(s.slice(p));
    }
    for (const [line, msg] of errs) html += `<div class="errLine" style="top:calc(10px + ${(line - 1) * 1.55}em)" title="${esc(msg).replace(/"/g, "&quot;")}"></div>`;
    if (html !== shown) { shown = html; $("codesMark").innerHTML = html; }
  }
  function count() { $("codesFindCount").textContent = !find.value ? "" : hits.length ? `${at + 1} / ${hits.length}` : "見つかりません"; }
  function search(from: number) {
    hits = findAll(ta.value, find.value);
    at = hits.findIndex((h) => h >= from);
    if (at < 0 && hits.length) at = 0;
    if (at >= 0) show(hits[at], find.value.length);
    paintMarks();
    count();
  }
  function step(d: 1 | -1) {
    if (!hits.length) return;
    at = (at + d + hits.length) % hits.length;
    show(hits[at], find.value.length);
    paintMarks();
    count();
  }
  // その場所を選んで、見える所までスクロールする
  function show(pos: number, len: number) {
    const before = ta.value.slice(0, pos), line = before.split("\n").length - 1, h = parseFloat(ta.style.fontSize || "13") * 1.55;
    ta.setSelectionRange(pos, pos + len);
    const y = 10 + line * h;
    if (y < ta.scrollTop + 60 || y > ta.scrollTop + ta.clientHeight - 60) ta.scrollTop = Math.max(0, y - ta.clientHeight / 2);
    const x = (pos - before.lastIndexOf("\n")) * h * 0.36; // だいたいの横の位置
    if (x < ta.scrollLeft || x > ta.scrollLeft + ta.clientWidth - 80) ta.scrollLeft = Math.max(0, x - ta.clientWidth / 2);
  }
  function openFind() {
    const word = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    if (word && !word.includes("\n")) find.value = word;
    $("codesFind").classList.remove("hidden");
    find.focus();
    find.select();
    search(ta.selectionStart);
  }
  function closeFind() {
    $("codesFind").classList.add("hidden");
    paintMarks();
    ta.focus();
  }
  find.addEventListener("input", () => search(hits[at] ?? ta.selectionStart));
  find.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
    else if (e.key === "Escape") { closeFind(); e.stopPropagation(); }
  });
  $("codesFindNext").addEventListener("click", () => step(1));
  $("codesFindPrev").addEventListener("click", () => step(-1));
  $("codesFindClose").addEventListener("click", closeFind);
  $("btnFindCode").addEventListener("click", () => (isOpen() ? closeFind() : openFind()));
  $("btnCopyCode").addEventListener("click", () => {
    const b = $("btnCopyCode"), done = (t: string) => { b.textContent = t; setTimeout(() => { b.textContent = "全部コピー"; }, 1500); };
    navigator.clipboard.writeText(ta.value).then(() => done("コピーしました"), () => done("コピーできませんでした"));
  });

  return {
    refresh() {
      if (isOpen()) { hits = findAll(ta.value, find.value); at = hits.length ? Math.max(0, Math.min(at, hits.length - 1)) : -1; count(); }
      paintMarks();
    },
    openFind,
    goto(line) { const r = lineRange(ta.value, line); ta.focus(); show(r.from, r.to - r.from); ta.scrollLeft = 0; },
    setErrors(lines) { errs = lines; paintMarks(); },
  };
}
