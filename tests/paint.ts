// お絵描きの計算 (editor/core/paint.ts) のテスト。画面なし。
// 実行: node tests/paint.ts
import * as P from "../editor/core/paint.ts";
import type { BoxShape, Mat, PathShape, Pt } from "../editor/core/paint.ts";

let good = 0, n = 0;
const ok = (name: string, cond: boolean, detail: unknown = "") => { n++; if (cond) good++; else console.log(`NG  ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail)}`); };
const near = (a: number, b: number, e = 1e-6) => Math.abs(a - b) <= e;
const nearPt = (a: Pt, b: Pt) => near(a[0], b[0]) && near(a[1], b[1]);
// 項目の順番は気にせずに比べる
const sorted = (v: any): any => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.keys(v).sort().map((k) => [k, sorted(v[k])]) : v);
const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const look = { fill: "#ff0000ff", stroke: "", sw: 2 };
const rect = (cx: number, cy: number, w: number, h: number, rot = 0): BoxShape => ({ k: "rect", cx, cy, w, h, rot, ...look });

// 行列
{
  const a: Mat = [2, 0, 0, 3, 5, 7], r = P.matRotate(0.7, 3, 4), p: Pt = [1.5, -2];
  ok("行列: 続けて動かす", nearPt(P.matAt(P.matThen(a, r), p), P.matAt(r, P.matAt(a, p))));
  ok("行列: 逆", nearPt(P.matAt(P.matInv(r), P.matAt(r, p)), p));
  for (const op of [{ k: "right" }, { k: "left" }, { k: "flipH" }, { k: "flipV" }] as P.GeoOp[]) {
    const g = P.geoOf(op, 30, 20), b = P.boundsOf([P.matAt(g.m, [0, 0]), P.matAt(g.m, [30, 20])]);
    ok(`画像全体: ${op.k} は枠にぴったり入る`, b.x === 0 && b.y === 0 && b.w === g.w && b.h === g.h, b);
  }
  ok("右回転: 左上が右上へ", nearPt(P.matAt(P.geoOf({ k: "right" }, 30, 20).m, [0, 0]), [20, 0]));
}
// 図形
{
  const s = P.transformShape(rect(10, 10, 20, 8), P.geoOf({ k: "right" }, 40, 40).m) as BoxShape;
  ok("図形: 右に回す", nearPt([s.cx, s.cy], [30, 10]) && near(Math.abs(s.rot), Math.PI / 2) && s.w === 20, s);
  const b = P.shapeBounds(s);
  ok("図形: 回したあとの大きさ", near(b.w, 8) && near(b.h, 20), b);
  const t = P.transformShape(rect(10, 10, 20, 8, 0.5), [2, 0, 0, 1, 0, 0]);
  ok("図形: 斜めの四角をのばすと、点をつないだ形になる", t.k === "path" && t.pts.length === 4 && t.closed);
  const u = P.transformShape(rect(10, 10, 20, 8), [2, 0, 0, 3, 0, 0]) as BoxShape;
  ok("図形: まっすぐなら四角のまま", u.k === "rect" && u.w === 40 && u.h === 24, u);
  ok("図形: 線の太さも変わる", near(u.sw, 2 * Math.sqrt(6)));
}
{
  const s = P.dragShape("rect", [10, 10], [4, 30], true, look) as BoxShape;
  ok("ドラッグ: Shift で正方形", s.w === 20 && s.h === 20 && s.cx === 0 && s.cy === 20, s);
  ok("ドラッグ: 小さすぎれば作らない", P.dragShape("ellipse", [1, 1], [1, 9], false, look) === null);
  const l = P.dragShape("line", [0, 0], [10, 1], true, look) as PathShape;
  ok("ドラッグ: Shift でまっすぐな線", near(l.pts[1][1], 0) && l.fill === "", l);
}
for (const rot of [0, 0.6]) for (let i = 0; i < 4; i++) {
  const s = rect(50, 50, 20, 10, rot), h = P.handlesOf(s), to = P.matAt(P.matThen(P.matMove(0, 0), P.matMove(...([h[i][0] - 50, h[i][1] - 50] as Pt))), h[i]);
  const r = P.dragHandle(s, i, to, false) as BoxShape, k = P.handlesOf(r);
  ok(`つまみ ${i} (回転 ${rot}): 向かいの角は動かず、角はマウスの所へ`, nearPt(k[(i + 2) % 4], h[(i + 2) % 4]) && nearPt(k[i], to), k);
}
{
  const s = rect(50, 50, 20, 10), r = P.dragHandle(s, 2, [0, 0], false) as BoxShape;
  ok("つまみ: 向かいの角をこえても裏返らない", near(r.w, 1) && near(r.h, 1) && nearPt(P.handlesOf(r)[0], [40, 45]), r);
  const k = P.dragHandle(s, 2, [80, 56], true) as BoxShape;
  ok("つまみ: Shift で縦横の割合を保つ", near(k.w / k.h, 2) && near(k.w, 40), k);
  const line: PathShape = { k: "path", pts: [[0, 0], [10, 0]], closed: false, smooth: false, fill: "", stroke: "#000000ff", sw: 2 };
  ok("つまみ: 線の端", nearPt((P.dragHandle(line, 0, [2, 5], false) as PathShape).pts[0], [2, 5]));
  ok("当たり: 線の近く", P.hitShape(line, [5, 2], 2) && !P.hitShape(line, [5, 6], 2));
  ok("当たり: 回した四角", P.hitShape(rect(0, 0, 20, 2, Math.PI / 2), [0, 9]) && !P.hitShape(rect(0, 0, 20, 2, Math.PI / 2), [9, 0]));
  ok("当たり: だ円の角は外", !P.hitShape({ ...rect(0, 0, 20, 20), k: "ellipse" }, [9, 9]));
}
ok("点を減らす: まっすぐなら2点", P.simplify([[0, 0], [1, 0.1], [2, 0], [3, 0]], 0.5).length === 2);
ok("点を減らす: 角は残る", P.simplify([[0, 0], [5, 5], [10, 0]], 0.5).length === 3);

