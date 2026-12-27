// codes タブの字下げ・コメント・検索 (editor/core/textedit.ts) と、最近使ったファイルの一覧 (projects.cjs) のテスト。
// 実行: node tests/textedit.ts
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeBrace, errorLines, findAll, indent, lineRange, newline, toggleComment } from "../editor/core/textedit.ts";
import type { TextEdit } from "../editor/core/textedit.ts";

const { createMediaStore, writeSafe, createRecent, listSamples, listFiles, resumePath, oldDataDir, moveOldTemp } = createRequire(import.meta.url)("../projects.cjs");
let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); } };
// 「|」をカーソル (2 つなら選択範囲) として書く
const run = (src: string, f: (s: string, a: number, b: number) => TextEdit | null) => {
  const a = src.indexOf("|"), s1 = src.slice(0, a) + src.slice(a + 1), j = s1.indexOf("|"), s = j < 0 ? s1 : s1.slice(0, j) + s1.slice(j + 1), b = j < 0 ? a : j;
  const e = f(s, a, b);
  if (!e) return null;
  const r = s.slice(0, e.from) + e.text + s.slice(e.to);
  return e.selStart === e.selEnd ? `${r.slice(0, e.selStart)}|${r.slice(e.selStart)}` : `${r.slice(0, e.selStart)}|${r.slice(e.selStart, e.selEnd)}|${r.slice(e.selEnd)}`;
};
const is = (name: string, src: string, f: Parameters<typeof run>[1], want: string | null) => { const r = run(src, f); ok(name, r === want, JSON.stringify(r)); };
const tab = (s: string, a: number, b: number) => indent(s, a, b, false), back = (s: string, a: number, b: number) => indent(s, a, b, true);

is("Tab: カーソルの所に空白 2 つ", "a|b", tab, "a  |b");
is("Tab: 選んだ行を全部下げる (空の行はそのまま)", "|a\n\nb|\nc", tab, "|  a\n\n  b|\nc");
is("Tab: 次の行の先頭で終わる選択では、その行は下げない", "|a\nb\n|c", tab, "|  a\n  b|\nc");
is("Shift+Tab: 1 段戻す", "    a|b", back, "  a|b");
is("Shift+Tab: 空白がなければ、何も変わらない", "ab|", back, "ab|");
is("Enter: 同じ深さにそろえる", "  a;|", newline, "  a;\n  |");
is("Enter: { の後は 1 段深く", "if (x) {|", newline, "if (x) {\n  |");
is("Enter: { と } の間では、} を次の行へ", "  f() {|}", newline, "  f() {\n    |\n  }");
is("Enter: 行の印 (// L3) が付いていても、{ が分かる", "  if (x) {  // L3|", newline, "  if (x) {  // L3\n    |");
is("}: 空白だけの行なら 1 段戻す", "  a;\n    |", closeBrace, "  a;\n  }|");
is("}: 文字のある行では、ふつうに打つ", "  a |", closeBrace, null);
is("Ctrl+/: 付ける (いちばん浅い所にそろえる)", "|  a\n    b|", toggleComment, "|  // a\n  //   b|");
is("Ctrl+/: 外す", "|  // a\n  //   b|", toggleComment, "|  a\n    b|");
is("Ctrl+/: 1 行だけ", "  a|", toggleComment, "  // a|");

ok("検索: 小文字なら、大文字も見つける", findAll("Foo foo FOO", "foo").join() === "0,4,8");
ok("検索: 大文字を打ったら、区別する", findAll("Foo foo FOO", "Foo").join() === "0");
ok("検索: 記号をそのまま探す", findAll("a[0] a.b a+b", "a[0]").join() === "0" && findAll("x.y xay", "x.y").join() === "0" && findAll("abc", "").length === 0);
ok("検索: 日本語と絵文字があっても位置がずれない", findAll("😀点İ 点数", "点").join() === "2,5");
ok("行の場所", JSON.stringify([lineRange("ab\ncd\n", 2), lineRange("ab", 9)]) === '[{"from":3,"to":5},{"from":0,"to":2}]');
const errs = errorLines("C:\\a b\\prog.cpp:12:5: error: 'x' was not declared\nE:/r/rt.hpp:9:1: error: 中\nprog.cpp:12:9: error: 2 つ目\nprog.cpp:20:1: fatal error: y\nprog.cpp:30:1: warning: z");
ok("エラーの行: 自分のコードの行だけ、最初の文を取る", JSON.stringify([...errs]) === `[[12,"'x' was not declared"],[20,"y"]]`, JSON.stringify([...errs]));

