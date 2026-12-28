// Electron のメインプロセス: ウィンドウとファイルの保存・読み込み。
const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require("electron");
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const { rmSync } = require("node:fs");
const path = require("node:path");
const { createMediaStore, createRecent, listSamples, listFiles, writeSafe, resumePath, oldDataDir, moveOldTemp } = require("./projects.cjs");

// 前の名前 (BlockLab) のときの設定・自動保存・一時ファイルを引きつぐ
const oldData = app.commandLine.hasSwitch("user-data-dir") ? null : oldDataDir(app.getPath("appData"));
if (oldData) app.setPath("userData", oldData);
moveOldTemp(app.getPath("temp"));

function createWindow() {
  const win = new BrowserWindow({
    backgroundColor: "#1f2131", // 開いた瞬間に白く光らないように (標準は暗い画面)
    width: 1280,
    height: 800,
    title: "CLatch",
    icon: path.join(__dirname, "editor", "logo", process.platform === "win32" ? "icon.ico" : "icon.png"), // 窓の左上とタスクバー
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, "editor", "app", "index.html"));
  // 打っている途中の欄と、まだ自動保存していない変更を残してから閉じる。返事がなくても、1.5 秒で閉じる
  let closing = false;
  win.on("close", (e) => {
    if (closing || win.webContents.isDestroyed() || win.webContents.isCrashed()) return;
    e.preventDefault();
    closing = true;
    win.webContents.send("win:closing");
    setTimeout(() => { if (!win.isDestroyed()) win.close(); }, 1500);
  });
  // F12 で開発者ツール (不具合の調査用)
  win.webContents.on("before-input-event", (_e, input) => {
    if (input.type === "keyDown" && input.key === "F12") win.webContents.toggleDevTools();
  });
}

const FILTERS = [{ name: "CLatch プロジェクト", extensions: ["json"] }];

// ファイルを選ぶ画面が出ている間は、エディタを触れないようにする (その間の変更が、保存したことになったり、消えたりしないように)
const ask = (e, how, o) => { const w = BrowserWindow.fromWebContents(e.sender); return w ? dialog[how](w, o) : dialog[how](o); };
let currentPath = null; // 開いている (最後に保存した) ファイル。次からは、聞かずにここへ保存する
let readPath = null; // 読んだだけのファイル。画面が中身を確かめて、作品として開けたら currentPath にする (壊れたファイルを、空の作品で上書きしないように)
ipcMain.handle("project:new", () => { currentPath = null; });
ipcMain.handle("project:opened", async () => { currentPath = readPath; if (currentPath) await recent.add(currentPath); });
ipcMain.handle("project:save", async (e, text, name, saveAs) => {
  if (currentPath && !saveAs) {
    await writeSafe(currentPath, text);
    await recent.add(currentPath);
    return { ok: true, path: currentPath };
  }
  const r = await ask(e, "showSaveDialog", { defaultPath: `${name || "project"}.clatch.json`, filters: FILTERS });
  if (r.canceled || !r.filePath) return { ok: false };
  await writeSafe(r.filePath, text);
  currentPath = r.filePath;
  await recent.add(currentPath);
  return { ok: true, path: r.filePath };
});
ipcMain.handle("project:load", async (e) => {
  const r = await ask(e, "showOpenDialog", { properties: ["openFile"], filters: FILTERS });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const text = await fs.readFile(r.filePaths[0], "utf8");
  readPath = r.filePaths[0];
  return { ok: true, text, path: readPath };
});
// ほかの作品から持ってくるとき。中を読むだけで、開いている作品は変えない
ipcMain.handle("project:peek", async (e) => {
  const r = await ask(e, "showOpenDialog", { title: "スプライトを持ってくる作品", properties: ["openFile"], filters: FILTERS });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  return { ok: true, text: await fs.readFile(r.filePaths[0], "utf8"), path: r.filePaths[0] };
});
// 最近使ったファイルと、サンプル。画面からは、この一覧にあるものだけを開ける
const recent = createRecent(path.join(app.getPath("userData"), "recent.json"));
const samplesDir = path.join(__dirname, "examples");
ipcMain.handle("project:list", async () => ({ recent: await recent.list(), samples: await listSamples(samplesDir) }));
// 今の作品のフォルダ (サンプルなら、サンプルのフォルダ) だけを見る
ipcMain.handle("project:files", (_e, dir) => (dir === samplesDir || (currentPath && dir === path.dirname(currentPath)) ? listFiles(dir) : []));
ipcMain.handle("project:open", async (_e, p) => {
  const sample = (await listSamples(samplesDir)).some((f) => f.path === p);
  if (!sample && !(await recent.list()).some((f) => f.path === p)) return { ok: false };
  let text;
  try { text = await fs.readFile(p, "utf8"); } catch (e) { await recent.remove(p); return { ok: false }; }
  readPath = sample ? null : p; // サンプルは上書きしない
  return { ok: true, text, path: readPath ?? undefined };
});
// 途中の状態を自動で残しておき、次に起動したときに続きから始める
const autosavePath = () => path.join(app.getPath("userData"), "autosave.blocklab.json");
const fillMedia = createMediaStore();
ipcMain.handle("autosave:write", async (_e, light, media) => {
  const p = autosavePath(), text = fillMedia(light, media);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await writeSafe(p, text);
});
ipcMain.handle("autosave:read", async () => {
  try {
    const text = await fs.readFile(autosavePath(), "utf8"), o = JSON.parse(text);
    currentPath = await resumePath(o.path, autosavePath()); // 前に開いていたファイルへ、続けて保存できるように
    return currentPath || !o.path ? text : JSON.stringify({ ...o, path: undefined });
  } catch (e) { return null; }
});