// ドット
ok("線: 端から端まで、とぎれない", (() => { const c = P.lineCells(3, 9, -4, 2); return c.length === 8 && c.at(-1)!.join() === "-4,2" && c.every((p, i) => !i || Math.max(Math.abs(p[0] - c[i - 1][0]), Math.abs(p[1] - c[i - 1][1])) === 1); })());
for (const [w, h] of [[1, 1], [2, 2], [3, 3], [8, 5], [17, 30]]) {
  const r = P.ellipseRows(0, 0, w, h);
  ok(`だ円 ${w}x${h}: 左右対称で、枠いっぱい`, r.length === h && r.every(([x, , l]) => x * 2 + l === w) && Math.max(...r.map((q) => q[2])) === w, r);
}
// 塗りつぶし
{
  const w = 5, h = 4, px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) px.set([0, 0, 0, 255], (y * w + 2) * 4); // 縦の壁
  ok("塗りつぶし: 変わったら true", P.floodFill(px, w, h, 0, 0, [255, 0, 0, 255]));
  const at = (x: number, y: number) => [...px.slice((y * w + x) * 4, (y * w + x) * 4 + 4)].join();
  ok("塗りつぶし: 壁の手前だけ", at(1, 3) === "255,0,0,255" && at(2, 1) === "0,0,0,255" && at(3, 0) === "0,0,0,0");
  ok("塗りつぶし: 同じ色なら何もしない", !P.floodFill(px, w, h, 0, 0, [255, 0, 0, 255]));
  ok("塗りつぶし: 似た色もまとめて", P.floodFill(px, w, h, 0, 0, [250, 0, 0, 255], 10) && at(1, 1) === "250,0,0,255");
  ok("塗りつぶし: 画像の外", !P.floodFill(px, w, h, 9, 0, [1, 2, 3, 4]));
  const maze = new Uint8ClampedArray(7 * 7 * 4), wall = (x: number, y: number) => maze.set([9, 9, 9, 255], (y * 7 + x) * 4);
  for (let y = 0; y < 6; y++) { wall(1, y); wall(5, y); } for (let y = 1; y < 7; y++) wall(3, y);
  P.floodFill(maze, 7, 7, 0, 0, [1, 1, 1, 255]);
  ok("塗りつぶし: まがった道の奥まで", maze[(0 * 7 + 6) * 4] === 1 && Array.from({ length: 49 }, (_, i) => maze[i * 4]).every((v) => v === 1 || v === 9));
}
ok("かいてある範囲", (() => { const px = new Uint8ClampedArray(5 * 4 * 4); const none = P.inkBounds(px, 5, 4); px[(1 * 5 + 3) * 4 + 3] = 9; px[(2 * 5 + 1) * 4 + 3] = 255; return none === null && same(P.inkBounds(px, 5, 4), { x: 1, y: 1, w: 3, h: 2 }); })());
// 色
ok("色: 読んで戻す", P.toColor(...P.parseColor("#12ab34cd")) === "#12ab34cd" && P.parseColor("#ffffff")[3] === 255 && P.parseColor("")[3] === 0);

