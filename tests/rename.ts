// 名前の変更 (F2) のテスト。名前を 1 つずつ変えて、名前だけを戻せば、元と同じ C++ になることを確かめる (g++ は使わない)
// 実行: node tests/rename.ts (SH=0/3 で 3 つに分けた 1 つ目だけ。大きな作品があるので、分けて同時に流すと早い)
import { readFileSync } from "node:fs";
import { convertWorkspace } from "../editor/core/convert.ts";
import { DEFS } from "../editor/core/defs.ts";
import { eachBlock, projectFromJson, renameTarget, renameUses } from "../editor/core/edit.ts";
import type { Workspace } from "../editor/core/edit.ts";
import { usesOf } from "../editor/core/merge.ts";
import { isGlobalScript } from "../editor/core/model.ts";
import { applyPlan, memberPlan, methodName, renameType, typeName } from "../editor/core/rename.ts";
import { toCpp } from "../src/pipeline.ts";

const [part, parts] = (process.env.SH ?? "0/1").split("/").map(Number);
let turn = 0; // 分けて流すときの順番
let n = 0, total = 0, failed = 0;
const ok = (name: string, good: boolean, note = "") => { total++; if (!good) { failed++; console.log("NG ", name, note); } };
// d はブロックの種類、body は中身、pub は class の public: の中身。ほかは欄の文字
const blk = (b: any): any => ({ id: `b${++n}`, def: b.d, args: Object.fromEntries(Object.entries(b).filter(([k]) => !["d", "pub", "body"].includes(k)).map(([k, v]) => [k, { lit: v }])),
  ...(b.pub ? { bodies: { body0: [blk({ d: "class_public", body: b.pub })] } } : b.body ? { bodies: { body0: b.body.map(blk) } } : {}) });
// prettier-ignore
const cases:[string,any[][]][]=[
  ["継承と virtual", [[{d:"class_def",name:"A",pub:[{d:"decl",type:"int",name:"hp",value:"3"},{d:"virtual_method_def",ret:"int",name:"power",params:"",body:[{d:"return",value:"hp"}]}]}],[{d:"class_extends",name:"B",base:"A",pub:[{d:"override_method_def",ret:"int",name:"power",params:"",body:[{d:"return",value:"hp * 2"}]}]}],[{d:"struct_def",name:"C",body:[{d:"decl",type:"int",name:"hp",value:"1"},{d:"method_def",ret:"int",name:"power",params:"int hp",body:[{d:"return",value:"hp + this->hp"}]}]}],[{d:"main"},{d:"decl",type:"B",name:"b",value:"B()"},{d:"decl",type:"C",name:"c",value:"C()"},{d:"print",value:"b.hp + c.hp + b.power() + c.power(c.hp)"},{d:"decl",type:"int",name:"hp",value:"b.hp"},{d:"print",value:"hp + b.hp"},{d:"set",target:"c.hp",value:"hp"},{d:"print",value:"\"hp \" + to_string(c.hp)"}]]],
  ["コンストラクタとポインタ",[[{d:"class_def",name:"P",pub:[{d:"decl",type:"int",name:"x",value:"0"},{d:"decl",type:"int",name:"y",value:"0"},{d:"ctor_init_def",name:"P",params:"int x, int y",inits:"x(x), y(y + x)",body:[{d:"print",value:"x + this->x"}]},{d:"method_static_def",ret:"P",name:"make",params:"int x",body:[{d:"return",value:"P(x, x)"}]}]}],[{d:"main"},{d:"decl",type:"P",name:"p",value:"P::make(3)"},{d:"decl",type:"P*",name:"q",value:"&p"},{d:"print",value:"q->x + (*q).x + p.y"},{d:"decl",type:"list<P>",name:"l",value:"{P(1, 2), p}"},{d:"for_each",name:"e",list:"l",body:[{d:"print",value:"e.x"}]},{d:"decl_auto",name:"f",value:"[&](const P& a, const P& b) { return a.x < b.x; }"},{d:"print",value:"f(p, l[0]) ? l[0].x : l[1].y"}]]],
  ["template",[[{d:"template_class",tparam:"typename T",name:"Box",pub:[{d:"decl",type:"T",name:"v",value:"T{}"},{d:"method_def",ret:"T",name:"get",params:"",body:[{d:"return",value:"v"}]}]}],[{d:"template_func",tparam:"typename T",ret:"auto",name:"twice",params:"const T& a",body:[{d:"return",value:"a.v + a.v"}]}],[{d:"main"},{d:"decl",type:"Box<int>",name:"b",value:"Box<int>()"},{d:"set",target:"b.v",value:"4"},{d:"print",value:"b.get() + twice(b) + b.v"}]]],
  ["標準と同じ名前の項目", [[{d:"struct_def",name:"S",body:[{d:"decl",type:"float",name:"size",value:"1"},{d:"decl",type:"int",name:"first",value:"2"},{d:"decl",type:"list<int>",name:"xs",value:"{}"}]}],[{d:"main"},{d:"decl",type:"S",name:"s",value:"{}"},{d:"decl",type:"list<S>",name:"all",value:"{}"},{d:"decl",type:"pair<int, int>",name:"p",value:"{1, 2}"},{d:"print",value:"s.size + s.xs.size() + all.size()"},{d:"print",value:"p.first + s.first"},{d:"for",type:"int",name:"i",start:"0",cond:"i < s.xs.size()",step:"i++",body:[{d:"print",value:"all[i].size"}]}]]],
  ["標準と同じ名前のメソッド", [[{d:"class_def",name:"Q",pub:[{d:"decl",type:"list<int>",name:"xs",value:"{}"},{d:"method_def",ret:"int",name:"size",params:"",body:[{d:"return",value:"xs.size()"}]}]}],[{d:"main"},{d:"decl",type:"Q",name:"q",value:"{}"},{d:"decl",type:"list<Q>",name:"qs",value:"{}"},{d:"print",value:"q.size() + qs.size() + q.xs.size()"}]]],
  ["外に書いたメソッド",[[{d:"struct_def",name:"S",body:[{d:"decl",type:"int",name:"n",value:"2"}]}],[{d:"func_def",ret:"int",name:"S::add",params:"int k"},{d:"add_to",target:"n",value:"k"},{d:"return",value:"n"}],[{d:"main"},{d:"decl",type:"S",name:"s",value:"S{}"},{d:"print",value:"s.add(3) + s.n"},{d:"raw_cpp",code:"s.n = 5;"},{d:"cpp_line",line:"s.add(1)"}]]]];
