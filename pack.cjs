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

// exe のアイコンと、タスクマネージャーに出る名前を、CLatch のものに変える。Windows に元からある UpdateResource を、PowerShell から呼ぶ
function dress(exe, icoFile, version) {
  const ico = fs.readFileSync(icoFile), n = ico.readUInt16LE(4), parts = [];
  const group = Buffer.alloc(6 + n * 14); // .ico の見出しとほぼ同じ。最後が、場所ではなく番号になる
  ico.copy(group, 0, 0, 6);
  for (let i = 0; i < n; i++) {
    const at = 6 + i * 16;
    ico.copy(group, 6 + i * 14, at, at + 12);
    group.writeUInt16LE(i + 1, 6 + i * 14 + 12);
    parts.push([3, i + 1, ico.subarray(ico.readUInt32LE(at + 12), ico.readUInt32LE(at + 12) + ico.readUInt32LE(at + 8))]);
  }
  parts.push([14, 1, group]);
  // 版の情報 (VS_VERSIONINFO)。どの部品も 長さ・値の長さ・種類・名前・値・中の部品 で、4 バイトずつにそろえる
  const pad = (b) => Buffer.concat([b, Buffer.alloc(-b.length & 3)]), wide = (t) => Buffer.from(`${t}\0`, "utf16le");
  const node = (key, value, text, kids = []) => {
    const head = pad(Buffer.concat([Buffer.alloc(6), wide(key)])), b = Buffer.concat([pad(Buffer.concat([head, value])), ...kids.map(pad)]);
    b.writeUInt16LE(b.length, 0); b.writeUInt16LE(text ? value.length / 2 : value.length, 2); b.writeUInt16LE(text ? 1 : 0, 4);
    return b;
  };
  const none = Buffer.alloc(0), [x, y, z] = version.split(".").map(Number), fixed = Buffer.alloc(52);
  [0xfeef04bd, 0x10000, (x << 16) | y, z << 16, (x << 16) | y, z << 16, 0x3f, 0, 0x40004, 1].forEach((v, i) => fixed.writeUInt32LE(v >>> 0, i * 4));
  const texts = { FileDescription: "CLatch", ProductName: "CLatch", OriginalFilename: "CLatch.exe", FileVersion: version, ProductVersion: version };
  parts.push([16, 1, node("VS_VERSION_INFO", fixed, false, [
    node("StringFileInfo", none, true, [node("040904b0", none, true, Object.entries(texts).map(([k, v]) => node(k, wide(v), true)))]),
    node("VarFileInfo", none, true, [node("Translation", Buffer.from([0x09, 0x04, 0xb0, 0x04]), false)])])]);
  const script = `$ErrorActionPreference='Stop'
Add-Type -Namespace W -Name R -MemberDefinition '[DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] public static extern IntPtr BeginUpdateResource(string f,bool d); [DllImport("kernel32",SetLastError=true)] public static extern bool UpdateResource(IntPtr h,IntPtr t,IntPtr n,ushort l,byte[] d,int s); [DllImport("kernel32",SetLastError=true)] public static extern bool EndUpdateResource(IntPtr h,bool d);'
$h=[W.R]::BeginUpdateResource($env:PACK_EXE,$false)
if($h -eq [IntPtr]::Zero){throw 'open'}
foreach($l in [Console]::In.ReadToEnd().Trim() -split "\\n"){$p=$l.Trim() -split ' ';$d=[Convert]::FromBase64String($p[2]);if(-not [W.R]::UpdateResource($h,[IntPtr][int]$p[0],[IntPtr][int]$p[1],1033,$d,$d.Length)){throw 'update'}}
if(-not [W.R]::EndUpdateResource($h,$false)){throw 'end'}`;
  const r = spawnSync("powershell", ["-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { input: parts.map(([t, id, d]) => `${t} ${id} ${d.toString("base64")}`).join("\n"), env: { ...process.env, PACK_EXE: exe }, encoding: "utf8" });
  if (r.status !== 0) console.error(`アイコンは Electron のままです: ${r.stderr}`); // なくても動く
}
dress(path.join(to, "CLatch.exe"), path.join(root, "editor", "logo", "icon.ico"), pkg.version);

const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
const packed = spawnSync(tar, ["-a", "-c", "-f", zip, "-C", out, name], { stdio: "inherit" });
if (packed.status !== 0) { console.error("zip を作れませんでした"); process.exit(1); }
console.log(`${path.relative(root, zip)} ${(fs.statSync(zip).size / 1e6).toFixed(0)} MB`);
