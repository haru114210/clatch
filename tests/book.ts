// tests/book の C++ (教科書によくある形) を、そのままブロックに組みかえて動かし、g++ で直接ビルドした答えと比べる。
// 実行: node tests/book.ts [名前の一部…] (g++ が必要)。SH=0/3 なら、3 つに分けた 1 つ目だけ。IR=行 で、型検査のエラーの近くの中間の形を表示する
import "./tmp.ts";
import { spawnSync } from "node:child_process"; import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { DEFS } from "../editor/core/defs.ts"; import { createBlock, newWorkspace } from "../editor/core/edit.ts"; import { convertWorkspace } from "../editor/core/convert.ts"; import { compile, toCpp } from "../src/build.ts";
const here = import.meta.dirname, out = join(tmpdir(), `clatch-book${process.env.CLATCH_WATCH ? "-w" : process.env.CLATCH_FAST ? "-f" : ""}`); mkdirSync(out, { recursive: true });
function toBlocks(src: string) {
  const ws: any = newWorkspace(), b = (d: string, a: Record<string, string> = {}, body?: any[]) => { const x: any = createBlock(ws, DEFS, d); for (const [k, v] of Object.entries(a)) { if (!(k in x.args)) throw new Error(`${d}.${k}`); x.args[k] = { lit: v }; } if (body) x.bodies.body0 = body; return x; };
  const s = src.replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\/\/.*$|\/\*[\s\S]*?\*\//gm, (_m, q) => q ?? "").replace(/^#.*$|^using namespace.*$/gm, "").replace(/\s*\n\s*/g, " ").trim();
  // 1 つずつの宣言に分ける: [頭, { } の中 か undefined]
  const split = (t: string): [string, string | undefined][] => { const r: [string, string | undefined][] = []; let i = 0, from = 0, depth = 0, q = "";
    for (; i < t.length; i++) { const c = t[i]; if (q) { if (c === "\\") i++; else if (c === q) q = ""; continue; } if (c === '"' || (c === "'" && !/\d/.test(t[i - 1] ?? ""))) { q = c; continue; } if (c === "(" || c === "[") depth++; if (c === ")" || c === "]") depth--; if (depth) continue;
      if (c === ":" && /^\s*(public|private|protected)$/.test(t.slice(from, i))) { r.push([t.slice(from, i).trim() + ":", undefined]); from = i + 1; continue; }
      if (c === ";") { const h = t.slice(from, i).trim(); if (h) r.push([h, undefined]); from = i + 1; }
      if (c === "{") { const h = t.slice(from, i).trim(), st = i; let d = 0, p = ""; for (; i < t.length; i++) { const e = t[i]; if (p) { if (e === "\\") i++; else if (e === p) p = ""; continue; } if (e === '"' || (e === "'" && !/\d/.test(t[i - 1] ?? ""))) { p = e; continue; } if (e === "{") d++; if (e === "}" && !--d) break; }
        if (/=\s*$|[\w>]\s*$/.test(h) && !/\)\s*((const|noexcept|override|final|->.*)\s*)*$/.test(h) && !/^(template\s*<.*>\s*)?(struct|class|enum|union|namespace)\b/.test(h)) continue; // 初期値の { }
        r.push([h, t.slice(st + 1, i).trim()]); from = i + 1; } }
    if (t.slice(from).trim()) throw new Error("残り: " + t.slice(from)); return r; };
  const line = (t: string) => (t ? [b("cpp_line", { line: t })] : []), FN = /^(.*?)\s*\((.*)\)\s*((?:const|noexcept|override|final|&&|&|\s)*)$/s;
  const paren = (h: string) => { // 名前 ( 引数 ) うしろ。最初の ( … )。operator () は 2 つ目
    let at = -1; for (let i = 0, d = 0; i < h.length && at < 0; i++) { if (h[i] === "<" && /\w$/.test(h.slice(0, i)) && !/operator\s*$/.test(h.slice(0, i))) d++; else if (h[i] === ">" && d) d--; else if (h[i] === "(" && !d) at = i; } if (/operator\s*$/.test(h.slice(0, at))) at = h.indexOf("(", at + 1); if (at < 0) return null; let d = 0, e = at; for (; e < h.length; e++) { if (h[e] === "(") d++; if (h[e] === ")" && !--d) break; } return { pre: h.slice(0, at).trim(), params: h.slice(at + 1, e).trim(), post: h.slice(e + 1).trim() }; };
  const nameOf = (pre: string) => { const o = /^(.*?)\s*\boperator\s*(.+)$/.exec(pre); if (o) return { ret: o[1].trim(), name: `operator ${o[2].trim()}`, op: o[2].trim() }; const m = /^(.*?[\s&*>])([\w~]+)$/.exec(pre); return m ? { ret: m[1].trim(), name: m[2] } : { ret: "", name: pre }; };
  const field = (h: string) => { let m; const st = /\bstatic /.test(h); h = h.replace(/^((static|inline) )+/, ""); if ((m = /^(.*?[\s&*>])(\w+(?:\[\w+\])*)\s*=\s*(.*)$/s.exec(h))) return b(st ? "decl_static" : "decl", { type: m[1].trim(), name: m[2], value: m[3] }); if ((m = /^(.*?[\s&*>])(\w+)\s*(\{.*\})$/s.exec(h))) return b("decl", { type: m[1].trim(), name: m[2], value: m[3] }); if ((m = /^(.*?[\s&*>])(\w+)((?:\[\w+\])*)$/.exec(h))) return b("decl_uninit", { type: m[1].trim(), name: m[2] + m[3] }); throw new Error("変数: " + h); };
  const member = (cls: string, h: string, body: string | undefined): any => { let m, tp = "";
    if (body !== undefined && (m = /^(struct|class)\s+(\w+)$/.exec(h))) return b(m[1] === "struct" ? "inner_struct" : "inner_class", { name: m[2] }, members(m[2], body));
    if ((m = /^friend\s+(?:class\s+|struct\s+)?(.*)$/.exec(h))) return b("friend_decl", { name: /operator/.test(m[1]) ? `operator ${nameOf(paren(m[1])!.pre).op}` : paren(m[1]) ? nameOf(paren(m[1])!.pre).name : m[1] });
    if ((m = /^template\s*<(.*?)>\s*((?!>).*)$/s.exec(h))) { tp = m[1]; h = m[2]; if (/^friend/.test(h)) return member(cls, h, body); }
    const dflt = h.includes("(") ? /=\s*(default|delete|0)$/.exec(h)?.[1] : undefined; if (dflt) h = h.replace(/=\s*\w+$/, "").trim();
    const p = body === undefined && !dflt ? null : paren(h); if (!p) return field(h);
    let inits = ""; const c = /^(.*?):(.*)$/s.exec(p.post); if (c && !c[1].includes("->")) { p.post = c[1].trim(); inits = c[2].trim(); }
    if (p.pre === `~${cls}` || p.pre === `virtual ~${cls}`) return dflt ? b("ctor_auto_def", { name: `~${cls}`, params: "", mods: "= default" }) : b("dtor_def", { name: cls }, line(body!));
    const ex = /^explicit\s+/.test(p.pre); p.pre = p.pre.replace(/^explicit\s+/, "").replace(/^constexpr\s+/, ""); const E = ex ? "explicit " : "";
    if (p.pre === cls) return dflt ? b("ctor_auto_def", { name: cls, params: p.params, mods: `= ${dflt}` }) : tp ? b("ctor_tmpl_def", { tparam: tp, name: E + cls, params: p.params, inits }, line(body!)) : /noexcept/.test(p.post) ? b("ctor_move_def", { name: E + cls, params: p.params, inits }, line(body!)) : inits ? b("ctor_init_def", { name: E + cls, params: p.params, inits }, line(body!)) : b("ctor_def", { name: E + cls, params: p.params }, line(body!));
    if ((m = /^operator\s+([\w:<>]+)$/.exec(p.pre))) return b(ex ? "explicit_conv_def" : "conv_def", { type: m[1] }, line(body!));
    const st = /^static\s+/.test(p.pre), vi = /^virtual\s+/.test(p.pre), n = nameOf(p.pre.replace(/^(static|virtual)\s+/, "")), a = { ret: n.ret, name: n.name, params: p.params }, cst = /\bconst\b/.test(p.post);
    if (dflt === "0") return b(cst ? "pure_virtual_const_def" : "pure_virtual_def", a); if (dflt) return b("method_auto_def", { ...a, mods: `${p.post} = ${dflt}`.trim() });
    if (tp) return st ? b("method_tmpl_static_def", { tparam: tp, ...a }, line(body!)) : b("method_tmpl_def", { tparam: tp, ...a, mods: p.post }, line(body!));
    return st ? b("method_static_def", a, line(body!)) : vi ? b(cst ? "virtual_const_def" : "virtual_method_def", a, line(body!)) : b("method_mods_def", { ...a, mods: p.post }, line(body!)); };
  const members = (cls: string, body: string) => { const top: any[] = []; let now = top; for (const [h, x] of split(body)) { if (/^(public|private|protected):$/.test(h)) { const k = b(`class_${h.slice(0, -1)}`, {}, []); top.push(k); now = k.bodies.body0; continue; } now.push(member(cls, h, x)); } return top; };
  let n = 0; const top = (...blocks: any[]) => ws.scripts.push({ id: `s${n++}`, x: 0, y: n * 100, blocks });
  for (let [h, body] of split(s)) { let m, tp = "";
    if ((m = /^template\s*<(.*?)>\s*((?!>).*)$/s.exec(h))) { tp = m[1].trim(); h = m[2]; }
    if ((m = /^(struct|class)\s+(\w+)(?:\s+final)?(?:\s*:\s*(.*))?$/.exec(h)) && body !== undefined) { const base = m[3]?.replace(/^(public|private)\s+/, ""), ms = members(m[2], body), kids = tp && m[1] === "struct" ? [b("class_public", {}, ms)] : ms; top(tp ? b("template_class", { tparam: tp.replace(/^typename /, ""), name: base ? `${m[2]} : public ${base}` : m[2] }, kids) : base ? b(`${m[1]}_extends`, { name: m[2], base }, ms) : b(`${m[1]}_def`, { name: m[2] }, ms)); continue; }
    if ((m = /^namespace (\w+)$/.exec(h)) && body !== undefined) { top(b("namespace_def", { name: m[1] }, members("", body))); continue; }
    if ((m = /^enum class (\w+)$/.exec(h))) { top(b("enum_def", { name: m[1], members: body! })); continue; }
    if (tp && (m = /^concept (\w+)\s*=\s*(.*)$/s.exec(h))) { const d: any = b("concept_def"); const ks = Object.keys(d.args); d.args[ks.find((k) => /tparam/.test(k))!] = { lit: tp }; d.args.name = { lit: m[1] }; d.args[ks.find((k) => k !== "name" && !/tparam/.test(k))!] = { lit: m[2] }; top(d); continue; }
    if ((m = /^using (\w+)\s*=\s*(.*)$/.exec(h))) { top(b("using_def", { name: m[1], type: m[2] })); continue; }
    if (body === undefined) { if ((m = /^(?:const|constexpr) (.*?) (\w+)\s*=\s*(.*)$/.exec(h))) top(b("global_const", { type: m[1], name: m[2], value: m[3] })); else if (!paren(h) || /=/.test(h)) top(field(h)); continue; }
    if ((m = /^template\s*<>\s*(.*)$/s.exec(h)) || (!tp && /^template\s*<>/.test(h))) throw new Error("template <> は道具が未対応");
    const p = paren(h)!, f = nameOf(p.pre.replace(/^(constexpr|inline)\s+/, "")); const ne = /noexcept/.test(p.post);
    if (f.name === "main") { top(b("main"), ...line(body.replace(/\breturn 0;\s*$/, ""))); continue; }
    if (f.op) { top(tp ? b("template_operator_def", { tparam: tp, ret: f.ret, op: f.op, params: p.params }, line(body)) : b("operator_def", { ret: f.ret, op: f.op, params: p.params }, line(body))); continue; }
    if (tp) top(b("template_noexcept_func", { tparam: tp, ret: f.ret, name: f.name, params: p.params }, line(body))); else top(b(ne ? "func_noexcept_def" : "func_def", { ret: f.ret, name: f.name, params: p.params }), ...line(body)); }
  return ws; }
