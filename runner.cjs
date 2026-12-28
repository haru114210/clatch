// C++ のビルドと実行の管理 (Electron のメインプロセスから使う)。
// 依存 (execFile / spawn) を外から受け取るので、Electron なしでテストできる。
// 「停止」は、ビルド中でも実行中でも効く。止めたあとに、遅れて終わったビルドが、プログラムを起動することはない。
const path = require("node:path");
const fs = require("node:fs/promises");
const { isSdlMissing } = require("./toolcheck.cjs");

const LIMIT = 20000; // 「確認用」の軽い最適化が、この時間 (ミリ秒) で終わらなければ、なしでやり直す (g++ 16 には、終わらなくなることがある不具合がある)
const FAST = ["-march=native", "-mtune=generic", "-ffp-contract=off", "-fno-trapping-math"];
const OWN_NEW = /\boperator\s*(new|delete)\b/;

function createRunner(deps) {
  const { execFile, spawn, tmpDir, runtimeDir, pch, findSdl } = deps; // pch: ビルドを速くする仕掛け (pch.cjs)。なくてもよい
  // findSdl: どの SDL3 を使うか (toolcheck.cjs の createSdlFinder)。なければ -lSDL3
  const platform = deps.platform || process.platform;
  let gen = 0; // 「停止」や新しい実行のたびに増える。古い世代の結果・出力は捨てる
  let buildProc = null, parts = new Set(); // parts: 分かれた C++ を、同時にコンパイルしている g++
  let child = null;
  let made = null; // 今ある実行ファイルの、作り方 { key, stamp, log, watch }。何も変えずにもう一度「実行」したら、ビルドしないで動かす
  let light = true; // 軽い最適化が終わらなかったら、エディタを閉じるまで使わない

  const kill = (p) => {
    if (!p) return;
    try {
      // Windows の g++ は、cc1plus などの子プロセスを起こすので、まとめて止める
      if (platform === "win32" && p.pid) execFile("taskkill", ["/pid", String(p.pid), "/T", "/F"], () => {});
      else p.kill();
    } catch (e) { /* すでに終わっている */ }
  };
  const stop = () => {
    gen++;
    kill(buildProc);
    buildProc = null;
    parts.forEach(kill);
    parts = new Set();
    kill(child);
    child = null;
  };

  // 実行中のプログラムの標準入力へ送る (コンソールの入力欄)
  const write = (text) => {
    if (!child || !child.stdin || child.stdin.destroyed) return false;
    child.stdin.write(String(text), "utf8");
    return true;
  };

  // 止めて値を見るときの命令 (p 止める / c 続ける / s 1 ブロック / f 1 フレーム / b12,15 と改行で「ここで止まる」印の行)
  const command = (c) => {
    const pipe = child && child.stdio && child.stdio[3];
    if (!pipe || pipe.destroyed || !/^(?:[pcsf]|b[\d,]*\n)$/.test(c)) return false;
    pipe.write(c);
    return true;
  };

  // req.watch: 止めて値を見るための仕掛けを入れた C++ (行の数は cpp と同じ)。req.fast: 裏で速く書きかえた C++ (O2 と O3 で使う。行の数は同じ)。req.step: 最初のブロックから、1 つずつ動かす
  // req: { cpp, opt, projectDir, assets }  assets: [{ path, dataUrl }] は costumes タブの画像と、sounds タブの音 (WAV に直したもの)  send(type, data): "stdout" | "stderr" | "watch" | "exit"
  // コンパイルの指定。kit: SDL3 の場所、plain: 値を見る仕掛けを入れないとき
  async function flagsOf(req, watch) {
    const sdl = req.cpp.includes("rt_stage_enable("); // ステージを使うときだけ SDL3 のウィンドウ
    const opt = ["O0", "O2", "O3"].includes(req.opt) ? req.opt : "O0";
    const plain = ["-std=c++20", `-${opt}`];
    if (opt === "O2") plain.push("-fpeel-loops", "-ftree-partial-pre"); // 後ろの指定は、一度読んだ値をくり返しの中で使い回す (O2 にはなく、O3 には入っている。リストの後ろに足すのが 1.3 倍ほど速くなる)。前の指定は、3 回だけ、のような短いくり返しをほどく。O3 には、はじめから入っている。二重・三重のくり返しが 2〜3 倍速くなることがある
    if (opt === "O0") plain.push("-foptimize-sibling-calls"); // ないと、「次のフレームまで待つ」を含む関数を呼ぶたびにスタックが積み上がって、1 万回ほどで落ちる
    const kit = { ...((sdl && findSdl && await findSdl()) || { flags: [], libs: ["-lSDL3"] }) };
    // この PC の CPU にある命令を、全部使う。ほかの PC で動かす書き出し (exporter.cjs) には付けない
    // -mtune=generic: CPU に合わせた並べ方にすると、並べかえなどが半分の速さになることがある。-ffp-contract=off: かけ算と足し算をまとめると、小数の答えが少し変わる
    if ((deps.arch || process.arch) === "x64") plain.push(...FAST);
    if (!/\berrno\b/.test(req.cpp)) plain.push("-fno-math-errno"); // 平方根などを CPU の命令だけで済ませる。まちがった値を渡したときに errno へ書かないだけで、答えは同じ
    // new と delete を速くする (rt_alloc.hpp)。自分で operator new を書いた作品には入れない。2: 同じものを 2 回 delete したら知らせる (「とても速い」だけは調べない)
    const quickNew = !OWN_NEW.test(req.cpp);
    if (quickNew) plain.push(`-DRT_FAST_NEW=${opt === "O3" ? 1 : 2}`);
    // Windows では、標準ライブラリも exe の中に入れないと、DLL の中の delete に渡って落ちる。SDL3 だけは DLL を使う
    if (quickNew && platform === "win32") kit.libs = ["-static", "-l:libSDL3.dll.a"];
    if (platform !== "win32") plain.push("-pthread");
    if (sdl) plain.push("-DRT_SDL3", ...kit.flags);
    if (req.gpuGl) plain.push("-DRT_GPU_GL");
    return { sdl, kit, plain, args: watch ? [...plain, "-DRT_WATCH"] : [...plain] };
  }
  const stampOf = (p) => fs.stat(p).then((s) => `${s.size} ${s.mtimeMs}`, () => "");
  // 同じ C++・同じ指定・同じランタイムなら、同じものができる。ランタイムが読めなければ null (いつもビルドする)
  async function keyOf(req, args) {
    try {
      const files = (await fs.readdir(runtimeDir)).sort();
      return JSON.stringify([args, req.cpp, req.files || "", req.watch || "", req.fast || "", files, await Promise.all(files.map((f) => stampOf(path.join(runtimeDir, f))))]);
    } catch (e) { return null; }
  }
  // 「実行」を押す前に、部品を裏で作っておく (pch.cjs)。もうあれば、何もしない
  const warm = async (req) => { if (pch) await pch.use(req.cpp, (await flagsOf(req, !!req.watch)).args); };

  // codes で直した、いくつかのファイルに分かれた C++。本物と同じように、.cpp を 1 つずつコンパイルして (同時に 3 つまで)、つなぐ
  async function buildFiles(files, ready, flags, links, exe, alive) {
    const dir = path.join(tmpDir, "files");
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    for (const f of files) await fs.writeFile(path.join(dir, path.basename(f.name)), f.text, "utf8");
    const run = (args) => new Promise((resolve) => {
      if (!alive()) return resolve({ err: new Error("stop"), log: "" });
      const p = execFile("g++", args, { encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => { parts.delete(p); resolve({ err, log: `${stdout || ""}${stderr || ""}` }); });
      parts.add(p);
    });
    const todo = files.map((f, i) => ({ src: path.join(dir, path.basename(f.name)), obj: path.join(dir, `${i}.o`), no: i + 1 })).filter((f) => f.src.endsWith(".cpp")), done = new Map(), wait = [...todo];
    await Promise.all([0, 1, 2].map(async () => { for (let f; (f = wait.shift()); ) done.set(f, await run([...(ready ? [...ready.args, ...(ready.swap && light ? ready.swap(flags) : flags)] : flags), `-DRT_FILE_NO=${f.no}`, "-pipe", "-I", runtimeDir, "-c", "-o", f.obj, f.src])); }));
    const short = (t) => t.replaceAll(`${dir}${path.sep}`, "").replaceAll(`${dir}/`, ""); // エラーには、ファイルの名前だけを出す
    const all = todo.map((f) => done.get(f)), bad = all.find((r) => r.err), log = short(all.map((r) => r.log).join(""));
    if (bad) return { err: bad.err, log };
    const l = await run(["-s", "-o", exe, ...todo.map((f) => f.obj), ...(ready && ready.objs ? ready.objs : []), ...links]);
    return { err: l.err, log: log + short(l.log) };
  }

  async function build(req, send) {
    stop();
    const my = gen;
    await fs.mkdir(tmpDir, { recursive: true });
    const cppPath = path.join(tmpDir, "prog.cpp");
    let watch = !!req.watch, fast = !watch && !!req.fast && (req.opt === "O2" || req.opt === "O3");
    const exe = path.join(tmpDir, platform === "win32" ? "prog.exe" : "prog");
    const { sdl, kit, plain, args } = await flagsOf(req, watch);
    const key = deps.reuse === false ? null : await keyOf(req, args);
    const same = !!key && !!made && made.key === key && made.stamp === await stampOf(exe);
    if (my !== gen) return { ok: false, cancelled: true, log: "" };
    if (!same) {
      made = null;
      await fs.writeFile(cppPath, watch ? req.watch : fast ? req.fast : req.cpp, "utf8");
    }
    const ready = pch && !same ? await pch.use(req.files ? req.head || "" : req.cpp, [...args]) : null, flags = [...args];
    // -s: 関数の名前の表を入れない。exe が小さくなって、つなぐのも、Windows の新しい exe の検査も早く終わる
    args.push("-pipe", "-s", "-I", runtimeDir, "-o", exe, cppPath);
    if (sdl) args.push(...kit.libs);
    else if (platform === "win32") args.push("-static");
    // スタックを、Linux と同じ 8 MB に広げる (Windows は 1 MB)。main の変数もここに置くので、せまいと落ちやすい
    if (platform === "win32") args.push("-Wl,--stack,8388608");

    const assetDir = path.join(tmpDir, "assets");
    if (req.assets && req.assets.length) {
      await fs.mkdir(assetDir, { recursive: true });
      for (const a of req.assets) {
        const m = /^data:(?:image\/png|audio\/wav);base64,(.+)$/.exec(a.dataUrl);
        if (m) await fs.writeFile(path.join(assetDir, path.basename(a.path)), Buffer.from(m[1], "base64"));
      }
    }
    if (my !== gen) return { ok: false, cancelled: true, log: "" };
    const alone = req.files && args.slice(args.indexOf(cppPath) + 1); // つなぐときの指定
    const compile = (all) => same ? { err: null, log: made.log } : alone ? buildFiles(req.files, all === args ? null : ready, flags, alone, exe, () => my === gen) : new Promise((resolve) => {
      buildProc = execFile("g++", all, { encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) =>
        resolve({ err, log: `${stdout || ""}${stderr || ""}` }));
    });
    const at = args.indexOf(cppPath) + 1;
    const withParts = (swap) => [...ready.args, ...(swap && ready.swap ? ready.swap(args.slice(0, at)) : args.slice(0, at)), ...(ready.objs || []), ...args.slice(at)];
    let late = false;
    const limit = ready && light && args.includes("-O0") ? setTimeout(() => { late = true; kill(buildProc); parts.forEach(kill); }, deps.limit || LIMIT) : null;
    let built = await compile(ready ? withParts(light) : args);
    clearTimeout(limit);
    if (late && built.err && my === gen) {
      light = false;
      built = await compile(withParts(false));
    }
    // 先に作った部品のせいで失敗したら、使わずにやり直す。chrono: 先に作った部品には、時計の一部しか入っていない (rt.hpp)
    if (ready && built.err && my === gen && (alone ? /\bPCH\b|\.gch\b|precompiled|parts\.o|chrono/i : /\bPCH\b|\.gch\b|precompiled|parts\.o|undefined reference|multiple definition|chrono/i).test(built.log)) {
      if (!/chrono/.test(built.log)) await ready.drop();
      if (my === gen) built = await compile(args);
    }
    if (my === gen && (watch || fast) && built.err && built.err.code !== "ENOENT" && !isSdlMissing(built.log)) { // 仕掛けや書きかえのせいでビルドできないときは、ふつうの C++ で動かす
      watch = fast = false;
      await fs.writeFile(cppPath, req.cpp, "utf8");
      if (my === gen) built = await compile([...plain, ...args.slice(plain.length + 1)]);
    }
    if (my !== gen) return { ok: false, cancelled: true, log: "" }; // ビルド中に「停止」された
    buildProc = null;
    if (built.err) {
      const missing = built.err.code === "ENOENT" ? "gpp" : isSdlMissing(built.log) ? "sdl" : undefined;
      if (missing === "sdl") return { ok: false, missing, log: "SDL3 が見つかりません (画面を使うプログラムには SDL3 が必要です)" };
      const msg = missing ? `g++ が見つかりません${platform === "win32" ? " (MSYS2 の UCRT64 の bin を PATH に入れてください)" : ""}` : "";
      return { ok: false, missing, log: `${msg}${msg && built.log ? "\n" : ""}${built.log}` };
    }
    if (same) watch = made.watch;
    else if (key) made = { key, stamp: await stampOf(exe), log: built.log, watch };
    if (my !== gen) return { ok: false, cancelled: true, log: "" };
    const emit = (type, data) => { if (my === gen) send(type, data); };
    const env = { ...process.env, ...(req.turbo ? { CLATCH_TURBO: "1" } : {}), ...(req.assets && req.assets.length ? { CLATCH_ASSETS: assetDir } : {}), ...(watch ? { CLATCH_PIPE: "1" } : {}), ...(watch && req.step ? { CLATCH_STEP: "1" } : {}), ...(watch && req.marks ? { CLATCH_MARKS: String(req.marks) } : {}) };
    // 保存先のフォルダが消えていたら (USB を抜いたなど)、作業用のフォルダで実行する
    const cwd = req.projectDir && await fs.stat(req.projectDir).then((x) => x.isDirectory(), () => false) ? req.projectDir : tmpDir;
    if (my !== gen) return { ok: false, cancelled: true, log: "" };
    // 値を見るときは、標準入出力とは別に、命令用 (3) と値用 (4) のパイプを足す
    const proc = spawn(exe, [], { cwd, windowsHide: true, env, ...(watch ? { stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"] } : {}) });
    child = proc;
    if (proc.stdin) proc.stdin.on("error", () => {}); // 先に終わったプログラムへ送っても、エディタは止まらない
    if (watch && proc.stdio && proc.stdio[4]) {
      let got = "";
      proc.stdio[3].on("error", () => {});
      proc.stdio[4].on("error", () => {});
      proc.stdio[4].setEncoding("utf8");
      proc.stdio[4].on("data", (d) => { // 1 行に 1 つずつ届く
        got += d;
        const rows = got.split("\n");
        got = rows.pop();
        for (const r of rows) if (r) emit("watch", r);
      });
    }
    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (d) => emit("stdout", d));
    // エラーの文は細切れに届くことがある。行がそろってから渡す (改行のない残りは、少し待って渡す)
    let rest = "", timer;
    const flush = () => { clearTimeout(timer); if (rest) emit("stderr", rest); rest = ""; };
    proc.stderr.on("data", (d) => {
      clearTimeout(timer);
      rest += d;
      const end = rest.lastIndexOf("\n") + 1;
      if (end) { emit("stderr", rest.slice(0, end)); rest = rest.slice(end); }
      if (rest) timer = setTimeout(flush, 100);
    });
    let done = false;
    const finish = (code) => { if (done) return; done = true; flush(); emit("exit", code === null ? -1 : code); if (child === proc) child = null; };
    proc.on("error", (err) => { emit("stderr", String(err)); finish(-1); });
    proc.on("close", finish); // 残りの出力を全部受け取ってから、終了を伝える
    proc.on("exit", (code) => { if (child === proc) child = null; setTimeout(() => finish(code), 1000); }); // close が来ないときのため
    return { ok: true, log: built.log, watch };
  }
  return { build, warm, stop, write, command };
}
module.exports = { createRunner, FAST, OWN_NEW };
