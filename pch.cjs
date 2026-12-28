// 「実行」のビルドを速くする仕掛け。どのプログラムも読む部品 (標準ライブラリ・rt.hpp・SDL3) を、先に読んだ形で残しておく
// (g++ のプリコンパイル済みヘッダー)。なくても、ビルドの結果は同じ。
// 部品の関数も先に -O2 でコンパイルしておいて (parts.o)、つなぐだけにする。「確認用」(-O0) では、人が書いた所も、軽い最適化 (-O1) にする。
// ビルドも、できたプログラムも速くなる。値を見る仕掛けがあるので、1 つずつ進めるときの動きは変わらない。
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs/promises");

const KEEP = 3; // 1 個で 160MB ほどあるので、最近使ったものだけ残す
const VERSION = "6"; // 作り方を変えたら、増やす
const NAME = /^pch-[0-9a-f]{16}$/;

// プログラムの先頭から #include "rt.hpp" まで。# の行とコメントのほかに何かあれば、使わない (codes で書きかえたときなど)
function headOf(cpp) {
  const out = [];
  for (const line of cpp.split(/\r?\n/)) {
    const s = line.replace(/\/\/.*$/, "").trim();
    if (!s) continue;
    if (!/^#(include|define)\b/.test(s) || s.endsWith("\\")) return null;
    out.push(s);
    if (s === '#include "rt.hpp"') return out.join("\n") + "\n";
  }
  return null;
}

const QUICK = "-DRT_QUICK", isLight = (flags) => flags.includes("-O0");
// 作品のほうに読ませる部品。何行もある関数 (RT_PART と RT_DRAW) は、中身を抜いて形だけにする。中身は parts.o にある。行の数は変えない
// 中身を残したままだと、-O1 や -O2 では g++ 16 のコンパイルが終わらなくなる。1 行だけの短い関数は、その場に埋めこめるように残す
function slim(text) {
  let skip = false;
  return text.split(/\r?\n/).map((line) => {
    if (skip) { if (/^\}/.test(line)) skip = false; return ""; }
    const m = /^((?:\[\[[\w:, ]+\]\] )?)RT_(?:PART|DRAW) (.*\)(?: noexcept)?)(;| \{)(?: *\/\/.*)?$/.exec(line);
    if (!m) { // 1 行の関数でも、中に static の変数があるなら抜く。残すと、作品と parts.o に 1 つずつ、別の変数ができる
      const one = /^RT_(?:PART|DRAW) ([^{]*?) \{.*\bstatic\b.*\}/.exec(line);
      return one ? `${one[1]};` : line;
    }
    skip = m[3] !== ";";
    return `${m[1]}${m[2]};`;
  }).join("\n");
}
const quickHead = (head, light) => `#define RT_PARTS_READY\n${light ? "#define RT_LIGHT\n" : ""}#define RT_PART inline __attribute__((gnu_inline))\n${head}`;
// -O1 に足す最適化。見る仕掛けの入ったくり返しで効く (-O2 にするよりビルドが短い)
const MORE = ["-falign-loops=32", "-ftree-vrp", "-fthread-jumps", "-fexpensive-optimizations", "-fgcse", "-Wno-stringop-overflow"];
const partFlags = (flags) => flags.map((f) => (f === "-O0" ? "-O2" : f)), userFlags = (flags) => flags.flatMap((f) => (f === "-O0" ? ["-O1", ...MORE] : [f]));

function createPch({ execFile, dir, runtimeDir, env = process.env, platform = process.platform }) {
  const making = new Map(); // 名前 -> 作っている g++
  const failed = new Set(); // 作れなかったもの。起動し直すまで、もう試さない
  const stamp = (p) => fs.stat(p).then((s) => `${p} ${s.size} ${s.mtimeMs}`, () => "");

  // 部品・g++・SDL3 のどれかが変わったら、別のものになる名前
  async function nameFor(head, flags) {
    const files = (await fs.readdir(runtimeDir)).filter((f) => /\.(h|hpp)$/.test(f)).sort().map((f) => path.join(runtimeDir, f));
    const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH");
    let gpp = "";
    for (const d of String((key && env[key]) || "").split(path.delimiter)) {
      if (!d) continue;
      gpp = await stamp(path.join(d, platform === "win32" ? "g++.exe" : "g++"));
      if (gpp) { files.push(path.join(d, "..", "include", "SDL3", "SDL_version.h")); break; }
    }
    const parts = [VERSION, head, ...flags, gpp, ...await Promise.all(files.map(stamp))];
    return `pch-${crypto.createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16)}`;
  }

  async function make(name, head, flags) {
    const tmp = path.join(dir, `${name}.tmp`);
    const compile = (args) => new Promise((resolve, reject) => {
      const p = execFile("g++", args, { encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err) => (err ? reject(err) : resolve()));
      making.set(name, p);
      try { if (p && p.pid) os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* 優先度は下げられなくてもよい */ }
    });
    try {
      await fs.rm(tmp, { recursive: true, force: true });
      await fs.mkdir(tmp, { recursive: true });
      const rt = path.join(tmp, "rt");
      await fs.mkdir(rt, { recursive: true });
      for (const f of (await fs.readdir(runtimeDir)).filter((x) => /\.(h|hpp)$/.test(x))) await fs.writeFile(path.join(rt, f), slim(await fs.readFile(path.join(runtimeDir, f), "utf8")), "utf8");
      await fs.writeFile(path.join(tmp, "pre.hpp"), quickHead(head, isLight(flags)), "utf8");
      await fs.writeFile(path.join(tmp, "parts.cpp"), `#define RT_PART\n${head}`, "utf8");
      await compile([...partFlags(flags), QUICK, "-I", runtimeDir, "-c", "-o", path.join(tmp, "parts.o"), path.join(tmp, "parts.cpp")]);
      await compile([...userFlags(flags), QUICK, "-I", rt, "-x", "c++-header", "-o", path.join(tmp, "pre.hpp.gch"), path.join(tmp, "pre.hpp")]);
      await fs.rename(tmp, path.join(dir, name)); // できあがってから名前を付けるので、途中のものは使われない
      await prune();
    } catch (e) {
      failed.add(name);
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    } finally { making.delete(name); }
  }
  async function prune() {
    const list = [];
    for (const n of await fs.readdir(dir)) if (NAME.test(n)) list.push({ n, t: (await fs.stat(path.join(dir, n))).mtimeMs });
    for (const x of list.sort((a, b) => b.t - a.t).slice(KEEP)) await fs.rm(path.join(dir, x.n), { recursive: true, force: true }).catch(() => {});
  }

  // あれば、g++ に足すものを返す。なければ、裏で作り始める (今回は使わない)
  async function use(cpp, flags) {
    try {
      const head = headOf(cpp);
      if (!head) return null;
      const name = await nameFor(head, flags), at = path.join(dir, name);
      if (await fs.stat(path.join(at, "pre.hpp.gch")).then(() => true, () => false)) {
        await fs.utimes(at, new Date(), new Date()).catch(() => {}); // 最近使った印
        // args: コンパイルの引数 / swap: 最適化の指定の、取りかえ方 / objs: いっしょにつなぐもの / drop: うまくいかなかったので、もう使わない
        return { args: [QUICK, "-include", path.join(at, "pre.hpp"), "-I", path.join(at, "rt")], swap: userFlags, objs: [path.join(at, "parts.o")], drop: async () => { failed.add(name); await fs.rm(at, { recursive: true, force: true }).catch(() => {}); } };
      }
      if (!making.has(name) && !failed.has(name)) { making.set(name, null); void make(name, head, flags); }
    } catch (e) { /* 使えなくても、普通にビルドできる */ }
    return null;
  }
  const busy = () => making.size > 0;
  // エディタを閉じるとき: 作りかけを止める
  const dispose = (kill) => { for (const p of making.values()) if (p) kill(p); };
  return { use, busy, dispose };
}
module.exports = { createPch, headOf, quickHead, slim, partFlags, userFlags, QUICK };
