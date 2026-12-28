// ゲームの書き出し: ほかの PC でもそのまま遊べるフォルダを作る (Electron のメインプロセスから使う)。
// 1 個だけの exe は、SDL3 と画像と音も exe の中に入れる。zip は、同じフォルダを 1 個のファイルに固めたもの。
//   ゲーム名/ ゲーム名.exe  SDL3.dll (画面を使うとき)  data/ (画像と音)  と、プログラムが読むファイル
// Linux では「ゲーム名」(拡張子なし) と libSDL3.so.0 になる。作った Linux と同じか、新しい Linux で動く (glibc の版のため)
const path = require("node:path");
const fs = require("node:fs/promises");
const zlib = require("node:zlib");
const { isSdlMissing } = require("./toolcheck.cjs");
const { OWN_NEW } = require("./runner.cjs");

// フォルダと exe の名前。Windows で使えない文字と名前をよける
function safeName(name) {
  const s = String(name || "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim().slice(0, 80).replace(/[. ]+$/, "");
  if (!s) return "game";
  if (process.platform !== "win32" && /^(data|libSDL3\.so\.0)$/.test(s)) return `_${s}`; // 拡張子がないので、一緒に入れるものとぶつかる
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? `_${s}` : s;
}

const EXE = process.platform === "win32" ? ".exe" : "";
const exists = (p) => fs.stat(p).then(() => true, () => false);

// 書き出す先。同じ名前の、書き出しとは関係のないフォルダがあれば、番号を付けて別にする
async function targetDir(parent, name) {
  for (let i = 1; ; i++) {
    const dir = path.join(parent, i === 1 ? name : `${name} (${i})`);
    if (!await exists(dir)) return { dir, replace: false };
    if (await exists(path.join(dir, `${name}${EXE}`))) return { dir, replace: true };
    if (!(await fs.readdir(dir).catch(() => ["?"])).length) return { dir, replace: false };
  }
}

// 分かれた C++ のファイルを、部品 (runtime) と一緒に、新しいフォルダに書き出す。前からあるフォルダには書かない
async function exportCode(runtimeDir, parent, name, files, assets) {
  let dir = path.join(parent, name);
  for (let i = 2; await exists(dir); i++) dir = path.join(parent, `${name} (${i})`);
  await fs.mkdir(path.join(dir, "runtime"), { recursive: true });
  for (const f of files) await fs.writeFile(path.join(dir, path.basename(f.name)), f.text, "utf8");
  for (const a of assetsOf(assets)) await fs.writeFile(path.join(dir, a.name), a.data);
  for (const f of await fs.readdir(runtimeDir)) if (/\.(h|hpp)$/.test(f)) await fs.copyFile(path.join(runtimeDir, f), path.join(dir, "runtime", f));
  return dir;
}

// SDL3 を exe の中に入れるときに要る、Windows の部品 (sdl3.pc の Libs.private と同じ)
const SDL_STATIC = "SDL3 kernel32 user32 gdi32 winmm imm32 ole32 oleaut32 version uuid advapi32 setupapi shell32 dinput8".split(" ").map((l) => `-l${l}`);

const assetsOf = (assets) => (assets || []).flatMap((a) => {
  const m = /^data:(?:image\/png|audio\/wav);base64,(.+)$/.exec(a.dataUrl);
  return m ? [{ name: path.basename(a.path), data: Buffer.from(m[1], "base64") }] : [];
});

// 画像と音を exe の中に入れる C++。.incbin は、コンパイルするときの作業フォルダから読む
const embedCpp = (names) => `#include <cstddef>
#include <cstdint>
#include <string>
${names.map((n, i) => `asm(".section .rdata,\\"dr\\"\\n.globl rt_img${i}\\n.globl rt_img${i}_end\\nrt_img${i}:\\n.incbin \\"img${i}\\"\\nrt_img${i}_end:\\n.byte 0\\n.text\\n");
extern "C" const std::uint8_t rt_img${i}[], rt_img${i}_end[];`).join("\n")}
bool rt_embedded(const std::string& name, const std::uint8_t*& data, std::size_t& size) {
${names.map((n, i) => `  if (name == ${JSON.stringify(n)}) { data = rt_img${i}; size = static_cast<std::size_t>(rt_img${i}_end - rt_img${i}); return true; }`).join("\n")}
  return false;
}
`;

// C++ の文字列の中身を、ふつうの文字に戻す。日本語は \345\234\260 のように、8 進の数で書かれている
const plain = (s) => Buffer.concat([...s.matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/gs)].map((m) => (m[1] ? Buffer.from([parseInt(m[1], 8) & 255]) : Buffer.from(m[2] ?? m[3])))).toString("utf8");
// プログラムが名前で読むファイルのうち、プロジェクトと同じフォルダ (dir) にあるもの。その外にあるものは入れない。
// ファイルに書くプログラムでは、セーブデータなどを配らないように、読む命令にじかに書いた名前だけにする
async function dataFiles(cpp, dir) {
  if (!dir) return [];
  const str = '"((?:[^"\\\\\\n]|\\\\.)*)"', writes = /\brt_(write|append)\w*\(|\b(o?fstream|fopen)\b/.test(cpp);
  const re = new RegExp(writes ? `(?:\\brt_(?:read_text_file|model3d(?:_rad)?)|\\bifstream(?:\\s+\\w+)?)\\s*[({]\\s*(?:(?:rt_path|rt_str|std::string)\\s*\\(\\s*)*${str}` : str, "g");
  const out = new Set();
  for (const m of cpp.matchAll(re)) {
    const name = path.normalize(plain(m[1]));
    if (!/\.\w{1,10}$/.test(name) || /[:*?<>|]/.test(name) || path.isAbsolute(name) || name.split(path.sep).includes("..") || /\.(exe|dll|(clatch|blocklab)\.json)$/i.test(name)) continue;
    if (await fs.stat(path.join(dir, name)).then((s) => s.isFile(), () => false)) out.add(name);
    if (/\.obj$/i.test(name)) { // 3D モデルの、材料のファイルと、はる絵も一緒に
      const at = path.dirname(name), read = (f) => fs.readFile(path.join(dir, f), "utf8").catch(() => "");
      const add = async (f) => { // フォルダの中にあれば入れる
        const rel = path.normalize(f);
        if (path.isAbsolute(f) || /[:*?<>|]/.test(rel) || rel.split(path.sep).includes("..") || !(await fs.stat(path.join(dir, rel)).then((s) => s.isFile(), () => false))) return "";
        out.add(rel);
        return rel;
      };
      const named = (text, key) => [...text.matchAll(new RegExp(`^[ \\t]*${key}[ \\t]+(.+?)\\s*$`, "gm"))].map((l) => (l[1].startsWith("-") ? l[1].split(/\s+/).pop() : l[1]).replace(/\\/g, "/"));
      for (const m of named(await read(name), "mtllib")) {
        const mtl = !path.isAbsolute(m) && await add(path.join(at, m));
        // 絵を探す順番は、runtime/rt_3d.hpp の rt_skin_load と同じ
        if (mtl) for (const f of named(await read(mtl), "map_Kd")) (!path.isAbsolute(f) && (await add(path.join(at, f)) || await add(f))) || await add(path.join(at, f.split("/").pop()));
      }
    }
  }
  return [...out];
}

// req: { cpp, fast, gpuGl, projectDir, assets: [{ path, dataUrl }] }  single: 1 個だけの exe にする (dir には exe だけができる)
async function exportGame({ execFile, tmpDir, runtimeDir, findSdl }, req, dir, name, single = false) {
  const run = (args, cwd) => new Promise((resolve) => {
    execFile("g++", args, { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ err, out: String(stdout || ""), log: `${stdout || ""}${stderr || ""}` }));
  });
  await fs.mkdir(tmpDir, { recursive: true });
  const work = await fs.mkdtemp(path.join(tmpDir, "x")); // できあがってから出すので、失敗しても前の書き出しは壊れない
  try {
    const cpp = path.join(work, "prog.cpp"), exe = path.join(work, "prog.exe");
    await fs.writeFile(cpp, req.fast || req.cpp, "utf8"); // fast: 裏で速く書きかえた C++ (答えは同じ)
    const sdl = req.cpp.includes("rt_stage_enable(");
    const args = ["-std=c++20", "-O2", "-fpeel-loops", "-ftree-partial-pre", "-s", "-DRT_EXPORT"];
    const win = process.platform === "win32", kit = sdl && !win ? await findSdl() : null;
    if (sdl && !win && !kit) return { ok: false, missing: "sdl", log: "SDL3 が見つかりません" };
    if (sdl) args.push("-DRT_SDL3", ...(win ? ["-mwindows"] : kit.flags));
    if (req.gpuGl) args.push("-DRT_GPU_GL");
    if (!OWN_NEW.test(req.cpp)) args.push("-DRT_FAST_NEW=1"); // new と delete を速くする (rt_alloc.hpp)
    const packed = assetsOf(req.assets), extra = [];
    if (single && packed.length) {
      args.push("-DRT_EMBED");
      extra.push(path.join(work, "embed.cpp"));
      await fs.writeFile(extra[0], embedCpp(packed.map((p) => p.name)), "utf8");
      await Promise.all(packed.map((p, i) => fs.writeFile(path.join(work, `img${i}`), p.data)));
    }
    // C++ の部品は exe の中に入れる (-static)。SDL3 は、1 個だけの exe のときは中に入れ、フォルダのときは DLL を使う
    const files0 = (req.files || []).map((f) => ({ at: path.join(work, "files", path.basename(f.name)), text: f.text })); // codes で直した、いくつかのファイルに分かれた C++
    if (files0.length) await fs.mkdir(path.join(work, "files"));
    for (const [i, f] of files0.entries()) await fs.writeFile(f.at, f.at.endsWith(".cpp") ? `#define RT_FILE_NO ${i + 1}\n#line 1\n${f.text}` : f.text, "utf8");
    args.push("-I", runtimeDir, "-o", exe, ...(files0.length ? files0.map((f) => f.at).filter((p) => p.endsWith(".cpp")) : [cpp]), path.join(runtimeDir, "rt_export.cpp"), ...extra);
    if (win) args.push("-static", "-Wl,--stack,8388608", ...(!sdl ? [] : single ? SDL_STATIC : ["-l:libSDL3.dll.a"])); // stack は runner.cjs と同じ
    else args.push("-static-libstdc++", "-static-libgcc", "-pthread", ...(sdl ? ["-Wl,-rpath,$ORIGIN", ...kit.libs.filter((l, i, all) => l !== "-Xlinker" && all[i - 1] !== "-Xlinker")] : [])); // 自分と同じフォルダの SDL3 を使う
    let b = await run(args, work);
    if (b.err && req.fast && b.err.code !== "ENOENT" && !isSdlMissing(b.log)) { // 書きかえのせいでビルドできないときは、ふつうの C++ で作る
      await fs.writeFile(cpp, req.cpp, "utf8");
      b = await run(args, work);
    }
    if (b.err) {
      if (b.err.code === "ENOENT") return { ok: false, missing: "gpp", log: "g++ が見つかりません" };
      if (isSdlMissing(b.log)) return { ok: false, missing: "sdl", log: "SDL3 が見つかりません" };
      return { ok: false, log: b.log };
    }
    const files = single ? [] : await dataFiles(req.cpp, req.projectDir);
    let dll;
    if (sdl && !win) { // 同梱の SDL3 か、パソコンに入っている SDL3 (どちらも、同じ名前で一緒に入れる)
      dll = kit.libs.find((l) => l.endsWith("libSDL3.so.0")) ?? (await run(["-print-file-name=libSDL3.so"])).out.trim();
      if (!await exists(dll)) return { ok: false, missing: "sdl", log: "libSDL3.so.0 が見つかりません" };
    } else if (sdl && !single) {
      const lib = (await run(["-print-file-name=libSDL3.dll.a"])).out.trim();
      dll = path.join(path.dirname(lib), "..", "bin", "SDL3.dll");
      if (!await exists(dll)) return { ok: false, missing: "sdl", log: "SDL3.dll が見つかりません" };
    }
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.copyFile(exe, path.join(dir, `${name}${EXE}`));
      if (dll) await fs.copyFile(await fs.realpath(dll), path.join(dir, win ? "SDL3.dll" : "libSDL3.so.0"));
      for (const p of single ? [] : packed) {
        await fs.mkdir(path.join(dir, "data"), { recursive: true });
        await fs.writeFile(path.join(dir, "data", p.name), p.data);
      }
      for (const f of files) {
        await fs.mkdir(path.dirname(path.join(dir, f)), { recursive: true });
        await fs.copyFile(path.join(req.projectDir, f), path.join(dir, f));
      }
    } catch (e) {
      const busy = e.code === "EBUSY" || e.code === "EPERM" || e.code === "EACCES" || e.code === "ETXTBSY";
      return { ok: false, log: busy ? "ファイルを書けませんでした。前に書き出したゲームが動いていたら、閉じてからもう一度試してください" : `ファイルを書けませんでした: ${e.message}` };
    }
    return { ok: true, log: b.log, dir, exe: path.join(dir, `${name}${EXE}`), files };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

// files: [{ name: "フォルダ/名前", data: Buffer, mode: Linux での権限 (なければ Windows の zip) }] -> zip の中身。名前は UTF-8
function makeZip(files, now = new Date()) {
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const body = [], list = [];
  let at = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8"), packed = zlib.deflateRawSync(f.data);
    const h = Buffer.alloc(26); // 2 つの見出しに共通の部分
    h.writeUInt16LE(20, 0); // 読むのに必要な版 (2.0)
    h.writeUInt16LE(0x0800, 2); // 名前は UTF-8
    h.writeUInt16LE(8, 4); // deflate
    h.writeUInt16LE(time, 6);
    h.writeUInt16LE(date, 8);
    h.writeUInt32LE(zlib.crc32(f.data), 10);
    h.writeUInt32LE(packed.length, 14);
    h.writeUInt32LE(f.data.length, 18);
    h.writeUInt16LE(name.length, 22);
    const where = Buffer.alloc(14); // コメントなどはなし。最後の 4 バイトが、ファイルの始まる場所
    if (f.mode) where.writeUInt32LE((f.mode << 16) >>> 0, 6); // 実行できる印が消えないように
    where.writeUInt32LE(at, 10);
    list.push(Buffer.from([0x50, 0x4b, 1, 2, 20, f.mode ? 3 : 0]), h, where, name);
    body.push(Buffer.from([0x50, 0x4b, 3, 4]), h, name, packed);
    at += 4 + h.length + name.length + packed.length;
  }
  const dir = Buffer.concat(list), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...body, dir, end]);
}

// 展開すると「ゲーム名」のフォルダが 1 つできる zip を作る
async function exportZip(deps, req, zipPath, name) {
  await fs.mkdir(deps.tmpDir, { recursive: true });
  const work = await fs.mkdtemp(path.join(deps.tmpDir, "z"));
  try {
    const dir = path.join(work, name);
    const r = await exportGame(deps, req, dir, name);
    if (!r.ok) return r;
    const files = [];
    for (const e of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      const p = path.join(e.parentPath, e.name);
      files.push({ name: path.relative(work, p).split(path.sep).join("/"), data: await fs.readFile(p), ...(EXE ? {} : { mode: (await fs.stat(p)).mode }) });
    }
    try { await fs.writeFile(zipPath, makeZip(files)); } catch (e) { return { ok: false, log: `zip を書けませんでした。ほかのソフトで開いていたら、閉じてからもう一度試してください (${e.code || e.message})` }; }
    return { ok: true, log: r.log, dir: zipPath, exe: zipPath, files: r.files };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
module.exports = { exportCode, safeName, targetDir, dataFiles, exportGame, exportZip, makeZip };
