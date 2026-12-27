// ゲームの書き出し (exporter.cjs) のテスト。後半は本物の g++ と SDL3 で書き出し、g++ のない PATH で動かす。
// 実行: node tests/exporter.ts (g++ と SDL3 が必要。Linux でも動く)
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeWav } from "../editor/core/sound.ts";
import { toCpp } from "../src/pipeline.ts";

const { createSdlFinder } = createRequire(import.meta.url)("../toolcheck.cjs");
const { safeName, targetDir, dataFiles, exportGame, exportZip } = createRequire(import.meta.url)("../exporter.cjs");
let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); } };
const root = mkdtempSync(join(tmpdir(), "clatch-export-test-"));
const deps = { execFile, tmpDir: join(root, "tmp"), runtimeDir: fileURLToPath(new URL("../runtime", import.meta.url)),
  findSdl: createSdlFinder({ execFile, exists: async (p: string) => existsSync(p), dir: fileURLToPath(new URL("../vendor/sdl3-linux-x64", import.meta.url)) }) };
const EXE = process.platform === "win32" ? ".exe" : "";
const cppOf = (ir: string) => { const r = toCpp(ir); if (!r.ok) throw new Error(r.errors.join("\n")); return r.cpp; };
try {
  ok("名前: 使えない文字と名前をよける", safeName('a/b:c?') === "a_b_c_" && safeName(" .. ") === "game" && safeName("CON") === "_CON" && safeName("流れ星 1.0") === "流れ星 1.0");
  {
    const p = join(root, "t");
    mkdirSync(join(p, "g"), { recursive: true });
    ok("場所: 空のフォルダは使う", (await targetDir(p, "g")).dir === join(p, "g"));
    writeFileSync(join(p, "g", "memo.txt"), "大事");
    const other = await targetDir(p, "g");
    ok("場所: 関係のないフォルダには書かず、番号を付ける", other.dir === join(p, "g (2)") && !other.replace);
    writeFileSync(join(p, "g", `g${EXE}`), "");
    ok("場所: 前の書き出しなら、上書きか聞く", (await targetDir(p, "g")).replace === true);
  }
  {
    const fake = (code: string | number, log: string) => ({ ...deps, execFile: (_c: string, _a: string[], _o: any, cb: any) => cb(Object.assign(new Error("x"), { code }), "", log) });
    const d = join(root, "none");
    ok("失敗: g++ がない / SDL3 がない", (await exportGame(fake("ENOENT", ""), { cpp: "" }, d, "g")).missing === "gpp" && (await exportGame(fake(1, "ld.exe: cannot find -l:libSDL3.dll.a: No such file"), { cpp: "" }, d, "g")).missing === "sdl");
    ok("失敗: 出す先には何も作らない", !existsSync(d));
  }
  {
    const d = join(root, "読む"), at = (cpp: string) => dataFiles(cpp, d).then((x: string[]) => x.sort().join());
    mkdirSync(join(d, "map"), { recursive: true });
    for (const f of ["a.obj", "地図.txt", "save.txt", "map/1.txt", "g.blocklab.json", "g.clatch.json"]) writeFileSync(join(d, f), f);
    writeFileSync(join(root, "秘密.txt"), "x");
    ok("読むファイル: 名前が出てくるものだけを入れる", await at('rt_read_text_file(std::string("a.obj"), "b1"); f("地図.txt"); g("map/1.txt"); h("nai.txt"); i("こんにちは");') === ["a.obj", join("map", "1.txt"), "地図.txt"].sort().join());
    ok("読むファイル: 同じ行に空の文字列があってもよい", await at('f(""); g("", "a.obj"); h("" + "地図.txt");') === ["a.obj", "地図.txt"].sort().join(), await at('f(""); g("", "a.obj"); h("" + "地図.txt");'));
    mkdirSync(join(d, "model"), { recursive: true });
    writeFileSync(join(d, "model", "木.obj"), "mtllib 木の 色.mtl\r\nmtllib ない.mtl\nmtllib ../../秘密.txt\nf 1 2 3\n"); writeFileSync(join(d, "model", "木の 色.mtl"), "Kd 1 1 1\nmap_Kd 葉 1.png\r\nmap_Kd C:\\nai\\幹.png\nmap_Kd -s 1 1 a.png\nmap_Kd ../../秘密.txt\nmap_Kd ない.png\n"); for (const f of ["葉 1.png", "幹.png", "a.png", "使わない.png"]) writeFileSync(join(d, "model", f), f);
    for (const f of ["rt_model3d", "rt_model3d_rad"]) ok(`読むファイル: 3D モデルと材料と絵 (${f})`, await at(`${f}("model/木.obj", 0, 0); rt_write_text_file("x.txt", "");`) === ["木.obj", "木の 色.mtl", "葉 1.png", "幹.png", "a.png"].map((x) => join("model", x)).sort().join(), await at(`${f}("model/木.obj", 0, 0); rt_write_text_file("x.txt", "");`));
    ok("読むファイル: フォルダの外と、プロジェクトは入れない", await at(`f("../秘密.txt"); f(${JSON.stringify(join(root, "秘密.txt"))}); f("map/../../秘密.txt"); f("g.blocklab.json"); f("g.clatch.json");`) === "" && (await dataFiles('f("a.obj")', undefined)).length === 0);
    ok("読むファイル: 書き込みもするなら、読む命令に書いた名前だけ", await at('std::string s = "save.txt"; rt_write_text_file(s, t, "b1"); rt_read_text_file(std::string("a.obj"), "b2"); std::ifstream in("地図.txt");') === ["a.obj", "地図.txt"].sort().join());
  }
  if (process.platform === "win32") {
    const env: Record<string, string> = { SystemRoot: process.env.SystemRoot!, WINDIR: process.env.WINDIR!, TEMP: tmpdir(), PATH: `${process.env.SystemRoot}\\System32` }; // g++ のない PC のかわり
    const png = `data:image/png;base64,${readFileSync(new URL("../examples/star.png", import.meta.url)).toString("base64")}`;
    const wavBytes = Buffer.from(encodeWav([Float32Array.from({ length: 4410 }, (_, i) => Math.sin(i / 10) / 3)], 44100)), wav = { path: "s0.wav", dataUrl: `data:audio/wav;base64,${wavBytes.toString("base64")}` };
    env.SDL_AUDIO_DRIVER = "dummy"; // テスト中に音を出さない
    const game = cppOf('costume _#c1 name "星" "c0.png"\nsound _#s1 name "ピッ" "s0.wav"\nmain {\n  sound_play("ピッ")\n  while true {\n    clear_all()\n    stamp("星", 100, 100)\n    wait_frame\n  }\n}\n');
    const text = cppOf('main {\n  print("こんにちは")\n}\n');
    const obj = join(root, "読む"), reads = cppOf('main {\n  print(read_text_file("a.obj"))\n  print(read_text_file("地図.txt"))\n}\n');
    const rz = await exportZip(deps, { cpp: reads, projectDir: obj }, join(root, "読むゲーム.zip"), "読むゲーム");
    const rd = await exportGame(deps, { cpp: reads, projectDir: obj }, join(root, "読むゲーム"), "読むゲーム");
    const rr = rd.ok ? spawnSync(rd.exe, [], { cwd: join(root, "読むゲーム"), env, encoding: "utf8", timeout: 15000 }) : null;
    ok("読むファイル: 書き出したフォルダに入っていて、そのまま動く", rr?.status === 0 && rr.stdout.replace(/\s+/g, " ").trim() === "a.obj 地図.txt" && rz.files?.length === 2, `${rd.log} ${rz.log} ${rr?.status} ${rr?.stdout} ${rr?.stderr}`);
    const d1 = join(root, "日本語 フォルダ", "星ゲーム"), d2 = join(root, "text");
    const zip = join(root, "星ゲーム.zip");
    const d3 = join(root, "1個"), two = game.replace('"c0.png"', '"c1.png"');
    const [s, bad, z, a, b] = await Promise.all([
      exportGame(deps, { cpp: two, assets: [{ path: "c0.png", dataUrl: "data:image/png;base64,AAAA" }, { path: "c1.png", dataUrl: png }, wav] }, d3, "星ゲーム", true),
      exportGame(deps, { cpp: game, assets: [{ path: "c0.png", dataUrl: "data:image/png;base64,AAAA" }] }, join(root, "bad"), "bad", true),
      exportZip(deps, { cpp: game, assets: [{ path: "c0.png", dataUrl: png }, wav] }, zip, "星ゲーム"), exportGame(deps, { cpp: game, assets: [{ path: "c0.png", dataUrl: png }, wav] }, d1, "星ゲーム"), exportGame(deps, { cpp: text }, d2, "text")]);
    ok("書き出し: 画面を使うゲーム", a.ok, a.log);
    ok("書き出し: 中身は exe・SDL3.dll・data だけ", a.ok && readdirSync(d1).sort().join() === ["SDL3.dll", "data", "星ゲーム.exe"].sort().join() && readdirSync(join(d1, "data")).sort().join() === "c0.png,s0.wav" && readFileSync(join(d1, "data", "s0.wav")).equals(wavBytes));
    if (a.ok) {
      const plain = join(root, "plain.exe"); // objdump は、日本語の場所を開けないことがある
      const dllsOf = (exe: string) => { copyFileSync(exe, plain); return [...execFileSync("objdump", ["-p", plain], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).matchAll(/DLL Name: (\S+)/g)].map((m) => m[1]).filter((n) => !existsSync(join(process.env.SystemRoot!, "System32", n)) && !/^api-ms-win-crt/i.test(n)); };
      ok("書き出し: Windows にない DLL は SDL3 だけ", dllsOf(a.exe).join() === "SDL3.dll");
      ok("exe 1個: 作れて、できるのは exe だけ", s.ok && readdirSync(d3).join() === "星ゲーム.exe", s.log);
      ok("exe 1個: Windows にない DLL は使わない", s.ok && !dllsOf(s.exe).length);
      const q = spawnSync(s.exe, ["30"], { cwd: root, env, encoding: "utf8", timeout: 15000 });
      ok("exe 1個: 中に入れた 2 番目の画像と、音を読んで動く", q.status === 0, `${q.status} ${q.stderr}`);
      ok("exe 1個: 壊れた画像でも、作るところまではできる", bad.ok, bad.log);
      const r = spawnSync(a.exe, ["30"], { cwd: root, env, encoding: "utf8", timeout: 15000 });
      ok("実行: 別の場所から起動しても、画像と音を読んで動く", r.status === 0, `${r.status} ${r.stderr}`);
    }
    ok("zip: 作れる", z.ok, z.log);
    if (z.ok) { // Windows の標準の機能で展開できて、そのまま動く
      const to = join(root, "zip"), x = spawnSync("powershell", ["-NoProfile", "-Command", "Expand-Archive -LiteralPath $env:Z -DestinationPath $env:D"], { env: { ...process.env, Z: zip, D: to }, encoding: "utf8" });
      ok("zip: 展開すると、フォルダの書き出しと同じ中身", x.status === 0 && readdirSync(to).join() === "星ゲーム" && readdirSync(join(to, "星ゲーム"), { recursive: true }).sort().join() === readdirSync(d1, { recursive: true }).sort().join(), x.stderr);
      ok("zip: 中のファイルが壊れていない", ["SDL3.dll", "data/c0.png"].every((f) => readFileSync(join(to, "星ゲーム", f)).equals(readFileSync(join(d1, f)))));
      const r = spawnSync(join(to, "星ゲーム", "星ゲーム.exe"), ["30"], { cwd: root, env, encoding: "utf8", timeout: 15000 });
      ok("zip: 展開したゲームが動く", r.status === 0, `${r.status} ${r.stderr}`);
    }
    ok("書き出し: 画面を使わないものは exe だけ", b.ok && readdirSync(d2).join() === "text.exe", b.log);
    if (b.ok) { const r = spawnSync(b.exe, [], { cwd: root, env, encoding: "utf8", timeout: 15000 }); ok("実行: 文字が出て、待たずに終わる (コンソールから)", r.status === 0 && r.stdout.trim() === "こんにちは", r.stdout); }
  }
  if (process.platform === "linux") {
    const env = { PATH: "/nai", HOME: root, SDL_VIDEO_DRIVER: "dummy", SDL_AUDIO_DRIVER: "dummy" }; // g++ のない PC のかわり。窓も音も出さない
    const png = `data:image/png;base64,${readFileSync(new URL("../examples/star.png", import.meta.url)).toString("base64")}`;
    const game = cppOf('costume _#c1 name "星" "c0.png"\nmain {\n  while true {\n    clear_all()\n    stamp("星", 100, 100)\n    wait_frame\n  }\n}\n');
    const reads = cppOf('main {\n  print(read_text_file("a.obj"))\n  print(read_text_file("地図.txt"))\n}\n'), assets = [{ path: "c0.png", dataUrl: png }];
    const d1 = join(root, "日本語 フォルダ", "星ゲーム"), d2 = join(root, "読むゲーム"), zip = join(root, "星ゲーム.zip");
    const [a, b, z] = await Promise.all([exportGame(deps, { cpp: game, assets }, d1, "星ゲーム"), exportGame(deps, { cpp: reads, projectDir: join(root, "読む") }, d2, "読むゲーム"), exportZip(deps, { cpp: game, assets }, zip, "星ゲーム")]);
    ok("Linux: 中身は、ゲーム・SDL3・data だけ", a.ok && readdirSync(d1).sort().join() === ["data", "libSDL3.so.0", "星ゲーム"].sort().join(), `${a.log} ${a.ok && readdirSync(d1)}`);
    if (a.ok) {
      const libs = execFileSync("ldd", [a.exe], { encoding: "utf8" });
      ok("Linux: 自分のフォルダの SDL3 を使い、C++ の部品は中に入れる", libs.includes(`=> ${join(d1, "libSDL3.so.0")}`) && !/libstdc\+\+|libgcc_s/.test(libs), libs);
      const r = spawnSync(a.exe, ["30"], { cwd: "/", env, encoding: "utf8", timeout: 15000 });
      ok("Linux: 別の場所から起動しても、画像を読んで動く", r.status === 0, `${r.status} ${r.signal} ${r.stderr}`);
      rmSync(join(d1, "data", "c0.png"));
      const q = spawnSync(a.exe, ["30"], { cwd: "/", env, encoding: "utf8", timeout: 15000 });
      ok("Linux: 画像がなければ、日本語で知らせて止まる", q.status !== 0 && q.stderr.includes("コスチュームのファイルを開けません"), `${q.status} ${q.signal} ${q.stderr}`);
    }
    const t = b.ok ? spawnSync(b.exe, [], { cwd: "/", env, encoding: "utf8", timeout: 15000 }) : null;
    ok("Linux: 画面を使わないものと、読むファイル", t?.status === 0 && t.stdout.replace(/\s+/g, " ").trim() === "a.obj 地図.txt" && !existsSync(join(d2, "libSDL3.so.0")), `${b.log} ${t?.status} ${t?.stderr}`);
    const to = join(root, "zip"), x = spawnSync("python3", ["-c", "import sys,zipfile,os\nz=zipfile.ZipFile(sys.argv[1])\nfor i in z.infolist():\n p=z.extract(i,sys.argv[2]); os.chmod(p,(i.external_attr>>16)&0o777)", zip, to], { encoding: "utf8" });
    ok("Linux: zip に、実行できる印が残る", z.ok && x.status === 0 && (() => { try { accessSync(join(to, "星ゲーム", "星ゲーム"), constants.X_OK); return true; } catch { return false; } })(), `${z.log} ${x.stderr}`);
    if (z.ok) { const r = spawnSync(join(to, "星ゲーム", "星ゲーム"), ["30"], { cwd: "/", env, encoding: "utf8", timeout: 15000 }); ok("Linux: 展開したゲームが動く", r.status === 0, `${r.status} ${r.stderr}`); }
    ok("Linux: ゲームの名前が data でも、画像のフォルダとぶつからない", safeName("data") === "_data");
  }
  ok("後片付け: 作業フォルダを残さない", !existsSync(deps.tmpDir) || !readdirSync(deps.tmpDir).length);
} finally { rmSync(root, { recursive: true, force: true }); }
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
