// 日本語の入った場所で動くかのテスト (Windows のユーザー名が日本語だと、一時フォルダの場所にも日本語が入る)。本物の g++ と SDL3 を使う。
// 実行: node tests/jp_path.ts
import { execFile, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { toCpp } from "../src/pipeline.ts";
import { makePng } from "./png_util.ts";

const require = createRequire(import.meta.url);
const { createRunner } = require("../runner.cjs"), { createPch } = require("../pch.cjs");
let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const root = mkdtempSync(join(tmpdir(), "clatch-jp-"));
// 「ソ」「表」は、Shift_JIS の 2 バイト目が \ と同じになる字
const user = join(root, "田中 ソ表"), runtimeDir = join(user, "エディタ", "runtime"), projectDir = join(user, "作品");
mkdirSync(projectDir, { recursive: true });
cpSync(fileURLToPath(new URL("../runtime", import.meta.url)), runtimeDir, { recursive: true });
process.env.TMP = process.env.TEMP = user;
process.env.SDL_VIDEODRIVER = "dummy"; // ウィンドウを出さない
process.env.CLATCH_JP = "値ソ";
const r = toCpp(`costume a#c1 "絵ソ.png"
main {
  write_text_file("データ表.txt", "い")
  append_text_file("データ表.txt", "ろ")
  print(read_text_file("データ表.txt"))
  print(file_exists("データ表.txt"))
  print(file_exists("ない表.txt"))
  print(env_get("CLATCH_JP"))
  print(len(env_get("CLATCH_NAI")))
  stamp("a", 0, 0)
  wait_frame
  print("おわり")
}
`);
if (!r.ok) throw new Error(r.errors.join("\n"));
const pch = createPch({ execFile, dir: join(user, "clatch-pch"), runtimeDir });
const runner = createRunner({ execFile, spawn, tmpDir: join(user, "clatch-build"), runtimeDir, pch });
const png = `data:image/png;base64,${makePng({ w: 1, h: 1, colorType: 6, depth: 8, samples: [[1, 2, 3, 4]] }).toString("base64")}`;
try {
  for (const what of ["1 回目 (部品なし)", "2 回目 (先に作った部品を使う)"]) {
    let out = "", code: number | null = null;
    const b = await runner.build({ cpp: r.cpp, opt: "O0", projectDir, assets: [{ path: "絵ソ.png", dataUrl: png }] }, (k: string, d: any) => { if (k === "exit") code = d; else out += d; });
    ok(`${what}: ビルドできる`, b.ok, b.log);
    for (let i = 0; b.ok && i < 200 && code === null && !out.includes("おわり"); i++) await sleep(50);
    ok(`${what}: 画像・ファイル・環境変数を読める`, out.replace(/\r/g, "") === "いろ\n1\n0\n値ソ\n0\nおわり\n", JSON.stringify(out));
    runner.stop();
    while (pch.busy()) await sleep(50);
  }
  ok("ファイル: 名前が文字化けしない", existsSync(join(projectDir, "データ表.txt")) && readFileSync(join(projectDir, "データ表.txt"), "utf8") === "いろ");
} finally { runner.stop(); await sleep(500); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