const [part, of] = (process.env.SH ?? "0/1").split("/").map(Number);
let good = 0, all = 0; const only = process.argv.slice(2);
for (const f of readdirSync(join(here, "book")).filter((x) => x.endsWith(".cpp") && (!only.length || only.some((o) => x.includes(o)))).sort().filter((_, i) => i % of === part)) { all++; const src = readFileSync(join(here, "book", f), "utf8"), nm = f.slice(0, 2), title = f.replace(".cpp", ""), ng = (t: string) => console.log(`NG  ${title}: ${t.slice(0, 900)}`);
  const ref = join(out, `${nm}_ref.exe`), full = join(out, `${nm}_ref.cpp`); writeFileSync(full, `#include <bits/stdc++.h>\nusing namespace std;\n${src}`);
  const g = spawnSync("g++", ["-std=c++20", "-O1", "-o", ref, full], { encoding: "utf8" }); if (g.status) { ng("元の C++ がビルドできない\n" + g.stderr.split("\n").filter((l) => /error/.test(l)).join("\n")); continue; }
  const want = spawnSync(ref, [], { encoding: "utf8", input: "12 abc 3.5\n一行 の 文\n7\n" });
  try { const c = convertWorkspace(toBlocks(src), DEFS); const er = c.diags.filter((d) => d.sev === "error"); if (er.length) { ng("変換: " + er.map((d) => d.msg).join(" | ")); continue; } const r = toCpp(c.text); if (!r.ok) { if (process.env.IR) console.log(c.text.split("\n").map((l, i) => `${i + 1} ${l}`).slice(+process.env.IR - 6, +process.env.IR + 3).join("\n")); ng("型検査: " + r.errors.join(" | ")); continue; }
    const cp = join(out, nm); writeFileSync(`${cp}.cpp`, r.cpp); const x = compile(r.cpp, { outDir: out, name: nm }); if (!x.ok) { ng("g++: " + x.log.split("\n").filter((l) => /error/.test(l)).join("\n")); continue; }
    const got = spawnSync(x.exe, [], { encoding: "utf8", input: "12 abc 3.5\n一行 の 文\n7\n" }), n = (t: string) => t.replace(/\r/g, "").trimEnd(); if (n(got.stdout) === n(want.stdout) && got.status === want.status) good++; else { const a = n(want.stdout).split("\n"), z = n(got.stdout).split("\n"), i = a.findIndex((l, k) => l !== z[k]); ng(`${i + 1} 行目 本物「${a[i]}」 CLatch「${z[i]}」 (終わりの番号 ${want.status} と ${got.status}) ${got.stderr.slice(0, 300)}`); }
  } catch (e) { ng("道具: " + (e as Error).stack!.split("\n").slice(0, 3).join(" ")); } }
console.log(`${good}/${all} 本物の C++ と同じ`);
process.exit(good === all ? 0 : 1);
