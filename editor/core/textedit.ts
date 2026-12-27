// codes タブの入力欄の、字下げ・コメント・検索の計算。画面には依存しない。
// 変える場所は { from, to, text } (from から to までを text に置きかえる) と、そのあとの選択範囲で返す

export interface TextEdit { from: number; to: number; text: string; selStart: number; selEnd: number }
const TAB = "  ";
const lineStart = (s: string, at: number) => s.lastIndexOf("\n", at - 1) + 1;
const lineEnd = (s: string, at: number) => { const i = s.indexOf("\n", at); return i < 0 ? s.length : i; };

// 選んだ行をまとめて変える。最後の行の先頭で選択が終わっているときは、その行は入れない
function editLines(s: string, a: number, b: number, f: (lines: string[]) => string[]): TextEdit {
  const from = lineStart(s, a), to = lineEnd(s, b > a && s[b - 1] === "\n" ? b - 1 : b);
  const before = s.slice(from, to).split("\n"), after = f(before), text = after.join("\n");
  if (a === b) { const at = Math.max(from, a + after[0].length - before[0].length); return { from, to, text, selStart: at, selEnd: at }; }
  return { from, to, text, selStart: from, selEnd: from + text.length };
}
// Tab / Shift+Tab
export function indent(s: string, a: number, b: number, back: boolean): TextEdit {
  if (back) return editLines(s, a, b, (l) => l.map((x) => x.replace(/^(\t| {1,2})/, "")));
  if (!s.slice(a, b).includes("\n")) return { from: a, to: b, text: TAB, selStart: a + TAB.length, selEnd: a + TAB.length };
  return editLines(s, a, b, (l) => l.map((x) => (x ? TAB + x : x)));
}
// Enter: 前の行と同じ深さにそろえる。{ の後なら 1 段深くし、すぐ後ろの } は次の行へ送る
export function newline(s: string, a: number, b: number): TextEdit {
  const head = s.slice(lineStart(s, a), a), pad = /^[ \t]*/.exec(head)![0];
  const open = /\{\s*(\/\/.*)?$/.test(head), text = `\n${pad}${open ? TAB : ""}`, at = a + text.length;
  const close = open && /^[ \t]*\}/.exec(s.slice(b, lineEnd(s, b)));
  return close ? { from: a, to: b + close[0].length - 1, text: `${text}\n${pad}`, selStart: at, selEnd: at } : { from: a, to: b, text, selStart: at, selEnd: at };
}
// 空白だけの行で } を打ったら、1 段戻す
export function closeBrace(s: string, a: number, b: number): TextEdit | null {
  const from = lineStart(s, a), head = s.slice(from, a);
  if (a !== b || !/^[ \t]+$/.test(head)) return null;
  const text = `${head.replace(/(\t| {1,2})$/, "")}}`;
  return { from, to: a, text, selStart: from + text.length, selEnd: from + text.length };
}
// Ctrl+/ : 選んだ行を // にする。全部が // なら外す
export function toggleComment(s: string, a: number, b: number): TextEdit {
  return editLines(s, a, b, (l) => {
    const used = l.filter((x) => x.trim());
    if (used.length && used.every((x) => /^\s*\/\//.test(x))) return l.map((x) => x.replace(/^(\s*)\/\/ ?/, "$1"));
    const depth = Math.min(...used.map((x) => /^\s*/.exec(x)![0].length));
    return l.map((x) => (x.trim() ? `${x.slice(0, depth)}// ${x.slice(depth)}` : x));
  });
}

// 検索。大文字を打ったときだけ、大文字と小文字を区別する
export function findAll(s: string, word: string, max = 2000): number[] {
  if (!word) return [];
  const exact = /\p{Lu}/u.test(word), out: number[] = [];
  // toLowerCase は文字の数が変わることがあるので、正規表現で探す
  const re = new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), exact ? "gu" : "giu");
  for (let m = re.exec(s); m && out.length < max; m = re.exec(s)) out.push(m.index);
  return out;
}
// n 行目 (1 から) の、始まりと終わりの位置
export function lineRange(s: string, n: number): { from: number; to: number } {
  let from = 0;
  for (let i = 1; i < n; i++) { const j = s.indexOf("\n", from); if (j < 0) break; from = j + 1; }
  return { from, to: lineEnd(s, from) };
}
// g++ のログから、エラーの行と文を取り出す (ユーザーのコードのファイルだけ)
export function errorLines(log: string, file = "prog.cpp"): Map<number, string> {
  const out = new Map<number, string>();
  for (const l of log.split(/\r?\n/)) {
    const m = /([^\\/:]+):(\d+)(?::\d+)?:\s*(?:fatal\s+)?error:\s*(.*)/.exec(l);
    if (m && m[1] === file && !out.has(Number(m[2]))) out.set(Number(m[2]), m[3]);
  }
  return out;
}
