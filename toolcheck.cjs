// g++ と SDL3 が使えるかを調べる (Electron のメインプロセスから使う)。
// 依存 (execFile / exists) を外から受け取るので、g++ がなくてもテストできる。
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs/promises");

const MSYS = "C:\\msys64"; // MSYS2 を普通に入れたときの場所

// 結果: { ok, gpp: 見つかった版か null, sdl, platform, msys: MSYS2 がある, gppOffPath: g++ はあるが PATH に入っていない }
// findSdl: createSdlFinder で作ったもの (Windows では使わない)
async function checkTools({ execFile, exists, findSdl, platform = process.platform }) {
  const run = (args) => new Promise((resolve) => {
    execFile("g++", args, { encoding: "utf8", windowsHide: true, timeout: 10000 }, (err, stdout) => resolve(err ? null : String(stdout || "").trim()));
  });
  const win = platform === "win32";
  const gpp = await run(["-dumpfullversion"]);
  let sdl = false;
  if (gpp !== null && !win) sdl = !!(findSdl && await findSdl(true));
  else if (gpp !== null) {
    // 見つかると場所つきで、見つからないと名前がそのまま返る
    for (const name of ["libSDL3.dll.a", "libSDL3.a"]) {
      const found = await run([`-print-file-name=${name}`]);
      if (found && /[\\/]/.test(found)) { sdl = true; break; }
    }
  }
  const msys = win && await exists(path.win32.join(MSYS, "usr", "bin", "bash.exe"));
  const gppOffPath = win && gpp === null && await exists(path.win32.join(MSYS, "ucrt64", "bin", "g++.exe"));
  return { ok: gpp !== null && sdl, gpp, sdl, platform, msys, gppOffPath };
}

// Windows のほかで使う SDL3 を決める。同梱したもの (vendor/) → パソコンに入っているもの、の順に、小さなプログラムを本当にビルドして確かめる。
// 結果: { flags: コンパイルの引数, libs: いちばん後ろに足す引数 } か、使えるものがなければ null。again: 前の結果を使わず、調べ直す
function createSdlFinder({ execFile, exists, dir, tmpDir = os.tmpdir() }) {
  let found = null;
  const works = async (kit) => {
    const work = await fs.mkdtemp(path.join(tmpDir, "clatch-sdl-"));
    try {
      const src = path.join(work, "t.cpp");
      await fs.writeFile(src, "#include <SDL3/SDL.h>\nint main() { return SDL_GetVersion() > 0 ? 0 : 1; }\n");
      return await new Promise((resolve) => {
        execFile("g++", [...kit.flags, "-o", path.join(work, "t"), src, ...kit.libs], { encoding: "utf8", timeout: 30000 }, (err) => resolve(!err));
      });
    } finally { await fs.rm(work, { recursive: true, force: true }).catch(() => {}); }
  };
  const search = async () => {
    const lib = dir && path.join(dir, "lib");
    const kits = [{ flags: [], libs: ["-lSDL3"] }];
    if (dir && await exists(path.join(lib, "libSDL3.so.0")))
      kits.unshift({ flags: ["-I", path.join(dir, "include")], libs: [path.join(lib, "libSDL3.so.0"), "-Xlinker", "-rpath", "-Xlinker", lib] });
    for (const kit of kits) if (await works(kit)) return kit;
    return null;
  };
  return async (again = false) => {
    if (again || !found) found = search().catch(() => null);
    const kit = await found;
    if (!kit) found = null; // 後から入れたときのために、次も調べる
    return kit;
  };
}

// g++ の出力が「SDL3 がない」というエラーか
const isSdlMissing = (log) => /SDL3\/SDL[\w]*\.h: No such file|cannot find -l:?(lib)?SDL3|library not found for -lSDL3/.test(log);

module.exports = { checkTools, createSdlFinder, isSdlMissing };