const plain = (cpp: string) => cpp.replace(/this->|u::/g, "").replace(/ \/\/.*$/gm, ""); // 名前がかぶっているときだけ付くもの
// 変えたあとの C++ は、名前だけが違うか。元の C++ で、かぶるために v_b12 や p_b3_p0 になっていた名前は、かぶらなくなると元の名前で出る
const WORD = /[\p{L}\p{N}_]+/gu;
function same(base: string, now: string, id: string, from: string): boolean {
  const a = plain(base), b = plain(now), x = a.match(WORD) ?? [], y = b.match(WORD) ?? [];
  if (a.replace(WORD, "_").replace(/ +$/gm, "") !== b.replace(WORD, "_").replace(/ +$/gm, "") || x.length !== y.length) return false;
  return x.every((w, i) => w === y[i] || y[i].replaceAll("zzQ", from) === w || (/^[vp]_b\d+(_p\d+)?$/.test(w) && (w === `v_${id}` ? y[i] === "zzQ" : y[i] === from)));
}
function every(title: string, json: string, tail = "") {
  const load = (): Workspace => projectFromJson(json, DEFS).ws, base = toCpp(convertWorkspace(load(), DEFS).text + tail);
  ok(`${title}: 元の作品`, base.ok, base.ok ? "" : base.errors.join(" / "));
  if (!base.ok) return;
  const c0 = convertWorkspace(load(), DEFS), names0 = toCpp(c0.text + tail).names!; // 変える前のものは、どの名前でも同じ
  const ids: string[] = [];
  for (const s of load().scripts) eachBlock(s.blocks, (b) => { if (renameTarget(b) || methodName(b) || typeName(b)) ids.push(b.id); });
  for (const id of ids) {
    if (turn++ % parts !== part) continue;
    const ws = load(), home = ws.scripts.find((s) => { let r = false; eachBlock(s.blocks, (b) => { if (b.id === id) r = true; }); return r; })!;
    let b!: Parameters<typeof renameTarget>[0];
    eachBlock(home.blocks, (x) => { if (x.id === id) b = x; });
    const t = renameTarget(b), from = t?.name ?? methodName(b) ?? typeName(b)!;
    if (from === "u") continue; // u は、作る C++ の中でも使う名前なので、形が変わる
    const plan = typeName(b) ? null : memberPlan(ws, c0, names0, id, from);
    if (typeName(b)) renameType(ws, from, "zzQ");
    else if (plan) applyPlan(ws, plan.edits, from, "zzQ");
    else renameUses(ws, usesOf(ws), t!.id, from, "zzQ", (s) => isGlobalScript(home.blocks) || home.blocks[0].id === id || s === home);
    const a = b.args.name;
    if (a && "lit" in a && !a.lit.includes("zzQ")) b.args.name = { lit: a.lit.replace(from, "zzQ") };
    const r = toCpp(convertWorkspace(ws, DEFS).text + tail);
    ok(`${title}: ${b.def} ${from} (${id})`, r.ok && !plan?.unsure && same(base.cpp, r.cpp, id, from), r.ok ? `違う C++ (分からない所 ${plan?.unsure})` : r.errors.slice(0, 2).join(" / "));
  }
}
for (const [title, scripts] of cases) { n = 0; every(title, JSON.stringify({ version: 1, nextId: 900, scripts: scripts.map((l, i) => ({ id: `s${i}`, x: 0, y: i * 200, blocks: l.map(blk) })) })); }
for (const f of ["coin_jump", "star_catch", "donut3d", "suzanne", "wave_grid", "endless_island"]) {
  const p = JSON.parse(readFileSync(new URL(`../examples/${f}.clatch.json`, import.meta.url), "utf8")), sp = p.sprites?.[0] ?? { ws: p };
  every(f, JSON.stringify({ version: 1, nextId: sp.ws.nextId, scripts: sp.ws.scripts }),
    (sp.costumes ?? []).map((c: any, i: number) => `costume _#c${i} name ${JSON.stringify(c.name)} "c${i}.png"${(c.hits ?? []).flatMap((g: any) => g.shapes.map(() => ` hit ${JSON.stringify(g.name)} rect 0 0 20 20`)).join("")}\n`).join("") + (sp.sounds ?? []).map((s: any, i: number) => `sound _#s${i} name ${JSON.stringify(s.name)} "s${i}.wav"\n`).join(""));
}
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