const dir = mkdtempSync(join(tmpdir(), "clatch-recent-"));
try {
  const file = (n: string) => { const p = join(dir, `${n}.clatch.json`); writeFileSync(p, "{}"); return p; };
  const r = createRecent(join(dir, "data", "recent.json")), a = file("あ"), b = file("b");
  ok("最近: 最初は空", (await r.list()).length === 0);
  await r.add(a); await r.add(b); await r.add(a);
  ok("最近: 新しい順で、同じものは 1 つ", (await r.list()).map((x: any) => x.name).join() === "あ,b");
  rmSync(b);
  ok("最近: なくなったファイルは出さない", (await r.list()).map((x: any) => x.name).join() === "あ");
  for (let i = 0; i < 14; i++) await r.add(file(`n${i}`));
  ok("最近: 10 個まで", (await r.list()).length === 10 && (await r.list())[0].name === "n13");
  writeFileSync(join(dir, "data", "recent.json"), "{こわれた");
  ok("最近: 一覧のファイルが壊れていても動く", (await r.list()).length === 0);
  { // 保存は、別の名前で書き終えてから入れかえる
    const at = join(dir, "save.clatch.json"), big = (c: string) => c.repeat(300000);
    await Promise.all([writeSafe(at, big("a")), writeSafe(at, "bb"), writeSafe(at, big("c")), writeSafe(at, "last")]);
    ok("保存: 重なっても、最後のものが丸ごと残る", readFileSync(at, "utf8") === "last" && !readdirSync(dir).some((n) => n.endsWith(".tmp")), readdirSync(dir).join());
    if (process.platform === "win32") { // Linux では、読み取り専用のファイルも入れかえられる
      chmodSync(at, 0o444);
      const e = await writeSafe(at, "x").then(() => "", (x: Error) => x.message);
      ok("保存: 書けないときは、エラーにして元のファイルを残す", !!e && readFileSync(at, "utf8") === "last" && !readdirSync(dir).some((n) => n.endsWith(".tmp")), e);
      chmodSync(at, 0o666);
      await writeSafe(at, "y");
      ok("保存: 失敗したあとも、また保存できる", readFileSync(at, "utf8") === "y");
    }
    rmSync(at);
  }
  mkdirSync(join(dir, "s")); writeFileSync(join(dir, "s", "x.clatch.json"), "{}"); writeFileSync(join(dir, "s", "y.blocklab.json"), "{}"); writeFileSync(join(dir, "s", "メモ.txt"), "");
  ok("サンプル: プロジェクトだけを並べる", (await listSamples(join(dir, "s"))).map((x: any) => x.name).join() === "x,y" && (await listSamples(join(dir, "nai"))).length === 0);
  for (const f of ["f/model.obj", "f/a/b/深い.txt", "f/a/b/c/深すぎる.txt", "f/node_modules/x.js", "f/.git/x", "f/g.clatch.json", "f/g.exe"]) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), ""); }
  ok("作品のフォルダのファイル", (await listFiles(join(dir, "f"))).join() === "a/b/深い.txt,model.obj" && (await listFiles(join(dir, "nai"))).length === 0, (await listFiles(join(dir, "f"))).join());
  ok("前の名前: 設定の場所は、あるときだけ使う", oldDataDir(dir) === null && (mkdirSync(join(dir, "blocklab")), oldDataDir(dir)) === join(dir, "blocklab"));
  mkdirSync(join(dir, "blocklab-pch")); writeFileSync(join(dir, "blocklab-pch", "a"), "1");
  mkdirSync(join(dir, "blocklab-build")); mkdirSync(join(dir, "clatch-build"));
  moveOldTemp(dir);
  ok("前の名前: 一時フォルダは移す。新しいものがあれば、どちらも触らない", existsSync(join(dir, "clatch-pch", "a")) && !existsSync(join(dir, "blocklab-pch")) && existsSync(join(dir, "blocklab-build")) && existsSync(join(dir, "clatch-build")));
  const auto = file("auto"), old = new Date(Date.now() - 60000);
  utimesSync(a, old, old);
  ok("続き: 元のファイルが変わっていなければ、そこへ保存する", (await resumePath(a, auto)) === a);
  utimesSync(auto, new Date(Date.now() - 120000), new Date(Date.now() - 120000));
  ok("続き: ほかで変わっていたり、消えていたら、保存するときに聞く", (await resumePath(a, auto)) === null && (await resumePath(b, auto)) === null && (await resumePath(undefined, auto)) === null);
} finally { rmSync(dir, { recursive: true, force: true }); }
{ // 自動保存: 画像や音は、変わったものだけを送る
  const fill = createMediaStore(), text = JSON.stringify({ project: JSON.stringify({ a: "@@x:0@@", b: "@@x:1@@", c: "@@x:0@@" }) }), back = (t: string) => JSON.parse(JSON.parse(t).project);
  const p = back(fill(text, { add: { "@@x:0@@": "data:$&A", "@@x:1@@": "data:B" }, keep: ["@@x:0@@", "@@x:1@@"] }));
  ok("自動保存: 印を、画像や音の中身に戻す", p.a === "data:$&A" && p.b === "data:B" && p.c === "data:$&A", JSON.stringify(p));
  ok("自動保存: 2 回目は、送らなくても前のものを使う", back(fill(text, { add: {}, keep: ["@@x:0@@", "@@x:1@@"] })).b === "data:B" && fill("{}", undefined) === "{}");
  fill("", { add: {}, keep: ["@@x:0@@"] });
  let err = "";
  try { fill(text, { add: {}, keep: ["@@x:1@@"] }); } catch (e) { err = String(e); }
  ok("自動保存: もうないものを頼まれたら、失敗にする (エディタが送り直す)", err.includes("中身がありません"), err);
}
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
