// ブロックの配置計算のテスト (画面なしで、数値だけで確かめる)。実行: node tests/editor_layout.ts
import { DEFS } from "../editor/core/defs.ts";
import { estimateWidth, layoutScripts } from "../editor/core/layout.ts";
import { convertWorkspace } from "../editor/core/convert.ts";
import { toSvg } from "../editor/core/svg.ts";
import type { Blk, Script } from "../editor/core/model.ts";
import { DEFAULT_THEME, parseTheme, upgradeTheme, serializeTheme, onBlack, textOn } from "../editor/core/theme.ts";

let n = 0, failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  total++;
  if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); }
};
const B = (def: string, args: Blk["args"] = {}, bodies?: Blk["bodies"], extra?: Blk["extra"]): Blk => ({ id: `t${++n}`, def, args, bodies, extra });
const ctx = { defs: DEFS, measure: estimateWidth };
const lay = (blocks: Blk[], x = 10, y = 20) => layoutScripts(ctx, [{ id: `s${++n}`, x, y, blocks } as Script]);
const hit = (sc: ReturnType<typeof lay>, id: string, kind = "block") => sc.hits.find((h) => h.id === id && h.kind === kind)!;

// 1. 積んだブロックは、高さが順に足されて、上端がそろう
{
  const a = B("wait_frame"), b = B("wait_frame"), c = B("wait_frame");
  const sc = lay([a, b, c]);
  ok("積み重ね: 1つ目の位置", hit(sc, a.id).x === 10 && hit(sc, a.id).y === 20);
  ok("積み重ね: 高さが足される", hit(sc, b.id).y === 20 + hit(sc, a.id).h && hit(sc, c.id).y === 20 + hit(sc, a.id).h * 2);
  ok("積み重ね: 通常のブロックの高さは 36", hit(sc, a.id).h === 36);
}
// 2. 空の C 形: 高さ = 見出し + 空の口 + 下の腕
{
  const c = B("forever");
  const sc = lay([c]);
  ok("空のC: 高さ = 36 + 28 + 22", hit(sc, c.id).h === 36 + 28 + 22, String(hit(sc, c.id).h));
  const m = hit(sc, `${c.id}:body0`, "mouth");
  ok("空のC: 口の当たり判定が中にある", m.x === 10 + 16 && m.y === 20 + 36 && m.h === 28);
}
// 3. 中身のあるC: 口の高さ = 中身の合計。中身は腕の幅ぶん右にずれる
{
  const a = B("wait_frame"), b = B("wait_frame");
  const c = B("forever", {}, { body0: [a, b] });
  const sc = lay([c]);
  ok("中身のC: 口の高さ = 36 x 2", hit(sc, `${c.id}:body0`, "mouth").h === 72);
  ok("中身のC: 全体の高さ", hit(sc, c.id).h === 36 + 72 + 22);
  ok("中身のC: 中身は x + 16", hit(sc, a.id).x === 26 && hit(sc, a.id).y === 56 && hit(sc, b.id).y === 92);
}
// 4. 入れ子のC: 外側の幅は、内側を含められる大きさ
{
  const inner = B("forever", {}, { body0: [B("wait_frame")] });
  const outer = B("forever", {}, { body0: [inner] });
  const sc = lay([outer]);
  ok("入れ子のC: 外側は内側より広い", hit(sc, outer.id).w >= hit(sc, inner.id).w + 16);
}
// 5. 値の穴: 文字を入れると広がる。ブロックをはめると、そのブロックの大きさになる
{
  const e1 = B("set", { target: { lit: "x" }, value: { lit: "1" } });
  const e2 = B("set", { target: { lit: "x" }, value: { lit: "ずっと長い式の文字列がはいる" } });
  const sc = lay([e1, e2]);
  ok("穴: 長い式で幅が広がる", hit(sc, e2.id).w > hit(sc, e1.id).w);
  const r = B("op_add", { a: { lit: "1" }, b: { lit: "2" } });
  const e3 = B("set", { target: { lit: "x" }, value: { blk: r } });
  const sc2 = lay([e3]);
  const slot = sc2.hits.find((h) => h.id === `${e3.id}:value`);
  ok("穴: はめたブロックは穴の当たり判定を作らない (ブロックの判定になる)", slot === undefined && hit(sc2, r.id).w > 0);
  ok("穴: はめたブロックは親の内側", hit(sc2, r.id).x > hit(sc2, e3.id).x && hit(sc2, r.id).x + hit(sc2, r.id).w < hit(sc2, e3.id).x + hit(sc2, e3.id).w);
}
// 6. 当たり判定: すべての矩形が、正の大きさで、ブロックの外へはみ出さない
{
  const hp = B("set", { target: { lit: "a" }, value: { lit: "b" } });
  const c = B("if_else", { cond: { blk: B("op_and", { a: { blk: B("key_held", { key: { lit: '"A"' } }) }, b: { lit: "ok" } }) } }, { body0: [B("print", { value: { lit: "1" } })], body1: [hp, B("break")] });
  const sc = lay([B("main"), c]);
  ok("当たり判定: すべて正の大きさ", sc.hits.every((h) => h.w > 0 && h.h > 0));
  const parent = hit(sc, c.id);
  const body1 = hit(sc, `${c.id}:body1`, "mouth");
  ok("当たり判定: 2つ目の口は1つ目より下", body1.y > hit(sc, `${c.id}:body0`, "mouth").y + hit(sc, `${c.id}:body0`, "mouth").h);
  ok("当たり判定: 口は親ブロックの中", body1.y + body1.h <= parent.y + parent.h && body1.x >= parent.x);
  ok("当たり判定: 中身は口の中", hit(sc, hp.id).y >= body1.y && hit(sc, hp.id).y + hit(sc, hp.id).h <= body1.y + body1.h + 36);
}
// 7. 関数の定義ブロック (引数の数に応じて見出しが変わる)
{
  const f0 = B("func_def", { name: { lit: "f" }, params: { lit: "" }, ret: { lit: "int" } });
  const f2 = B("func_def", { name: { lit: "f" }, params: { lit: "int a, int b" }, ret: { lit: "int" } });
  const sc = lay([f0]), sc2 = lay([f2]);
  ok("関数: 引数が増えると幅が広がる", hit(sc2, f2.id).w > hit(sc, f0.id).w);
}
// 8. エラー表示: 赤い枠とメッセージが、そのブロックのすぐ下に出る
{
  const a = B("set", { target: { lit: "hp" }, value: { lit: "1" } });
  const sc = layoutScripts({ ...ctx, errors: new Map([[a.id, "変数「hp」は未宣言です"]]) }, [{ id: "s", x: 0, y: 0, blocks: [a] }]);
  const red = sc.items.filter((i) => i.t === "path" && i.stroke === "#dc2626");
  const txt = sc.items.find((i) => i.t === "text" && i.s.includes("未宣言"));
  ok("エラー: 赤い枠と文字が出る", red.length === 2 && !!txt);
  ok("エラー: 文字はブロックの下", !!txt && txt.t === "text" && txt.y > hit(sc, a.id).y + hit(sc, a.id).h);
}
// 9. SVG: 要素の数が合い、特殊文字が壊れない
{
  const a = B("print", { value: { lit: 'a < b && "c"' } });
  const sc = lay([a]);
  const svg = toSvg(sc);
  ok("SVG: 要素数", (svg.match(/<path /g) ?? []).length === sc.items.filter((i) => i.t === "path").length);
  ok("SVG: 特殊文字をエスケープ", svg.includes("a &lt; b &amp;&amp; &quot;c&quot;"));
  ok("SVG: 閉じタグ", svg.trimEnd().endsWith("</svg>"));
}
// 10. 同じ入力なら同じ結果 (配置は決定的)
{
  const mk = () => B("forever", {}, { body0: [B("wait_frame")] });
  const s1 = JSON.stringify(layoutScripts(ctx, [{ id: "s", x: 5, y: 5, blocks: [mk()] }]).items.length);
  ok("決定的: 同じ入力で同じ要素数", s1 === JSON.stringify(layoutScripts(ctx, [{ id: "s", x: 5, y: 5, blocks: [mk()] }]).items.length));
}
{
  // どこに置いても、同じ形のまま平行に動くだけ (以前は x = 4 のとき、つめの形が崩れた)
  const shape = (x: number) => {
    const it = layoutScripts(ctx, [{ id: "s", x, y: 0, blocks: [B("wait_frame")] }]).items.find((i) => i.t === "path") as { d: string };
    let k = 0; // x の数字だけを、置いた分だけ戻す
    return it.d.replace(/([MLHVACZ])([^MLHVACZ]*)/g, (_m, c: string, rest: string) => { k = 0; return c + rest.trim().split(/\s+/).filter(Boolean).map((v) => { const i = k++; const isX = c === "H" || ((c === "M" || c === "L" || c === "C") && i % 2 === 0) || (c === "A" && i % 7 === 5); return String(Math.round((isX ? Number(v) - x : Number(v)) * 1000) / 1000); }).join(" "); });
  };
  const bad = Array.from({ length: 200 }, (_, i) => i - 60).filter((x) => shape(x) !== shape(1000));
  ok("形: どこに置いても、ブロックの形が崩れない", bad.length === 0, `x = ${bad.join()}`);
}
// 11. テーマ (色の設定)
{
  const r0 = parseTheme("{}");
  ok("テーマ: 空は標準の色 (version の注意つき)", JSON.stringify(r0.theme) === JSON.stringify(DEFAULT_THEME) && r0.problems.length === 1);
  const r1 = parseTheme('{"version":1,"name":"試し","background":"#ffffff","cats":{"var":"#112233"},"types":{"int":"#abcdef"}}');
  const old = upgradeTheme(parseTheme('{"version":1,"background":"#f1f5f9","cats":{"event":"#7c4a10","var":"#112233"}}').theme);
  ok("テーマ: 前の版の標準の色だけ、新しい標準になる", old.cats.event === DEFAULT_THEME.cats.event && old.background === DEFAULT_THEME.background && old.cats.var === "#112233");
  ok("テーマ: 指定した色だけ変わる", r1.problems.length === 0 && r1.theme.cats.var === "#112233" && r1.theme.types.int === "#abcdef" && r1.theme.cats.op === DEFAULT_THEME.cats.op && r1.theme.name === "試し");
  const r2 = parseTheme('{"version":1,"cats":{"var":"red","zzz":"#000000"},"background":123}');
  ok("テーマ: 不正な色・未知の項目は無視して理由を返す", r2.problems.length === 3 && r2.theme.cats.var === DEFAULT_THEME.cats.var && r2.theme.background === DEFAULT_THEME.background, JSON.stringify(r2.problems));
  ok("テーマ: JSONでなければ標準の色", parseTheme("これはJSONではない").problems.length === 1);
  ok("テーマ: 保存して読み直すと同じ", JSON.stringify(parseTheme(serializeTheme(r1.theme)).theme) === JSON.stringify(r1.theme));
  ok("テーマ: 明るい色には黒系の文字", textOn("#ffffff") === "#111827" && textOn("#fca5a5") === "#111827" && textOn("#fdba74") === "#111827");
  ok("テーマ: 暗い色には白い文字", textOn("#000000") === "#ffffff" && textOn(DEFAULT_THEME.cats.control) === "#ffffff" && textOn(DEFAULT_THEME.cats.event) === "#ffffff");
  const a = B("wait_frame");
  const th = { ...DEFAULT_THEME, cats: { ...DEFAULT_THEME.cats, control: "#ffe4a0" } };
  const sc = layoutScripts({ ...ctx, theme: th }, [{ id: "s", x: 0, y: 0, blocks: [a] }]);
  const body = sc.items.find((i) => i.t === "path");
  const label = sc.items.find((i) => i.t === "text");
  ok("テーマ: ブロックの色が反映される", !!body && body.t === "path" && body.fill === "#ffe4a0");
  ok("テーマ: 明るいブロックの文字は黒系", !!label && label.t === "text" && label.fill === "#111827");
  // 暗い画面: 中は黒、枠線だけ種類の色
  const paths = (o: object) => layoutScripts({ ...ctx, dark: true, ...o }, [{ id: "s", x: 0, y: 0, blocks: [B("wait_frame")] }]).items.filter((i) => i.t === "path") as { fill: string; stroke?: string; sw?: number }[];
  ok("暗い画面: ブロックの中は黒に近い色で、枠線が種類の色", paths({ theme: th })[0].fill === "#22262e" && paths({ theme: th })[0].stroke === "#ffe4a0", JSON.stringify(paths({ theme: th })[0]));
  ok("暗い画面: 暗い種類の色は、線が見える明るさにする", onBlack(DEFAULT_THEME.cats.event) !== DEFAULT_THEME.cats.event && onBlack("#ffe4a0") === "#ffe4a0" && onBlack("#000000") !== "#000000");
  ok("暗い画面: 縮小すると、枠線を太くして色を残す", paths({ zoom: 0.2 })[0].sw! > paths({ zoom: 1 })[0].sw!);
  const sc2 = layoutScripts(ctx, [{ id: "s", x: 0, y: 0, blocks: [B("wait_frame")] }]);
  const label2 = sc2.items.find((i) => i.t === "text");
  ok("テーマ: 標準では白い文字", !!label2 && label2.t === "text" && label2.fill === "#ffffff");
}
{
  const { pickHit } = await import("../editor/core/scene.ts");
  const lower = { id: "low:x", kind: "slot" as const, x: 10, y: 10, w: 20, h: 20 };
  const upper = { id: "up", kind: "block" as const, x: 0, y: 0, w: 100, h: 100 };
  const mouth = { id: "up:body0", kind: "mouth" as const, x: 40, y: 40, w: 60, h: 30 };
  const under = { id: "u:x", kind: "slot" as const, x: 50, y: 45, w: 10, h: 10 };
  const hits = [lower, under, upper, mouth];
  const at = (x: number, y: number) => pickHit(hits, { x, y }, (h) => h.kind !== "mouth")?.id;
  if (at(15, 15) !== "up" || at(55, 50) !== "u:x") { failed++; console.log("NG  重なりは手前を掴む"); }
  total++;
}
{
  // 値のブロックの上下には、文のブロックをつなげない
  const { computeSnap } = await import("../editor/core/edit.ts");
  const { DEFS } = await import("../editor/core/defs.ts");
  const { newWorkspace, createBlock } = await import("../editor/core/edit.ts");
  const ws = newWorkspace();
  const val = createBlock(ws, DEFS, "method_value");
  ws.scripts.push({ id: "s1", x: 0, y: 0, blocks: [val] });
  const hits = [{ id: val.id, kind: "block" as const, x: 0, y: 0, w: 100, h: 30 }];
  const snap = computeSnap(ws, DEFS, [createBlock(ws, DEFS, "print")], { x: 0, y: 40 }, { w: 80, h: 30 }, { x: 10, y: 35 }, hits);
  total++;
  if (snap.target.kind !== "free") { failed++; console.log("NG  値のブロックの下に文はつながらない"); }
}
// 置くだけの宣言は板の形。つなげられないブロックの下には「つめ」が出ず、実際にもつながらない
{
  const { computeSnap, createBlock, newWorkspace } = await import("../editor/core/edit.ts");
  const { noBelow } = await import("../editor/core/model.ts");
  const h = (id: string) => { const b = B(id); return hit(lay([b]), b.id).h; };
  ok("板: 帽子の分の高さがない", h("global_const") === 36 && h("main") === 50 && h("struct_def") === 36 + 28 + 22);
  for (const d of Object.values(DEFS)) {
    if (d.shape === "reporter" || d.shape === "bool") continue;
    const ws = newWorkspace(), b = createBlock(ws, DEFS, d.id);
    ws.scripts.push({ id: "s1", x: 0, y: 0, blocks: [b] });
    const sc = layoutScripts(ctx, ws.scripts), q = sc.hits.find((x) => x.id === b.id && x.kind === "block")!, path = sc.items[0];
    const tab = path.t === "path" && path.d.includes(` L 36 ${q.h + 4}`); // 下の「つめ」
    const s = computeSnap(ws, DEFS, [createBlock(ws, DEFS, "print")], { x: 0, y: q.h }, { w: 80, h: 36 }, { x: 10, y: q.h + 5 }, [q]);
    ok(`つめの有無と、つながるかどうかが同じ: ${d.id}`, tab === !noBelow(d) && (s.target.kind === "below") === tab, `${tab} ${s.target.kind}`);
  }
}
// 折りたたみ
{
  const a = B("wait_frame"), c = B("while", { cond: { lit: "true" } }, { body0: [a, B("wait_frame")] }, { folded: true }), after = B("wait_frame");
  const sc = lay([c, after]);
  ok("折りたたみ: 中身を出さず、入れることもできない", !hit(sc, a.id) && !sc.hits.some((h) => h.kind === "mouth"));
  ok("折りたたみ: 高さが縮み、下のブロックが詰まる", hit(sc, c.id).h === 36 + 28 + 22 && hit(sc, after.id).y === 20 + 86);
  ok("折りたたみ: 中の数を書く", sc.items.some((i) => i.t === "text" && i.s === "… 2 個"));
  ok("折りたたみ: 中のエラーは、外側に出す", layoutScripts({ ...ctx, errors: new Map([[a.id, "だめ"]]) }, [{ id: "s", x: 0, y: 0, blocks: [c] }]).items.some((i) => i.t === "text" && i.s === "だめ"));
  ok("折りたたみ: 空のものは、ふつうの形のまま", lay([B("while", {}, { body0: [] }, { folded: true })]).hits.some((h) => h.kind === "mouth"));
  const m = B("main", {}, undefined, { folded: true }), x = B("wait_frame"), sm = lay([m, x]);
  ok("折りたたみ: main は、下のブロックを隠す", !!hit(sm, m.id) && !hit(sm, x.id) && sm.items.some((i) => i.t === "text" && i.s === "… 1 個"));
  const marks = (b: Blk[]) => layoutScripts({ ...ctx, foldMarks: true }, [{ id: "s", x: 30, y: 0, blocks: b }]).hits.filter((h) => h.kind === "fold").length;
  ok("折りたたみ: 印は、中身のあるものだけに出す", marks([B("main"), B("wait_frame")]) === 1 && marks([B("main")]) === 0 && marks([B("wait_frame"), B("wait_frame")]) === 0);
}
// 直に置いた変数の塊の見出し。変換でグローバル変数になるものと、いつも同じになること
{
  const titles = (blocks: Blk[], on = true) => layoutScripts({ ...ctx, globalTitle: on }, [{ id: "s", x: 30, y: 60, blocks }]).items.filter((i) => i.t === "text" && i.s === "グローバル変数").length;
  const v = (name: string, extra = {}) => B("decl", { type: { lit: "int" }, name: { lit: name }, value: { lit: "0" } }, undefined, extra);
  const memo = () => B("cpp_comment", { text: { lit: "メモ" } }), off = { disabled: true };
  ok("見出し: 直に置いた変数の塊に、1つだけ出す", titles([v("a"), v("b"), memo()]) === 1);
  ok("見出し: main につなげた変数には出さない", titles([B("main"), v("a")]) === 0);
  ok("見出し: ほかのブロックが混ざると出さない", titles([v("a"), B("wait_frame")]) === 0);
  ok("見出し: メモだけの塊には出さない", titles([memo()]) === 0);
  ok("見出し: 無効にしたブロックは、ないものとして見る", titles([v("a"), B("wait_frame", {}, undefined, off)]) === 1 && titles([v("a", off), v("b")]) === 0);
  ok("見出し: パレットやつかんでいる塊には出さない", titles([v("a")], false) === 0);
  const cases: Blk[][] = [[v("a")], [B("main"), v("a")], [v("a"), B("wait_frame")], [v("a"), B("wait_frame", {}, undefined, off)], [v("a", off), v("b")]];
  const same = cases.map((blocks) => [titles(blocks) === 1, /^global /m.test(convertWorkspace({ nextId: 999, scripts: [{ id: "s", x: 0, y: 0, blocks }] }, DEFS).text)]);
  ok("見出し: 変換でグローバル変数になる塊と同じ", same.every(([a, b]) => a === b), JSON.stringify(same));
}
// 色の見本
{
  const fills = (color: string) => lay([B("fill_circle", { x: { lit: "0" }, y: { lit: "0" }, r: { lit: "1" }, color: { lit: color } })]).items.filter((i) => i.t === "path").map((i) => (i as { fill: string }).fill);
  ok("色の見本: 色を書いた欄に出る", fills("0x12AB34").includes("#12AB34") && fills("0x12AB3480").includes("#12AB3480"));
  ok("色の見本: 式や変数には出ない", fills("color").length === fills("0x12AB34").length - 1 && fills("0x12").length === fills("color").length);
}
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
