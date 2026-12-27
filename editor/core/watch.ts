// 「止めて、今の値を見る」で、動いているプログラムから届く知らせ (画面に依存しない)
export interface Value { n: string; t: string; v?: string; k?: Value[] } // 名前・型・値・中身
export interface Report {
  why: "at" | "mark" | "frame" | "error" | "go" | "live"; // ブロックの前で止まった / 印の所で止まった / フレームの切れ目 / エラー / また動き出した / 動いている途中
  frame: number;
  at: string; // 最後に通った IR の行 "L12"
  msg: string;
  fns: { n: string; at?: string; k: Value[] }[]; // 動いている関数。今いるものが先。at は、関数のブロックの行
  globals: Value[];
}
export function readReport(text: string): Report | null {
  try {
    const r = JSON.parse(text);
    return r && typeof r.why === "string" && Array.isArray(r.fns) && Array.isArray(r.globals) ? r as Report : null;
  } catch { return null; }
}
// 画面に出す行。path は、開いているかどうかと、前の値との比べるときの名前
export interface Row { path: string; name: string; type: string; value: string; depth: number; open?: boolean; changed: boolean }
export interface Group { title: string; rows: Row[] }
const typeName = (t: string) => (t === "*" ? "ポインタ" : t === "vector" ? "list" : t);
const own = (v: Value) => !v.n.startsWith("_"); // 変換で作った変数は見せない

function flatten(into: Map<string, string>, path: string, v: Value) {
  into.set(path, v.v ?? "");
  v.k?.forEach((c, i) => flatten(into, `${path}/${c.n || i}`, c));
}
// 関数は、外側から数えた番号を付ける (同じ関数を続けて止めても、同じ名前になる)
const keyOf = (r: Report, i: number) => `${r.fns.length - i}:${r.fns[i].n}`;
export function valuesOf(r: Report): Map<string, string> {
  const m = new Map<string, string>();
  r.fns.forEach((f, i) => { m.set(keyOf(r, i), ""); f.k.filter(own).forEach((v) => flatten(m, `${keyOf(r, i)}/${v.n}`, v)); });
  r.globals.filter(own).forEach((v) => flatten(m, `/${v.n}`, v));
  return m;
}
// this は、最初から開いておく (open に入っていれば、閉じている印)
const isOpenAt = (open: ReadonlySet<string>, path: string) => open.has(path) !== /^\d+:[^/]*\/this$/.test(path);
export function groupsOf(r: Report, open: ReadonlySet<string>, prev: ReadonlyMap<string, string> | null): Group[] {
  const now = valuesOf(r);
  const diff = (p: string) => prev !== null && prev.get(p) !== now.get(p);
  const rows = (list: Value[], base: string, fresh: boolean): Row[] => {
    const out: Row[] = [];
    const walk = (v: Value, path: string, depth: number, i: number) => {
      const isOpen = isOpenAt(open, path);
      // 閉じているときは、中のどれかが変わっていれば印を付ける
      const changed = !fresh && (diff(path) || (!!v.k && !isOpen && [...now.keys()].some((p) => p.startsWith(`${path}/`) && diff(p))));
      out.push({ path, name: v.n || `[${i}]`, type: typeName(v.t), value: v.v ?? "", depth, ...(v.k?.length ? { open: isOpen } : {}), changed });
      if (!v.k || !isOpen) return;
      v.k.forEach((c, j) => walk(c, `${path}/${c.n || j}`, depth + 1, j));
      const all = /^(\d+) 個$/.exec(v.v ?? "");
      if (all && Number(all[1]) > v.k.length) out.push({ path: `${path}/…`, name: `ほか ${Number(all[1]) - v.k.length} 個`, type: "", value: "", depth: depth + 1, changed: false });
    };
    list.filter(own).forEach((v, i) => walk(v, `${base}/${v.n}`, 0, i));
    return out;
  };
  const groups = r.fns.map((f, i) => ({ title: `${f.n}( ) の中`, rows: rows(f.k, keyOf(r, i), prev !== null && !prev.has(keyOf(r, i))) }));
  if (r.globals.some(own)) groups.push({ title: "グローバル変数", rows: rows(r.globals, "", false) });
  if (r.why === "live") groups.reverse(); // 動いている間は、いつもあるもの (グローバル変数、main) を上にして、並びが変わりにくいようにする
  return groups.filter((g) => g.rows.length);
}

// ---- ブロックに書いてある変数の、今の値 ----
// 式の中の「hp」「p.x」「xs[i]」などを取り出す。関数を呼ぶ所の名前は、その手前まで
export function namesIn(text: string): string[] {
  const out: string[] = [];
  const bare = text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, (s) => " ".repeat(s.length));
  const id = "[A-Za-z_\\u0080-\\uffff][\\w\\u0080-\\uffff]*";
  for (const m of bare.matchAll(new RegExp(`(?<![\\w.\\u0080-\\uffff])${id}(?:(?:\\.|->|::)${id}|\\[[^\\[\\]]*\\])*`, "g"))) {
    let s = m[0];
    if (/^\s*\(/.test(bare.slice(m.index + s.length))) s = /^(.*)(?:\.|->)/.exec(s)?.[1] ?? "";
    if (s && !out.includes(s)) out.push(s);
    for (const i of s.matchAll(/\[([^\[\]]*)\]/g)) for (const n of namesIn(i[1])) if (!out.includes(n)) out.push(n);
  }
  return out;
}
// fn: その式がある関数 (fns の番号)。なければグローバル変数だけから探す。見つからなければ undefined
export function lookup(r: Report, fn: number, text: string): Value | undefined {
  const parts = text.split(/\.|->|(?=\[)/), scope = r.fns[fn]?.k ?? [];
  const last = (l: Value[] | undefined, n: string) => l?.filter((v) => v.n === n).at(-1); // 同じ名前なら、内側 (あとに作ったほう)
  const self = last(scope, "this");
  let v = last(scope, parts[0]) ?? last(self?.k, parts[0]) ?? last(r.globals, parts[0]);
  for (const p of parts.slice(1)) {
    if (!v) return undefined;
    if (!p.startsWith("[")) { v = last(v.k, p); continue; }
    const at = p.slice(1, -1).trim(), n = /^\d+$/.test(at) ? Number(at) : Number(lookup(r, fn, at)?.v ?? NaN);
    v = last(v.k, Number.isInteger(n) ? `[${n}]` : at) ?? last(v.k, lookup(r, fn, at)?.v ?? at); // 辞書は、キーが名前になっている
  }
  return v;
}
// 1 行にまとめた値。中身のあるものは、最初のいくつかを並べる
export function brief(v: Value, deep = 0): string {
  if (!v.k?.length) return v.v || "(空)";
  if (deep > 1) return "…";
  const list = /^(\[\d+\])?$/.test(v.k[0].n); // 番号は書かない
  const own = v.k.slice(0, 6).map((c) => (list ? brief(c, deep + 1) : `${c.n}=${brief(c, deep + 1)}`)), all = Number(/^(\d+) 個$/.exec(v.v ?? "")?.[1] ?? v.k.length);
  return `${list ? "[" : "{"}${own.join(", ")}${all > own.length ? ", …" : ""}${list ? "]" : "}"}${v.v && all > own.length ? ` (${v.v})` : ""}`;
}