// ---- コンパイルと実行 ----
// IR のテキスト -> C++ は、bundle した dist/compiler.cjs (npm run build で作られる) を使う。
function loadCompiler() {
  try {
    return require(path.join(__dirname, "dist", "compiler.cjs"));
  } catch (e) {
    return null;
  }
}
ipcMain.handle("compile:ir", (_e, ir, more) => {
  const compiler = loadCompiler();
  if (!compiler) return { ok: false, internal: "dist/compiler.cjs がありません。npm run build を実行してください" };
  const r = compiler.toCpp(ir, { watch: !!more, fast: !!more });
  if (!r.ok) return { ok: false, diags: r.diags, names: r.names };
  return { ok: true, cpp: r.cpp, watch: r.watch, fast: r.fast, diags: r.diags, usesStage: r.usesStage, names: r.names };
});

const { createRunner } = require("./runner.cjs");
const { createPch } = require("./pch.cjs");
const pch = createPch({ execFile, dir: path.join(app.getPath("temp"), "clatch-pch"), runtimeDir: path.join(__dirname, "runtime") });
const { checkTools, createSdlFinder } = require("./toolcheck.cjs");
const exists = (p) => fs.stat(p).then(() => true, () => false);
// Linux (x64) 用の SDL3 は vendor/ に同梱している。Windows では MSYS2 のものを使う
const sdlDir = process.platform === "linux" && process.arch === "x64" ? path.join(__dirname, "vendor", "sdl3-linux-x64") : undefined;
const findSdl = process.platform === "win32" ? undefined : createSdlFinder({ execFile, exists, dir: sdlDir });
const buildDir = path.join(app.getPath("temp"), app.requestSingleInstanceLock() ? "clatch-build" : `clatch-build-${process.pid}`);
const runner = createRunner({
  pch,
  findSdl,
  execFile,
  spawn,
  // CLatch を 2 つ開いたときは、作ったプログラムがぶつからないように、フォルダを分ける
  tmpDir: buildDir,
  runtimeDir: path.join(__dirname, "runtime"),
});
ipcMain.handle("tools:check", () => checkTools({ execFile, exists, findSdl }));
ipcMain.handle("run:input", (_e, text) => runner.write(text));
ipcMain.handle("run:command", (_e, c) => runner.command(c));
// 印の所で止まったとき、ゲームの窓の後ろにかくれているエディタを前に出す
ipcMain.handle("win:close", (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (w) setImmediate(() => { if (!w.isDestroyed()) w.close(); }); });
ipcMain.handle("win:front", (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (!w) return; if (w.isMinimized()) w.restore(); w.moveTop(); w.focus(); });
ipcMain.handle("run:warm", (_e, req) => runner.warm(req).catch(() => {}));
ipcMain.handle("run:stop", () => runner.stop());
// codes の C++ をそのままコンパイルして実行する (ブロックからは作り直さない)。
ipcMain.handle("run:build", (e, req) =>
  runner.build(req, (type, data) => { if (!e.sender.isDestroyed()) e.sender.send("run:event", { type, data }); }));
