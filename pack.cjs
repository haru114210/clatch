// Node.js を入れなくても使える Windows 版を作る: node pack.cjs → out/clatch-win-x64/ と out/clatch-win-x64.zip
// node_modules に入っている Electron に、組み立てたエディタを入れるだけ (新しく何かをダウンロードはしない)。g++ と SDL3 は、使う人が入れる (エディタが入れ方を教える)
const fs = require("node:fs"), path = require("node:path"), { spawnSync } = require("node:child_process");

const root = __dirname, from = path.join(root, "node_modules", "electron", "dist"), out = path.join(root, "out"), name = "clatch-win-x64", to = path.join(out, name), zip = `${to}.zip`;
if (process.platform !== "win32" || !fs.existsSync(path.join(from, "electron.exe"))) { console.error("Windows で、npm install をしてから動かしてください"); process.exit(1); }
const made = spawnSync(process.execPath, [path.join(root, "build.cjs")], { stdio: "inherit" });
if (made.status !== 0) process.exit(1);

fs.rmSync(to, { recursive: true, force: true });
fs.rmSync(zip, { force: true });
// Electron の本体。画面の文字は日本語と英語だけ残す
fs.cpSync(from, to, { recursive: true, filter: (f) => !/default_app\.asar$/.test(f) && !(path.basename(path.dirname(f)) === "locales" && !/^(ja|en-US)\.pak$/.test(path.basename(f))) });
fs.renameSync(path.join(to, "electron.exe"), path.join(to, "CLatch.exe"));
fs.renameSync(path.join(to, "LICENSE"), path.join(to, "LICENSE.electron.txt"));
fs.copyFileSync(path.join(root, "LICENSE"), path.join(to, "LICENSE.txt"));

// エディタ。TypeScript は組み立てずみなので入れない。Linux 用の SDL3 (vendor) も要らない
const app = path.join(to, "resources", "app");
fs.mkdirSync(app, { recursive: true });
for (const f of ["main.cjs", "preload.cjs", "runner.cjs", "pch.cjs", "exporter.cjs", "projects.cjs", "toolcheck.cjs", "LICENSE", "README.md", "README.en.md", "dist/compiler.cjs", "dist/renderer.js", "editor/app/index.html", "editor/app/style.css", "editor/app/paint.css", "editor/logo", "runtime", "examples"])
  fs.cpSync(path.join(root, f), path.join(app, f), { recursive: true });
const { devDependencies, scripts, ...pkg } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
fs.writeFileSync(path.join(app, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
fs.writeFileSync(path.join(to, "はじめに.txt"), [
  "CLatch (クラッチ) — ブロックで C++ を組むエディタ", "",
  "1. この zip を全部展開して、CLatch.exe を開きます。",
  "2. 作ったプログラムを動かすには、g++ と SDL3 が要ります。",
  "   ないときは、エディタが入れ方を教えます (option →「g++ と SDL3 の確認…」でも見られます)。", "",
  "「Windows によって PC が保護されました」と出たら、「詳細情報」→「実行」で開けます。",
  "(個人で作ったアプリなので、発行元の証明が付いていないためです)", "",
  "使い方: resources\\app\\README.md", "ライセンス: LICENSE.txt (CLatch)、LICENSE.electron.txt と LICENSES.chromium.html (中で使っている Electron)", "",
].join("\r\n"), "utf8");

const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
const packed = spawnSync(tar, ["-a", "-c", "-f", zip, "-C", out, name], { stdio: "inherit" });
if (packed.status !== 0) { console.error("zip を作れませんでした"); process.exit(1); }
console.log(`${path.relative(root, zip)} ${(fs.statSync(zip).size / 1e6).toFixed(0)} MB`);
