// IR のテキスト -> C++。構文・型検査・生成までをまとめた入口 (node の機能に依存しない)。
// エディタのメインプロセスには、これを bundle した dist/compiler.cjs を使う。
import { check } from "./check.ts";
import type { Diag } from "./check.ts";
import { generate } from "./gen.ts";
import { parse, ParseError } from "./parse.ts";

export interface LineDiag {
  line: number | null; // IR テキストの行 (不明なら null)
  msg: string;
  sev: "error" | "warning";
}
export interface Names { members: [at: number, id: string][]; kin: [string, string][] }
export type Compiled =
  | { names?: Names } & ({ ok: true; cpp: string; watch?: string; fast?: string; warnings: Diag[]; diags: LineDiag[]; usesStage: boolean }
  | { ok: false; errors: string[]; diags: LineDiag[] });

const lineOf = (bid?: string) => (bid && /^L\d+$/.test(bid) ? Number(bid.slice(1)) : null);

// still: 仕掛けだけを足して、速い形への書きかえはしない (テスト用)。"each" なら、くり返しの中でも、いつも変数そのものを使う。
// watch: 止めて今の値を見るための仕掛けを、同じ行の中に足した C++ も作る。fast: 「速い」「とても速い」と書き出しで使う、裏で速く書きかえた C++ も作る (どちらも codes には出さない)
export function toCpp(src: string, opt: { watch?: boolean; fast?: boolean; still?: boolean | "each" } = {}): Compiled {
  let prog;
  try {
    prog = parse(src);
  } catch (e) {
    if (e instanceof ParseError) return { ok: false, errors: [`${e.line}行目: 構文エラー: ${e.message}`], diags: [{ line: e.line, msg: `構文エラー: ${e.message}`, sev: "error" }] };
    throw e;
  }
  const r = check(prog), names: Names = { members: r.members, kin: r.kin };
  const diags: LineDiag[] = r.diags.map((d) => ({ line: lineOf(d.bid), msg: d.msg, sev: d.sev }));
  const errors = r.diags.filter((d) => d.sev === "error");
  if (errors.length) return { ok: false, errors: errors.map((d) => `${lineOf(d.bid) ?? "?"}行目: ${d.msg}`), diags, names };
  try {
    const cpp = generate(prog, r), watch = opt.watch ? generate(prog, r, { watch: true, still: opt.still }) : undefined, fast = opt.fast ? generate(prog, r, { fast: true }) : undefined;
    const same = (t?: string) => t !== undefined && t.split("\n").length === cpp.split("\n").length; // 行がずれると、エラーの場所が分からなくなる
    return { ok: true, cpp, ...(same(watch) ? { watch } : {}), ...(same(fast) && fast !== cpp ? { fast } : {}), warnings: r.diags, diags, usesStage: r.usesStage, names };
  } catch (e) { // 型検査のすり抜け。エディタを止めずに、場所を知らせる
    const m = /\(L(\d+)\)/.exec((e as Error).message);
    const msg = `ここは C++ にできませんでした (${(e as Error).message})`;
    return { ok: false, errors: [msg], diags: [...diags, { line: m ? Number(m[1]) : null, msg, sev: "error" }] };
  }
}
