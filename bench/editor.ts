// エディタの速さを測る。本物の画面を (画面の外で) 開いて、ブロックの数を変えながら、操作してから絵が出るまでの時間を調べる。
// 実行: npm run build のあとに、node bench/editor.ts [結果を書くファイル.json]   (数字は ms。何回か測った真ん中の値)
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { countBlocks, makeWs, median, project } from "./make.ts";

const root = fileURLToPath(new URL("..", import.meta.url)), dir = mkdtempSync(join(tmpdir(), "clatch-bench-")), file = join(dir, "open.clatch.json");
const sizes = (process.env.SIZES ?? "300,1000,3000").split(",").map(Number), only = process.env.ONLY ?? "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = JSON.stringify, out: Record<string, Record<string, number>> = {};
const note = (what: string, at: string, v: number) => { (out[what] ??= {})[at] = Math.round(v * 10) / 10; console.log(`${what} [${at}] ${v.toFixed(1)}`); };

const port = Number(process.env.PORT ?? 9790), t0 = Date.now();
const app = spawn(createRequire(import.meta.url)("electron") as string, ["-r", join(root, "bench", "open.cjs"), ".", `--remote-debugging-port=${port}`], { cwd: root, stdio: "ignore", env: { ...process.env, B_DATA: dir, B_OPEN: file } });
let page: any;
for (let i = 0; i < 300 && !page; i++) { await sleep(50); page = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l: any[]) => l.find((x) => x.type === "page" && x.url.startsWith("file:")), () => 0); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let n = 0;
const wait = new Map<number, (m: any) => void>(), errs: string[] = [];
ws.onclose = (e) => { if (!closing) { console.log("エディタとの接続が切れました", e.code, e.reason); process.exit(1); } };
let closing = false;
ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id) wait.get(m.id)!(m); else if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); };
const c = (method: string, params = {}): Promise<any> => new Promise((r) => { wait.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const ev = async (x: string): Promise<any> => { const r = (await c("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true, userGesture: true })).result; if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.exception?.description}\n${x.slice(0, 300)}`); return r.result?.value; };
await c("Runtime.enable");
await c("Performance.enable");
await c("Emulation.setFocusEmulationEnabled", { enabled: true });
await c("Emulation.setDeviceMetricsOverride", { width: 1536, height: 790, deviceScaleFactor: 1, mobile: false });

// 画面の中で使う道具。M: 何かをして、次の絵が出るまで
await ev(`window.confirm = () => true; window.alert = () => {};
window.painted = () => new Promise((r) => requestAnimationFrame(() => { const k = new MessageChannel(); k.port1.onmessage = () => r(); k.port2.postMessage(0); }));
window.M = async (f) => { await painted(); const t = performance.now(); f(); const js = performance.now() - t; await painted(); return [js, performance.now() - t]; };
window.P = (type, x, y, o = {}) => (document.elementFromPoint(x, y) ?? document.body).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 1, pointerType: "mouse", ...o }));
window.K = (key, o = {}) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...o }));
window.T = (text, k = 0) => { const x = [...document.querySelectorAll("#wsLayer text")].filter((e) => e.textContent === text)[k]; if (!x) return null; const r = x.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
window.frames = async (f, count) => { const d = []; let last = await new Promise(requestAnimationFrame); for (let i = 0; i < count; i++) { f(i); const now = await new Promise(requestAnimationFrame); d.push(now - last); last = now; } return d; };
window.pic = () => { const v = document.querySelector("#paint .ptView"), d = v.getContext("2d").getImageData(0, 0, v.width, v.height).data; let h = 0; for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) | 0; return h; };
window.longest = 0; window.busy = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) { window.longest = Math.max(window.longest, e.duration); window.busy += e.duration; } }).observe({ type: "longtask" }); 0`);
note("エディタが開くまで", "空", Date.now() - t0);

const reps = async (k: number, f: (i: number) => Promise<number>) => { const v: number[] = []; for (let i = 0; i < k; i++) v.push(await f(i)); return median(v); };
const load = async (p: unknown) => {
  writeFileSync(file, JSON.stringify(p));
  await ev(`document.querySelector('.tab[data-tab="blocks"]').click(); document.title = "待つ"`);
  const ms = await ev(`(async () => { const t = performance.now(); document.querySelector("#btnLoad").click(); while (document.title === "待つ") await new Promise((r) => setTimeout(r, 1)); await painted(); return performance.now() - t; })()`);
  await settled();
  await ev(`document.querySelector("#zoomReset").click(); document.querySelector("#work").scrollTo(0, 0); painted()`);
  return ms as number;
};
// 変えたあとの自動保存とエラーの確認が終わるまで。[変えてから終わるまで (待つ 500ms は引く), 画面が固まる時間]
const settled = async () => ev(`(async () => { const b = document.querySelector("#btnProblems"), t = window.changedAt || performance.now(); window.changedAt = 0; b.textContent = "待つ"; window.busy = 0; while (b.textContent === "待つ" && performance.now() - t < 90000) await new Promise((r) => setTimeout(r, 2)); const d = performance.now() - t; await new Promise((r) => setTimeout(r, 60)); return [Math.max(0, d - 500), window.busy]; })()`);
const home = `(() => { const w = document.querySelector("#work"), i = document.querySelector("#wsInner"); const p = T("はじまり"); if (!p) return; const r = w.getBoundingClientRect(); w.scrollLeft += p[0] - r.x - 260; w.scrollTop += p[1] - r.y - 200; })()`;

if (!only || only.includes("blocks") || only.includes("codes")) for (const size of sizes) {
  const w = makeWs(size), at = String(countBlocks(w)), few = size >= 10000 ? 1 : size >= 3000 ? 3 : 7, steps = size >= 10000 ? 2 : size >= 3000 ? 5 : 12; // 大きい作品は 1 回が長いので、回数を減らす
  note("作品を開く", at, await reps(size >= 10000 ? 1 : size >= 3000 ? 2 : 4, () => load(project(w))));
  await ev(home);
  if (!only || only.includes("blocks")) {
    // つかむ → 動かす → 離す
    const grab: number[] = [], move: number[] = [], drop: number[] = [], undo: number[] = [];
    for (let i = 0; i < few; i++) {
      const r = await ev(`(async () => { ${home}; await painted(); const p = T("はじまり"), x = p[0] - 45, y = p[1]; P("pointerdown", x, y);
        const a = await M(() => P("pointermove", x + 12, y + 6)); if (!document.querySelector("#ghost")) return "つかめない";
        const m = []; for (let k = 1; k <= ${steps}; k++) m.push((await M(() => P("pointermove", x + 12 + k * 14, y + 6 + k * 9)))[0]);
        const d = await M(() => P("pointerup", x + 180, y + 114)); await new Promise((r) => setTimeout(r, 30));
        const u = await M(() => K("z", { ctrlKey: true })); return [a[1], m, d[1], u[1]]; })()`);
      if (typeof r === "string") throw new Error(r);
      grab.push(r[0]); move.push(...r[1]); drop.push(r[2]); undo.push(r[3]);
    }
    note("ブロックをつかむ", at, median(grab));
    note("つかんで動かす (1回)", at, median(move));
    note("ブロックを置く", at, median(drop));
    note("元に戻す", at, median(undo));
    // 欄の数字を変える
    let v = "12345";
    note("欄の数字を変える", at, await reps(few, async (i) => {
      const next = String(20000 + i);
      const r = await ev(`(async () => { ${home}; await painted(); const p = T(${q(v)}); P("pointerdown", ...p); P("pointerup", ...p); await painted(); const i = document.activeElement; if (!i || i.tagName !== "INPUT") return "欄が開かない"; i.value = ${q(next)}; i.dispatchEvent(new Event("input", { bubbles: true })); const r = await M(() => K("Enter")); return T(${q(next)}) ? r[1] : "変わらない"; })()`);
      if (typeof r === "string") throw new Error(r);
      v = next;
      return r;
    }));
    note("ブロックを選ぶ (1回押す)", at, await reps(few, () => ev(`(async () => { ${home}; await painted(); const p = T("はじまり"); return (await M(() => { P("pointerdown", p[0] - 45, p[1]); P("pointerup", p[0] - 45, p[1]); }))[1]; })()`)));
    const s: [number, number][] = [];
    for (let i = 0; i < Math.min(few, 3); i++) { await ev(`(async () => { ${home}; await painted(); const p = T("はじまり"), x = p[0] - 45, y = p[1]; P("pointerdown", x, y); P("pointermove", x + 12, y + 6); window.changedAt = performance.now(); P("pointerup", x + 180, y + 60); })()`); s.push(await settled()); }
    note("変えたあとのエラー確認と自動保存 (裏)", at, median(s.map((x) => x[0])));
    note("  そのうち画面が固まる時間", at, median(s.map((x) => x[1])));
    // スクロール: 1 枚の絵にかかる時間 (16.7 なら 1 秒 60 回)
    const f: number[] = await ev(`frames((i) => { const w = document.querySelector("#work"); w.scrollLeft += i % 40 < 20 ? 30 : -30; w.scrollTop += i % 40 < 20 ? 24 : -24; }, 80)`);
    note("スクロール (1枚あたり)", at, median(f));
    note("  いちばん遅い1枚", at, Math.max(...f));
    note("拡大・縮小 (1回)", at, await reps(few > 1 ? 4 : 2, async (i) => (await ev(`M(() => document.querySelector(${i % 2 ? '"#zoomIn"' : '"#zoomOut"'}).click())`))[1]));
    note("全体表示", at, (await ev(`M(() => document.querySelector("#zoomFit").click())`))[1]);
    const g: number[] = await ev(`frames((i) => { const w = document.querySelector("#work"); w.scrollLeft += i % 20 < 10 ? 30 : -30; }, 40)`);
    note("全体表示でスクロール (1枚あたり)", at, median(g));
    await ev(`document.querySelector("#zoomReset").click()`);
    note("分類を切りかえる", at, await reps(6, async (i) => (await ev(`M(() => document.querySelectorAll("#cats .cat")[${1 + (i % 3)}].click())`))[1]));
  }
  // コンパイル (C++ を作るまで) と codes
  await sleep(700);
  note("C++ を作る (コンパイル)", at, await reps(size >= 3000 ? 2 : 4, async (i) => ev(`(async () => { const b = document.querySelector("#btnDoCompile"), o = document.querySelector("#conText"); await painted(); document.querySelector("#conClear")?.click(); await painted(); const t = performance.now(); b.click(); while (!/出力しました|できません/.test(o.textContent) && performance.now() - t < 90000) await new Promise((r) => setTimeout(r, 1)); await painted(); if (/できません/.test(o.textContent)) throw new Error(o.textContent.slice(0, 500)); return performance.now() - t; })()`)));
  const lines = await ev(`document.querySelector("#codesText").value.split("\\n").length`);
  note("(C++ の行の数)", at, lines);
  note("codes を開く", at, await reps(4, async () => { await ev(`document.querySelector('.tab[data-tab="blocks"]').click(); painted()`); return (await ev(`M(() => document.querySelector('.tab[data-tab="codes"]').click())`))[1]; }));
  note("codes で1文字打つ", at, await reps(8, async () => (await ev(`(async () => { const t = document.querySelector("#codesText"); if (document.activeElement !== t) { t.focus(); const p = t.value.indexOf("int main"); t.setSelectionRange(p, p); } return M(() => document.execCommand("insertText", false, "a")); })()`))[1]));
  const f: number[] = await ev(`frames((i) => { document.querySelector("#codesText").scrollTop += 60; }, 60)`);
  note("codes のスクロール (1枚あたり)", at, median(f));
  await ev(`document.querySelector('.tab[data-tab="blocks"]').click(); painted()`);
}

if (!only || only.includes("costumes")) {
  const picture = (w: number, h: number) => ev(`(() => { const k = document.createElement("canvas"); k.width = ${w}; k.height = ${h}; const g = k.getContext("2d"); for (let i = 0; i < 400; i++) { g.fillStyle = "hsl(" + i * 7 % 360 + " 70% 50%)"; g.beginPath(); g.arc(i * 97 % ${w}, i * 61 % ${h}, 10 + i % 60, 0, 7); g.fill(); } return k.toDataURL("image/png"); })()`);
  const w = makeWs(300);
  for (const [cw, ch] of [[480, 360], [1920, 1080], [4000, 3000]]) {
    const at = `${cw}x${ch}`, png = await picture(cw, ch);
    await load(project(w, [{ id: "c1", name: "a", dataUrl: png }]));
    note("costumes を開く", at, await ev(`(async () => { await painted(); const t = performance.now(); document.querySelector('.tab[data-tab="costumes"]').click(); const v = () => document.querySelector("#paint .ptView"); while (!v() || v().width !== ${cw} && performance.now() - t < 20000) await new Promise((r) => setTimeout(r, 1)); await painted(); return performance.now() - t; })()`));
    await sleep(500);
    await ev(`(() => { [...document.querySelectorAll("#paint .ptTool")].find((b) => /ペン/.test(b.textContent)).click(); const s = document.querySelector("#paint .ptStage"); s.setPointerCapture = () => {}; })()`);
    const changedPic = async (what: string, before: number) => { if (before === await ev("pic()")) throw new Error(`${what}で、絵が変わっていません`); };
    let was = await ev("pic()");
    const r = await ev(`(async () => { const b = document.querySelector("#paint .ptView").getBoundingClientRect(), s = document.querySelector("#paint .ptStage").getBoundingClientRect(), x = Math.max(b.x, s.x) + 40, y = Math.max(b.y, s.y) + 40; P("pointerdown", x, y); const m = []; for (let i = 1; i <= 40; i++) { const t = performance.now(); P("pointermove", x + i * 6, y + 40 * Math.sin(i / 5) + 40); await painted(); m.push(performance.now() - t); } window.busy = 0; const t = performance.now(); P("pointerup", x + 240, y + 40); await painted(); const up = performance.now() - t; await new Promise((r) => setTimeout(r, 1500)); return [m, up, window.busy]; })()`);
    await changedPic("ペン", was);
    was = await ev("pic()");
    note("ペンで描く (1回動かす)", at, median(r[0]));
    note("描き終わったあとに固まる時間", at, r[2]);
    note("塗りつぶし", at, await ev(`(async () => { [...document.querySelectorAll("#paint .ptTool")].find((b) => /塗/.test(b.textContent)).click(); const b = document.querySelector("#paint .ptView").getBoundingClientRect(), s = document.querySelector("#paint .ptStage").getBoundingClientRect(), x = Math.max(b.x, s.x) + 200, y = Math.max(b.y, s.y) + 150; await painted(); const t = performance.now(); P("pointerdown", x, y); P("pointerup", x, y); await painted(); return performance.now() - t; })()`));
    await sleep(1500);
    await changedPic("塗りつぶし", was);
  }
  const small = await picture(480, 360);
  await load(project(w, Array.from({ length: 100 }, (_, i) => ({ id: `c${i}`, name: `絵${i}`, dataUrl: small }))));
  await ev(`document.querySelector('.tab[data-tab="costumes"]').click(); painted()`);
  await sleep(500);
  note("別の画像を選ぶ", "100枚", await reps(5, async (i) => (await ev(`M(() => document.querySelectorAll(".costumeCard")[${i + 1}].click())`))[1]));
  await ev(`document.querySelector('.tab[data-tab="blocks"]').click(); painted()`);
}

if (!only || only.includes("sounds")) {
  // 音は、その場で WAV を作る (ステレオ 44.1kHz)
  const wav = (sec: number) => ev(`(async () => { const n = ${sec} * 44100, b = new ArrayBuffer(44 + n * 4), v = new DataView(b), s = (p, t) => [...t].forEach((c, i) => v.setUint8(p + i, c.charCodeAt(0))); s(0, "RIFF"); v.setUint32(4, 36 + n * 4, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, 44100, true); v.setUint32(28, 176400, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 4, true); const a = new Int16Array(b, 44); for (let i = 0; i < n; i++) a[i * 2] = a[i * 2 + 1] = 9000 * Math.sin(i / 30) * Math.sin(i / 9000); return new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(new Blob([b], { type: "audio/wav" })); }); })()`);
  const w = makeWs(300), shown = (k: number) => `(async () => { await painted(); window.busy = 0; const t = performance.now(); document.querySelector('.tab[data-tab="sounds"]').click(); while ([...document.querySelectorAll(".soundTime")].filter((x) => x.textContent !== "…").length < ${k} && performance.now() - t < 60000) await new Promise((r) => setTimeout(r, 2)); await painted(); return [performance.now() - t, window.busy]; })()`;
  const short = await wav(2), long = await wav(150);
  for (const [at, list] of [["2秒 x 30個", Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, name: `音${i}`, dataUrl: short.replace(/.{4}$/, `AA${String(i).padStart(2, "A")}`) }))], ["2分半 x 1個", [{ id: "n0", name: "曲", dataUrl: long }]]] as const) {
    await load(project(w, [], list as unknown[]));
    const r = await ev(shown(list.length));
    note("sounds を開いて波が全部出るまで", at, r[0]);
  }
  await ev(`[...document.querySelectorAll(".soundEditBtn")][0].click()`);
  note("音の編集を開く", "2分半 x 1個", await ev(`(async () => { const t = performance.now(); while (!document.querySelector(".soundBig svg") && performance.now() - t < 20000) await new Promise((r) => setTimeout(r, 1)); await painted(); return performance.now() - t; })()`));
  note("音量を変える", "2分半 x 1個", await reps(5, async () => (await ev(`M(() => [...document.querySelectorAll(".soundTools button")].find((b) => b.textContent === "小さく").click())`))[1]));
  note("元に戻す", "音 2分半", await reps(3, async () => (await ev(`M(() => [...document.querySelectorAll(".soundTools button")].find((b) => b.textContent === "元に戻す").click())`))[1]));
  await ev(`document.querySelector('.tab[data-tab="blocks"]').click(); painted()`);
  // 絵や音が多い作品で、ブロックを 1 つ動かしたあと
  await load(project(w, [], [{ id: "n0", name: "曲", dataUrl: long }]));
  await ev(`(async () => { ${home}; await painted(); const p = T("はじまり"), x = p[0] - 45, y = p[1]; P("pointerdown", x, y); P("pointermove", x + 12, y + 6); window.changedAt = performance.now(); P("pointerup", x + 180, y + 60); })()`);
  const s = await settled();
  note("変えたあとの自動保存 (裏)", `曲 ${Math.round(long.length / 1e6)}MB`, s[0]);
  note("  そのうち画面が固まる時間", `曲 ${Math.round(long.length / 1e6)}MB`, s[1]);
}

const m = Object.fromEntries((await c("Performance.getMetrics")).result.metrics.map((x: any) => [x.name, x.value]));
note("使っているメモリ (MB)", "最後", m.JSHeapUsedSize / 1e6);
if (errs.length) console.log("画面で起きたエラー", errs.length, errs[0]);
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(out, null, 1));
closing = true;
void c("Browser.close");
await sleep(1500);
app.kill();
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
