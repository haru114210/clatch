// Node.js を入れなくても使える版を作る: node pack.cjs → out/clatch-win-x64.zip と out/clatch-linux-x64.tar.gz (node pack.cjs win か linux で、片方だけ)
// Electron に、組み立てたエディタを入れるだけ。Windows 用の Electron は node_modules のもの、Linux 用は同じ版を公式の場所から取ってきて out/electron に残す。
// g++ は、使う人が入れる (エディタが入れ方を教える)。Windows では SDL3 も
const fs = require("node:fs"), path = require("node:path"), zlib = require("node:zlib"), { spawnSync } = require("node:child_process");

const root = __dirname, out = path.join(root, "out"), only = process.argv[2];
const stop = (t) => { console.error(t); process.exit(1); };
if (process.platform !== "win32") stop("Windows で動かしてください (Linux 版も Windows で作ります)");
if (only && only !== "win" && only !== "linux") stop("node pack.cjs / node pack.cjs win / node pack.cjs linux のどれかです");
const made = spawnSync(process.execPath, [path.join(root, "build.cjs")], { stdio: "inherit" });
if (made.status !== 0) process.exit(1);
const { devDependencies, scripts, ...pkg } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"), size = (f) => console.log(`${path.relative(root, f)} ${(fs.statSync(f).size / 1e6).toFixed(0)} MB`);

// Electron とエディタを 1 つのフォルダに入れる。exe: Electron の本体の、元の名前と新しい名前
function fill(from, name, [was, now], readme, more) {
  const to = path.join(out, name);
  fs.rmSync(to, { recursive: true, force: true });
  // Electron の本体。画面の文字は日本語と英語だけ残す
  fs.cpSync(from, to, { recursive: true, filter: (f) => !/default_app\.asar$/.test(f) && !(path.basename(path.dirname(f)) === "locales" && !/^(ja|en-US)\.pak$/.test(path.basename(f))) });
  fs.renameSync(path.join(to, was), path.join(to, now));
  fs.renameSync(path.join(to, "LICENSE"), path.join(to, "LICENSE.electron.txt"));
  fs.copyFileSync(path.join(root, "LICENSE"), path.join(to, "LICENSE.txt"));
  fs.writeFileSync(path.join(to, "README.txt"), readme.replaceAll("{{VERSION}}", pkg.version));
  // エディタ。TypeScript は組み立てずみなので入れない
  const app = path.join(to, "resources", "app");
  for (const f of ["main.cjs", "preload.cjs", "runner.cjs", "pch.cjs", "exporter.cjs", "projects.cjs", "toolcheck.cjs", "LICENSE", "README.md", "README.en.md", "dist/compiler.cjs", "dist/renderer.js", "editor/app/index.html", "editor/app/style.css", "editor/app/paint.css", "editor/logo", "runtime", "examples", ...more])
    fs.cpSync(path.join(root, f), path.join(app, f), { recursive: true });
  fs.writeFileSync(path.join(app, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
  return to;
}
const text = (f) => fs.readFileSync(path.join(root, "pack", f), "utf8").replace(/\r\n/g, "\n");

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
function windows() {
  const from = path.join(root, "node_modules", "electron", "dist"), name = "clatch-win-x64", zip = path.join(out, `${name}.zip`);
  if (!fs.existsSync(path.join(from, "electron.exe"))) stop("先に npm install をしてください");
  // メモ帳で開くので、改行を CRLF にして、文字の種類の印 (BOM) を付ける
  const to = fill(from, name, ["electron.exe", "CLatch.exe"], "\ufeff" + text("windows.txt").replace(/\n/g, "\r\n"), []);
  dress(path.join(to, "CLatch.exe"), path.join(root, "editor", "logo", "icon.ico"), pkg.version);
  fs.rmSync(zip, { force: true });
  if (spawnSync(tar, ["-a", "-c", "-f", zip, "-C", out, name], { stdio: "inherit" }).status !== 0) stop("zip を作れませんでした");
  size(zip);
}

// Linux 用の Electron を取ってくる。版は node_modules のものと同じで、中身が electron に付いている照合用の値と合わなければ止まる
async function linuxElectron() {
  const base = path.join(root, "node_modules", "electron"), { version } = require(path.join(base, "package.json")), dir = path.join(out, "electron", `linux-x64-${version}`);
  if (fs.existsSync(path.join(dir, "electron"))) return dir;
  console.log(`Linux 用の Electron ${version} をダウンロードしています (約 120MB)...`);
  const { downloadArtifact } = await import("@electron/get");
  const zip = await downloadArtifact({ version, platform: "linux", arch: "x64", artifactName: "electron", checksums: require(path.join(base, "checksums.json")), cacheRoot: path.join(out, "electron", "cache") });
  const work = `${dir}.part`; // 途中で止まったものを、次に使わないように
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  if (spawnSync(tar, ["-x", "-f", zip, "-C", work], { stdio: "inherit" }).status !== 0) stop("Electron を展開できませんでした");
  fs.renameSync(work, dir);
  return dir;
}

// tar.gz を自分で書く。Windows の tar では「実行できるファイル」の印が付かず、Linux で展開しても起動できないため
function tarGz(dir, file) {
  const parts = [], now = Math.floor(Date.now() / 1000), oct = (n, w) => n.toString(8).padStart(w - 1, "0") + "\0";
  const add = (name, mode, type, data) => {
    const h = Buffer.alloc(512), whole = Buffer.from(name);
    let cut = 0; // 100 バイトより長い名前は、/ の所で 2 つに分けて入れる
    if (whole.length > 100) { cut = whole.indexOf(47, whole.length - 101); if (cut < 1 || cut > 155 || cut === whole.length - 1) stop(`名前が長すぎます: ${name}`); }
    whole.copy(h, 0, cut ? cut + 1 : 0); if (cut) whole.copy(h, 345, 0, cut);
    h.write(oct(mode, 8), 100); h.write(oct(0, 8), 108); h.write(oct(0, 8), 116); h.write(oct(data.length, 12), 124); h.write(oct(now, 12), 136);
    h.write("        ", 148); h.write(type, 156); h.write("ustar\x0000", 257);
    h.write(oct(h.reduce((a, b) => a + b, 0), 7) + " ", 148);
    parts.push(h, data, Buffer.alloc(-data.length & 511));
  };
  const walk = (at, name) => {
    add(`${name}/`, 0o755, "5", Buffer.alloc(0));
    for (const e of fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(at, e.name);
      if (e.isDirectory()) { walk(p, `${name}/${e.name}`); continue; }
      const data = fs.readFileSync(p), runs = data.subarray(0, 4).equals(Buffer.from("\x7fELF", "latin1")) || data.subarray(0, 2).toString() === "#!";
      add(`${name}/${e.name}`, runs ? 0o755 : 0o644, "0", data);
    }
  };
  walk(dir, path.basename(dir));
  parts.push(Buffer.alloc(1024));
  fs.writeFileSync(file, zlib.gzipSync(Buffer.concat(parts), { level: 9 }));
}

async function linux() {
  const name = "clatch-linux-x64", file = path.join(out, `${name}.tar.gz`);
  const to = fill(await linuxElectron(), name, ["electron", "clatch-app"], text("linux.txt"), ["vendor/sdl3-linux-x64"]);
  fs.writeFileSync(path.join(to, "clatch"), text("clatch.sh"));
  tarGz(to, file);
  size(file);
}

(async () => { if (only !== "linux") windows(); if (only !== "win") await linux(); })().catch((e) => stop(e.stack || String(e)));
