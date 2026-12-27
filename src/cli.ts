// 使い方:
//   node src/cli.ts check <file.ir>            型検査
//   node src/cli.ts ir <file.ir>               IRをJSONで表示
//   node src/cli.ts gen <file.ir>              C++を表示
//   node src/cli.ts run <file.ir> [--opt=O2] [--frames=N] [--out=フォルダ] [--headless]   C++生成 -> コンパイル -> 実行
import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { parse, ParseError } from "./parse.ts";
import { check } from "./check.ts";
import { compile, toCpp } from "./build.ts";

const argv = process.argv.slice(2);
const flags = Object.fromEntries(argv.filter((a) => a.startsWith("--")).map((a) => { const [k, v] = a.slice(2).split("="); return [k, v ?? "1"]; }));
const [cmd, file] = argv.filter((a) => !a.startsWith("--"));
if (!cmd || !file || !["check", "ir", "gen", "run"].includes(cmd)) {
  console.error(
    "使い方: node src/cli.ts check <file.ir>   (型検査)\n" +
      "        node src/cli.ts ir <file.ir>      (IRをJSONで表示)\n" +
      "        node src/cli.ts gen <file.ir>     (C++を表示)\n" +
      "        node src/cli.ts run <file.ir> [--opt=O2] [--frames=N] [--out=フォルダ] [--headless]   (生成→コンパイル→実行)",
  );
  process.exit(2);
}

const lineOf = (bid?: string) => (bid ? bid.replace(/^L/, "") : "?");
const src = readFileSync(file, "utf8");

if (cmd === "gen" || cmd === "run") {
  const r = toCpp(src);
  if (!r.ok) {
    r.errors.forEach((m) => console.error(`${file}: ${m}`));
    process.exit(1);
  }
  r.warnings.forEach((d) => console.error(`${file}:${lineOf(d.bid)}: 警告: ${d.msg}`));
  if (cmd === "gen") {
    process.stdout.write(r.cpp);
    process.exit(0);
  }
  const name = basename(file).replace(/\.[^.]*$/, "");
  const useSdl = r.usesStage && !flags.headless; // ステージを使うときだけウィンドウを開く
  if (r.usesStage && flags.headless) console.error("(--headless: ウィンドウを開かず、描画命令を文字で出力します)");
  const c = compile(r.cpp, { outDir: flags.out ?? "out", name, opt: flags.opt, sdl: useSdl });
  if (!c.ok) {
    console.error("C++のコンパイルに失敗しました (生成器の不具合の可能性があります):\n" + c.log);
    process.exit(1);
  }
  const args = flags.frames ? [flags.frames] : [];
  // コスチュームなどは、.ir のあるフォルダ(プロジェクトフォルダ)からの相対パスで読む
  const p = spawnSync(resolve(c.exe), args, { stdio: "inherit", cwd: dirname(resolve(file)) });
  process.exit(p.status ?? 1);
}

let prog;
try {
  prog = parse(src);
} catch (e) {
  if (e instanceof ParseError) {
    console.error(`${file}:${e.line}: 構文エラー: ${e.message}`);
    process.exit(1);
  }
  throw e;
}
if (cmd === "ir") {
  console.log(JSON.stringify(prog, null, 2));
} else {
  const r = check(prog);
  for (const d of r.diags) {
    console.log(`${file}:${lineOf(d.bid)}: ${d.sev === "error" ? "エラー" : "警告"}: ${d.msg}`);
  }
  const errors = r.diags.filter((d) => d.sev === "error").length;
  const warnings = r.diags.length - errors;
  console.log(`エラー ${errors} 件 / 警告 ${warnings} 件 / コルーチン化する関数: ${r.coroutines.length ? r.coroutines.join(", ") : "なし"}`);
  process.exit(errors ? 1 : 0);
}