// ゲームを、ほかの PC でも遊べるフォルダ・zip・1 個だけの exe に書き出す
const { safeName, targetDir, exportGame, exportZip, exportCode } = require("./exporter.cjs");
ipcMain.handle("export:code", async (e, req) => {
  const name = `${safeName(req.name)}-cpp`, r = await ask(e, "showOpenDialog", { title: `「${name}」のフォルダを作る場所`, buttonLabel: "ここに書き出す", properties: ["openDirectory", "createDirectory"] });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const dir = await exportCode(path.join(__dirname, "runtime"), r.filePaths[0], name, req.files, req.assets);
  void shell.openPath(dir);
  return { ok: true, dir };
});
ipcMain.handle("export:game", async (e, req) => {
  if (process.platform !== "win32" && (process.platform !== "linux" || req.as === "exe")) return { ok: false, log: process.platform === "linux" ? "「exe 1個」は Windows でだけ使えます。フォルダか zip にしてください" : "書き出しは、Windows と Linux でだけ使えます" };
  const name = safeName(req.name);
  const deps = { execFile, tmpDir: path.join(app.getPath("temp"), "clatch-export"), runtimeDir: path.join(__dirname, "runtime"), findSdl };
  if (req.as === "exe") {
    const x = await ask(e, "showSaveDialog", { title: "exe 1個で書き出す", buttonLabel: "書き出す", defaultPath: `${name}.exe`, filters: [{ name: "exe", extensions: ["exe"] }] });
    if (x.canceled || !x.filePath) return { ok: false, cancelled: true, log: "" };
    const file = /\.exe$/i.test(x.filePath) ? x.filePath : `${x.filePath}.exe`;
    const res = await exportGame(deps, req, path.dirname(file), path.basename(file).slice(0, -4), true);
    if (res.ok) shell.showItemInFolder(res.exe);
    return { ...res, dir: res.exe };
  }
  if (req.as === "zip") { // 同じ名前の zip があるときは、保存の画面が上書きしてよいか聞く
    const z = await ask(e, "showSaveDialog", { title: "zip で書き出す", buttonLabel: "書き出す", defaultPath: `${name}.zip`, filters: [{ name: "zip", extensions: ["zip"] }] });
    if (z.canceled || !z.filePath) return { ok: false, cancelled: true, log: "" };
    const res = await exportZip(deps, req, z.filePath, name);
    if (res.ok) shell.showItemInFolder(z.filePath);
    return res;
  }
  const r = await ask(e, "showOpenDialog", { title: `「${name}」のフォルダを作る場所`, buttonLabel: "ここに書き出す", properties: ["openDirectory", "createDirectory"] });
  if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true, log: "" };
  const { dir, replace } = await targetDir(r.filePaths[0], name);
  if (replace) {
    const a = await ask(e, "showMessageBox", { type: "question", message: `前に書き出した「${path.basename(dir)}」があります。新しいものに変えますか?`, detail: `${dir}\nゲームのファイルだけを上書きします。ほかのファイルはそのままです。`, buttons: ["変える", "やめる"], defaultId: 0, cancelId: 1 });
    if (a.response !== 0) return { ok: false, cancelled: true, log: "" };
  }
  const res = await exportGame(deps, req, dir, name);
  if (res.ok) shell.showItemInFolder(res.exe);
  return res;
});
app.on("before-quit", () => {
  runner.stop();
  pch.dispose((p) => { if (process.platform === "win32" && p.pid) execFile("taskkill", ["/pid", String(p.pid), "/T", "/F"], () => {}); else p.kill(); });
});

// 2 つ目の窓だけのフォルダは、終わるときに消す (動いていて消せなければ、残しておく)
app.on("quit", () => {
  if (path.basename(buildDir) === `clatch-build-${process.pid}`) try { rmSync(buildDir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* 使っている途中 */ }
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
