// 最近使ったファイルの一覧と、サンプルの一覧 (Electron のメインプロセスから使う)。
const fs = require("node:fs/promises");
const path = require("node:path");
const { existsSync, renameSync } = require("node:fs");

const MAX = 10;
// .blocklab.json は、前の名前 (BlockLab) のときの拡張子。これからも開ける
const nameOf = (p) => path.basename(p).replace(/\.(clatch|blocklab)\.json$|\.json$/i, "");
const exists = (p) => fs.stat(p).then((s) => s.isFile(), () => false);

function createRecent(file) {
  const read = async () => { try { const v = JSON.parse(await fs.readFile(file, "utf8")); return Array.isArray(v) ? v.filter((p) => typeof p === "string") : []; } catch (e) { return []; } };
  const write = async (list) => { try { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, JSON.stringify(list.slice(0, MAX)), "utf8"); } catch (e) { /* 覚えられなくても、保存や読み込みはできる */ } };
  return {
    add: async (p) => write([p, ...(await read()).filter((x) => x !== p)]),
    remove: async (p) => write((await read()).filter((x) => x !== p)),
    // 今はないファイルは出さない (USB を抜いただけかもしれないので、一覧からは消さない)
    list: async () => { const all = await read(), ok = await Promise.all(all.map(exists)); return all.filter((_, i) => ok[i]).map((p) => ({ name: nameOf(p), path: p })); },
  };
}
const listSamples = async (dir) => {
  try { return (await fs.readdir(dir)).filter((f) => /\.(clatch|blocklab)\.json$/.test(f)).sort().map((f) => ({ name: nameOf(f), path: path.join(dir, f) })); } catch (e) { return []; }
};
// 作品のフォルダにあるファイル (ファイルのブロックの候補)。3 段目のフォルダまで。大きなフォルダでも待たせないように、2000 個見たらやめる
async function listFiles(dir) {
  const out = [];
  let seen = 0;
  for (let level = [""], depth = 0; level.length && depth < 3; depth++) {
    const next = [];
    for (const at of level) {
      const list = await fs.readdir(path.join(dir, at), { withFileTypes: true }).catch(() => []);
      for (const f of list) {
        if (++seen > 2000) return out.sort();
        if (f.name.startsWith(".") || f.name === "node_modules") continue;
        if (f.isDirectory()) next.push(`${at}${f.name}/`);
        else if (f.isFile() && !/\.(clatch|blocklab)\.json$|\.(exe|dll|tmp)$/i.test(f.name)) out.push(at + f.name);
      }
    }
    level = next;
  }
  return out.sort();
}
// 前回の続きを、元のファイルに上書き保存してよいか。ファイルが消えていたり、自動保存より後に (ほかの所で) 変わっていたら、null
async function resumePath(p, autosaveFile) {
  if (typeof p !== "string" || !p) return null;
  try { const [a, b] = await Promise.all([fs.stat(p), fs.stat(autosaveFile)]); return a.isFile() && a.mtimeMs <= b.mtimeMs + 2000 ? p : null; } catch (e) { return null; }
}
// 前の名前 (BlockLab) で使っていた人は、設定と自動保存の場所をそのまま使う。なければ null (新しい名前の場所になる)
const oldDataDir = (appData) => { const p = path.join(appData, "blocklab"); return existsSync(p) ? p : null; };
// 前の名前の一時フォルダは、大きいので二重に残さず、新しい名前に変えて使う
function moveOldTemp(temp) {
  for (const n of ["pch", "build", "export"]) {
    const from = path.join(temp, `blocklab-${n}`), to = path.join(temp, `clatch-${n}`);
    try { if (existsSync(from) && !existsSync(to)) renameSync(from, to); } catch (e) { /* 使用中なら、そのままにして新しく作る */ }
  }
}
// 別の名前で書き終わってから、入れかえる。書いている途中で落ちても、前の中身が残る
const writing = new Map(); // 同じファイルへの保存が重なったら、順番に書く
function writeSafe(file, text) {
  const p = (writing.get(file) ?? Promise.resolve()).catch(() => {}).then(() => writeOne(file, text));
  writing.set(file, p);
  p.catch(() => {}).then(() => { if (writing.get(file) === p) writing.delete(file); });
  return p;
}
async function writeOne(file, text) {
  const to = await fs.realpath(file).catch(() => file), tmp = `${to}.tmp`;
  await fs.writeFile(tmp, text, "utf8");
  for (let i = 0; ; i++) {
    try { return await fs.rename(tmp, to); } catch (e) {
      // ウイルス対策などが、少しの間だけ使っていることがある
      if (i < 4 && ["EPERM", "EACCES", "EBUSY"].includes(e.code)) { await new Promise((r) => setTimeout(r, 60 * (i + 1))); continue; }
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
  }
}
// 自動保存。画像や音は、変わったものだけが届く (media.add)。前に届いたものは覚えておき、text の中の印を、中身に戻す
function createMediaStore() {
  const kept = new Map(); // 印 -> 中身
  return (text, media) => {
    if (!media) return text;
    for (const [mark, data] of Object.entries(media.add)) kept.set(mark, data);
    const keep = new Set(media.keep);
    for (const mark of kept.keys()) if (!keep.has(mark)) kept.delete(mark);
    let out = text;
    for (const mark of keep) {
      if (!kept.has(mark)) throw new Error("画像や音の中身がありません"); // エディタが、次に全部を送り直す
      out = out.split(mark).join(kept.get(mark));
    }
    return out;
  };
}

module.exports = { createMediaStore, writeSafe, createRecent, listSamples, listFiles, resumePath, oldDataDir, moveOldTemp };