// CSS
{
  const show = (b: P.CssBox[]): string => b.map((x) => x.cls.join(".") + (x.kids.length ? `(${show(x.kids)})` : "")).join(" ");
  const box = (css: string) => show(P.cssBoxes(css));
  ok("CSS: クラスごとに箱。出てきた順", box(".a { left: .5px } .b, .c:hover::before { top: 0 }") === "a b c");
  ok("CSS: 日本語の名前", box(".体 {} .目 {}") === "体 目");
  ok("CSS: 入れ子", box(".b {} .a .b {} .a > .c {}") === "a(b c)", box(".b {} .a .b {} .a > .c {}"));
  ok("CSS: 何個かのクラス", box(".目 {} .目.左 {} .目.右 {}") === "目.左 目.右");
  ok("CSS: それぞれの中に入る", box(".目.左 {} .目.右 {} .目 .瞳 {}") === "目.左(瞳) 目.右(瞳)");
  ok("CSS: 中身の点や { は数えない", box('.a { background: url("x.png"); content: "}.z{" } /* .q {} */ @keyframes k { 50% { top: .5px } } @media screen { .m {} }') === "a m", box('.a { background: url("x.png"); content: "}.z{" } /* .q {} */ @keyframes k { 50% { top: .5px } } @media screen { .m {} }'));
  ok("CSS: .pic は全体", box(".pic {} .pic .a {}") === "a");
  ok("CSS: 書きまちがい", P.cssSelectors(".a { ").error !== "" && P.cssSelectors(".a { } }").error !== "" && P.cssSelectors('.a { content: "x }').error !== "" && P.cssSelectors(".a { }").error === "");
  const svg = P.cssToSvg({ css: ".a { color: red } ]]> <x>\u0001", w: 10, h: 10, m: [1, 0, 0, 1, 0, 0] }, 10, 10);
  ok("CSS: SVG がこわれない", svg.split("]]>").length === 2 && !svg.includes("\u0001"));
}
// ヒットボックス
{
  const g = [{ name: "体", shapes: [{ k: "rect" as const, x: 2, y: 4, w: 10, h: 6 }, { k: "circle" as const, x: 5, y: 5, r: 3 }] }], m = P.geoOf({ k: "right" }, 40, 20).m;
  const t = P.transformHits(g, m), back = P.transformHits(t, P.matInv(m));
  ok("ヒットボックス: 右に回す", JSON.stringify(t[0].shapes[0]) === '{"k":"rect","x":10,"y":2,"w":6,"h":10}', t);
  ok("ヒットボックス: 元に戻る", JSON.stringify(back) === JSON.stringify(g), back);
}
// 保存・読み込み
{
  const pic: P.Picture = { w: 32, h: 16, layers: [
    { kind: "bit", name: "下", visible: true, opacity: 1, data: "data:image/png;base64,AAAA" },
    { kind: "vec", name: "形", visible: false, opacity: 0.5, shapes: [rect(1, 2, 3, 4)] },
    { kind: "css", name: "CSS", visible: true, opacity: 1, css: ".a{}", w: 32, h: 16, m: [1, 0, 0, 1, 0, 0] }] };
  ok("保存: 読み直しても同じ", same(P.readPicture(JSON.parse(JSON.stringify(pic))), pic), P.readPicture(pic));
  ok("読み込み: おかしなものは捨てる", P.readPicture({ w: 0, h: 1, layers: [] }) === undefined && P.readPicture(null) === undefined && P.readPicture({ w: 1, h: 1, layers: [{ kind: "bit", data: "http://x" }] }) === undefined);
  const q = P.readPicture({ w: 5, h: 5, layers: [{ kind: "vec", shapes: [null, { k: "rect", cx: "1" }, { k: "path", pts: [[1, 2], ["x", 1]], fill: "red" }] }] });
  ok("読み込み: 図形も確かめる", q?.layers[0].kind === "vec" && q.layers[0].shapes.length === 1 && q.layers[0].shapes[0].fill === "", q);
}
ok("コマに分ける: 左上から右へ、1 段ずつ。端の足りない所は使わない", P.sliceGrid(70, 40, 32, 20).map((b) => `${b.x},${b.y}`).join(" ") === "0,0 32,0 0,20 32,20" && P.sliceGrid(10, 10, 0, 5).length === 0 && P.sliceGrid(8, 8, 9, 8).length === 0);
console.log(`${good}/${n} 件が期待どおり`);
process.exit(good === n ? 0 : 1);
