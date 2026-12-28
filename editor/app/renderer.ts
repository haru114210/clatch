// エディタの画面 (renderer)。配置計算・吸着の判定は editor/core の純粋な処理を使い、ここは画面とのつなぎだけ。
import { DEFAULT_ARGS, DEFS, HIDDEN_DEFS } from "../core/defs.ts";
import { eachBlock, setFolded, setMarked, unfoldTo, applySnap, blockById, callExtra, cloneBlockTree, collectDecls, collectFuncs, collectStructs, isDisabled, renameTarget, renameUses, uniqueName, computeSnap, createBlock, findBlock, freshId, joinSprites, newWorkspace, projectFromJson, projectToJson, removeFromWorkspace, syncCalls } from "../core/edit.ts";
import type { Snap, Workspace } from "../core/edit.ts";
import type { Names } from "../../src/pipeline.ts";
import { convertWorkspace } from "../core/convert.ts";
import { mergeParts, sameSprite, usesOf } from "../core/merge.ts";
import { TYPE_DEFS, applyPlan, memberPlan, methodName, nameProblem, renameType, typeName } from "../core/rename.ts";
import { blockTitle, getSimilarTargets, convertToSimilar } from "../core/similar.ts";
import { FILE_ARGS, collectSymbols, getSuggestions } from "../core/suggest.ts";
import type { SuggestItem } from "../core/suggest.ts";
import type { Converted } from "../core/convert.ts";
import { GLOBAL_TITLE_H, darkLine, drawErrors, isGlobalVars, layoutScripts } from "../core/layout.ts";
import type { LayoutCtx, Measurer } from "../core/layout.ts";
import type { Arg, Blk, Cat, Part, Script } from "../core/model.ts";
import { FUNC_DEFS, OPERATOR_DEFS, TEMPLATE_FUNCS, canFold, foldsBelow, isFolded, isGlobalScript, isMarked } from "../core/model.ts";
import { newScene, pickHit as pick } from "../core/scene.ts";
import type { Hit } from "../core/scene.ts";
import { hitsToIr, readHits } from "../core/hitbox.ts";
import type { HitGroup } from "../core/hitbox.ts";
import { openHitEditor } from "./hitbox.ts";
import { readPicture, sliceGrid } from "../core/paint.ts";
import type { Picture } from "../core/paint.ts";
import { assetDefaults, countAsset, renameAsset, renameHitGroup } from "../core/assets.ts";
import type { AssetKind } from "../core/assets.ts";
import { readOps } from "../core/sound.ts";
import { brief, groupsOf, lookup, namesIn, readReport, valuesOf } from "../core/watch.ts";
import type { Group, Report } from "../core/watch.ts";
import { blankPng, createPaint } from "./paint.ts";
import { isPlainPng } from "../core/assets.ts";
import { createSounds, isSoundFile, newSoundId, readSound, wavOf } from "./sounds.ts";
import type { SoundItem } from "./sounds.ts";
import { toSvg } from "../core/svg.ts";
import { highlightLines } from "../core/highlight.ts";
import { errorLines } from "../core/textedit.ts";
import { placesOf, splitCpp } from "../../src/split.ts";
import type { CodeFile } from "../../src/split.ts";
import { createCodeTools } from "./codes.ts";
import { createNotes } from "./notes.ts";
import { noteOf } from "../core/notes.ts";
import { toolSteps, toolSummary } from "../core/tools.ts";
import type { ToolState } from "../core/tools.ts";
import { CATS, DEFAULT_THEME, TYPE_KEYS, parseTheme, serializeTheme, textOn, typeColor, upgradeTheme } from "../core/theme.ts";
import type { Theme } from "../core/theme.ts";

interface ProjectFile { name: string; path: string }
type ExportAs = "folder" | "zip" | "exe";
declare global {
  interface Window {
    api?: {
      saveProject(text: string, name: string, saveAs?: boolean): Promise<{ ok: boolean; path?: string }>;
      newProject?(): Promise<void>;
      autosave?(text: string, media?: Media): Promise<void>; // media: 画像や音の中身。text には、代わりの印が入っている
      loadAutosave?(): Promise<string | null>;
      onClosing?(cb: () => void): void; // 窓が閉じる前。readyToClose を呼ぶと閉じる
      readyToClose?(): Promise<void>;
      sendInput?(text: string): Promise<boolean>;
      loadProject(): Promise<{ ok: boolean; text?: string; path?: string }>;
      peekProject?(): Promise<{ ok: boolean; text?: string; path?: string }>; // 開いている作品は変えずに、別の作品を読む
      projectFiles?(dir: string): Promise<string[]>;
      listProjects?(): Promise<{ recent: ProjectFile[]; samples: ProjectFile[] }>;
      openedProject?(): Promise<void>; // 読んだファイルを、本当に開いた (次の保存先にする)
      openProject?(path: string): Promise<{ ok: boolean; text?: string; path?: string; name?: string }>; // サンプルを開いたときは path がない (上書きしないように)
      compileIr(ir: string, more?: boolean): Promise<{ ok: boolean; cpp?: string; watch?: string; fast?: string; usesStage?: boolean; internal?: string; names?: Names; diags?: { line: number | null; msg: string; sev: "error" | "warning" }[] }>;
      checkTools?(): Promise<ToolState>;
      exportCode?(req: { name: string; files: SrcFile[]; assets?: { path: string; dataUrl: string }[] }): Promise<{ ok: boolean; dir?: string }>;
      exportGame?(req: { cpp: string; files?: SrcFile[]; fast?: string; name: string; as: ExportAs; gpuGl?: boolean; projectDir?: string; assets?: { path: string; dataUrl: string }[] }): Promise<{ ok: boolean; files?: string[]; log: string; cancelled?: boolean; missing?: "gpp" | "sdl"; dir?: string }>;
      warmBuild?(req: { cpp: string; watch: boolean; opt: string; gpuGl?: boolean }): Promise<void>; // 「実行」の前に、ビルドを速くする部品を作っておく
      runBuild(req: { cpp: string; files?: SrcFile[]; head?: string; watch?: string; fast?: string; step?: boolean; marks?: string; opt: string; projectDir?: string; turbo?: boolean; gpuGl?: boolean; assets?: { path: string; dataUrl: string }[] }): Promise<{ ok: boolean; watch?: boolean; log: string; cancelled?: boolean; missing?: "gpp" | "sdl" }>;
      runCommand?(c: string): Promise<boolean>; // 止めて値を見るとき: p 止める / c 続ける / s 1 ブロック / f 1 フレーム / b12,15 と改行で、印の行
      bringFront?(): Promise<void>;
      stopRun(): Promise<void>;
      onRunEvent(cb: (ev: { type: "stdout" | "stderr" | "watch" | "exit"; data: string | number }) => void): void;
    };
  }
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`要素 #${id} がありません`);
  return el as T;
};
const FONT = "'Noto Sans JP','Hiragino Sans','Yu Gothic UI','Meiryo',sans-serif";
const CAT_JP: Record<Cat, string> = { event: "プログラム", control: "制御", var: "変数", op: "演算", list: "リスト・辞書", stl: "入れ物・範囲", func: "関数", type: "型", class: "クラス", string: "文字列", draw: "描画", sound: "音", input: "入出力" };
// 分類の絵の代わりの印。C++ でよく見る記号にする
const CAT_MARK: Record<Cat, string> = { event: "{ }", control: "if", var: "x=", op: "+", string: '""', list: "[ ]", stl: "< >", func: "f()", type: "T", class: "::", draw: "xy", sound: "♪", input: ">>" };
const CAT_ORDER: Cat[] = ["event", "control", "var", "op", "string", "list", "stl", "func", "type", "class", "draw", "sound", "input"];

// ---- 文字幅 (実際のフォントで測る) ----
const measureCtx = document.createElement("canvas").getContext("2d")!;
const widths = new Map<string, number>(); // 同じ文字を何度も測らない
const measure: Measurer = (s, size, bold) => {
  const key = `${bold ? "b" : ""}${size} ${s}`;
  let w = widths.get(key);
  if (w === undefined) {
    measureCtx.font = `${bold ? "bold " : ""}${size}px ${FONT}`;
    w = measureCtx.measureText(s).width;
    if (widths.size > 50000) widths.clear();
    widths.set(key, w);
  }
  return w;
};

// ---- 状態 ----
let ws: Workspace = newWorkspace();
let theme: Theme = loadTheme();
// 止めて、今の値を見る (くわしくは「止めて、今の値を見る」の所)
let report: Report | null = null, canPause = false, paused = false;
let stopBlock: { sprite: string; block: string } | null = null; // 今止まっているブロック
// 暗い画面。置き場の背景は、自分で色を決めていなければ、いっしょに暗くする
// 覚えておく名前の "blocklab." は、前の名前 (BlockLab)。変えると、今までの設定やバックパックが読めなくなる
// 明るさだけは新しい名前にする。前の "blocklab.dark" は、明るい画面が標準だったころのものなので読まない
const DARK_KEY = "clatch.dark", DARK_BG = "#0d0f12";
let dark = (() => { try { return localStorage.getItem(DARK_KEY) !== "0"; } catch { return true; } })(); // 標準は暗い画面。明るい画面を選んだ人だけ "0"
const shownTheme = (): Theme => (dark && theme.background === DEFAULT_THEME.background ? { ...theme, background: DARK_BG } : theme);
const uiGray = () => (dark ? "#a3abb9" : "#64748b"); // ブロックの外に書く説明の色
let projectName = "名称未設定";
let selectedCat: Cat = "event";
let searchTerm = "";
let wsHits: Hit[] = [];
let lastPickedBlockId: string | null = null; // 選んでいるブロック (青い枠)
let clipboardBlocks: Blk[] = [];
let clipboardFrom = ""; // どの作品の、どのスプライトから写したか
let projectNo = 0;
const hereKey = () => `${projectNo}:${activeSpriteId}`;
let palHits: Hit[] = [];
interface Entry { defId: string; extra?: Record<string, unknown>; args?: Record<string, string> }
let palHeads: { y: number; h: number; key: string }[] = []; // 見出しの場所 (押すと開閉)
let palEntries: Entry[] = [];
let errors = new Map<string, string>(); // 「スプライトID:ブロックID」 -> エラー。赤い枠で、その場に出す
const errKey = (id: string, sprite = activeSpriteId) => `${sprite}:${id}`;
const shownErrors = () => new Map([...errors].filter(([k]) => k.startsWith(`${activeSpriteId}:`)).map(([k, v]) => [k.slice(activeSpriteId.length + 1), v]));
let projectDir: string | undefined;
let projectPath: string | undefined; // 開いている (最後に保存した) ファイル
let codesGenerated = ""; // 最後にブロックから生成した C++。1 つにまとまったもの (「実行」では、これをビルドする)
interface SrcFile { name: string; text: string }
interface OpenFile extends CodeFile { now: string } // text: ブロックから作った中身  now: 今の中身 (手で直したもの)
const blankFiles = (cpp = "", now = cpp): OpenFile[] => [{ name: "main.cpp", text: cpp, from: cpp.split("\n").map((_, i) => i + 1), now }];
let codeFiles = blankFiles(); // codes のタブに出す C++。スプライトが 2 つ以上なら、.hpp と .cpp に分かれている
let codePlaces = new Map<number, { file: string; line: number }>(); // まとまった C++ の行 → 分かれたファイルの場所
let lastConv: Converted | null = null; // 最後の変換の結果 (実行時エラーの行をブロックに結ぶ)
let zoom = 1;
let panX = 0;
let panY = 0;
// スクロールできる範囲と、左上に見えている所 (どちらも、置き場の座標)
let wsArea = { l: 0, t: 0, r: 0, b: 0 };
let lastView = { x: 0, y: 0 };
let viewSize = { w: 0, h: 0 }; // 最後に位置を決めたときの、置き場の大きさ
let running = false;
let runToken = 0; // 「実行」や「停止」のたびに増える。古い実行の続きは、何もせずに終わる
const notesOf = (w: Workspace) => (w.notes?.length ? w.notes : undefined);
const snapshot = () => JSON.stringify({ scripts: ws.scripts, nextId: ws.nextId, notes: notesOf(ws) });
let history: string[] = [snapshot()];
let future: string[] = [];

const ctx = (): LayoutCtx => ({ defs: DEFS, measure, theme: shownTheme(), dark });
// 上のお知らせ。読み終わるころに消す。keep: 問題を知らせる文など、次のお知らせまで残すもの
let statusTimer: ReturnType<typeof setTimeout> | undefined;
const setStatus = (s: string, keep = false) => {
  clearTimeout(statusTimer);
  $("status").textContent = s;
  $("status").title = s; // 長くて切れたときは、マウスを乗せると全部読める
  if (s && !keep) statusTimer = setTimeout(() => setStatus(""), Math.max(5000, s.length * 150));
};

function loadTheme(): Theme {
  try {
    const t = localStorage.getItem("blocklab.theme");
    if (t) return upgradeTheme(parseTheme(t).theme);
  } catch { /* 保存された設定が読めなければ標準の色 */ }
  return JSON.parse(JSON.stringify(DEFAULT_THEME)) as Theme;
}
function saveTheme() {
  try { localStorage.setItem("blocklab.theme", serializeTheme(theme)); } catch { /* 保存できなくても動く */ }
}

// ---- 描画 ----
// 左上に見えている所。置き場の大きさが変わった直後は、ブラウザがスクロールを詰めて、ずれていることがある。
// そのときと、ほかのタブを開いていて測れないときは、最後に見ていた所を返す
function viewAt() {
  const work = $("work");
  if (work.clientWidth && work.clientWidth === viewSize.w && work.clientHeight === viewSize.h) lastView = { x: (work.scrollLeft - panX) / zoom, y: (work.scrollTop - panY) / zoom };
  return lastView;
}
// at が左上に見えるように、スクロールできる範囲と位置を決める。上下左右とも、ブロックがほぼ見えなくなる所まで動かせる
function placeView(at: { x: number; y: number }, keep = false) {
  const work = $("work"), vw = work.clientWidth, vh = work.clientHeight;
  lastView = at;
  if (!vw || !vh) return; // ほかのタブを開いている。戻ったときに決める
  viewSize = { w: vw, h: vh };
  const all = [...wsHits, ...notes.boxes()];
  const min = (f: (b: { x: number; y: number }) => number) => all.reduce((m, b) => Math.min(m, f(b)), Infinity), max = (f: (b: { x: number; y: number; w: number; h: number }) => number) => all.reduce((m, b) => Math.max(m, f(b)), -Infinity);
  const box = all.length ? { l: min((b) => b.x), t: min((b) => b.y), r: max((b) => b.x + b.w), b: max((b) => b.y + b.h) } : { l: 0, t: 0, r: 0, b: 0 };
  const mx = Math.max(40, vw - 80) / zoom, my = Math.max(40, vh - 80) / zoom;
  // 今見えている所は、いつも範囲に入れる (外すと、見ている場所が勝手に動いてしまう)
  const a = { l: Math.min(box.l - mx, at.x), t: Math.min(box.t - my, at.y), r: Math.max(box.r + mx, at.x + (vw + 2) / zoom), b: Math.max(box.b + my, at.y + (vh + 2) / zoom) }; // 2: 画面の倍率 (125% など) の端数の分
  if (keep) { a.l = Math.min(a.l, wsArea.l); a.t = Math.min(a.t, wsArea.t); a.r = Math.max(a.r, wsArea.r); a.b = Math.max(a.b, wsArea.b); }
  a.l = Math.floor(a.l / 24) * 24; // 点の模様がずれないように
  a.t = Math.floor(a.t / 24) * 24;
  wsArea = a;
  panX = Math.ceil(-a.l * zoom);
  panY = Math.ceil(-a.t * zoom);
  const inner = $("wsInner");
  for (const [k, v] of [["l", a.l], ["t", a.t], ["w", a.r - a.l], ["h", a.b - a.t]] as const) inner.style.setProperty(`--ws-${k}`, `${v}px`);
  inner.style.width = `${Math.max(0, a.r)}px`;
  inner.style.height = `${Math.max(0, a.b)}px`;
  inner.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  work.scrollLeft = at.x * zoom + panX;
  work.scrollTop = at.y * zoom + panY;
}
// 置き場の絵は、塊ごとに分けて持っておく。変わった塊だけを作り直すので、ブロックがたくさんあっても、待たされない
interface Drawn { key: string; el: HTMLElement; rel: Hit[]; x: number; y: number; hits: Hit[]; from: { x: number; y: number } }
let drawn = new Map<string, Drawn>();
let drawnWith = "";
function drawScripts(c: LayoutCtx): Hit[] {
  const layer = $("wsLayer"), next = new Map<string, Drawn>(), look = JSON.stringify([c.theme, c.dark]);
  if (look !== drawnWith) { drawnWith = look; for (const d of drawn.values()) d.el.remove(); drawn = new Map(); }
  for (const s of ws.scripts) {
    const id = next.has(s.id) ? `${s.id}#${next.size}` : s.id, key = JSON.stringify(s.blocks), old = drawn.get(id);
    let d = old?.key === key ? old : undefined;
    if (!d) {
      const sc = layoutScripts(c, [{ ...s, x: 0, y: 0 }]), el = old?.el ?? document.createElement("div");
      const from = { x: Math.floor(sc.hits.reduce((m, h) => Math.min(m, h.x), 0) - 40), y: Math.floor(sc.hits.reduce((m, h) => Math.min(m, h.y), 0) - 40) };
      sc.w -= from.x;
      sc.h -= from.y;
      el.className = "wsScript";
      el.innerHTML = toSvg(sc, FONT, from).replace(/ style="[^"]*"/, "");
      el.style.width = `${sc.w}px`;
      el.style.height = `${sc.h}px`;
      d = { key, el, rel: sc.hits, x: NaN, y: NaN, hits: [], from };
    }
    if (d.x !== s.x || d.y !== s.y) {
      d.x = s.x;
      d.y = s.y;
      d.hits = d.rel.map((h) => ({ ...h, x: h.x + s.x, y: h.y + s.y }));
      d.el.style.left = `${s.x + d.from.x}px`;
      d.el.style.top = `${s.y + d.from.y}px`;
    }
    next.set(id, d);
  }
  for (const [id, d] of drawn) if (next.get(id)?.el !== d.el) d.el.remove();
  drawn = next;
  // 画面の並びを、塊の並びに合わせる (後ろのものほど手前)
  let i = 0;
  for (const d of next.values()) { if (layer.children[i] !== d.el) layer.insertBefore(d.el, layer.children[i] ?? null); i++; }
  return [...next.values()].flatMap((d) => d.hits);
}
let shownLine = "";
let overlay: HTMLElement | null = null; // エラーや選択の枠。ブロックより手前に出す
// keep: スクロールできる範囲を狭めない (ブロックをつかんで抜いたとき)
function renderWorkspace(at = viewAt(), keep = false) {
  const sc = newScene(), c: LayoutCtx = { ...ctx(), lineVar: "--ws-line", foldMarks: true, globalTitle: true };
  try {
    syncCalls(ws);
    sc.hits = drawScripts(c);
    drawErrors({ ...c, errors: shownErrors() }, sc, ws.scripts);
  } catch (e) {
    setStatus(`配置に失敗しました: ${(e as Error).message}`, true);
    return;
  }
  const sel = lastPickedBlockId && !drag ? sc.hits.find((q) => q.id === lastPickedBlockId && q.kind === "block") : undefined;
  if (sel) sc.items.push({ t: "path", d: `M ${sel.x - 3} ${sel.y - 3} H ${sel.x + sel.w + 3} V ${sel.y + sel.h + 3} H ${sel.x - 3} Z`, fill: "none", stroke: dark ? "#a9c1ff" : "#2563eb", sw: 2 });
  if (picked.size) {
    picked = new Set(ws.scripts.filter((s) => picked.has(s.id)).map((s) => s.id)); // 元に戻すなどで、なくなったもの
    for (const h of sc.hits) if (h.kind === "block" && picked.has(h.id)) sc.items.push({ t: "path", d: `M ${h.x - 6} ${h.y - 6} H ${h.x + h.w + 6} V ${h.y + h.h + 6} H ${h.x - 6} Z`, fill: dark ? "#a9c1ff18" : "#2563eb14", stroke: dark ? "#a9c1ff" : "#2563eb", sw: 2 / zoom });
  }
  if (lasso) sc.items.push({ t: "path", d: `M ${lasso.x} ${lasso.y} H ${lasso.x2} V ${lasso.y2} H ${lasso.x} Z`, fill: dark ? "#a9c1ff22" : "#2563eb1a", stroke: dark ? "#a9c1ff" : "#2563eb", sw: 1 / zoom });
  // 「ここで止まる」印。折りたたまれて見えないときは、囲んでいるブロックに、輪だけを出す
  if (!drag) for (const s of ws.scripts) eachBlock(s.blocks, (b) => {
    const h = isMarked(b) ? nearestHit(sc.hits, b.id) : undefined;
    if (!h) return;
    const x = h.x - 5, y = h.y + Math.min(h.h, 40) / 2, ring = h.id !== b.id || isDisabled(b);
    sc.items.push({ t: "path", d: `M ${x - 7} ${y} A 7 7 0 1 1 ${x + 7} ${y} A 7 7 0 1 1 ${x - 7} ${y} Z`, fill: ring ? "none" : "#e5484d", stroke: ring ? "#e5484d" : dark ? "#0d0f12" : "#ffffff", sw: 2 });
  });
  const here = !drag && stopBlock?.sprite === activeSpriteId ? nearestHit(sc.hits, stopBlock.block) : undefined; // 今止まっているブロック
  if (here) {
    const c = dark ? "#ffb454" : "#e8870c", { x, y, w, h } = here, m = y + Math.min(h, 40) / 2;
    sc.items.push({ t: "path", d: `M ${x - 4} ${y - 4} H ${x + w + 4} V ${y + h + 4} H ${x - 4} Z`, fill: "none", stroke: c, sw: 3 }, { t: "path", d: `M ${x - 26} ${m - 9} L ${x - 11} ${m} L ${x - 26} ${m + 9} Z`, fill: c });
  }
  wsHits = sc.hits;
  sc.w = sc.h = 1; // はみ出して描く
  if (!overlay) { overlay = document.createElement("div"); overlay.id = "wsMarks"; $("wsInner").insertBefore(overlay, $("ind")); }
  overlay.innerHTML = sc.items.length ? toSvg(sc, FONT, { x: 0, y: 0 }) : "";
  const line = String(darkLine(zoom));
  if (line !== shownLine) { shownLine = line; $("wsLayer").style.setProperty("--ws-line", line); }
  placeView(at, keep);
  document.documentElement.style.setProperty("--ws-bg", shownTheme().background);
  notes.render();
}

function labelsOf(defId: string): string {
  const d = DEFS[defId];
  let parts: Part[];
  try { parts = typeof d.head === "function" ? d.head({ id: "", def: defId, args: {}, extra: {} }) : d.head; } catch { parts = []; }
  return `${defId} ${CAT_JP[d.cat]} ${d.group} ${d.desc} ${parts.filter((p) => p.k === "label").map((p) => (p as { s: string }).s).join(" ")}`.toLowerCase();
}
// 検索。見た目の文字に合うものを先に、説明だけに合うものを後に出す
function paletteDefIds(): string[] {
  const all = Object.keys(DEFS).filter((id) => !HIDDEN_DEFS.has(id));
  if (searchTerm.trim()) {
    const words = searchTerm.toLowerCase().split(/\s+/).filter(Boolean);
    const found = all.filter((id) => byName.has(id) || words.every((w) => labelsOf(id).includes(w))); // 関数と変数は、作った名前でも探せる
    const near = (id: string) => (words.every((w) => `${id} ${blockTitle(DEFS[id]).toLowerCase()}`.includes(w)) ? 0 : 1);
    return found.map((id) => ({ id, n: near(id) })).sort((a, b) => a.n - b.n).map((x) => x.id);
  }
  return all.filter((id) => DEFS[id].cat === selectedCat);
}
const byName = new Set(["call", "call_value", "var_value"]); // 作ったものの数だけ、ブロックが並ぶもの
interface PalItem { entry?: Entry; note?: string; group: string }
function paletteItems(): PalItem[] {
  const out: PalItem[] = [];
  const funcs = collectFuncs(ws), words = searchTerm.toLowerCase().split(/\s+/).filter(Boolean);
  for (const id of paletteDefIds()) {
    const d = DEFS[id];
    const group = words.length ? CAT_JP[d.cat] : d.group;
    const all = !words.length || words.every((w) => labelsOf(id).includes(w)), hit = (name: string) => all || words.every((w) => name.toLowerCase().includes(w));
    if (id === "call" || id === "call_value") {
      const fs = funcs.filter((f) => (id === "call" || f.ret !== "void") && hit(f.name)); // 値を返さない関数に、値のブロックは出さない
      for (const f of fs) out.push({ group, entry: { defId: id, extra: callExtra(f) } });
      // ほかのスプライトの関数は、文字で書いたブロックにする
      if (id === "call") for (const sp of sprites) if (sp.id !== activeSpriteId) for (const f of collectFuncs(sp.ws)) {
        if (hit(f.name)) out.push({ group: words.length ? group : `${sp.name} の関数`, entry: { defId: "cpp_line", args: { line: `${f.name}(${f.params.map((p) => p.name).join(", ")})` } } });
      }
      if (id === "call" && !funcs.length && !words.length) out.push({ group, note: "関数を作ると、呼び出すブロックが出ます" });
      continue;
    }
    if (id === "var_value") {
      const names = [...new Set(collectDecls(ws).map((v) => v.name).filter((n) => n && hit(n)))].slice(0, 40);
      for (const n of names) out.push({ group, entry: { defId: id, args: { name: n } } });
      if (!names.length && !words.length) out.push({ group, note: "変数を作ると、ここに並びます" });
      continue;
    }
    out.push({ group, entry: { defId: id } });
  }
  return out;
}
const collapsed = new Set<string>(); // 閉じている見出し
function renderPalette() {
  const tmp = newWorkspace();
  const scripts: Script[] = [];
  const texts: { x: number; y: number; s: string; size: number; fill: string; bold?: boolean }[] = [];
  const items = paletteItems();
  palEntries = [];
  palHeads = [];
  let y = 8, group = "";
  for (const it of items) {
    const key = `${selectedCat}/${it.group}`;
    if (it.group !== group) {
      group = it.group;
      const shut = !searchTerm && collapsed.has(key);
      y += 6;
      texts.push({ x: 12, y: y + 13, s: `${searchTerm ? "" : shut ? "▸ " : "▾ "}${group}`, size: 12, fill: uiGray(), bold: true });
      if (!searchTerm) palHeads.push({ y, h: 20, key });
      y += 24;
    }
    if (!searchTerm && collapsed.has(key)) continue;
    if (it.note) { texts.push({ x: 18, y: y + 10, s: it.note, size: 11, fill: uiGray() }); y += 22; continue; }
    const fill = assetDefaults(it.entry!.defId, DEFAULT_ARGS[it.entry!.defId] ?? {}, { costume: costumeList().map((c) => c.name), sound: soundList().map((s) => s.name) });
    const en = Object.keys(fill).length ? { ...it.entry!, args: { ...fill, ...it.entry!.args } } : it.entry!;
    const b = createBlock(tmp, DEFS, en.defId, en.extra);
    for (const [k, v] of Object.entries(en.args ?? {})) b.args[k] = { lit: v };
    b.id = `pal:${palEntries.length}`;
    palEntries.push(en);
    const one = layoutScripts(ctx(), [{ id: "t", x: 0, y: 0, blocks: [b] }]);
    const h = one.hits.find((q) => q.id === b.id)?.h ?? 36;
    scripts.push({ id: `ps:${palEntries.length}`, x: 14, y, blocks: [b] });
    y += h + 12;
  }
  if (!items.length) texts.push({ x: 14, y: 30, s: "見つかりませんでした", size: 13, fill: uiGray() });
  const sc = layoutScripts(ctx(), scripts);
  for (const t of texts) sc.items.push({ t: "text", ...t });
  sc.w = Math.max(sc.w, 220);
  sc.h = Math.max(y + 20, 100);
  palHits = sc.hits;
  $("flyLayer").innerHTML = toSvg(sc, FONT);
  $("flyLayer").style.height = `${sc.h}px`;
}
function renderCats() {
  const el = $("cats");
  el.textContent = "";
  for (const c of CAT_ORDER) {
    const d = document.createElement("div");
    d.className = `cat${c === selectedCat && !searchTerm ? " sel" : ""}`;
    const dot = document.createElement("div");
    dot.className = "dot";
    dot.style.background = theme.cats[c];
    dot.style.color = textOn(theme.cats[c]);
    dot.textContent = CAT_MARK[c];
    const lb = document.createElement("div");
    lb.textContent = CAT_JP[c];
    d.append(dot, lb);
    d.addEventListener("click", () => {
      selectedCat = c;
      searchTerm = "";
      ($("search") as HTMLInputElement).value = "";
      renderCats();
      renderPalette();
    });
    el.append(d);
  }
}
function renderVars() {
  const el = $("vars");
  el.textContent = "";
  if (report && (paused || report.why === "error")) return renderValues(el);
  liveBox = null;
  if (report) renderLive(el); // 動かしている間は、いつもの一覧の上に出す
  // 関数の一覧 (押すと、そのブロックへ)
  const funcs = ws.scripts.map((s) => s.blocks[0]).filter((b) => b && ["main", ...FUNC_DEFS, ...TEMPLATE_FUNCS, ...OPERATOR_DEFS].includes(b.def));
  if (funcs.length) {
    const h = document.createElement("div");
    h.className = "panelTitle";
    h.textContent = "関数";
    el.append(h);
    for (const b of funcs) {
      const arg = (k: string) => { const a = b.args[k]; return a && "lit" in a ? a.lit.trim() : ""; };
      const name = b.def === "main" ? "main" : OPERATOR_DEFS.includes(b.def) ? `operator ${arg("op")}` : arg("name") || "(名前なし)";
      const row = document.createElement("div");
      row.className = "var structMember";
      const n = document.createElement("span");
      n.textContent = `${name}()`;
      const ty = document.createElement("span");
      ty.className = "t";
      ty.textContent = b.def === "main" ? "int" : arg("ret") || "void";
      ty.style.color = typeColor(theme, ty.textContent);
      row.append(n, ty);
      row.title = "クリックで、このブロックへ移動";
      row.addEventListener("click", () => { if (isFolded(b)) toggleFold(b.id); jumpTo(activeSpriteId, b.id, `${name}()`); }); // 中を見たいはずなので、閉じていたら開く
      el.append(row);
    }
  }
  const t = document.createElement("div");
  t.className = "panelTitle";
  t.textContent = "変数";
  el.append(t);
  const decls = collectDecls(ws);
  const structs = collectStructs(ws);
  if (!decls.length && !structs.length) {
    const e = document.createElement("div");
    e.className = "note";
    e.textContent = "(変数の宣言ブロックを置くと、ここに並びます)";
    el.append(e);
  }
  for (const s of structs) {
    const group = document.createElement("div");
    group.className = "struct";
    const heading = document.createElement("div");
    heading.className = "structName";
    heading.textContent = `${s.name} ${s.kind ?? "struct"}`;
    group.append(heading);
    for (const m of s.members) {
      const row = document.createElement("div");
      row.className = "var structMember";
      const n = document.createElement("span");
      n.textContent = m.name || "(名前なし)";
      const ty = document.createElement("span");
      ty.className = "t";
      ty.textContent = m.type;
      ty.style.color = typeColor(theme, m.type);
      row.append(n, ty);
      row.title = "クリックで、このブロックへ移動";
      row.addEventListener("click", () => jumpTo(activeSpriteId, m.id, m.name));
      group.append(row);
    }
    el.append(group);
  }
  // 宣言された場所 (グローバル / main() / 関数名()) ごとに分けて並べる
  const owners = [...new Set(decls.map((d) => d.owner))];
  for (const o of owners) {
    const group = document.createElement("div");
    group.className = "struct";
    const heading = document.createElement("div");
    heading.className = "structName";
    heading.textContent = o;
    group.append(heading);
    for (const d of decls.filter((x) => x.owner === o)) {
      const row = document.createElement("div");
      row.className = "var structMember";
      const n = document.createElement("span");
      n.textContent = d.name || "(名前なし)";
      const ty = document.createElement("span");
      ty.className = "t";
      ty.textContent = d.type;
      ty.style.color = typeColor(theme, d.type);
      row.append(n, ty);
      row.title = "クリックで、このブロックへ移動";
      row.addEventListener("click", () => jumpTo(activeSpriteId, d.id, d.name));
      group.append(row);
    }
    el.append(group);
  }
}
function renderAll() {
  renderCats();
  renderPalette();
  renderWorkspace();
  renderVars();
}

// ---- 元に戻す ----
type Snap0 = { scripts: Script[]; nextId: number; notes?: Workspace["notes"] };
const bodyOf = (s: Snap0) => JSON.stringify([s.scripts, s.notes]);
let lastBody = { of: "", body: "" }; // いちばん新しい履歴の、ID の連番を除いた中身
function edited(): boolean {
  const s = history[history.length - 1];
  if (lastBody.of !== s) lastBody = { of: s, body: bodyOf(JSON.parse(s) as Snap0) };
  return lastBody.body !== bodyOf({ ...ws, notes: notesOf(ws) });
}
function commit() {
  const s = snapshot();
  // 中身 (スクリプトとコメント) が変わったときだけ履歴に積む。ID の連番だけが進んだ場合 (パレットから出して捨てた等) は積まない
  if (edited()) {
    history.push(s);
    if (history.length > 200) history.shift();
    future = [];
  }
  errors = new Map();
  if (lastPickedBlockId && !blockById(ws, lastPickedBlockId)) lastPickedBlockId = null;
  changed();
  renderWorkspace();
  renderVars();
  renderPalette(); // 関数を増やしたり名前を変えたりしたら、呼び出しブロックも変わる
}
function restore(s: string) {
  const o = JSON.parse(s) as Snap0;
  ws = { scripts: o.scripts, nextId: Math.max(o.nextId, ws.nextId), notes: o.notes };
  errors = new Map();
  changed();
  renderWorkspace();
  renderVars();
  renderPalette();
}
function undo() {
  if (history.length > 1) { future.push(history.pop()!); restore(history[history.length - 1]); }
}
function redo() {
  const s = future.pop();
  if (s) { history.push(s); restore(s); }
}

// ---- ヒット判定 ----
const localPoint = (el: HTMLElement, e: { clientX: number; clientY: number }) => {
  const r = el.getBoundingClientRect();
  const scale = el.id === "wsLayer" ? zoom : 1;
  return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
};

// ---- ドラッグ ----
interface Drag {
  stack: Blk[];
  grab: { x: number; y: number };
  size: { w: number; h: number };
  ghost: HTMLElement;
  fromWs: boolean;
  isNew: boolean; // パレットから出した
  last: PointerEvent;
  snap: Snap;
  pos: { x: number; y: number };
  hits: Hit[]; // つかんでいるブロックの中の位置
  noted: boolean; // コメントの付いたブロックがある
  view: { x: number; y: number }; // つかんだときに見ていた所
  entered: boolean; // 置き場の内側まで来た。端を通って入ってくるだけのときに、置き場を動かさない
  fromPack: boolean; // バックパックから出した
}
interface Pending { source: "ws" | "pal" | "pack"; pack?: Blk[]; hit: Hit; sx: number; sy: number; grab: { x: number; y: number } }
let pending: Pending | null = null;
let drag: Drag | null = null;

// ---- 何もない所の Shift + ドラッグで囲んで、塊をまとめて動かす・複製する・消す ----
let picked = new Set<string>(); // 囲んだ塊 (スクリプトの ID)
let lasso: { x: number; y: number; x2: number; y2: number } | null = null;
let group: { sx: number; sy: number; at: Map<string, { x: number; y: number }>; moved: boolean } | null = null;
const boxOf = (s: Script) => wsHits.find((h) => h.kind === "block" && h.id === s.id);
const pickedScripts = () => ws.scripts.filter((s) => picked.has(s.id));
function pickNone() { if (picked.size) { picked = new Set(); renderWorkspace(); } }
function startLasso(e: PointerEvent) {
  const p = localPoint($("wsLayer"), e);
  lastPickedBlockId = null;
  picked = new Set();
  lasso = { x: p.x, y: p.y, x2: p.x, y2: p.y };
  renderWorkspace();
}
function moveLasso(e: PointerEvent) {
  const p = localPoint($("wsLayer"), e), q = lasso!;
  q.x2 = p.x;
  q.y2 = p.y;
  const l = Math.min(q.x, q.x2), r = Math.max(q.x, q.x2), t = Math.min(q.y, q.y2), b = Math.max(q.y, q.y2);
  picked = new Set(ws.scripts.filter((s) => { const h = boxOf(s); return h && h.x < r && h.x + h.w > l && h.y < b && h.y + h.h > t; }).map((s) => s.id));
  renderWorkspace();
}
function endLasso() {
  lasso = null;
  renderWorkspace();
  setStatus(picked.size ? `${picked.size} 個の塊を選びました。ドラッグで動かす / Ctrl+D で複製 / Delete で消す / Esc でやめる` : "何も選びませんでした");
}
function moveGroup(e: PointerEvent) {
  const g = group!, dx = Math.round((e.clientX - g.sx) / zoom), dy = Math.round((e.clientY - g.sy) / zoom);
  if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) <= 4) return;
  g.moved = true;
  for (const s of pickedScripts()) { const a = g.at.get(s.id); if (a) { s.x = a.x + dx; s.y = a.y + dy; } }
  renderWorkspace();
}
function endGroup(cancel: boolean) {
  const g = group!;
  group = null;
  if (!g.moved) return pickNone();
  if (cancel) for (const s of pickedScripts()) { const a = g.at.get(s.id); if (a) { s.x = a.x; s.y = a.y; } }
  commit();
}
function deleteGroup() {
  const n = picked.size;
  ws.scripts = ws.scripts.filter((s) => !picked.has(s.id));
  picked = new Set();
  commit();
  setStatus(`${n} 個の塊を消しました (Ctrl+Z で戻せます)`);
}
function duplicateGroup() {
  const made = pickedScripts().map((s) => ({ id: freshId(ws, "s"), x: s.x + 24, y: s.y + 24, blocks: cloneBlockTree(ws, s.blocks) }));
  ws.scripts.push(...made);
  picked = new Set(made.map((s) => s.id)); // 続けてドラッグすると、写しのほうが動く
  commit();
  setStatus(`${made.length} 個の塊を複製しました`);
}

$("wsLayer").addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  const p = localPoint($("wsLayer"), e);
  if (picked.size) {
    const h = pick(wsHits, p, (q) => q.kind === "block" && !!findBlock(ws, q.id)), at = h && findBlock(ws, h.id)?.script;
    if (at && picked.has(at.id)) {
      group = { sx: e.clientX, sy: e.clientY, at: new Map(pickedScripts().map((s) => [s.id, { x: s.x, y: s.y }])), moved: false };
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (h) pickNone();
  }
  const mark = pick(wsHits, p, (q) => q.kind === "fold");
  if (mark) { // 折りたたみの印
    e.preventDefault();
    e.stopPropagation();
    toggleFold(mark.id.split(":")[0]);
    return;
  }
  const h = pick(wsHits, p, (q) => q.kind === "slot" || q.kind === "field" || (q.kind === "block" && !!findBlock(ws, q.id)));
  if (!h) return;
  pending = { source: "ws", hit: h, sx: e.clientX, sy: e.clientY, grab: { x: p.x - h.x, y: p.y - h.y } };
  e.preventDefault();
});
$("flyLayer").addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  hideTip();
  const p = localPoint($("flyLayer"), e);
  const h = pick(palHits, p, (q) => q.kind === "block" && q.id.startsWith("pal:"));
  if (!h) {
    const head = palHeads.find((q) => p.y >= q.y && p.y <= q.y + q.h);
    if (!head) return;
    if (collapsed.has(head.key)) collapsed.delete(head.key); else collapsed.add(head.key); // 見出しを押すと開閉
    renderPalette();
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  pending = { source: "pal", hit: h, sx: e.clientX, sy: e.clientY, grab: { x: p.x - h.x, y: p.y - h.y } };
  e.preventDefault();
});

// ---- ブロックの説明 (マウスを乗せると出る) ----
let tipTimer: ReturnType<typeof setTimeout> | undefined;
let tipFor = "";
function hideTip() { clearTimeout(tipTimer); tipFor = ""; document.getElementById("tip")?.remove(); }
function showTip(defId: string, x: number, y: number) {
  hideTip();
  const d = DEFS[defId];
  if (!d) return;
  const t = document.createElement("div");
  t.id = "tip";
  const h = document.createElement("b");
  h.textContent = blockTitle(d);
  const s = document.createElement("div");
  s.textContent = d.desc;
  t.append(h, s);
  document.body.append(t);
  placeTip(t, x, y);
}
function placeTip(t: HTMLElement, x: number, y: number) {
  const r = t.getBoundingClientRect();
  t.style.left = `${Math.max(6, Math.min(x + 14, window.innerWidth - r.width - 8))}px`;
  t.style.top = `${y + 18 + r.height > window.innerHeight ? Math.max(6, y - r.height - 12) : y + 18}px`;
}
// 動かしている間と、止まっているときは、説明の代わりに、そのブロックに書いてある変数の今の値を出す
function valuesAt(id: string): string[] {
  const loc = report && findBlock(ws, id), b = blockById(ws, id);
  if (!loc || !b) return [];
  const names = new Set<string>();
  const take = (x: Blk) => { for (const a of Object.values(x.args)) if (a && "blk" in a) take(a.blk); else if (a) for (const n of namesIn(a.lit)) names.add(n); };
  take(b);
  const outer = new Set([...(pathTo(loc.script.blocks, id) ?? []), loc.script.blocks[0]?.id]);
  const fn = report!.fns.findIndex((f) => { const at = blockAt(f.at ?? ""); return at?.sprite === activeSpriteId && outer.has(at.block); });
  return [...names].flatMap((n) => { const v = lookup(report!, fn, n); return v ? [`${n} = ${brief(v)}`] : []; }).slice(0, 8);
}
function showValueTip(id: string, x: number, y: number) {
  const list = valuesAt(id), old = document.getElementById("tip");
  if (!list.length) return false;
  if (old?.dataset.block === id) { // 出したまま、文字だけを新しくする
    if (old.children.length === list.length) { list.forEach((s, i) => { old.children[i].textContent = s; }); return true; }
  }
  hideTip();
  const t = document.createElement("div");
  t.id = "tip";
  t.className = "values";
  t.dataset.block = id;
  for (const s of list) { const d = document.createElement("div"); d.textContent = s; t.append(d); }
  document.body.append(t);
  placeTip(t, x, y);
  tipAt = { x, y };
  return true;
}
let tipAt = { x: 0, y: 0 };
// 新しい値が届いた
function refreshTip() {
  const id = document.getElementById("tip")?.dataset.block, was = tipFor;
  if (id && showValueTip(id, tipAt.x, tipAt.y)) tipFor = was;
}
for (const id of ["flyLayer", "wsLayer"]) {
  $(id).addEventListener("pointermove", (e) => {
    if (pending || drag || e.pointerType === "touch" || document.getElementById("blockMenu")) return hideTip();
    const p = localPoint($(id), e);
    const h = pick(id === "flyLayer" ? palHits : wsHits, p, (q) => q.kind === "block" && (id === "flyLayer" ? q.id.startsWith("pal:") : !!blockById(ws, q.id)));
    if (!h) return hideTip();
    if (tipFor === id + h.id) return;
    hideTip();
    tipFor = id + h.id;
    const def = id === "flyLayer" ? palEntries[Number(h.id.slice(4))]?.defId : blockById(ws, h.id)?.def;
    const live = id === "wsLayer" && valuesAt(h.id).length > 0;
    if (def) tipTimer = setTimeout(() => { if (!live || !showValueTip(h.id, e.clientX, e.clientY)) showTip(def, e.clientX, e.clientY); tipFor = id + h.id; }, live ? 200 : id === "flyLayer" ? 500 : 900);
  });
  $(id).addEventListener("pointerleave", hideTip);
}

// ブロック置場は、背景をドラッグしてスクロールできる (タッチは標準のスクロールに任せる)
for (const id of ["flyout", "work"]) $(id).addEventListener("pointerdown", (e) => {
  const el = $(id);
  if (id === "work" && !pending && e.button === 0 && lastPickedBlockId && !(e.target as Element).closest("input, button, .acBox")) { lastPickedBlockId = null; renderWorkspace(); } // 何もない所を押すと、選択をやめる
  const middle = id === "work" && e.button === 1; // 中ボタンなら、ブロックの上からでも動かせる
  if ((e.button !== 0 && !middle) || e.pointerType === "touch" || pending || (e.target as Element).closest("#search")) return;
  const r = el.getBoundingClientRect();
  if (e.clientX - r.left >= el.clientWidth || e.clientY - r.top >= el.clientHeight) return; // スクロールバー
  e.preventDefault();
  if (id === "work" && e.button === 0) {
    if (e.shiftKey) return startLasso(e);
    pickNone();
  }
  const x = e.clientX + el.scrollLeft, y = e.clientY + el.scrollTop;
  const move = (m: PointerEvent) => { el.scrollLeft = x - m.clientX; el.scrollTop = y - m.clientY; };
  const end = () => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("lostpointercapture", end);
    el.style.cursor = "";
  };
  el.setPointerCapture(e.pointerId);
  el.style.cursor = "grabbing";
  el.addEventListener("pointermove", move);
  el.addEventListener("lostpointercapture", end);
});

$("work").addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); }); // 中ボタンの自動スクロールを出さない

function beginDrag(e: PointerEvent) {
  if (!pending) return;
  const pd = pending;
  let stack: Blk[];
  if (pd.source === "pal") {
    const en = palEntries[Number(pd.hit.id.slice(4))];
    const nb = createBlock(ws, DEFS, en.defId, en.extra);
    for (const [k, v] of Object.entries(en.args ?? {})) nb.args[k] = { lit: v };
    stack = [nb];
  } else if (pd.source === "pack") {
    if (activeTab !== "blocks") openTab("blocks");
    stack = cloneBlockTree(ws, JSON.parse(JSON.stringify(pd.pack)) as Blk[], true);
  } else if (e.ctrlKey || e.altKey) { // Ctrl (Alt) + ドラッグ: 複製して持つ
    const loc = findBlock(ws, pd.hit.id);
    if (!loc) { pending = null; return; }
    stack = cloneBlockTree(ws, loc.kind === "stack" ? loc.list.slice(loc.index, e.shiftKey ? loc.index + 1 : undefined) : [loc.blk]);
  } else {
    stack = removeFromWorkspace(ws, pd.hit.id, e.shiftKey); // Shift + ドラッグ: そのブロックだけを抜く
    lastPickedBlockId = null;
    if (!stack.length) { pending = null; return; }
    renderWorkspace(undefined, true); // ドラッグ中のものを除いた置き場。ここの当たり判定に吸着する
  }
  const sc = layoutScripts({ ...ctx(), zoom }, [{ id: "g", x: 0, y: 0, blocks: stack }]);
  const heights = stack.map((b) => sc.hits.find((q) => q.id === b.id && q.kind === "block")?.h ?? 0); // 折りたたんで隠れているものは 0
  const widths = stack.map((b) => sc.hits.find((q) => q.id === b.id && q.kind === "block")?.w ?? 60);
  const ghost = document.createElement("div");
  ghost.id = "ghost";
  ghost.innerHTML = toSvg(sc, FONT);
  ghost.style.transform = `scale(${zoom})`;
  ghost.style.transformOrigin = "0 0";
  document.body.append(ghost);
  drag = { stack, grab: pd.grab, size: { w: Math.max(...widths), h: heights.reduce((a, b) => a + b, 0) }, ghost, fromWs: pd.source === "ws", isNew: pd.source === "pal", last: e, snap: { target: { kind: "free" } }, pos: { x: 0, y: 0 }, hits: sc.hits, noted: notes.has(stack), view: viewAt(), entered: pd.source === "ws", fromPack: pd.source === "pack" };
  pending = null;
  hideTip();
  moveDrag(e);
  autoScroll();
}
// ドラッグ中に端へ持っていくと、置き場がそちらへ動く
function autoScroll() {
  if (!drag) return;
  const e = drag.last, work = $("work"), r = work.getBoundingClientRect(), M = 36;
  if (e.clientX > r.left + M && e.clientX < r.right - M && e.clientY > r.top + M && e.clientY < r.bottom - M) drag.entered = true;
  if (drag.entered && !overBackpack(e) && e.clientX > r.left && e.clientX < r.right + M && e.clientY > r.top - M && e.clientY < r.bottom + M) {
    const push = (v: number, lo: number, hi: number) => (v < lo + M ? -(lo + M - v) : v > hi - M ? v - (hi - M) : 0) / 3;
    const dx = push(e.clientX, r.left, r.right), dy = push(e.clientY, r.top, r.bottom);
    if ((dx < 0 && work.scrollLeft > 0) || (dx > 0 && work.scrollLeft < work.scrollWidth - work.clientWidth) || (dy < 0 && work.scrollTop > 0) || (dy > 0 && work.scrollTop < work.scrollHeight - work.clientHeight)) {
      work.scrollLeft += dx;
      work.scrollTop += dy;
      moveDrag(e);
    }
  }
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(autoScroll);
}
function cancelDrag() {
  if (!drag) return;
  drag.ghost.remove();
  drag = null;
  $("flyout").classList.remove("deleting");
  $("backpack").classList.remove("packing");
  $("ind").textContent = "";
  restore(history[history.length - 1]);
  setStatus("ドラッグをやめて、元に戻しました");
}

function drawIndicator(snap: Snap) {
  const ind = $("ind");
  ind.textContent = "";
  if (!snap.ind) return;
  const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  const i = snap.ind;
  r.setAttribute("x", String(i.x));
  r.setAttribute("y", String(i.y));
  r.setAttribute("width", String(i.w));
  r.setAttribute("height", String(i.h));
  r.setAttribute("rx", "3");
  if (i.h <= 6) { r.setAttribute("fill", "#fde047"); r.setAttribute("stroke", "#a16207"); }
  else { r.setAttribute("fill", "#ffffff66"); r.setAttribute("stroke", "#1e293b"); r.setAttribute("stroke-dasharray", "4 3"); }
  ind.append(r);
}

function moveDrag(e: PointerEvent) {
  if (!drag) return;
  drag.last = e;
  const p = localPoint($("wsLayer"), e);
  drag.pos = { x: p.x - drag.grab.x, y: p.y - drag.grab.y };
  if (drag.noted) notes.render();
  drag.ghost.style.left = `${e.clientX - drag.grab.x * zoom}px`;
  drag.ghost.style.top = `${e.clientY - drag.grab.y * zoom}px`;
  const wr = $("work").getBoundingClientRect();
  const inWork = e.clientX >= wr.left && e.clientX <= wr.right && e.clientY >= wr.top && e.clientY <= wr.bottom;
  $("flyout").classList.toggle("deleting", overPalette(e));
  $("backpack").classList.toggle("packing", overBackpack(e));
  if (!inWork) { drag.snap = { target: { kind: "free" } }; drawIndicator(drag.snap); return; }
  drag.snap = computeSnap(ws, DEFS, drag.stack, drag.pos, drag.size, p, wsHits);
  drawIndicator(drag.snap);
}
function overPalette(e: { clientX: number; clientY: number }) {
  const cr = $("cats").getBoundingClientRect();
  const fr = $("flyout").getBoundingClientRect();
  const wr = $("work").getBoundingClientRect();
  return e.clientX >= cr.left && e.clientX < wr.left && e.clientY >= Math.min(cr.top, fr.top) && e.clientY <= Math.max(cr.bottom, fr.bottom);
}
function overBackpack(e: { clientX: number; clientY: number }) {
  const r = $("backpack").getBoundingClientRect();
  return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
}
function endDrag(e: PointerEvent) {
  if (!drag) return;
  const d = drag;
  drag = null;
  d.ghost.remove();
  $("flyout").classList.remove("deleting");
  $("backpack").classList.remove("packing");
  $("ind").textContent = "";
  const wr = $("work").getBoundingClientRect();
  const inWork = e.clientX >= wr.left && e.clientX <= wr.right && e.clientY >= wr.top && e.clientY <= wr.bottom;
  if (overPalette(e)) {
    commit(); // パレットに戻すと削除
    placeView(d.view); // 端を通るときに動いた分も戻す
    if (d.fromWs) setStatus("ブロックを削除しました (Ctrl+Z で戻せます)");
    return;
  }
  if (overBackpack(e)) { // バックパックにしまう。しまうのは写しで、つかんだブロックは元の所へ戻す
    if (d.fromWs) restore(history[history.length - 1]);
    placeView(d.view);
    if (!d.fromPack) addToBackpack(d.stack); // 出しかけて戻したときは、増やさない
    return;
  }
  if (!inWork) {
    if (d.fromWs) restore(history[history.length - 1]); // 置き場の外で離したら、元に戻す
    return;
  }
  applySnap(ws, d.stack, d.snap, d.pos, d.size);
  if (d.isNew) freshNames(d.stack[0]);
  lastPickedBlockId = d.stack[0].id;
  commit();
}

// パレットから出したブロックの名前が、もうある名前と重なっていたら、別の名前にする (x -> x2、ループの i -> j)
function freshNames(b: Blk) {
  const a = b.args.name;
  if (!a || !("lit" in a)) return;
  const from = a.lit;
  const loc = findBlock(ws, b.id);
  if (!loc) return;
  if (["for", "cpu_for", "gpu_for"].includes(b.def)) { // 外側のループと同じ変数は使えない
    const used = new Set<string>();
    const outer = (list: Blk[]): boolean => list.some((x) => x.id === b.id || Object.values(x.bodies ?? {}).some((l) => { const inside = outer(l); const n = x.args.name; if (inside && n && "lit" in n) used.add(n.lit.trim()); return inside; }));
    outer(loc.script.blocks);
    for (const d of loc.script.blocks) { const n = d.args.name; if (/^decl/.test(d.def) && n && "lit" in n) used.add(n.lit.trim()); }
    const to = ["i", "j", "k", "l", "m", "n"].find((n) => !used.has(n)) ?? uniqueName("i", used);
    if (to !== from) for (const [k, v] of Object.entries(b.args)) if (v && "lit" in v) b.args[k] = { lit: v.lit.replace(new RegExp(`\\b${from}\\b`, "g"), to) };
    return;
  }
  const isVar = /^decl|_new$|^lambda_def$|^global_const$/.test(b.def), isTop = /^(func|struct|class|enum|using|template|union|concept)_|^class_extends$/.test(b.def) && b.def !== "class_new";
  if (!isVar && !isTop) return;
  const owner = collectDecls(ws).find((x) => x.id === b.id)?.owner;
  const used = isVar ? collectDecls(ws).filter((x) => x.id !== b.id && x.owner === owner).map((x) => x.name)
    : ws.scripts.map((s) => s.blocks[0]).filter((x) => x && x.id !== b.id).map((x) => { const n = x.args.name; return n && "lit" in n ? n.lit.trim() : ""; });
  b.args.name = { lit: uniqueName(from, used) };
}

window.addEventListener("pointercancel", () => { if (lasso) endLasso(); if (group) endGroup(true); });
window.addEventListener("pointermove", (e) => {
  if (lasso) return moveLasso(e);
  if (group) return moveGroup(e);
  if (pending && !drag && Math.hypot(e.clientX - pending.sx, e.clientY - pending.sy) > 4) {
    if (pending.hit.kind === "slot" || pending.hit.kind === "field") return; // 入力欄はドラッグしない
    beginDrag(e);
  } else if (drag) moveDrag(e);
});
window.addEventListener("pointerup", (e) => {
  if (lasso) return endLasso();
  if (group) return endGroup(false);
  if (drag) { endDrag(e); return; }
  if (pending) {
    const h = pending.hit, pack = pending.pack;
    pending = null;
    if (pack) { pasteBlocks(pack, undefined, undefined, true); openTab("blocks"); return; } // バックパックの札を押しただけ
    lastPickedBlockId = h.id.split(":")[0];
    if (h.kind === "slot" || h.kind === "field") { renderWorkspace(); openEditor(wsHits.find((q) => q.id === h.id && q.kind === h.kind) ?? h); } // クリックだけなら入力欄を開く
    else renderWorkspace(); // ブロックを選ぶ
  }
});

const ZOOM_MIN = 0.05; // 大きなプロジェクトでも全体表示できるように、小さくまで縮められる
const ZOOM_MAX = 2.5;
function zoomTo(value: number, anchor?: { x: number; y: number }) {
  const work = $("work");
  const x = anchor?.x ?? work.clientWidth / 2;
  const y = anchor?.y ?? work.clientHeight / 2;
  const v = viewAt(), worldX = v.x + x / zoom, worldY = v.y + y / zoom; // マウスの下 (真ん中) の所は、動かさない
  zoom = clamp(value, ZOOM_MIN, ZOOM_MAX);
  renderWorkspace({ x: worldX - x / zoom, y: worldY - y / zoom });
}
function zoomButton(value: number) {
  zoomTo(value);
  showNear();
}
// ブロックのない所だけが見えていたら、いちばん近いブロックが見える所へ動かす
function showNear() {
  const work = $("work"), blocks = wsHits.filter((h) => h.kind === "block");
  if (!work.clientWidth) return;
  const { x: l, y: t } = viewAt(), w = work.clientWidth / zoom, h = work.clientHeight / zoom;
  const gapX = (b: Hit) => Math.max(b.x - (l + w), l - (b.x + b.w), 0), gapY = (b: Hit) => Math.max(b.y - (t + h), t - (b.y + b.h), 0);
  const near = blocks.map((b) => ({ b, d: Math.hypot(gapX(b), gapY(b)) })).sort((p, q) => p.d - q.d)[0];
  if (!near || near.d === 0) return;
  const { b } = near;
  renderWorkspace({
    x: gapX(b) ? b.x - 60 / zoom : l, // 左の端から少し内側に
    y: gapY(b) ? (b.y > t ? b.y + Math.min(b.h, h) / 2 : b.y + b.h - Math.min(b.h, h) / 2) - h / 2 : t,
  });
}
$("zoomIn").addEventListener("click", () => zoomButton(zoom * 1.2));
$("zoomOut").addEventListener("click", () => zoomButton(zoom / 1.2));
$("zoomReset").addEventListener("click", () => zoomButton(1));
$("zoomFit").addEventListener("click", () => {
  const known = new Set<string>();
  for (const s of ws.scripts) eachBlock(s.blocks, (b) => { known.add(b.id); });
  const blocks = [...wsHits.filter((h) => h.kind === "block" && known.has(h.id)), ...notes.boxes().map((b) => ({ id: "", x: b.x, y: b.y, w: b.w, h: b.h }))];
  if (!blocks.length) { zoomTo(1); return; }
  const left = Math.min(...blocks.map((h) => h.x));
  const titled = new Set(ws.scripts.filter(isGlobalVars).map((s) => s.blocks[0].id)); // 上に見出しが出るもの
  const top = Math.min(...blocks.map((h) => h.y - (titled.has(h.id) ? GLOBAL_TITLE_H : 0)));
  const right = Math.max(...blocks.map((h) => h.x + h.w));
  const bottom = Math.max(...blocks.map((h) => h.y + h.h));
  const work = $("work");
  // 全部が見える倍率 (拡大はしない)。位置は、実際に使われた倍率 zoom で計算する
  zoomTo(Math.min(1, (work.clientWidth - 40) / (right - left + 40), (work.clientHeight - 40) / (bottom - top + 40)));
  renderWorkspace({ x: (left + right - work.clientWidth / zoom) / 2, y: (top + bottom - work.clientHeight / zoom) / 2 });
});
$("work").addEventListener("wheel", (e) => {
  const ev = e as WheelEvent;
  if (!ev.ctrlKey) return;
  ev.preventDefault();
  const rect = $("work").getBoundingClientRect();
  zoomTo(zoom * (ev.deltaY < 0 ? 1.1 : 1 / 1.1), { x: ev.clientX - rect.left, y: ev.clientY - rect.top });
}, { passive: false });

const closeMenuOutside = (ev: PointerEvent) => { if (!document.getElementById("blockMenu")?.contains(ev.target as Node)) closeBlockMenu(); };
function closeBlockMenu() {
  document.getElementById("blockMenu")?.remove();
  document.removeEventListener?.("pointerdown", closeMenuOutside, true);
}
type MenuItem = [label: string, run: () => void] | "-" | { title: string };
function openMenu(x: number, y: number, items: MenuItem[]) {
  closeBlockMenu();
  hideTip();
  const menu = document.createElement("div");
  menu.id = "blockMenu";
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  for (const it of items) {
    if (it === "-") { const sep = document.createElement("div"); sep.className = "menuSep"; menu.append(sep); continue; }
    if (!Array.isArray(it)) { const lbl = document.createElement("div"); lbl.className = "menuLabel"; lbl.textContent = it.title; menu.append(lbl); continue; }
    const button = document.createElement("button");
    button.textContent = it[0];
    button.addEventListener("click", () => { closeBlockMenu(); it[1](); });
    menu.append(button);
  }
  document.body.append(menu);
  const mr = menu.getBoundingClientRect();
  if (mr.right > window.innerWidth - 6) menu.style.left = `${Math.max(6, window.innerWidth - mr.width - 6)}px`;
  if (mr.bottom > window.innerHeight - 6) menu.style.top = `${Math.max(6, window.innerHeight - mr.height - 6)}px`;
  document.addEventListener("pointerdown", closeMenuOutside, true);
}

// ---- ブロックの操作 (メニューとキーボードの両方から使う) ----
const fromHere = (id: string): Blk[] => { const loc = findBlock(ws, id); return !loc ? [] : loc.kind === "stack" ? loc.list.slice(loc.index) : [loc.blk]; };
function copyBlocks(id: string) {
  clipboardBlocks = JSON.parse(JSON.stringify(fromHere(id))) as Blk[];
  clipboardFrom = hereKey();
  setStatus(`${clipboardBlocks.length} 個のブロックをコピーしました (Ctrl+V で貼り付け。別のスプライトにも貼れます)`);
}
function pasteClip(x?: number, y?: number) { pasteBlocks(clipboardBlocks, x, y, clipboardFrom !== hereKey()); }
// foreign: ほかのスプライトや作品のブロック。関数の呼び出しを、ここの関数につなぎ直す
function pasteBlocks(blocks: Blk[], x?: number, y?: number, foreign = false) {
  if (!blocks.length) return;
  const src = JSON.parse(JSON.stringify(blocks)) as Blk[];
  let gone = !foreign; // 切り取ったあとの 1 回目は、同じ ID で置く (関数を貼り直したときに、呼び出しがつながるように)
  eachBlock(src, (b) => { if (blockById(ws, b.id)) gone = false; });
  const copies = gone ? src : cloneBlockTree(ws, src, foreign);
  const v = viewAt();
  ws.scripts.push({ id: freshId(ws, "s"), x: Math.round(x ?? v.x + 80 / zoom), y: Math.round(y ?? v.y + 80 / zoom), blocks: copies });
  lastPickedBlockId = copies[0].id;
  commit();
  setStatus("ブロックを貼り付けました");
}
function duplicateBlocks(id: string) {
  const h = wsHits.find((q) => q.id === id && q.kind === "block");
  pasteBlocks(fromHere(id), (h?.x ?? 40) + 24, (h?.y ?? 40) + 24);
  setStatus("ブロックを複製しました");
}
function deleteBlock(id: string, only: boolean) {
  const taken = removeFromWorkspace(ws, id, only);
  if (!taken.length) return;
  lastPickedBlockId = null;
  commit();
  setStatus(only ? "ブロックを削除しました (Ctrl+Z で戻せます)" : "ブロックと接続された下のブロックを削除しました (Ctrl+Z で戻せます)");
}
function toggleDisabled(id: string) {
  const loc = findBlock(ws, id);
  if (!loc) return;
  if (loc.kind !== "stack") { setStatus("値のブロックは無効にできません (外側のブロックを無効にしてください)"); return; }
  const b = loc.list[loc.index];
  const on = !isDisabled(b);
  b.extra = { ...b.extra, disabled: on };
  if (!on) delete b.extra.disabled;
  commit();
  setStatus(on ? "無効にしました。このブロックは実行されません (もう一度で元に戻ります)" : "有効に戻しました");
}
const nameToChange = (b: Blk): string | null => renameTarget(b)?.name ?? methodName(b) ?? typeName(b);
async function renameBlock(id: string) {
  const b = blockById(ws, id), from = b && nameToChange(b);
  if (!b || !from) { setStatus("変数・関数・型を作るブロックを選んでください"); return; }
  syncActiveSpriteWs();
  const at = findBlock(ws, id)?.script, local = !!at && !isGlobalScript(at.blocks) && at.blocks[0]?.id !== id; // 関数や型の中だけで使う名前
  const seen = local && !(methodName(b) && !TYPE_DEFS.test(at.blocks[0].def)) ? [at] : sprites.flatMap((s) => s.ws.scripts);
  const to = (await askText(`「${from}」の新しい名前`, from, "使っている場所も、まとめて変わります", (v) => (v.trim() === from ? "" : nameProblem(v.trim(), seen, local && TYPE_DEFS.test(at.blocks[0].def)))))?.trim();
  if (!to || to === from) return;
  // ほかのスプライトで使っている所も変える
  const all = joinSprites(sprites), key = activeSpriteId === "stage" ? id : `${activeSpriteId}__${id}`, t = renameTarget(b), home = findBlock(ws, id)?.script;
  let change: (sp: SpriteItem) => number = () => 0, unsure = 0;
  if (typeName(b)) change = (sp) => renameType(sp.ws, from, to);
  else {
    // クラスや構造体の中のものは、型を調べた結果から、使っている場所を決める
    const inType = !!home && (TYPE_DEFS.test(home.blocks[0]?.def) || !!methodName(b)), conv = convertWorkspace(all.ws, DEFS);
    const names = inType ? (await window.api?.compileIr(withAssets(conv.text)))?.names : undefined, plan = names && memberPlan(all.ws, conv, names, key, from);
    if (plan) {
      unsure = plan.unsure;
      change = (sp) => applyPlan(sp.ws, plan.edits.flatMap((e) => { const o = all.orig.get(e.blockId); return o?.spriteId === sp.id ? [{ ...e, blockId: o.blockId }] : []; }), from, to);
    } else if (inType && !t) { setStatus("先に、エラーを直してください (使っている場所を調べられませんでした)", true); return; }
    else {
      const bound = t!.id === id ? key : key + t!.id.slice(id.length); // for の変数は、後ろに _i が付く
      // 引数だけが違う同じ名前の関数は、呼び出しがどれのものか文字からは決まらないので、まとめて変える
      const mates = new Set(collectFuncs(all.ws).some((f) => f.id === bound) ? collectFuncs(all.ws).filter((f) => f.name === from).map((f) => f.id) : [bound]);
      const uses = usesOf(all.ws).filter((u) => mates.has(u.id)).map((u) => ({ ...u, at: all.orig.get(u.blockId) }));
      const everywhere = !!home && (isGlobalScript(home.blocks) || home.blocks[0]?.id === id); // 関数の中の変数は、その関数の中だけ
      change = (sp) => {
        const target = sp.id === activeSpriteId ? t!.id : "(ほかのスプライト)"; // ブロックの ID は、スプライトごとの番号なので、ほかのスプライトにも同じものがある
        return renameUses(sp.ws, uses.flatMap((u) => (u.at?.spriteId === sp.id ? [{ blockId: u.at.blockId, name: u.name, id: target }] : [])), target, from, to, (s) => everywhere || s === home)
          + [...mates].filter((m) => m !== bound).reduce((k, m) => { const o = all.orig.get(m), f = o?.spriteId === sp.id ? blockById(sp.ws, o.blockId) : null; if (f) f.args.name = { lit: to }; return f ? k + 1 : k; }, 0);
      };
    }
  }
  let n = 0, far = 0;
  for (const sp of sprites) {
    startHistory(sp);
    const k = change(sp);
    n += k;
    if (k && sp.id !== activeSpriteId) { far += k; pushHistory(sp); }
  }
  const a = b.args.name;
  if (a && "lit" in a && !splitTokens(a.lit).some((w) => w === to)) { b.args.name = { lit: a.lit.replace(from, to) }; n++; }
  commit();
  setStatus(`「${from}」を「${to}」に変えました (使っている場所 ${Math.max(0, n - 1)} か所も変更${far ? `。うち ${far} か所は、ほかのスプライト` : ""}。Ctrl+Z で${far ? "、スプライトごとに" : ""}戻せます)${unsure ? `。${unsure} か所は、どの「${from}」か分からないので、そのままです` : ""}`, unsure > 0);
}
const splitTokens = (s: string): string[] => s.match(/[\p{L}_][\p{L}\p{N}_]*/gu) ?? [];
// ---- 折りたたみ ----
function toggleFold(id: string) {
  const b = blockById(ws, id);
  if (!b) return;
  closeEditor?.();
  setFolded(b, !isFolded(b));
  lastPickedBlockId = id; // 隠れたブロックを選んだままにしない
  commit();
}
function foldAll(on: boolean) {
  closeEditor?.();
  if (on) { for (const s of ws.scripts) if (canFold(DEFS[s.blocks[0]?.def])) setFolded(s.blocks[0], true); }
  else for (const s of ws.scripts) eachBlock(s.blocks, (b) => setFolded(b, false));
  lastPickedBlockId = null;
  commit();
  tidyScripts();
  if (on) $("zoomFit").click();
  setStatus(on ? "全部折りたたんで、並べ直しました。左の三角を押すと開きます" : "全部開いて、並べ直しました");
}

// ---- 使っている場所と、定義 ----
// 名前の結びつきは変換のときに分かるので、全部のスプライトを変換して調べる
interface Place { sprite: string; block: string }
function nameLinks() {
  const saved = mergedIdToOrig;
  const uses = convertWorkspace(buildMergedWorkspace(), DEFS).uses, map = mergedIdToOrig;
  mergedIdToOrig = saved; // 最後のコンパイルの対応表は残しておく
  const place = (id: string): Place | undefined => { const o = map.get(id); return o && { sprite: o.spriteId, block: o.blockId }; };
  const links = uses.map((u) => ({ name: u.name, from: place(u.blockId), to: place(u.id) ?? place(u.id.replace(/_(i|[a-z]\d+)$/, "")) }));
  for (const sp of sprites) for (const s of sp.ws.scripts) eachBlock(s.blocks, (b) => { // 関数を呼び出すブロック
    if (typeof b.extra?.fid === "string") links.push({ name: String(b.extra.title ?? ""), from: { sprite: sp.id, block: b.id }, to: { sprite: sp.id, block: b.extra.fid } });
  });
  return links.filter((l): l is { name: string; from: Place; to: Place } => !!l.from && !!l.to);
}
const samePlace = (a: Place, b: Place) => a.sprite === b.sprite && a.block === b.block;
function showUses(id: string, name: string, x: number, y: number) {
  const me: Place = { sprite: activeSpriteId, block: id };
  const found: Place[] = [];
  for (const l of nameLinks()) if (l.name === name && samePlace(l.to, me) && !samePlace(l.from, me) && !found.some((p) => samePlace(p, l.from))) found.push(l.from);
  const label = (p: Place) => {
    const sp = sprites.find((s) => s.id === p.sprite)!, loc = findBlock(sp.ws, p.block), first = loc?.script.blocks[0], n = first?.args.name;
    const where = first?.def === "main" ? "main()" : n && "lit" in n ? n.lit.trim() : "";
    return `${sprites.length > 1 ? `${sp.name} / ` : ""}${where ? `${where}: ` : ""}${loc ? blockText(loc.kind === "stack" ? loc.list[loc.index] : loc.blk) : ""}`;
  };
  openMenu(x, y, [{ title: found.length ? `「${name}」を使っている場所 (${found.length} か所)` : `「${name}」は、どこでも使われていません` },
    ...found.slice(0, 40).map((p): MenuItem => [label(p), () => jumpTo(p.sprite, p.block, name)])]);
}
// ブロックを 1 行の文字にする (値も入れる)
function blockText(b: Blk): string {
  const d = DEFS[b.def];
  let parts: Part[];
  try { parts = typeof d.head === "function" ? d.head(b) : d.head; } catch { parts = []; }
  const s = parts.map((p) => { if (p.k === "label") return p.s; const a = b.args[p.name]; return !a ? "" : "lit" in a ? a.lit : blockText(a.blk); }).join(" ").replace(/\s+/g, " ").trim();
  return s.length > 60 ? `${s.slice(0, 59)}…` : s || blockTitle(d);
}

// ばらばらに置いたスクリプトを、縦に並べ直す
function tidyScripts() {
  const height = (id: string) => wsHits.find((q) => q.id === id && q.kind === "block");
  const order = [...ws.scripts].sort((a, b) => (a.blocks[0]?.def === "main" ? -1 : b.blocks[0]?.def === "main" ? 1 : 0) || a.x - b.x || a.y - b.y);
  const boxes = notes.boxes();
  let x = 30, y = 30, w = 0;
  for (const s of order) {
    const h = height(s.id);
    if (!h) continue;
    // 付いているコメントの分も入れた、上・右・下へのはみ出し
    const own = boxes.filter((b) => b.script === s.id);
    const up = Math.max(isGlobalVars(s) ? GLOBAL_TITLE_H : 0, ...own.map((b) => h.y - b.y)), right = Math.max(h.w, ...own.map((b) => b.x + b.w - h.x)), down = Math.max(h.h, ...own.map((b) => b.y + b.h - h.y));
    if (y > 30 && y + up + down > 1400) { x += w + 40; y = 30; w = 0; }
    s.x = x; s.y = y + up;
    y += up + down + 30;
    w = Math.max(w, right);
  }
  // ブロックに付いていないコメントは、右の列に並べる
  if (w) { x += w + 40; y = 30; w = 0; }
  for (const n of ws.notes ?? []) {
    const h = boxes.find((b) => b.key === n.id)?.h ?? n.h;
    if (y > 30 && y + h > 1400) { x += w + 40; y = 30; w = 0; }
    n.x = Math.round(x); n.y = Math.round(y);
    y += h + 20;
    w = Math.max(w, n.w);
  }
  commit();
  setStatus("ブロックを並べ直しました (Ctrl+Z で戻せます)");
}
// このブロックが、C++ のどこになったかを見せる
async function showInCpp(id: string) {
  if ((!lastConv || compiledSnap !== projectSnap()) && !(await doCompile())) return;
  const key = [...mergedIdToOrig].find(([, v]) => v.blockId === id && v.spriteId === activeSpriteId)?.[0] ?? id;
  const rows = new Set(lastConv!.lineMap.flatMap((b, i) => (b === key ? [i + 1] : [])));
  keepCodes();
  const hit = [...codeFiles].sort((a, b) => Number(b.name.endsWith(".cpp")) - Number(a.name.endsWith(".cpp"))).flatMap((f) => { const line = f.now.split("\n").findIndex((l) => rows.has(Number(/\/\/ L(\d+)/.exec(l)?.[1]))) + 1; return line ? [{ file: f.name, line }] : []; }); // 宣言 (.hpp) より、中身 (.cpp) を先に
  if (!hit.length) { setStatus("このブロックは、C++ の行にはなっていません (値のブロックなら、外側のブロックで試してください)"); return; }
  openTab("codes");
  const place = hit[0];
  if (activeCodeTab !== place.file) selectCodeTab(place.file);
  const ta = codesEl() as unknown as HTMLTextAreaElement, rows2 = ta.value.split("\n"), n = place.line - 1;
  const start = rows2.slice(0, n).join("\n").length + (n ? 1 : 0);
  ta.focus();
  ta.setSelectionRange?.(start, start + (rows2[n] ?? "").length);
  ta.scrollTop = Math.max(0, n * (ta.scrollHeight / rows2.length) - ta.clientHeight / 2);
  setStatus(`${codeFiles.length > 1 ? `${place.file} の ` : ""}${place.line} 行目です`);
}

// ---- ブロックを画像にする (人に見せる・貼る) ----
async function blocksPng(scripts: Script[]): Promise<Blob | null> {
  if (!scripts.length) return null;
  const sc = layoutScripts({ ...ctx(), errors: undefined, globalTitle: true }, scripts), M = 20;
  const l = sc.hits.reduce((m, h) => Math.min(m, h.x), Infinity) - M, t = sc.hits.reduce((m, h) => Math.min(m, h.y), Infinity) - M - (scripts.some(isGlobalVars) ? 16 : 0);
  sc.w = Math.ceil(sc.hits.reduce((m, h) => Math.max(m, h.x + h.w), -Infinity) + M - l);
  sc.h = Math.ceil(sc.hits.reduce((m, h) => Math.max(m, h.y + h.h), -Infinity) + M - t);
  const k = Math.min(2, 16000 / Math.max(sc.w, sc.h), Math.sqrt(6e7 / (sc.w * sc.h))); // 大きすぎる絵は作れないので、縮める
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(toSvg(sc, FONT, { x: l, y: t }).replace(/ style="[^"]*"/, ""))}`, img = document.createElement("img");
  try {
    await new Promise<void>((done, bad) => { img.onload = () => done(); img.onerror = () => bad(new Error("svg")); img.src = url; });
    const cv = document.createElement("canvas"), g = cv.getContext("2d")!;
    cv.width = Math.max(1, Math.round(sc.w * k));
    cv.height = Math.max(1, Math.round(sc.h * k));
    g.fillStyle = shownTheme().background;
    g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(img, 0, 0, cv.width, cv.height);
    return await new Promise((done) => cv.toBlob(done, "image/png"));
  } catch { return null; }
}
const pictureOf = (id: string): Script[] => [{ id: "picture", x: 0, y: 0, blocks: structuredClone(fromHere(id)) }]; // そのブロックから下
async function copyPicture(scripts: Script[]) {
  try {
    const b = await blocksPng(scripts);
    if (!b) { setStatus("画像にできませんでした"); return; }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": b })]);
    setStatus("ブロックの画像をコピーしました。Discord などに Ctrl+V で貼れます");
  } catch { setStatus("画像をコピーできませんでした。「画像として保存…」を使ってください"); }
}
async function savePicture(scripts: Script[]) {
  const b = await blocksPng(scripts);
  if (!b) { setStatus("画像にできませんでした"); return; }
  const a = document.createElement("a"), url = URL.createObjectURL(b);
  a.href = url;
  a.download = `${projectName.replace(/[\\/:*?"<>|]/g, "_")}-${currentSprite().name.replace(/[\\/:*?"<>|]/g, "_")}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function openBlockMenu(e: MouseEvent) {
  e.preventDefault();
  closeEditor?.();
  const p = localPoint($("wsLayer"), e);
  const hit = pick(wsHits, p, (q) => q.kind === "block" && !!findBlock(ws, q.id));
  const loc = hit && findBlock(ws, hit.id);
  if (!hit || !loc) { // 何もない所
    openMenu(e.clientX, e.clientY, [
      ...(clipboardBlocks.length ? [["貼り付け (Ctrl+V)", () => pasteClip(p.x, p.y)] as MenuItem, "-" as MenuItem] : []),
      ["コメントを追加", () => notes.add(p.x, p.y)], "-",
      ["元に戻す (Ctrl+Z)", undo], ["やり直す (Ctrl+Y)", redo], "-",
      ["ブロックを並べ直す", tidyScripts], ["全部折りたたむ", () => foldAll(true)], ["全部開く", () => foldAll(false)], ["全体を表示", () => $("zoomFit").click()], ["ブロックを探す (Ctrl+F)", openWsFindDialog],
      ...(ws.scripts.length ? ["-" as MenuItem, ["全部を画像としてコピー", () => void copyPicture(ws.scripts)] as MenuItem, ["全部を画像として保存…", () => void savePicture(ws.scripts)] as MenuItem] : []),
      ...(allMarks().length ? [["「ここで止まる」印を全部外す", clearMarks] as MenuItem] : []),
    ]);
    return;
  }
  if (picked.has(loc.script.id)) {
    openMenu(e.clientX, e.clientY, [{ title: `囲んだ ${picked.size} 個の塊` }, ["複製 (Ctrl+D)", duplicateGroup], ["削除 (Delete)", deleteGroup], "-", ["画像としてコピー", () => void copyPicture(pickedScripts())], ["画像として保存…", () => void savePicture(pickedScripts())]]);
    return;
  }
  picked = new Set();
  const block = loc.kind === "stack" ? loc.list[loc.index] : loc.blk;
  const id = block.id;
  lastPickedBlockId = id;
  renderWorkspace();
  const hasNext = loc.kind === "stack" && loc.index < loc.list.length - 1;
  const targets = getSimilarTargets(block, DEFS);
  const named = renameTarget(block), here: Place = { sprite: activeSpriteId, block: id };
  const goes = new Map<string, MenuItem>(); // このブロックで使っている名前の、定義の場所
  for (const l of nameLinks()) if (samePlace(l.from, here) && !samePlace(l.to, here) && l.name) goes.set(l.name, [`「${l.name}」の定義へ`, () => jumpTo(l.to.sprite, l.to.block, l.name)]);
  const foldable = canFold(DEFS[block.def]) && (isFolded(block) || (foldsBelow(DEFS[block.def]) ? hasNext : Object.values(block.bodies ?? {}).some((l) => l.length)));
  openMenu(e.clientX, e.clientY, [
    ["コピー (Ctrl+C)", () => copyBlocks(id)],
    ...(clipboardBlocks.length ? [["貼り付け (Ctrl+V)", () => pasteClip(hit.x + 28, hit.y + 28)] as MenuItem] : []),
    ["複製", () => duplicateBlocks(id)],
    ...(hasNext ? [["このブロックだけ削除 (Delete)", () => deleteBlock(id, true)] as MenuItem] : []),
    ["削除", () => deleteBlock(id, false)],
    ...(loc.kind === "stack" ? [[isDisabled(block) ? "有効に戻す (Ctrl+/)" : "無効にする (Ctrl+/)", () => toggleDisabled(id)] as MenuItem] : []),
    ...(nameToChange(block) ? [["名前を変える… (F2)", () => void renameBlock(id)] as MenuItem] : []),
    ...(foldable ? [[isFolded(block) ? "開く" : "折りたたむ", () => toggleFold(id)] as MenuItem] : []),
    noteOf(block) ? ["コメントを削除", () => notes.remove(id)] : ["コメントを付ける", () => notes.attach(id)],
    "-",
    ...(named ? [["使っている場所…", () => showUses(id, named.name, e.clientX, e.clientY)] as MenuItem] : []),
    ...[...goes.values()].slice(0, 6),
    ["このブロックの説明", () => showTip(block.def, e.clientX, e.clientY)],
    ...(canMark(loc) ? [[isMarked(block) ? "「ここで止まる」印を外す (F9)" : "「ここで止まる」印を付ける (F9)", () => toggleMark(id)] as MenuItem] : []),
    ["C++ のコードを見る", () => void showInCpp(id)],
    ["バックパックに入れる", () => addToBackpack(fromHere(id))],
    ["画像としてコピー", () => void copyPicture(pictureOf(id))],
    ["画像として保存…", () => void savePicture(pictureOf(id))],
    ...(targets.length ? ["-" as MenuItem, { title: "類似ブロックに変換" } as MenuItem, ...targets.map((t): MenuItem => [t.label, () => {
      const note = convertToSimilar(block, t.def);
      commit();
      setStatus(`「${t.label}」に変換しました${note ? ` ${note}` : ""}`);
    }])] : []),
    "-",
    ["中間コード (IR) を表示", () => {
      const tmp = newWorkspace();
      tmp.scripts.push({ id: "preview", x: 0, y: 0, blocks: cloneBlockTree(ws, [block]) });
      log(`--- 中間コード (${blockTitle(DEFS[block.def])}) ---\n${convertWorkspace(tmp, DEFS).text.trim() || "(出力なし)"}`);
      setStatus("コンソールに中間コードを出しました");
    }],
  ]);
}
$("wsLayer").addEventListener("contextmenu", openBlockMenu);
$("work").addEventListener("contextmenu", (e) => { if (e.target === $("work") || e.target === $("wsInner")) openBlockMenu(e); });

// ---- 文字を聞く小さな窓 (Electron では window.prompt が使えない) ----
// check: 使えない名前なら、その理由を返す (決定できない)
function askText(title: string, value: string, note = "", check: (v: string) => string = () => ""): Promise<string | null> {
  return new Promise((resolve) => {
    const dlg = $("askDlg");
    dlg.textContent = "";
    dlg.classList.remove("hidden");
    const box = document.createElement("div");
    box.className = "dlg small";
    const h3 = document.createElement("h3");
    h3.textContent = title;
    const inp = document.createElement("input");
    inp.className = "askInput";
    inp.value = value;
    const p = document.createElement("p");
    p.className = "note";
    p.textContent = note;
    const btns = document.createElement("div");
    btns.className = "btns";
    let done = false;
    const end = (v: string | null) => { if (done) return; done = true; dlg.classList.add("hidden"); dlg.textContent = ""; resolve(v); };
    const mk = (label: string, v: () => string | null, primary = false) => { const b = document.createElement("button"); b.textContent = label; if (primary) b.className = "primary"; b.addEventListener("click", () => end(v())); btns.append(b); return b; };
    mk("やめる", () => null);
    const go = mk("決定", () => inp.value, true);
    inp.addEventListener("input", () => { const bad = inp.value.trim() ? check(inp.value) : ""; p.textContent = bad || note; p.classList.toggle("bad", !!bad); go.disabled = !!bad; });
    inp.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === "Enter" && !(inp.value.trim() && check(inp.value))) end(inp.value);
      if (e.key === "Escape") end(null);
    });
    box.append(h3, inp, p, btns);
    dlg.append(box);
    inp.focus();
    inp.select();
  });
}

// ---- 値・名前の入力 ----
// 開いている入力欄を確定して閉じる関数 (なければ null)
let closeEditor: (() => void) | null = null;
// 入力欄の外を押したら確定する。ドラッグなどは preventDefault するので、blur に頼れない
window.addEventListener("pointerdown", (e) => {
  const t = e.target as Element | null;
  if (closeEditor && !t?.closest("input, button, .acBox")) closeEditor();
}, true);

function openEditor(h: Hit) {
  closeEditor?.();
  const [bid, arg] = h.id.split(":");
  const b = blockById(ws, bid);
  if (!b) return;
  const cur = b.args[arg];
  const text = cur && "lit" in cur ? cur.lit : "";
  const input = document.createElement("input");
  input.className = "cell";
  input.value = text;
  input.style.left = `${h.x}px`;
  input.style.top = `${h.y}px`;
  const fit = () => { input.style.width = `${Math.max(h.w, 56, measure(input.value, 14) + 28)}px`; }; // 打った長さに合わせて広がる
  fit();
  input.style.height = `${h.h}px`;
  $("wsInner").append(input);
  input.focus();
  input.select();
  // 型の欄には * と & を付けるボタンを出す
  const marks = document.createElement("div");
  const head = DEFS[b.def]?.head;
  const parts: Part[] = typeof head === "function" ? head(b) : head ?? [];
  const activePart = parts.find((p) => "name" in p && p.name === arg);
  const isTypeField = parts.some((p) => p.k === "type" && p.name === arg);
  if (isTypeField) {
    marks.style.cssText = `position:absolute;left:${h.x}px;top:${h.y + h.h + 4}px;display:flex;gap:4px;z-index:20`;
    for (const [label, mark] of [["* ポインタ", "*"], ["& 参照", "&"], ["外す", ""]]) {
      const btn = document.createElement("button");
      btn.textContent = label;
      btn.addEventListener("pointerdown", (e) => {
        e.preventDefault(); // 入力欄のフォーカスを保つ
        e.stopPropagation();
        const base = input.value.replace(/[*&\s]+$/, "");
        input.value = base + mark;
        fit();
        updateSuggest();
      });
      marks.append(btn);
    }
    $("wsInner").append(marks);
  }
  // 色の欄には、色を選ぶボタンを出す
  let picking = false; // 色を選ぶ窓を開いている間は、欄を閉じない
  const isColor = /color/i.test(arg) && activePart?.k === "in";
  if (isColor) {
    marks.style.cssText = `position:absolute;left:${h.x}px;top:${h.y - 34}px;z-index:20`;
    const c = document.createElement("input");
    c.type = "color";
    c.className = "colorPick";
    c.title = "色を選ぶ (透明度は、最後の 2 けたを直す)";
    const now = /^\s*0x([0-9a-f]{6})([0-9a-f]{2})?\s*$/i.exec(input.value);
    c.value = now ? `#${now[1].toLowerCase()}` : "#3b82f6";
    c.addEventListener("pointerdown", (e) => { e.stopPropagation(); picking = true; }); // 置き場を動かす操作にしない
    c.addEventListener("input", () => {
      const alpha = /^\s*0x[0-9a-f]{6}([0-9a-f]{2})\s*$/i.exec(input.value)?.[1] ?? "FF";
      input.value = `0x${c.value.slice(1).toUpperCase()}${alpha.toUpperCase()}`;
      fit();
      acBox.hidden = true;
    });
    c.addEventListener("change", () => { picking = false; input.focus(); });
    marks.append(c);
    $("wsInner").append(marks);
  }
  // 予測変換 (オートコンプリート) ポップアップ
  const syms = collectSymbols(sprites.map((sp) => sp.ws));
  const costumeNames = [...new Set(sprites.flatMap((sp) => sp.costumes.map((c) => c.name)))];
  const hitGroups = Object.fromEntries(costumeList().map((c) => [c.name, (c.hits ?? []).filter((g) => g.shapes.length).map((g) => g.name)]));
  const acBox = document.createElement("div");
  acBox.className = "acBox";
  acBox.style.left = `${h.x}px`;
  acBox.style.top = `${h.y + h.h + (isTypeField ? 34 : 4)}px`;
  acBox.hidden = true;
  $("wsInner").append(acBox);
  let acItems: SuggestItem[] = [];
  let acIdx = -1;
  let acStart = 0;
  let acEnd = 0;
  const applySuggest = (item: SuggestItem) => {
    const before = input.value.slice(0, acStart);
    const after = input.value.slice(acEnd);
    input.value = before + item.value + after;
    const pos = before.length + item.value.length - (item.caret ?? 0); // 関数なら ( ) の中へ
    fit();
    input.setSelectionRange?.(pos, pos);
    acIdx = -1;
    acBox.hidden = true;
    input.focus();
  };
  const renderSuggest = () => {
    acBox.textContent = "";
    if (acItems.length === 0) { acBox.hidden = true; return; }
    acBox.hidden = false;
    acItems.forEach((it, idx) => {
      const row = document.createElement("div");
      row.className = idx === acIdx ? "acItem sel" : "acItem";
      const val = document.createElement("span");
      val.className = "acVal";
      val.textContent = it.value;
      row.append(val);
      if (it.hint) {
        const hint = document.createElement("span");
        hint.className = "acHint";
        hint.textContent = it.hint;
        row.append(hint);
      }
      row.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        applySuggest(it);
      });
      acBox.append(row);
    });
    const selEl = acBox.querySelector?.(".acItem.sel") as HTMLElement | null;
    selEl?.scrollIntoView?.({ block: "nearest" });
  };
  let typed = false;
  let files: string[] = [];
  const updateSuggest = () => {
    const curPos = input.selectionStart ?? input.value.length;
    const res = getSuggestions(b, activePart, arg, input.value, curPos, syms, costumeNames, hitGroups, soundList().map((s) => s.name), files, (isFile || isAsset) && !typed);
    acItems = res.items;
    acStart = res.replaceStart;
    acEnd = res.replaceEnd;
    if (acIdx >= acItems.length) acIdx = -1;
    renderSuggest();
  };
  // 開いたときの候補は、空の欄と、選ぶだけの欄 (型・キーの名前など) だけに出す。打ち始めれば、いつでも出る
  const isFile = FILE_ARGS[b.def] === arg, isAsset = arg === "name" && /^(stamp|sound_)/.test(b.def); // 名前を選ぶ欄。打ち始めるまでは、全部出す
  if (isFile) {
    if (projectDir) window.api?.projectFiles?.(projectDir).then((l) => { files = l; if (!done) updateSuggest(); }).catch(() => {}); // 作品のフォルダのファイルから選べるように
  } else if (!text || activePart?.k !== "in" || ["key", "button", "color"].includes(arg) || isAsset) updateSuggest();

  let done = false;
  closeEditor = () => finish(true);
  const finish = (save: boolean) => {
    if (closeEditor) closeEditor = null;
    if (done) return;
    done = true;
    const v = input.value;
    input.remove();
    marks.remove();
    acBox.remove();
    if (save && v !== text) { b.args[arg] = { lit: v }; commit(); }
  };
  input.addEventListener("input", () => { typed = true; acIdx = -1; fit(); updateSuggest(); });
  input.addEventListener("keyup", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") updateSuggest();
  });
  // Tab で次の欄、Shift+Tab で前の欄へ
  const goNext = (dir: 1 | -1) => {
    finish(true);
    const fields = wsHits.filter((q) => q.kind === "slot" || q.kind === "field").sort((p, q) => (Math.abs(p.y + p.h / 2 - q.y - q.h / 2) < 8 ? p.x - q.x : p.y + p.h / 2 - q.y - q.h / 2));
    const at = fields.findIndex((q) => q.id === h.id);
    const next = fields[at + dir];
    if (at < 0 || !next) return;
    lastPickedBlockId = next.id.split(":")[0];
    renderWorkspace();
    openEditor(next);
  };
  input.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return; } // 日本語の変換中の Enter で閉じない
    if ((e.ctrlKey || e.metaKey) && ["s", "k", "f"].includes(e.key.toLowerCase()) || e.key === "F5") { finish(true); return; } // 確定してから、保存や実行をする
    if (!acBox.hidden && acItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        acIdx = (acIdx + 1) % acItems.length;
        renderSuggest();
        e.stopPropagation();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        acIdx = acIdx <= 0 ? acItems.length - 1 : acIdx - 1;
        renderSuggest();
        e.stopPropagation();
        return;
      }
      // 選んでいないときは、打った文字の続きになるものだけを入れる (T と打ったときに、tuple にしない)
      if (e.key === "Tab" && !e.shiftKey && (acIdx >= 0 || (typed && acStart < acEnd && acItems[0].value.startsWith(input.value.slice(acStart, acEnd))))) {
        e.preventDefault();
        typed = false; // もう一度 Tab を押すと、次の欄へ
        applySuggest(acItems[acIdx >= 0 ? acIdx : 0]);
        e.stopPropagation();
        return;
      }
      if (e.key === "Enter" && acIdx >= 0) {
        e.preventDefault();
        applySuggest(acItems[acIdx]);
        e.stopPropagation();
        return;
      }
      if (e.key === "Escape" && acIdx >= 0) {
        e.preventDefault();
        acBox.hidden = true;
        acIdx = -1;
        e.stopPropagation();
        return;
      }
    }
    if (e.key === "Tab") { e.preventDefault(); goNext(e.shiftKey ? -1 : 1); }
    else if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
    e.stopPropagation();
  });
  input.addEventListener("blur", () => { if (!picking) finish(true); });
}

// ---- 境目 (ドラッグで動かす。右クリックで元に戻す。最小幅の制限なし) ----
function splitter(id: string, apply: (e: PointerEvent) => void, reset: () => void) {
  const el = $(id);
  el.addEventListener("pointerdown", (e) => {
    el.setPointerCapture(e.pointerId);
    const mv = (ev: PointerEvent) => apply(ev);
    const up = () => { el.removeEventListener("pointermove", mv); el.removeEventListener("pointerup", up); renderWorkspace(); };
    el.addEventListener("pointermove", mv);
    el.addEventListener("pointerup", up);
    e.preventDefault();
  });
  el.addEventListener("contextmenu", (e) => { e.preventDefault(); reset(); renderWorkspace(); });
}
const root = document.documentElement.style;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
// パネルの大きさは覚えておき、次に起動したときも同じにする
const SIZE_KEY = "blocklab.sizes";
const sizes: Record<string, string> = (() => { try { const v = JSON.parse(localStorage.getItem(SIZE_KEY) || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; } })();
function setSize(name: string, value: string) {
  root.setProperty(name, value);
  sizes[name] = value;
  try { localStorage.setItem(SIZE_KEY, JSON.stringify(sizes)); } catch { /* 覚えられなくても動く */ }
}
for (const k of ["--w-pal", "--w-right", "--h-sprites", "--h-con"]) if (/^[\d.]+(px|%)$/.test(sizes[k] ?? "")) root.setProperty(k, k.startsWith("--w") ? `min(${sizes[k]}, 45vw)` : k === "--h-con" ? `min(${sizes[k]}, 60vh)` : sizes[k]); // 小さい窓で開いても、置き場が残るように
const wideMax = () => Math.max(300, window.innerWidth - 420);
splitter("sp1", (e) => setSize("--w-pal", `${clamp(e.clientX - $("flyout").getBoundingClientRect().left, 0, wideMax())}px`), () => setSize("--w-pal", "240px"));
splitter("sp2", (e) => setSize("--w-right", `${clamp($("main").getBoundingClientRect().right - e.clientX, 0, wideMax())}px`), () => setSize("--w-right", "260px"));
splitter("sp4", (e) => setSize("--h-con", `${clamp($("console").getBoundingClientRect().bottom - e.clientY, 60, Math.max(100, window.innerHeight - 220))}px`), () => setSize("--h-con", "170px"));
splitter("sp3", (e) => {
  const r = $("right").getBoundingClientRect();
  setSize("--h-sprites", `${clamp(e.clientY - r.top, 0, r.height - 6)}px`);
}, () => setSize("--h-sprites", "40%"));

// ---- タブ・メニュー・バックパック ----
let activeTab = "blocks";
function openTab(name: string) {
  closeEditor?.();
  const at = viewAt(); // 隠す前に、見ている所を覚えておく
  document.querySelectorAll<HTMLElement>(".tab").forEach((x) => x.classList.toggle("active", x.dataset.tab === name));
  $("view-blocks").classList.toggle("hidden", name !== "blocks");
  $("view-costumes").classList.toggle("hidden", name !== "costumes");
  $("view-codes").classList.toggle("hidden", name !== "codes");
  activeTab = name;
  $("view-sounds").classList.toggle("hidden", name !== "sounds");
  if (name === "sounds") renderSounds(); else soundsView.stop();
  if (name === "blocks") { renderWorkspace(at); renderPalette(); } // 画像や音を足すと、パレットの名前も変わる
  if (name === "costumes") renderCostumes();
  if (name === "codes") renderCodesTabs();
}
document.querySelectorAll<HTMLElement>(".tab").forEach((t) => t.addEventListener("click", () => openTab(t.dataset.tab!)));
const togglePopup = (btn: string, menu: string) => $(btn).addEventListener("click", (e) => { e.stopPropagation(); $(menu).classList.toggle("hidden"); });
togglePopup("btnOption", "optionMenu");
togglePopup("btnCompile", "compileMenu");
document.addEventListener("click", (e) => {
  for (const id of ["optionMenu", "compileMenu"]) if (!$(id).contains(e.target as Node)) $(id).classList.add("hidden");
});
$("compileMenu").addEventListener("click", (e) => e.stopPropagation());

// ---- コンソール ----
// 大量に表示されても画面が固まらないように、まとめて出す。残すのは最後の 20 万文字まで
const CON_MAX = 200000;
let conBuf = "", conCount = 0, conTimer: ReturnType<typeof setTimeout> | undefined;
let conCost = 0, conAt = 0; // 前の書きかえにかかった時間と、終わった時刻
function flushLog() {
  clearTimeout(conTimer);
  conTimer = undefined;
  if (!conBuf) return;
  const t0 = performance.now();
  const el = $("conText"), atEnd = !(el.scrollTop + el.clientHeight < el.scrollHeight - 12); // 上を読んでいる間は、勝手に下へ動かさない
  const all = (el.textContent ?? "") + conBuf;
  conBuf = "";
  el.textContent = all.length > CON_MAX ? `(前の方は省略しました)\n${all.slice(-CON_MAX)}` : all;
  const e = el as unknown as { scrollTop: number; scrollHeight: number };
  if (atEnd) e.scrollTop = e.scrollHeight;
  conAt = performance.now();
  conCost = conAt - t0;
}
let conOpen = false; // 最後の行が、まだ改行されていない
const log = (text: string) => { logRaw(`${conOpen ? "\n" : ""}${text}${text.endsWith("\n") ? "" : "\n"}`); };
// 実行中のプログラムが出した文字。行の途中で切れて届くことがあるので、改行を足さない
function logRaw(text: string) {
  if (!text) return;
  conBuf += text;
  conOpen = !text.endsWith("\n");
  if (conBuf.length > CON_MAX * 2) conBuf = conBuf.slice(-CON_MAX);
  $("console").classList.remove("hidden");
  if (++conCount === 1) setTimeout(() => { conCount = 0; }, 500);
  // 文字が多いと、書きかえに時間がかかる。その 4 倍は空けて、「止める」などを押せるようにする
  const wait = conCost < 4 ? 0 : conAt + conCost * 4 - performance.now();
  if (conCount < 100 && wait <= 0) flushLog();
  else conTimer ??= setTimeout(flushLog, Math.max(conCount < 100 ? 16 : 80, wait));
}
$("conClear").addEventListener("click", () => { conBuf = ""; conOpen = false; $("conText").textContent = ""; });
$("conCopy").addEventListener("click", () => {
  flushLog();
  navigator.clipboard.writeText($("conText").textContent ?? "").then(() => setStatus("コンソールの文字をコピーしました"), () => setStatus("コピーできませんでした", true));
});
// 「prog.cpp:34:5: error: …」の行を押すと、codes のその行へ
$("conText").addEventListener("click", (e) => {
  if (String(window.getSelection?.() ?? "")) return; // 文字を選んでいるとき
  const at = document.caretRangeFromPoint?.(e.clientX, e.clientY)?.startOffset, all = $("conText").textContent ?? "";
  if (at === undefined) return;
  const line = all.slice(all.lastIndexOf("\n", at - 1) + 1, (all.indexOf("\n", at) + 1 || all.length + 1) - 1);
  const m = /([^\\/:\s]+\.[ch]pp):(\d+)/.exec(line), file = m && (m[1] === "prog.cpp" ? "main.cpp" : m[1]);
  if (m && codeFiles.some((f) => f.name === file)) gotoCode(file!, Number(m[2]));
});
function gotoCode(file: string, line: number) {
  openTab("codes");
  if (activeCodeTab !== file) selectCodeTab(file);
  codeTools.goto(line);
}
// まとまった C++ の行を、codes に出ているファイルの場所にする
const placeOf = (row: number) => (codeFiles.length > 1 ? codePlaces.get(row) : { file: "main.cpp", line: row });
const inFiles = (text: string): string => (codeFiles.length < 2 ? text
  : text.replace(/prog\.cpp:(\d+)/g, (m, n: string) => { const p = placeOf(Number(n)); return p ? `${p.file}:${p.line}` : m; })
    .replace(/\(C\+\+ (\d+)行目\)/g, (m, n: string) => { const no = Number(n), p = no > 100000 ? { file: codeFiles[Math.floor(no / 100000) - 1]?.name, line: no % 100000 } : placeOf(no); return p?.file ? `(${p.file} ${p.line}行目)` : m; }));
$("conClose").addEventListener("click", () => $("console").classList.add("hidden"));

function describeBlock(id: string): string {
  const orig = mergedIdToOrig.get(id), realId = orig?.blockId ?? id;
  let b = blockById(orig ? sprites.find((s) => s.id === orig.spriteId)?.ws ?? ws : ws, realId);
  if (!b) for (const sp of sprites) { b = blockById(sp.ws, realId); if (b) break; }
  if (!b) return "(不明なブロック)";
  const d = DEFS[b.def];
  let parts: Part[];
  try { parts = typeof d.head === "function" ? d.head(b) : d.head; } catch { parts = []; }
  // 欄の中身も入れて、どのブロックか分かるようにする (例: 「int x = 0」)。長いものは途中まで
  const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);
  const hole = (a: Arg | undefined) => (a && "lit" in a && a.lit.trim() ? cut(a.lit.trim().replace(/\s+/g, " "), 24) : "…");
  const text = parts.map((p) => (p.k === "label" ? p.s : hole(b.args[p.name]))).join(" ").replace(/\s+/g, " ").replace(/([(\[]) /g, "$1").replace(/ ([)\];,])/g, "$1").trim();
  return `「${cut(text, 60) || b.def}」ブロック`;
}
function focusBlock(id: string, reason: string, keep = false) {
  const mapped = mergedIdToOrig.get(id);
  jumpTo(mapped?.spriteId ?? activeSpriteId, mapped?.blockId ?? id, reason, keep);
}
function jumpTo(spriteId: string, realId: string, reason: string, keep = false) {
  if (spriteId !== activeSpriteId) switchSprite(spriteId);
  unfoldTo(ws, realId); // 折りたたんだ中にあるなら、開く
  openTab("blocks");
  lastPickedBlockId = realId;
  renderWorkspace();
  const h = wsHits.find((q) => q.id === realId && q.kind === "block");
  if (!h) return;
  const work = $("work");
  placeView({ x: h.x - work.clientWidth / 3 / zoom, y: h.y - work.clientHeight / 3 / zoom });
  setStatus(`該当ブロックへ移動しました: ${reason}`, keep);
}
// C++ の行 -> IR の行 (行末の // L12 を、その行から上へ少しだけ探す)
function cppLineToIr(line: number, lines = codesGenerated.split(/\r?\n/)): number | undefined {
  for (let i = line - 1; i >= Math.max(0, line - 6); i--) { const m = /\/\/\s*L(\d+)\b/.exec(lines[i] ?? ""); if (m) return Number(m[1]); }
  return undefined;
}
function cppErrorBlock(logText: string): { id: string; msg: string } | undefined {
  if (!lastConv || codesEdited()) return undefined;
  const cppLines = codesGenerated.split(/\r?\n/);
  for (const diagnostic of logText.split(/\r?\n/)) {
    const match = /:(\d+)(?::\d+)?:\s*(?:fatal\s+)?error:\s*(.*)/i.exec(diagnostic);
    if (!match) continue;
    const line = Number(match[1]);
    for (let i = line - 1; i >= Math.max(0, line - 5); i--) {
      const source = /\/\/\s*L(\d+)\b/.exec(cppLines[i] ?? "");
      if (!source) continue;
      const id = lastConv.lineMap[Number(source[1]) - 1];
      if (id) return { id, msg: match[2] || diagnostic.trim() };
      break;
    }
  }
  return undefined;
}
const codesEl = () => $("codesText") as unknown as { value: string };
// codes の中身を入れかえる。元に戻す (Ctrl+Z) の履歴が前の中身のまま残ると、文字が混ざって壊れるので、履歴も新しくする
// undo: 打ったのと同じ形で入れかえて、Ctrl+Z で前の中身に戻れるようにする (codes が見えているときだけ)
function putCodes(text: string, readOnly = false, undo = false) {
  const ta = codesEl() as unknown as HTMLTextAreaElement, top = ta.scrollTop;
  if (ta.value !== text) {
    if (undo && activeTab === "codes" && !ta.readOnly && ta.value) {
      ta.focus();
      ta.select?.();
      document.execCommand?.("insertText", false, text);
      ta.setSelectionRange?.(0, 0);
    }
    const p = ta.parentNode, next = ta.nextSibling;
    if (ta.value !== text) {
      if (p) { ta.remove(); p.insertBefore(ta, next); }
      ta.value = text;
    }
    ta.scrollTop = top;
  }
  ta.readOnly = readOnly;
}
let mergedIdToOrig = new Map<string, { spriteId: string; blockId: string }>();
const openFile = () => codeFiles.find((f) => f.name === activeCodeTab); // 今見ている C++ (.ir のタブなら undefined)
const keepCodes = () => { const f = openFile(); if (f) f.now = codesEl().value; };
const codesEdited = () => { keepCodes(); return codeFiles.some((f) => f.now !== f.text) && codeFiles.some((f) => f.now.trim() !== ""); };
// 動かす C++。分かれているものを手で直したときは、使っている機能を調べるために、つなげた文字にする (ビルドは srcFiles でする)
const currentCpp = () => (codeFiles.length > 1 && !codesEdited() ? codesGenerated : (keepCodes(), codeFiles.map((f) => f.now).join("\n")));
const srcFiles = (): SrcFile[] | undefined => (codeFiles.length > 1 && codesEdited() ? codeFiles.map((f) => ({ name: f.name, text: f.now })) : undefined);
const currentOpt = () => (($("optSel") as unknown as { value: string }).value || "O0");
// ブロックと画像の今の状態。最後にコンパイルしたときと違えば、「▶ 実行」で作り直す
let compiledSnap = "";
const projectSnap = () => { syncActiveSpriteWs(); return JSON.stringify([stageSet, sprites.map((s) => [s.name, s.ws.scripts.map((x) => x.blocks), s.costumes.map((c) => [c.name, c.hits]), s.sounds.map((x) => [x.id, x.name, x.edits])])], (k, v) => (k === "folded" || k === "mark" || k === "note" ? undefined : v)); }; // 折りたたみ・印・コメントは、C++ には関係しない
function setCodesState() {
  if (!openFile()) {
    $("codesState").textContent = `${activeCodeTab} (プレビュー専用・編集は C++ のタブか blocks で行ってください)`;
    return;
  }
  keepCodes();
  updateCodeLines();
  markCodeTabs();
  $("codesState").textContent = !codeFiles.some((f) => f.now.trim())
    ? "まだ C++ を作っていません (「▶ 実行」か「コンパイル」を押すと、ここに出ます)"
    : codesEdited() ? "手で編集したコード (「▶ 実行」で、このコードを実行します。ブロックに戻すには「コンパイル」)" : "ブロックから作ったコード (行をダブルクリックすると、元のブロックへ移動します)";
}
const codeTools = createCodeTools();
const notes = createNotes({
  root: $("wsInner"), ws: () => ws, hits: () => wsHits, held: () => (drag?.noted ? drag : null), zoom: () => zoom,
  edited, commit, changed, closeEditor: () => closeEditor?.(), menu: openMenu, status: setStatus,
});
$("codesText").addEventListener("input", () => { codeTools.setErrors(new Map()); setCodesState(); clearTimeout(changeTimer); changeTimer = setTimeout(settle, 500); }); // 直したら、エラーの印は消す

// 行をダブルクリックすると、元のブロックへ
$("codesText").addEventListener("dblclick", () => {
  const file = openFile();
  if (!file || !lastConv || codesEdited()) return;
  const ta = codesEl() as unknown as HTMLTextAreaElement;
  const at = file.from[ta.value.slice(0, ta.selectionStart).split("\n").length - 1], row = at ? cppLineToIr(at) : undefined;
  const id = row ? lastConv.lineMap[row - 1] : undefined;
  if (id) focusBlock(id, describeBlock(id));
});

let shownLines = 0;
// 色付きの文字。40 行くらいずつの箱に分けておき、1 文字打ったときは、変わった所の箱だけを作り直す
let colorBoxes: { el: HTMLElement; lines: string[] }[] = [];
function colorLines(next: string[]) {
  const root = $("codesColor"), old = colorBoxes, rest = old.length;
  let head = 0, at = 0; // 前から、同じ箱の数と行の数
  while (head < rest && old[head].lines.every((l, i) => next[at + i] === l)) at += old[head++].lines.length;
  let tail = rest, end = next.length; // 後ろから
  while (tail > head && end - old[tail - 1].lines.length >= at && old[tail - 1].lines.every((l, i) => next[end - old[tail - 1].lines.length + i] === l)) end -= old[--tail].lines.length;
  for (const b of old.slice(head, tail)) b.el.remove();
  const made: typeof colorBoxes = [], before = old[tail]?.el ?? null;
  for (let i = at; i < end; i += 40) {
    const lines = next.slice(i, Math.min(end, i + 40)), el = document.createElement("div");
    el.innerHTML = lines.join("");
    root.insertBefore(el, before);
    made.push({ el, lines });
  }
  colorBoxes = [...old.slice(0, head), ...made, ...old.slice(tail)];
}
function updateCodeLines() {
  const ta = $("codesText") as unknown as HTMLTextAreaElement;
  const ln = $("codesLines");
  const count = Math.max(1, ta.value.split("\n").length);
  if (count !== shownLines) { shownLines = count; ln.textContent = Array.from({ length: count }, (_, i) => String(i + 1)).join("\n"); }
  // 入力欄の文字は透明で、後ろに重ねた色付きの文字が見えている
  colorLines(highlightLines(ta.value, openFile() ? "cpp" : "ir"));
  codeTools.refresh();
  scrollCodes();
}
// 行番号と色付きの文字を、入力欄のスクロールに合わせる
function scrollCodes() {
  const ta = $("codesText") as unknown as HTMLTextAreaElement;
  $("codesLines").scrollTop = ta.scrollTop;
  $("codesColor").style.transform = $("codesMark").style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
}
$("codesText").addEventListener("scroll", scrollCodes);


// 戻り値: コンパイルして codes に出せたか

// ---- スプライト(ファイル分け) / コスチューム / codes ファイルタブ ----
interface CostumeItem { id: string; name: string; dataUrl: string; hits?: HitGroup[]; pic?: Picture; } // dataUrl は実行に使う1枚の PNG、pic はレイヤーなどの編集用のデータ
interface SpriteItem { id: string; name: string; ws: Workspace; costumes: CostumeItem[]; sounds: SoundItem[]; }
let sprites: SpriteItem[] = [{ id: "stage", name: "ステージ", ws, costumes: [], sounds: [] }];
let activeSpriteId = "stage";
let activeCodeTab = "main.cpp";
let codeErrors = new Map<string, Map<number, string>>(); // 最後のビルドでエラーになった行 (ファイルごと)
const errorsHere = () => codeErrors.get(activeCodeTab) ?? new Map<number, string>();
let spriteFiles = new Map<string, string>(); // "ステージ.ir" -> converted text

const histories = new Map<string, { history: string[]; future: string[] }>();
const currentSprite = () => sprites.find((sp) => sp.id === activeSpriteId) ?? sprites[0];
const syncActiveSpriteWs = () => { currentSprite().ws = ws; };

function switchSprite(id: string) {
  if (id === activeSpriteId) return;
  pending = null;
  if (drag) cancelDrag(); // つかんでいるブロックは、元のスプライトに戻す
  closeEditor?.();
  syncActiveSpriteWs();
  histories.set(activeSpriteId, { history, future });
  const next = sprites.find((sp) => sp.id === id);
  if (!next) return;
  activeSpriteId = next.id;
  ws = next.ws;
  lastPickedBlockId = null;
  picked = new Set();
  ({ history, future } = histories.get(id) ?? { history: [snapshot()], future: [] }); // 元に戻す履歴は、スプライトごと
  renderSprites();
  renderCostumes();
  if (activeTab === "sounds") renderSounds();
  renderAll();
  showNear();
  setStatus(`スプライト切替: ${next.name}`);
}

// ---- 消したものを戻す (画像・音・スプライト・バックパック)。ブロックの「元に戻す」とは別に、エディタを閉じるまで覚えておく ----
type GoneKind = "costume" | "sound" | "sprite" | "pack";
let gone: { kind: GoneKind; what: string; put: () => void }[] = [];
let fresh = 0; // 続けて消した数。ほかのことをすると 0 になる。0 でなければ、Ctrl+Z は消したものを戻す
function renderGone() {
  for (const [id, kind, label] of [["btnBackCostume", "costume", "↶ 消した画像を戻す"], ["btnBackSound", "sound", "↶ 消した音を戻す"], ["btnBackSprite", "sprite", "↶ 消したスプライトを戻す"]] as const) {
    const l = gone.filter((g) => g.kind === kind);
    $(id).classList.toggle("hidden", !l.length);
    $(id).textContent = `${label} (${l.length})`;
    $(id).title = l.length ? `最後に消した${l.at(-1)!.what}を戻す` : "";
  }
}
// 消したあとに呼ぶ (作品が変わった印も、ここで付ける)。put は、元の場所に戻すこと
function discarded(kind: GoneKind, what: string, put: () => void) {
  const item = { kind, what, put };
  gone.push(item);
  if (gone.length > 50) gone.shift();
  const n = fresh + 1;
  if (kind !== "pack") changed();
  fresh = n;
  renderGone();
  setStatus(`${what}を消しました`, true);
  const b = document.createElement("button");
  b.className = "statusUndo";
  b.textContent = "元に戻す";
  b.title = "Ctrl + Z";
  b.addEventListener("click", () => putBack(item));
  $("status").append(b);
  statusTimer = setTimeout(() => setStatus(""), 15000);
}
function putBack(item = gone.at(-1)) {
  if (!item || !gone.includes(item)) return;
  const left = fresh - 1;
  gone = gone.filter((g) => g !== item);
  item.put();
  fresh = Math.max(0, left);
  renderGone();
  setStatus(`${item.what}を戻しました`);
}
const lastGone = (kind: GoneKind) => { const g = gone.filter((x) => x.kind === kind).at(-1); if (g) putBack(g); };
$("btnBackCostume").addEventListener("click", () => lastGone("costume"));
$("btnBackSound").addEventListener("click", () => lastGone("sound"));
$("btnBackSprite").addEventListener("click", () => lastGone("sprite"));
window.addEventListener("keydown", (e) => { // お絵描きや音の編集の Ctrl+Z より先に受け取る
  if (!fresh || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== "z" || isModal() || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  putBack();
}, true);
// 消したあとに、元のスプライトもなくなっていたら、今のスプライトに戻す
function showHome(sp: SpriteItem, tab: string): SpriteItem {
  const home = sprites.includes(sp) ? sp : currentSprite();
  if (home.id !== activeSpriteId) switchSprite(home.id);
  if (activeTab !== tab) openTab(tab);
  return home;
}

function renderSprites() {
  const list = $("spriteList");
  list.textContent = "";
  for (const sp of sprites) {
    const row = document.createElement("div");
    row.className = "item" + (sp.id === activeSpriteId ? " sel" : "");
    const label = document.createElement("span");
    label.className = "spName";
    label.textContent = sp.name;
    const icon = document.createElement("i");
    icon.className = sp.id === "stage" ? "spIcon stage" : "spIcon";
    row.append(icon, label);
    row.addEventListener("click", () => switchSprite(sp.id));
    if (sp.id !== "stage") row.title = "ダブルクリックで名前を変える";
    row.addEventListener("dblclick", async (e) => {
      e.stopPropagation();
      if (sp.id === "stage") return;
      const nn = (await askText("スプライトの名前", sp.name))?.trim();
      if (nn && sprites.some((x) => x !== sp && x.name === nn)) { setStatus(`「${nn}」という名前は、もう使われています`); return; }
      if (nn) { sp.name = nn; renderSprites(); renderCostumes(); renderCodesTabs(); changed(); }
    });
    if (sp.id !== "stage") {
      const del = document.createElement("button");
      del.className = "delBtn";
      del.textContent = "×";
      del.title = "削除";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        if ((hasWork(sp.ws) || sp.costumes.length || sp.sounds.length) && !window.confirm(`スプライト「${sp.name}」を削除しますか?\n中のブロック・画像・音も一緒に消えます。`)) return;
        const at = sprites.indexOf(sp);
        if (activeSpriteId === sp.id) switchSprite("stage"); // 先に切り替える (後にすると、ステージの中身が上書きされてしまう)
        const past = histories.get(sp.id);
        sprites = sprites.filter((x) => x.id !== sp.id);
        histories.delete(sp.id);
        renderSprites();
        renderCostumes();
        renderCodesTabs();
        discarded("sprite", `スプライト「${sp.name}」`, () => {
          sp.name = uniqueName(sp.name, sprites.map((x) => x.name));
          for (const [kind, mine, all] of [["costume", sp.costumes, costumeList()], ["sound", sp.sounds, soundList()]] as const) for (const x of mine) { // 消している間に、同じ名前のものを作ったとき
            const from = x.name;
            x.name = uniqueName(from, [...all, ...mine.filter((y) => y !== x)].map((y) => y.name));
            if (x.name !== from) renameAsset(sp.ws, kind, from, x.name);
          }
          sprites.splice(Math.min(at, sprites.length), 0, sp);
          if (past) histories.set(sp.id, past);
          switchSprite(sp.id);
          renderSprites();
          renderCodesTabs();
          changed();
        });
      });
      row.append(del);
    }
    list.append(row);
  }
}

$("btnAddSprite").addEventListener("click", () => {
  syncActiveSpriteWs();
  const idx = sprites.length;
  const id = `sprite_${Date.now()}_${idx}`;
  const sp: SpriteItem = { id, name: uniqueName(`Sprite${idx}`, sprites.map((x) => x.name)), ws: newWorkspace(), costumes: [], sounds: [] };
  sprites.push(sp);
  switchSprite(id);
  renderSprites();
  renderCodesTabs();
  changed();
});

// お絵描きの画面は、costumes を初めて開いたときに作る
let paint: ReturnType<typeof createPaint> | null = null;
let pickedCostume = ""; // 編集している画像の id
const costumesShown = () => !$("view-costumes").classList.contains("hidden");
const newCostumeId = () => `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
function openPaint(c: CostumeItem | null) {
  if (!costumesShown()) return;
  paint ??= createPaint($("paint"), {
    status: setStatus,
    active: () => costumesShown() && !isModal(),
    changed: (x) => {
      const img = document.getElementById(`thumb_${x.id}`) as HTMLImageElement | null;
      if (img) img.src = x.dataUrl;
      changed();
    },
  });
  void paint.open(c);
}
function renderCostumes() {
  const sp = currentSprite();
  const cur = sp.costumes.find((x) => x.id === pickedCostume) ?? sp.costumes[0] ?? null;
  pickedCostume = cur?.id ?? "";
  openPaint(cur);
  $("costumeTitle").textContent = `${sp.name} のコスチューム (${sp.costumes.length} 枚)`;
  const grid = $("costumeGrid");
  grid.textContent = "";
  if (!sp.costumes.length) {
    const empty = document.createElement("div");
    empty.className = "note";
    empty.textContent = "画像がありません。";
    grid.append(empty);
    return;
  }
  for (const c of sp.costumes) {
    const card = document.createElement("div");
    card.className = "costumeCard" + (c === cur ? " sel" : "");
    card.addEventListener("click", () => { if (pickedCostume !== c.id) { pickedCostume = c.id; renderCostumes(); } });
    const img = document.createElement("img");
    img.className = "costumeThumb";
    img.id = `thumb_${c.id}`;
    img.addEventListener("load", () => { img.style.imageRendering = Math.max(img.naturalWidth, img.naturalHeight) <= 64 ? "pixelated" : "auto"; });
    img.src = c.dataUrl;
    img.alt = c.name;
    const inp = document.createElement("input");
    inp.className = "costumeName";
    inp.value = c.name;
    inp.title = "ブロックで使う名前";
    inp.addEventListener("change", () => {
      const others = sprites.flatMap((s) => s.costumes).filter((x) => x !== c).map((x) => x.name);
      const want = inp.value.trim(), from = c.name;
      c.name = uniqueName(want || c.name, others);
      renamed("costume", from, c.name, want);
      inp.value = c.name;
      changed();
    });
    const del = document.createElement("button");
    del.className = "costumeDel";
    del.textContent = "削除";
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      const used = usedNote("costume", c.name);
      if (used && !window.confirm(`画像「${c.name}」を削除しますか?${used}`)) return;
      paint?.flush(); // 描いたばかりの分も入れておく
      paint?.forget(c);
      const at = sp.costumes.indexOf(c);
      sp.costumes = sp.costumes.filter((x) => x.id !== c.id);
      renderCostumes();
      discarded("costume", `画像「${c.name}」`, () => {
        const home = showHome(sp, "costumes");
        c.name = uniqueName(c.name, costumeList().map((x) => x.name));
        home.costumes.splice(Math.min(at, home.costumes.length), 0, c);
        pickedCostume = c.id;
        renderCostumes();
        changed();
      });
    });
    const hit = document.createElement("button");
    hit.className = "costumeHit";
    const count = (c.hits ?? []).reduce((n, g) => n + g.shapes.length, 0);
    hit.textContent = count ? `ヒットボックス (${count})` : "ヒットボックス";
    hit.title = "当たり判定に使う形を作る";
    hit.addEventListener("click", (e) => {
      e.stopPropagation();
      paint?.flush(); // 描いたばかりの絵も、窓に出す
      openHitEditor($("hitDlg"), c.name, c.dataUrl, c.hits ?? [], (g) => {
        const old = c.hits ?? [], i = g.findIndex((x, j) => x.name !== old[j]?.name);
        c.hits = g;
        // グループの名前だけを変えたときは、使っているブロックも変える
        if (i >= 0 && g.length === old.length && g.every((x, j) => j === i || x.name === old[j].name)) renameEverywhere((w) => renameHitGroup(w, c.name, old[i].name, g[i].name));
        renderCostumes();
        changed();
      });
    });
    const dup = document.createElement("button");
    dup.className = "costumeHit";
    dup.textContent = "複製";
    dup.addEventListener("click", (e) => {
      e.stopPropagation();
      paint?.flush();
      const copy: CostumeItem = { ...structuredClone(c), id: newCostumeId(), name: uniqueName(c.name, costumeList().map((x) => x.name)) };
      sp.costumes.splice(sp.costumes.indexOf(c) + 1, 0, copy);
      pickedCostume = copy.id;
      renderCostumes();
      changed();
    });
    const btns = document.createElement("div");
    btns.className = "cardBtns";
    const cut = document.createElement("button");
    cut.className = "costumeHit";
    cut.textContent = "コマに分ける…";
    cut.title = "1 枚に並んだ絵 (スプライトシート) を、同じ大きさの画像に切り分ける";
    cut.addEventListener("click", (e) => { e.stopPropagation(); paint?.flush(); void openSliceDialog(sp, c); });
    btns.append(dup, del);
    card.append(img, inp, hit, cut, btns);
    grid.append(card);
  }
}

async function openSliceDialog(sp: SpriteItem, c: CostumeItem) {
  const pic = document.createElement("img"), dlg = $("sliceDlg");
  await new Promise<void>((done) => { pic.onload = pic.onerror = () => done(); pic.src = c.dataUrl; });
  const W = pic.naturalWidth, H = pic.naturalHeight;
  if (!W || !H) { setStatus("この画像は読めませんでした"); return; }
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const box = mk("div", "dlg"), view = mk("canvas", "slicePic"), note = mk("p", "note"), make = mk("button", "primary", "分ける"), close = mk("button", "", "やめる"), btns = mk("div", "btns");
  const row = (label: string, ...items: HTMLElement[]) => { const r = mk("div", "row"); r.append(mk("span", "", label), ...items); return r; };
  const num = (v: number, max: number) => { const e = mk("input"); e.type = "number"; e.min = "1"; e.max = String(max); e.value = String(v); return e; };
  // はじめの大きさ: 正方形のコマが 1 列に並んでいることが多い
  const first = Math.min(W, H), cw = num(first, W), ch = num(first, H), cols = num(Math.floor(W / first), W), rows = num(Math.floor(H / first), H);
  const src = document.createElement("canvas");
  src.width = W; src.height = H;
  const sg = src.getContext("2d", { willReadFrequently: true })!;
  sg.drawImage(pic, 0, 0);
  const zoom = Math.max(1, Math.min(12, Math.floor(480 / W))), shrink = Math.min(1, 1000 / Math.max(W, H)) * zoom;
  view.width = Math.max(1, Math.round(W * shrink)); view.height = Math.max(1, Math.round(H * shrink));
  let cells: { x: number; y: number; w: number; h: number }[] = [];
  const int = (e: HTMLInputElement, max: number) => Math.max(1, Math.min(max, Math.floor(Number(e.value)) || 1));
  const show = () => {
    const w = int(cw, W), h = int(ch, H), all = sliceGrid(W, H, w, h);
    const px = sg.getImageData(0, 0, W, H);
    cells = all.filter((b) => { for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) if (px.data[(y * W + x) * 4 + 3]) return true; return false; }); // 何もかいていないコマは作らない
    const g = view.getContext("2d")!;
    g.clearRect(0, 0, view.width, view.height);
    g.imageSmoothingEnabled = shrink < 1;
    g.drawImage(src, 0, 0, view.width, view.height);
    g.lineWidth = 1;
    g.strokeStyle = "#2f81f7";
    if (cells.length <= 2000) for (const b of cells) g.strokeRect(b.x * shrink + 0.5, b.y * shrink + 0.5, b.w * shrink - 1, b.h * shrink - 1);
    const empty = all.length - cells.length, many = cells.length > 400;
    note.textContent = many ? `${cells.length} コマは多すぎます (400 コマまで)。コマを大きくしてください` : `${cells.length} 枚の画像を足します。元の画像は、そのまま残ります${empty ? ` (何もかいていない ${empty} コマは入れません)` : ""}`;
    make.disabled = many || !cells.length;
  };
  for (const e of [cw, ch]) e.addEventListener("input", () => { cols.value = String(Math.floor(W / int(cw, W))); rows.value = String(Math.floor(H / int(ch, H))); show(); });
  cols.addEventListener("input", () => { cw.value = String(Math.max(1, Math.floor(W / int(cols, W)))); show(); });
  rows.addEventListener("input", () => { ch.value = String(Math.max(1, Math.floor(H / int(rows, H)))); show(); });
  const hide = () => dlg.classList.add("hidden");
  close.addEventListener("click", hide);
  dlg.onpointerdown = (e) => { if (e.target === dlg) hide(); };
  make.addEventListener("click", () => {
    const names = costumeList().map((x) => x.name), base = c.name.replace(/\d+$/, "") || c.name, made: CostumeItem[] = [];
    for (const b of cells) {
      const cv = document.createElement("canvas");
      cv.width = b.w; cv.height = b.h;
      cv.getContext("2d")!.drawImage(src, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
      let n = made.length + 1;
      while (names.includes(`${base}${n}`)) n++;
      names.push(`${base}${n}`);
      made.push({ id: newCostumeId(), name: `${base}${n}`, dataUrl: cv.toDataURL("image/png") });
    }
    sp.costumes.splice(sp.costumes.indexOf(c) + 1, 0, ...made);
    hide();
    renderCostumes();
    changed();
    setStatus(`「${made[0].name}」から「${made.at(-1)!.name}」まで、${made.length} 枚の画像を作りました`);
  });
  btns.append(close, make);
  box.append(mk("h3", "", `「${c.name}」をコマに分ける (${W} × ${H})`), view, row("1 コマの幅", cw), row("1 コマの高さ", ch), row("横のコマの数", cols), row("たてのコマの数", rows), note, btns);
  dlg.textContent = "";
  dlg.append(box);
  dlg.classList.remove("hidden");
  show();
}

// 実行するプログラムが読めるのは PNG だけなので、JPG などは PNG に直してから持つ
function toPng(dataUrl: string): Promise<string | null> {
  if (isPlainPng(dataUrl)) return Promise.resolve(dataUrl);
  return new Promise((resolve) => {
    const img = document.createElement("img");
    img.onload = () => {
      const cv = document.createElement("canvas");
      cv.width = img.naturalWidth || 100;
      cv.height = img.naturalHeight || 100;
      cv.getContext("2d")!.drawImage(img, 0, 0, cv.width, cv.height);
      resolve(cv.toDataURL("image/png"));
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}
// 画像を使うブロックがあるときだけ、IR に画像の一覧を足す
const costumeList = () => sprites.flatMap((s) => s.costumes);
const usesCostume = (ir: string) => /\b(stamp(_i)?(_rad)?|costume_hit\w*)\(/.test(ir);
// 開いていないスプライトのブロックを変えたときも、そのスプライトで Ctrl+Z で戻せるようにする
const spriteSnap = (sp: SpriteItem) => JSON.stringify({ scripts: sp.ws.scripts, nextId: sp.ws.nextId, notes: notesOf(sp.ws) });
function startHistory(sp: SpriteItem) { if (sp.id !== activeSpriteId && !histories.has(sp.id)) histories.set(sp.id, { history: [spriteSnap(sp)], future: [] }); } // まだ開いていないスプライト。変える前に呼ぶ
function pushHistory(sp: SpriteItem) {
  const h = sp.id === activeSpriteId ? { history, future } : histories.get(sp.id);
  if (!h) return;
  h.history.push(spriteSnap(sp));
  h.future.length = 0;
}
// 画像や音の名前は「元に戻す」では戻らないので、履歴の中のブロックも新しい名前にする (戻したときに、前の名前が出てこないように)
function renameEverywhere(change: (w: Workspace) => number): number {
  syncActiveSpriteWs();
  let n = 0;
  const redo = (s: string) => { const o = JSON.parse(s) as Snap0; return change(o) ? JSON.stringify(o) : s; };
  for (const sp of sprites) {
    n += change(sp.ws);
    const h = sp.id === activeSpriteId ? { history, future } : histories.get(sp.id);
    if (h) for (const l of [h.history, h.future]) l.forEach((s, i) => { l[i] = redo(s); });
  }
  return n;
}
// 名前を変えたら、使っているブロックも変える。ほかのスプライトの分も
function renamed(kind: AssetKind, from: string, to: string, want: string) {
  if (from === to) { if (want && want !== to) setStatus(`「${want}」は、もう使われている名前です`); return; }
  const n = renameEverywhere((w) => renameAsset(w, kind, from, to));
  setStatus(`${want && want !== to ? "同じ名前があるので、" : ""}「${to}」にしました${n ? ` (使っているブロック ${n} 個も変えました)` : ""}`);
}
const usedNote = (kind: AssetKind, name: string) => { const n = sprites.reduce((a, sp) => a + countAsset(sp.ws, kind, name), 0); return n ? `\n使っているブロックが ${n} 個あり、そのままだとエラーになります。` : ""; };
const soundList = () => sprites.flatMap((s) => s.sounds);
const usesSound = (ir: string) => /\bsound_\w+\(/.test(ir);
const withAssets = (ir: string) => withStage(ir
  + (usesCostume(ir) ? costumeList().map((c, i) => `costume _#cst${i} name ${JSON.stringify(c.name)} "c${i}.png"${hitsToIr(c.hits)}\n`).join("") : "")
  + (usesSound(ir) ? soundList().map((s, i) => `sound _#snd${i} name ${JSON.stringify(s.name)} "s${i}.wav"\n`).join("") : ""));

// ---- ゲームの画面 (大きさ・名前・全画面)。プロジェクトごとに保存する ----
interface StageSetting { w: number; h: number; title: string; full: boolean; gpu?: true; fast?: true; fps?: number } // fps: 1 秒のフレーム数 (なければ 60、0 なら上限なし) / gpu: この作品の GPU for は、設定がオフでも GPU で計算する / fast: 速さが「確認用」でも「速い」で動かす
const defaultStage = (): StageSetting => ({ w: 640, h: 480, title: "", full: false });
let stageSet = defaultStage();
const FPS_LIST = [30, 60, 120, 144, 240, 0];
const readFps = (v: unknown): number | undefined => { const n = Math.round(Number(v)); return typeof v !== "number" && typeof v !== "string" || v === "" || !Number.isFinite(n) || n < 0 || n === 60 ? undefined : Math.min(1000, n); };
const STAGE_SIZES: [number, number][] = [[640, 480], [800, 600], [960, 540], [1280, 720], [480, 720]];
const stageSize = (v: unknown, d: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 1 ? Math.min(8192, n) : d; };
function readStage(raw: any): StageSetting {
  const d = defaultStage();
  return raw && typeof raw === "object" ? { w: stageSize(raw.w, d.w), h: stageSize(raw.h, d.h), title: typeof raw.title === "string" ? raw.title : "", full: raw.full === true, ...(raw.gpu === true ? { gpu: true as const } : {}), ...(raw.fast === true ? { fast: true as const } : {}), ...(readFps(raw.fps) === undefined ? {} : { fps: readFps(raw.fps) }) } : d;
}
function withStage(ir: string): string {
  const { w, h, title, full, fps } = stageSet, name = title.replace(/[\u0000-\u001f]/g, " ").trim();
  if (JSON.stringify({ ...stageSet, gpu: undefined, fast: undefined }) === JSON.stringify(defaultStage())) return ir;
  return `${ir}${ir && !ir.endsWith("\n") ? "\n" : ""}stage ${w} ${h}${name ? ` ${JSON.stringify(name)}` : ""}${full ? " full" : ""}${fps === undefined ? "" : ` fps ${fps}`}\n`;
}
const useGpu = () => editorSettings.gpuGl || !!stageSet.gpu;
// 「実行」の速さ。計算の多い作品は、確認用だと始まらないほど遅いので、作品の側で「速い」を選べる。「ここで止まる」印があるときは、止まれるように確認用のまま
const runOpt = () => currentOpt() === "O0" && stageSet.fast && !allMarks().some((m) => !isDisabled(m.b)) ? "O2" : currentOpt();
const renderStageButton = () => { $("btnStage").textContent = `画面 ${stageSet.w}×${stageSet.h}`; };
function openStageDialog() {
  const dlg = $("stageDlg");
  dlg.textContent = "";
  dlg.classList.remove("hidden");
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const box = mk("div", "dlg small"), sizes = mk("div", "sizes"), rates = mk("div", "sizes"), fps = mk("input"), w = mk("input"), h = mk("input"), title = mk("input"), full = mk("input"), gpu = mk("input"), fast = mk("input");
  const marks: (() => void)[] = [];
  const save = (next: StageSetting) => { stageSet = next; renderStageButton(); marks.forEach((f) => f()); changed(); };
  for (const [a, b] of STAGE_SIZES) {
    const btn = mk("button", "", `${a} × ${b}`);
    btn.addEventListener("click", () => { w.value = String(a); h.value = String(b); save({ ...stageSet, w: a, h: b }); });
    marks.push(() => { btn.className = stageSet.w === a && stageSet.h === b ? "on" : ""; });
    sizes.append(btn);
  }
  for (const n of FPS_LIST) {
    const btn = mk("button", "", n ? `${n} fps` : "上限なし");
    btn.addEventListener("click", () => save({ ...stageSet, fps: readFps(n) }));
    marks.push(() => { btn.className = (stageSet.fps ?? 60) === n ? "on" : ""; });
    rates.append(btn);
  }
  fps.type = "number"; fps.min = "0"; fps.max = "1000";
  marks.push(() => { fps.value = String(stageSet.fps ?? 60); });
  fps.addEventListener("change", () => save({ ...stageSet, fps: fps.value === "" ? stageSet.fps : readFps(fps.value) }));
  marks.forEach((f) => f());
  const row = (label: string, ...items: HTMLElement[]) => { const r = mk("div", "row"); r.append(mk("span", "", label), ...items); return r; };
  for (const [inp, k] of [[w, "w"], [h, "h"]] as const) {
    inp.type = "number"; inp.min = "1"; inp.max = "8192"; inp.value = String(stageSet[k]);
    inp.addEventListener("change", () => { const v = stageSize(inp.value, stageSet[k]); inp.value = String(v); save({ ...stageSet, [k]: v }); });
  }
  title.type = "text";
  title.placeholder = "CLatch";
  title.value = stageSet.title;
  title.addEventListener("change", () => save({ ...stageSet, title: title.value.trim() }));
  full.type = "checkbox";
  full.checked = stageSet.full;
  full.addEventListener("change", () => save({ ...stageSet, full: full.checked }));
  fast.type = "checkbox";
  fast.checked = !!stageSet.fast;
  fast.addEventListener("change", () => save({ ...stageSet, fast: fast.checked ? true : undefined }));
  gpu.type = "checkbox";
  gpu.checked = !!stageSet.gpu;
  gpu.addEventListener("change", () => save({ ...stageSet, gpu: gpu.checked ? true : undefined }));
  const btns = mk("div", "btns"), close = mk("button", "primary", "閉じる");
  close.addEventListener("click", () => dlg.classList.add("hidden"));
  btns.append(close);
  box.append(mk("h3", "", "ゲームの画面"), sizes, row("幅", w), row("高さ", h), row("ウィンドウの名前", title), row("全画面で始める", full), row("1 秒のフレーム数 (fps)", fps), rates,
    mk("p", "note", "fps は、1 秒に画面をかき直す回数です。1 フレームごとに動くゲームは、上げると動きも速くなります。0 は上限なしです。"), row("いつも速く動かす (-O2)", fast), row("GPU for を GPU で計算する", gpu),
    mk("p", "note", "次の「▶ 実行」から変わります。途中で変えたいときは、入出力の「画面の大きさ」などのブロックを使います。全画面は Alt + F4 で閉じられます。「いつも速く動かす」は、計算の多い作品用です。速さが「確認用」でも最適化して動かします (始まるまで少し待ちます。変数の今の値は見られません)。「GPU で計算する」は、エディタ設定がオフでも、この作品だけ GPU を使います (OpenGL 4.3 がない PC では、CPU で計算します)。"), btns);
  dlg.append(box);
}
$("btnStage").addEventListener("click", openStageDialog);
$("stageDlg").addEventListener("pointerdown", (e) => { if (e.target === $("stageDlg")) { (document.activeElement as HTMLElement | null)?.blur?.(); $("stageDlg").classList.add("hidden"); } });
renderStageButton();

$("btnNewCostume").addEventListener("click", () => {
  const c: CostumeItem = { id: newCostumeId(), name: uniqueName("絵", costumeList().map((x) => x.name)), dataUrl: blankPng(128, 128) };
  currentSprite().costumes.push(c);
  pickedCostume = c.id;
  renderCostumes();
  changed();
});
$("costumeFile").addEventListener("change", (ev) => {
  const input = ev.target as HTMLInputElement;
  addImages(Array.from(input.files ?? []));
  input.value = "";
});
function addImages(files: File[]) {
  const sp = currentSprite();
  for (const file of files) {
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = await toPng(String(reader.result));
      if (!dataUrl) { setStatus(`「${file.name}」は画像として読めませんでした`); return; }
      const name = uniqueName(file.name.replace(/\.[^.]+$/, "") || "costume", sprites.flatMap((s) => s.costumes).map((c) => c.name));
      const id = newCostumeId();
      sp.costumes.push({ id, name, dataUrl });
      pickedCostume = id;
      renderCostumes();
      changed();
    };
    reader.readAsDataURL(file);
  }
}

// ---- 音 ----
const soundsView = createSounds($("soundList"), {
  list: () => currentSprite().sounds,
  rename: (s, want) => {
    const from = s.name;
    s.name = uniqueName(want || s.name, soundList().filter((x) => x !== s).map((x) => x.name));
    renamed("sound", from, s.name, want);
    changed();
    return s.name;
  },
  remove: (s) => {
    const sp = currentSprite(), at = sp.sounds.indexOf(s);
    sp.sounds = sp.sounds.filter((x) => x !== s);
    renderSounds();
    discarded("sound", `音「${s.name}」`, () => {
      const home = showHome(sp, "sounds");
      s.name = uniqueName(s.name, soundList().map((x) => x.name));
      home.sounds.splice(Math.min(at, home.sounds.length), 0, s);
      renderSounds();
      changed();
    });
  },
  add: (s, after) => {
    const sp = currentSprite(), made: SoundItem = { ...structuredClone(s), id: newSoundId(), name: uniqueName(s.name, soundList().map((x) => x.name)) };
    sp.sounds.splice(sp.sounds.indexOf(after) + 1, 0, made);
    renderSounds();
    changed();
    setStatus(`音「${made.name}」を作りました`);
  },
  usedNote: (s) => usedNote("sound", s.name),
  changed: () => changed(),
  status: (t) => setStatus(t),
  active: () => activeTab === "sounds" && !isModal(),
});
const soundTitle = () => `${currentSprite().name} の音 (${currentSprite().sounds.length} 個)`;
function renderSounds() {
  $("soundTitle").textContent = soundTitle();
  soundsView.render();
}
async function addSounds(files: File[]) {
  const sp = currentSprite();
  for (const f of files) {
    const r = await readSound(f);
    if ("bad" in r) { setStatus(r.bad, true); continue; }
    sp.sounds.push({ id: newSoundId(), name: uniqueName(f.name.replace(/\.[^.]+$/, "") || "音", soundList().map((s) => s.name)), dataUrl: r.dataUrl });
    changed();
  }
  if (activeTab === "sounds") renderSounds();
}
$("soundFile").addEventListener("change", (ev) => {
  const input = ev.target as HTMLInputElement, files = [...(input.files ?? [])];
  input.value = "";
  void addSounds(files);
});

function buildMergedWorkspace(): Workspace {
  syncActiveSpriteWs();
  const r = joinSprites(sprites);
  mergedIdToOrig = r.orig;
  return r.ws;
}

function renderCodesTabs() {
  const bar = $("codesTabs");
  bar.textContent = "";
  const tabs = [...codeFiles.map((f) => f.name), ...sprites.map((sp) => `${sp.name}.ir`)];
  if (!tabs.includes(activeCodeTab)) { // 見ていた「スプライト.ir」がなくなった (名前を変えた・消した)
    activeCodeTab = "main.cpp";
    putCodes(openFile()!.now);
    setCodesState();
  }
  for (const tname of tabs) {
    const btn = document.createElement("button");
    btn.className = "codeTab" + (tname === activeCodeTab ? " active" : "");
    btn.textContent = tname;
    btn.addEventListener("click", () => selectCodeTab(tname));
    bar.append(btn);
  }
  markCodeTabs();
}
// 手で直したファイルの名前に、「●」を付ける
function markCodeTabs() {
  if (codeFiles.length > 1) [...$("codesTabs").children].forEach((e, i) => { const f = codeFiles[i]; if (f) { const t = `${f.name}${f.now !== f.text ? " ●" : ""}`; if (e.textContent !== t) e.textContent = t; } });
}
function selectCodeTab(tname: string) {
  keepCodes();
  activeCodeTab = tname;
  codeTools.setErrors(errorsHere());
  renderCodesTabs();
  const file = openFile();
  if (file) {
    putCodes(file.now);
    setCodesState();
  } else {
    putCodes(spriteFiles.get(tname) ?? "// まだコンパイルされていません", true);
    updateCodeLines();
    $("codesState").textContent = `${tname} (プレビュー専用・編集は C++ のタブか blocks で行ってください)`;
  }
}
// ブロックから作った C++ を、スプライトごとのファイルに分ける。行の番号から、どのスプライトのブロックかを調べる
function splitCodes(cpp: string): OpenFile[] {
  const nameOf = (row: number) => { const id = lastConv?.lineMap[row - 1], at = id === undefined ? undefined : mergedIdToOrig.get(id); return sprites.find((s) => s.id === at?.spriteId)?.name; };
  try { return splitCpp(cpp, nameOf).map((f) => ({ ...f, now: f.text })); } catch { return blankFiles(cpp); } // 分けられなくても、1 つのファイルで見られる
}

renderSprites();
renderCodesTabs();

let madeWith: { costumes: { id: string; name: string }[]; sounds: { id: string; name: string }[] } = { costumes: [], sounds: [] }; // 今の C++ を作ったときの画像と音。C++ には番号で書いてある
async function doCompile(): Promise<boolean> {
  const conv = lastConv, orig = mergedIdToOrig, no = projectNo, done = await compileNow();
  if (!done && no === projectNo) { lastConv = conv; mergedIdToOrig = orig; } // 失敗したときは、今 codes にある C++ の対応表のままにする
  return done;
}
async function compileNow(): Promise<boolean> {
  const no = projectNo;
  $("compileMenu").classList.add("hidden");
  closeEditor?.();
  errors = new Map();
  spriteFiles = new Map();
  syncActiveSpriteWs();
  for (const sp of sprites) {
    spriteFiles.set(`${sp.name}.ir`, convertWorkspace(sp.ws, DEFS).text || `// ${sp.name}: ブロックなし`);
  }
  const snap = projectSnap(); // 型を調べるのを待つ間に、ブロックが変わることがある
  const conv = convertWorkspace(buildMergedWorkspace(), DEFS);
  lastConv = conv;
  // 同じ文が何か所も続くときは、3つ目までを出して、残りは数だけにする (赤い枠は全部に付く)
  const times = new Map<string, number>();
  const rest = () => { for (const [m, n] of times) if (n > 3) log(`  (「${m.length > 30 ? `${m.slice(0, 30)}…` : m}」は、ほかに ${n - 3} か所)`); times.clear(); };
  const show = (blockId: string, sev: string, msg: string) => {
    times.set(msg, (times.get(msg) ?? 0) + 1);
    if (times.get(msg)! <= 3) log(`${sev === "error" ? "エラー" : "警告"}: ${describeBlock(blockId)}: ${msg}`);
    const o = mergedIdToOrig.get(blockId), k = errKey(o?.blockId ?? blockId, o?.spriteId);
    if (sev === "error") errors.set(k, errors.has(k) ? `${errors.get(k)} / ${msg}` : msg);
  };
  conv.diags.forEach((d) => show(d.blockId, d.sev, d.msg));
  rest();
  if (conv.diags.some((d) => d.sev === "error")) {
    renderWorkspace();
    log("コンパイルできません: ブロックにエラーがあります (赤い枠のブロックを直してください)");
    const first = conv.diags.find((d) => d.sev === "error");
    if (first) focusBlock(first.blockId, first.msg, true);
    return false;
  }
  if (!window.api) { log("コンパイルはElectronのアプリでだけ使えます"); return false; }
  const made = { costumes: costumeList().map(({ id, name }) => ({ id, name })), sounds: soundList().map(({ id, name }) => ({ id, name })) };
  const r = await window.api.compileIr(withAssets(conv.text), true);
  if (no !== projectNo) return false; // 待っている間に、別の作品を開いた
  if (r.internal) { log(r.internal); return false; }
  const lineBlock = (line: number | null) => (line !== null ? conv.lineMap[line - 1] : undefined);
  for (const d of r.diags ?? []) {
    const bid = lineBlock(d.line);
    if (bid) show(bid, d.sev, d.msg);
    else log(`${d.sev === "error" ? "エラー" : "警告"}: ${d.msg}`);
  }
  rest();
  if (!r.ok || r.cpp === undefined) {
    renderWorkspace();
    log("コンパイルできません: 型などにエラーがあります");
    const first = r.diags?.find((d) => d.sev === "error");
    const bid = first?.line !== null && first?.line !== undefined ? conv.lineMap[first.line - 1] : undefined;
    if (bid) focusBlock(bid, first?.msg ?? "コンパイルエラー", true);
    return false;
  }
  if (codesEdited() && !window.confirm("codes で編集したコードがあります。ブロックから作り直したコードで書き換えますか?\n(OK: 書き換える / キャンセル: そのまま)")) {
    log("コンパイルを取り消しました (codes の編集内容はそのままです)");
    return false;
  }
  codesGenerated = r.cpp;
  codeFiles = splitCodes(r.cpp);
  codePlaces = placesOf(codeFiles);
  const seen = !!openFile(); // 見ていたファイルがまだあれば、そのまま見せる
  if (!seen) activeCodeTab = "main.cpp";
  putCodes(openFile()!.text, false, seen);
  madeWith = made;
  watchCpp = r.watch; fastCpp = r.fast;
  compiledSnap = snap;
  codeErrors = new Map();
  codeTools.setErrors(errorsHere());
  renderCodesTabs();
  setCodesState();
  renderWorkspace();
  log(`コンパイルしました。codes タブに C++ を出力しました (${codeFiles.length > 1 ? `${codeFiles.length} 個のファイル、` : ""}${codeFiles.reduce((n, f) => n + f.text.split("\n").length, 0)} 行)`);
  return true;
}
$("btnDoCompile").addEventListener("click", () => void doCompile());

function setRunning(v: boolean) {
  running = v;
  $("btnRun").classList.toggle("hidden", v);
  $("btnStop").classList.toggle("hidden", !v);
  $("btnStep").classList.toggle("hidden", v);
  if (!v) canPause = paused = stepping = false;
  renderPause();
  if (!v) showInput(false);
}
// 実行中のプログラムへの入力欄 (std::cin や「1 行入力」のブロックを使っているときだけ出す)
function showInput(on: boolean) {
  $("conIn").classList.toggle("hidden", !on);
  if (on) ($("conInput") as HTMLInputElement).focus();
}
const typedLines: string[] = []; // 前に送った入力 (↑↓ で出す)
let typedAt = 0;
function sendConsoleInput() {
  const inp = $("conInput") as HTMLInputElement;
  if (inp.value && inp.value !== typedLines[typedLines.length - 1]) typedLines.push(inp.value);
  typedAt = typedLines.length;
  log(`> ${inp.value}`);
  void window.api?.sendInput?.(`${inp.value}\n`);
  inp.value = "";
  inp.focus();
}
$("conInput").addEventListener("keydown", (e) => {
  if (e.isComposing || (e.key !== "ArrowUp" && e.key !== "ArrowDown") || !typedLines.length) return;
  e.preventDefault();
  typedAt = clamp(typedAt + (e.key === "ArrowUp" ? -1 : 1), 0, typedLines.length);
  ($("conInput") as HTMLInputElement).value = typedLines[typedAt] ?? "";
});
$("conInput").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) sendConsoleInput(); if (e.key !== "F5") e.stopPropagation(); });
$("conSend").addEventListener("click", sendConsoleInput);
// ブロックが前のコンパイルから変わっていたら作り直す。codes を手で編集しているときは、そのコードを使う
async function prepareCpp(what: string): Promise<boolean> {
  const edited = codesEdited();
  if (edited && compiledSnap !== projectSnap()) log(`codes で編集したコードを${what}します (今のブロックを${what}するには、先に「コンパイル」してください)`);
  return edited || (!!currentCpp().trim() && compiledSnap === projectSnap()) || doCompile();
}
async function runAssets(cpp: string) {
  paint?.flush(); // 描いたばかりの絵を使う
  soundsView.stop();
  // C++ には番号で書いてあるので、作ったときの順番で渡す (手で直したコードは、画像や音を足したり消したりしても、作り直されない)
  const lost: string[] = [];
  const inOrder = <T extends { id: string }>(all: T[], made: { id: string; name: string }[], what: string): [number, T][] => (codesEdited() && made.length ? made : all).flatMap(({ id }, i) => {
    const x = all.find((y) => y.id === id);
    if (!x) lost.push(`${what}「${made[i].name}」`);
    return x ? [[i, x] as [number, T]] : [];
  });
  const out = cpp.includes("RT_COSTUMES") ? inOrder(costumeList(), madeWith.costumes, "画像").map(([i, c]) => ({ path: `c${i}.png`, dataUrl: c.dataUrl })) : [];
  const sounds = cpp.includes("RT_SOUNDS") ? inOrder(soundList(), madeWith.sounds, "音") : [];
  if (lost.length) log(`codes で編集したコードが使う${lost.join("、")}は、もうありません。今のブロックから作り直すには、「コンパイル」してください`);
  for (const [i, s] of sounds) {
    const dataUrl = await wavOf(s);
    if (dataUrl) out.push({ path: `s${i}.wav`, dataUrl });
    else log(`音「${s.name}」を読めませんでした。sounds タブで入れ直してください`);
  }
  return out.length ? out : undefined;
}
// ゲームを、ほかの PC でも遊べるフォルダ・zip・1 個だけの exe に書き出す
const LINUX = /Linux/.test(globalThis.navigator?.platform ?? "");
if (LINUX) $("btnExportExe").classList.add("hidden"); // SDL3 を中に入れられるのは、Windows だけ
const EXPORT_NOTE: Record<ExportAs, [string, string]> = { // [渡し方, 読むファイルの入れ方]
  folder: ["人に渡すときは、フォルダごと渡してください。", "書き出したフォルダに自分で入れてください。"],
  zip: [LINUX ? "もらった人は、zip を全部展開してから、中のゲームを開いてください。" : "もらった人は、zip を全部展開してから、中の exe を開いてください。", "zip には入っていません。「フォルダ」で書き出して、自分で入れてから zip にしてください。"],
  exe: ["この exe だけを渡せば遊べます。", "exe には入っていません。exe と同じフォルダに置いてください。"],
};
let exporting = false;
async function doExport(as: ExportAs) {
  $("compileMenu").classList.add("hidden");
  if (!window.api?.exportGame) { log("書き出しはElectronのアプリでだけ使えます"); return; }
  if (exporting) return;
  exporting = true;
  try {
    if (!(await prepareCpp("書き出し"))) return;
    const cpp = currentCpp();
    log("--- 書き出し中 (場所を選んでから、少し時間がかかります) ---");
    const r = await window.api.exportGame({ cpp, files: srcFiles(), fast: codesEdited() ? undefined : fastCpp, name: stageSet.title || projectName, as, gpuGl: useGpu(), projectDir, assets: await runAssets(cpp) });
    if (r.cancelled) { log("書き出しをやめました"); return; }
    if (!r.ok) { log(`書き出せませんでした:\n${r.log}`); if (r.missing) void openToolsDialog(); return; }
    log(`--- 書き出しました: ${r.dir} ---\n${EXPORT_NOTE[as][0]}${LINUX ? "\nこの PC と同じか、それより新しい Linux で動きます。" : ""}`);
    if (/\brt_(read_text_file|file_exists)\(|\bifstream\b/.test(cpp)) log(r.files?.length ? `読むファイルも入れました: ${r.files.join("、")}\nほかにも読むファイルがあれば、${EXPORT_NOTE[as][1].replace("zip には入っていません。", "")}` : `このプログラムはファイルを読みます。読むファイルは、${EXPORT_NOTE[as][1]}`);
  } finally { exporting = false; }
}
$("btnExportGame").addEventListener("click", () => void doExport("folder"));
$("btnExportZip").addEventListener("click", () => void doExport("zip"));
$("btnExportExe").addEventListener("click", () => void doExport("exe"));
async function doRun(step = false) {
  if (running) return;
  if (!window.api) { log("実行はElectronのアプリでだけ使えます"); return; }
  const my = ++runToken;
  muted = false;
  clearReport(); // 前の実行の値は消す
  setRunning(true); // ビルド中も「停止」を押せるようにする
  if (!(await prepareCpp("実行"))) {
    if (my === runToken) setRunning(false);
    return;
  }
  if (my !== runToken) return; // コンパイル中に「停止」された
  log("--- ビルド中 ---");
  codeErrors = new Map();
  codeTools.setErrors(errorsHere());
  const cpp = currentCpp();
  const assets = await runAssets(cpp);
  if (my !== runToken) return; // 音を直している間に「停止」された
  const t0 = Date.now();
  const opt = step ? "O0" : runOpt(), marked = allMarks().filter((m) => !isDisabled(m.b)), watch = opt === "O0" && (step || marked.length > 0 || editorSettings.watch) && !codesEdited() ? watchCpp : undefined;
  if (opt !== "O0" && currentOpt() === "O0") log("この作品は「いつも速く動かす」がオンなので、最適化しています (右のパネルの「画面」で変えられます)");
  if (step && !watch) log("codes で編集したコードは、1 つずつ動かせません。ふつうに実行します");
  runMap = { lines: lastConv?.lineMap ?? [], orig: new Map(mergedIdToOrig), frames: /rt_next_frame|rt_stage_enable\(/.test(cpp), stops: new Set([...(watch ?? "").matchAll(/RT_(?:AT|HOT|SYNC|COLD)\((?:rt_c\d+, )?(\d+)[,)]/g)].map((m) => Number(m[1]))) };
  if (marked.length && !watch) log(`「ここで止まる」印では止まりません (${codesEdited() ? "codes で編集したコードを動かしているため" : opt === "O0" ? "このプログラムには、止まるための仕掛けを入れられませんでした" : "「確認用 (-O0)」のときだけ使えます"})`);
  else for (const m of marked) if (!markLines([m]).length) log(`「${blockTitle(DEFS[m.b.def])}」に付けた印では止まれません (実行の順番がないブロックです)`);
  const r = await window.api.runBuild({ cpp, files: srcFiles(), head: codesGenerated, watch, fast: opt !== "O0" && !codesEdited() ? fastCpp : undefined, step, marks: watch ? markLines(marked).join() : "", opt, projectDir, turbo: editorSettings.turbo, gpuGl: useGpu(), assets });
  if (my !== runToken) return; // ビルド中に「停止」された (遅れて終わったビルドは、実行しない)
  if (r.cancelled) { setRunning(false); return; }
  if (r.missing) { // プログラムの間違いではないので、エラーの代わりに入れ方を出す
    log(r.log);
    setRunning(false);
    void openToolsDialog();
    return;
  }
  if (!r.ok) {
    const text = inFiles(r.log);
    log(`C++のコンパイルに失敗しました:\n${text}`);
    codeErrors = new Map(codeFiles.map((f) => [f.name, errorLines(text, codeFiles.length > 1 ? f.name : "prog.cpp")] as const).filter(([, m]) => m.size));
    codeTools.setErrors(errorsHere());
    if (codeErrors.size) log("(エラーの行を押すと、codes のその行へ移動します)");
    const source = cppErrorBlock(r.log);
    if (!source && codeErrors.size) { const [file, errs] = [...codeErrors][0], [line, msg] = [...errs][0]; gotoCode(file, line); setStatus(`${codeFiles.length > 1 ? `${file} の ` : ""}${line} 行目のエラー: ${msg}`, true); } // 手で直したコードなど
    if (source) {
      const o = mergedIdToOrig.get(source.id);
      errors.set(errKey(o?.blockId ?? source.id, o?.spriteId), `C++ のエラー: ${source.msg}`);
      renderWorkspace();
      focusBlock(source.id, source.msg, true);
    }
    setRunning(false);
    return;
  }
  if (r.log.trim()) log(r.log);
  canPause = !!r.watch;
  renderPause();
  log(`--- 実行 (ビルド ${((Date.now() - t0) / 1000).toFixed(1)} 秒) ---`);
  showInput(/rt_read_line|rt_input_|rt_cin|std::cin|getline/.test(cpp));
}
$("btnRun").addEventListener("click", () => void doRun());
$("btnStep").addEventListener("click", () => void doRun(true));
$("btnStop").addEventListener("click", () => {
  runToken++; // 進行中の実行(ビルド中を含む)の続きを無効にする
  muted = true;
  setRunning(false);
  clearReport();
  void window.api?.stopRun();
  log("--- 停止しました ---");
});
let muted = false; // 「停止」を押したあとに、遅れて届いた文字は出さない
window.api?.onRunEvent((ev) => {
  if (muted) return;
  if (ev.type === "watch") { const r = readReport(String(ev.data)); if (r) stoppedAt(r); return; }
  if (ev.type === "exit") {
    const code = Number(ev.data);
    clearTimeout(moveTimer);
    log(code === 0 ? "--- 終了 ---" : `--- エラーで終了 (終了コード ${code}) ---`);
    flushLog();
    setRunning(false);
    if (report) { if (report.why !== "error") { stopBlock = null; report = { ...report, why: "live" }; } renderVars(); if (activeTab === "blocks") renderWorkspace(); } // 最後の値は、残しておく
    return;
  }
  // 「GPU for: … (L5)」は、エラーではなく知らせ。行の代わりに、ブロックの名前で出す
  const gpuAt = (row: string) => { const b = lastConv && !codesEdited() ? lastConv.lineMap[Number(row) - 1] : undefined; return b ? ` ― ${describeBlock(b)}` : ""; };
  const text = String(ev.data).replace(/^(GPU for: .*) \(L(\d+)\)$/gm, (_m, s: string, row: string) => s + gpuAt(row));
  logRaw(conOpen && ev.type === "stderr" ? `\n${inFiles(text)}` : ev.type === "stderr" ? inFiles(text) : text);
  if (ev.type === "stderr" && /実行時エラー: .*ファイル.*を開けません/.test(text)) log(projectDir ? `  → 「C:/…」などを付けない名前は、このフォルダから探します: ${projectDir}` : "  → 先にプロジェクトを保存して、読むファイルを同じフォルダに置いてください");
  // 実行時エラーの「(L12)」や「(C++ 34行目)」を、元のブロックに結びつけて、赤い枠で見せる (コードを編集していないときだけ)
  if (ev.type === "stderr" && lastConv && !codesEdited()) {
    const m = /\(L(\d+)\)/.exec(text), c = /\(C\+\+ (\d+)行目\)/.exec(text);
    const row = m ? Number(m[1]) : c ? cppLineToIr(Number(c[1])) : undefined;
    const bid = row ? lastConv.lineMap[row - 1] : undefined;
    if (bid) {
      log(`  → 元のブロック: ${describeBlock(bid)}`);
      const o = mergedIdToOrig.get(bid);
      errors.set(errKey(o?.blockId ?? bid, o?.spriteId), text.split("\n").find((l) => l.includes("実行時エラー"))?.replace(/\s*\((L\d+|C\+\+ \d+行目)\)/, "") ?? "ここで止まりました");
      renderWorkspace();
      focusBlock(bid, "ここで止まりました", true);
    }
  }
});

// ---- 止めて、今の値を見る ----
let watchCpp: string | undefined; // 仕掛けを入れた C++。codes には出さない
let fastCpp: string | undefined; // 裏で速く書きかえた C++ (「速い」「とても速い」と書き出しで使う)。codes には出さない
let runMap: { lines: string[]; orig: typeof mergedIdToOrig; frames: boolean; stops: Set<number> } = { lines: [], orig: new Map(), frames: false, stops: new Set() }; // 動いているプログラムの、行とブロックの対応
const openValues = new Set<string>(); // 中身を開いている変数
let prevValues: Map<string, string> | null = null; // 前に止まったときの値 (変わったところに色を付ける)
let moveTimer: ReturnType<typeof setTimeout> | undefined;
let stepping = false; // 1 ブロック・1 フレーム進めている。変わった値に色を付ける
let liveBox: HTMLElement | null = null, liveCells: { row: HTMLElement; v: HTMLElement }[] = [], liveShape = ""; // 動いている間の値の置き場
let pressing = false; // 値の所を押している。押している間に作り直すと、クリックにならない
function renderPause() {
  $("btnPause").classList.toggle("hidden", !running || !canPause || paused);
  $("dbgBar").classList.toggle("hidden", !paused);
  $("dbgFrame").classList.toggle("hidden", !runMap.frames);
  if (report && paused) $("dbgAt").textContent = `${report.why === "mark" ? "⏸ 印の所で停止中" : "⏸ 停止中"}${runMap.frames ? ` (${report.frame} フレーム目)` : ""}`;
}
function clearReport() {
  clearTimeout(moveTimer);
  if (!report && !stopBlock) return;
  report = stopBlock = null;
  prevValues = null;
  renderVars();
  if (activeTab === "blocks") renderWorkspace();
}
// 止まっていたのが、また動き出した。値は出したままで、これからは動きに合わせて変わる
function resumed() {
  clearTimeout(moveTimer);
  paused = false;
  stopBlock = null;
  if (report) report = { ...report, why: "live" };
  renderPause();
  renderVars();
  if (activeTab === "blocks") renderWorkspace();
}
// プログラムから、値が届いた
function stoppedAt(r: Report) {
  if (!running) return;
  if (r.why === "live") {
    if (paused) return;
    report = r;
    if (!liveBox) renderVars(); else if (!pressing) fillLive();
    refreshTip();
    return;
  }
  clearTimeout(moveTimer);
  if (r.why === "go") { stepping = false; resumed(); return; }
  const first = !paused && r.why !== "error";
  paused = r.why !== "error";
  prevValues = report && stepping ? valuesOf(report) : null;
  stepping = false;
  report = r;
  stopBlock = blockAt(r.at);
  if (stopBlock && !sprites.some((s) => s.id === stopBlock!.sprite)) stopBlock = null;
  if (stopBlock && stopBlock.sprite !== activeSpriteId) switchSprite(stopBlock.sprite);
  if (first && activeTab !== "blocks") openTab("blocks");
  if (first && r.why === "mark") void window.api?.bringFront?.();
  renderPause();
  renderVars();
  if (activeTab !== "blocks") return;
  renderWorkspace();
  const h = stopBlock && nearestHit(wsHits, stopBlock.block), v = viewAt(), w = $("work");
  if (h && (h.x < v.x + 30 / zoom || h.y < v.y + 50 / zoom || h.x + Math.min(h.w, 200) > v.x + w.clientWidth / zoom || h.y + Math.min(h.h, 60) > v.y + w.clientHeight / zoom)) placeView({ x: h.x - w.clientWidth / 3 / zoom, y: h.y - w.clientHeight / 3 / zoom }); // 見えないときだけ動かす
}
// 動いているプログラムの行 ("L12") の、元のブロック
function blockAt(at: string): { sprite: string; block: string } | null {
  const bid = runMap.lines[Number(/^L(\d+)$/.exec(at)?.[1]) - 1], o = bid ? runMap.orig.get(bid) : undefined;
  return bid ? { sprite: o?.spriteId ?? activeSpriteId, block: o?.blockId ?? bid } : null;
}
// 外側から、そのブロックまでの並び
function pathTo(list: Blk[], id: string): string[] | null {
  for (const b of list) {
    if (b.id === id) return [b.id];
    for (const l of [...Object.values(b.bodies ?? {}), ...Object.values(b.args).map((a) => (a && "blk" in a ? [a.blk] : []))]) { const p = pathTo(l, id); if (p) return [b.id, ...p]; }
  }
  return null;
}
// 折りたたまれて見えないときは、それを囲んでいる、見えるブロックにする
function nearestHit(hits: Hit[], id: string): Hit | undefined {
  const s = findBlock(ws, id)?.script;
  for (const x of [...(s ? pathTo(s.blocks, id) ?? [] : [])].reverse().concat(s?.blocks[0]?.id ?? [])) { const h = hits.find((q) => q.id === x && q.kind === "block"); if (h) return h; }
  return undefined;
}
function command(c: "p" | "c" | "s" | "f") {
  if (!running || !canPause || (c === "p") === paused) return;
  void window.api?.runCommand?.(c);
  stepping = c === "s" || c === "f";
  if (c === "p") { setStatus("次のブロックで止まります。入力を待っている間は、止まれません"); return; }
  clearTimeout(moveTimer);
  if (c === "c") resumed();
  else { // すぐ次で止まるはずなので、値は出したままにする
    paused = true;
    moveTimer = setTimeout(resumed, 600);
  }
}
function renderValues(el: HTMLElement) {
  const head = document.createElement("div");
  head.className = "panelTitle";
  head.textContent = report!.why === "error" ? "エラーで止まったときの値" : running ? "今の値" : "終わったときの値";
  el.append(head);
  if (!running || report!.why === "error") {
    const b = document.createElement("button");
    b.className = "btnLike dvClose";
    b.textContent = "閉じる";
    b.addEventListener("click", clearReport);
    el.append(b);
  }
  valueRows(el, groupsOf(report!, openValues, paused ? prevValues : null));
}
// 動いている間の値。0.1 秒ごとに届くので、並びが同じなら、値の文字だけを書きかえる
function renderLive(el: HTMLElement) {
  liveBox = document.createElement("div");
  liveBox.className = "dvLive";
  liveBox.addEventListener("pointerdown", () => { pressing = true; });
  el.append(liveBox);
  liveShape = "";
  fillLive();
}
window.addEventListener("pointerup", () => { pressing = false; }, true);
window.addEventListener("pointercancel", () => { pressing = false; }, true);
function fillLive() {
  const groups = groupsOf(report!, openValues, null), rows = groups.flatMap((g) => g.rows);
  const shape = JSON.stringify([running, groups.map((g) => [g.title, g.rows.map((r) => [r.path, r.open, r.type])])]);
  if (shape === liveShape) {
    rows.forEach((r, i) => { const { row, v } = liveCells[i]; if (v.textContent !== r.value) { v.textContent = r.value; row.title = `${r.name}${r.value ? ` = ${r.value}` : ""}`; } });
    return;
  }
  liveShape = shape;
  liveBox!.textContent = "";
  renderValues(liveBox!);
}
function valueRows(el: HTMLElement, groups: Group[]) {
  liveCells = [];
  if (!groups.length) { const n = document.createElement("div"); n.className = "note"; n.textContent = "(ここから見える変数は、まだありません)"; el.append(n); }
  for (const g of groups) {
    const t = document.createElement("div");
    t.className = "dvHead";
    t.textContent = g.title;
    el.append(t);
    for (const r of g.rows) {
      const row = document.createElement("div"), n = document.createElement("span"), v = document.createElement("span"), ty = document.createElement("span");
      row.className = "var dv";
      row.style.paddingLeft = `${8 + r.depth * 14}px`;
      n.className = "dvName";
      n.textContent = `${r.open === undefined ? "" : r.open ? "▾ " : "▸ "}${r.name}`;
      v.className = "dvValue" + (r.changed ? " changed" : "");
      v.textContent = r.value || (r.changed ? "変わった" : "");
      ty.className = "t";
      ty.textContent = r.type;
      ty.style.color = typeColor(theme, r.type);
      row.title = `${r.name}${r.value ? ` = ${r.value}` : ""}`;
      row.append(n, v, ty);
      liveCells.push({ row, v });
      if (r.open !== undefined) row.addEventListener("click", () => { if (openValues.has(r.path)) openValues.delete(r.path); else openValues.add(r.path); renderVars(); });
      el.append(row);
    }
  }
}
// ---- 「ここで止まる」印 ----
interface Mark { sprite: string; b: Blk }
function allMarks(): Mark[] {
  syncActiveSpriteWs();
  const out: Mark[] = [];
  for (const s of sprites) for (const x of s.ws.scripts) eachBlock(x.blocks, (b) => { if (isMarked(b)) out.push({ sprite: s.id, b }); });
  return out;
}
// 印の付いたブロックが、動いているプログラムの何行目か (止まれる行だけ)
function markLines(marks: Mark[]): number[] {
  const on = new Set(marks.map((m) => `${m.sprite}/${m.b.id}`));
  return runMap.lines.flatMap((id, i) => { const o = runMap.orig.get(id); return o && on.has(`${o.spriteId}/${o.blockId}`) && runMap.stops.has(i + 1) ? [i + 1] : []; });
}
// 動いている間に付けても、すぐ効く
const sendMarks = () => { if (running && canPause) void window.api?.runCommand?.(`b${markLines(allMarks().filter((m) => !isDisabled(m.b))).join()}\n`); };
const NO_MARK = new Set(["cpp_comment", "label_def"]);
function canMark(loc: NonNullable<ReturnType<typeof findBlock>>): boolean {
  if (loc.kind !== "stack") return false;
  const b = loc.list[loc.index], d = DEFS[b.def];
  return !!d && d.shape !== "hat" && !d.plate && !NO_MARK.has(b.def) && !isGlobalScript(loc.script.blocks);
}
function toggleMark(id: string) {
  const loc = findBlock(ws, id);
  if (!loc) return;
  if (!canMark(loc)) { setStatus("このブロックには「ここで止まる」印を付けられません (上から順に実行されるブロックに付けてください)"); return; }
  const b = (loc as { list: Blk[]; index: number }).list[(loc as { index: number }).index], on = !isMarked(b);
  setMarked(b, on);
  commit();
  sendMarks();
  setStatus(!on ? "印を外しました" : running && !canPause ? "印を付けました。次の実行から効きます" : "印を付けました。動かすと、このブロックの前で止まります");
}
function clearMarks() {
  for (const m of allMarks()) setMarked(m.b, false);
  commit();
  sendMarks();
  setStatus("「ここで止まる」印を全部外しました (ほかのスプライトの分も)");
}
$("btnPause").addEventListener("click", () => command("p"));
$("dbgGo").addEventListener("click", () => command("c"));
$("dbgFrame").addEventListener("click", () => command("f"));
$("dbgBlock").addEventListener("click", () => command("s"));

// ---- バックパック (よく使うブロックの塊をしまっておく。別のプロジェクトでも使える) ----
interface Packed { name: string; blocks: Blk[] }
const BP_KEY = "blocklab.backpack";
let packed: Packed[] = (() => { try { const v = JSON.parse(localStorage.getItem(BP_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } })();
function savePack() { try { localStorage.setItem(BP_KEY, JSON.stringify(packed)); } catch { setStatus("バックパックを保存できませんでした (大きすぎます)", true); } }
function addToBackpack(from: Blk[]) {
  const blocks = JSON.parse(JSON.stringify(from)) as Blk[];
  if (!blocks.length) return;
  packed.push({ name: `${blockTitle(DEFS[blocks[0].def])}${blocks.length > 1 ? ` など ${blocks.length} 個` : ""}`, blocks });
  savePack();
  renderBackpack();
  $("backpack").classList.add("open");
  setStatus("バックパックに入れました。ドラッグすると、置き場に出せます");
}
function renderBackpack() {
  const body = $("bpBody");
  body.textContent = "";
  $("bpBar").textContent = `△ バックパック (${packed.length}) ― ブロックをここへドラッグすると、しまえます。クリックで開閉`;
  if (!packed.length) { const n = document.createElement("div"); n.className = "note"; n.textContent = "ブロックをここへドラッグするか、右クリックの「バックパックに入れる」で、写しをしまえます。別のプロジェクトでも使えます。"; body.append(n); return; }
  packed.forEach((pk, i) => {
    const card = document.createElement("div");
    card.className = "bpCard";
    const usable = projectFromJson(JSON.stringify({ version: 1, nextId: 1, scripts: [{ id: "s1", x: 0, y: 0, blocks: pk.blocks }] }), DEFS).ws.scripts[0]?.blocks;
    const pic = document.createElement("div");
    pic.className = "bpPic";
    if (usable) { const sc = layoutScripts(ctx(), [{ id: "bp", x: 4, y: 4, blocks: usable }]); sc.w -= 30; sc.h -= 50; pic.innerHTML = toSvg(sc, FONT); }
    pic.title = "ドラッグで好きな所に出す (クリックなら、置き場の左上に出す)";
    pic.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !usable) return;
      e.preventDefault();
      const r = pic.getBoundingClientRect(), x = e.clientX - r.left - 4, y = e.clientY - r.top - 4; // 4: 絵の余白
      pending = { source: "pack", pack: usable, hit: { id: "", kind: "block", x: 0, y: 0, w: 0, h: 0 }, sx: e.clientX, sy: e.clientY, grab: { x, y } };
    });
    const del = document.createElement("button");
    del.textContent = "×";
    del.title = `「${pk.name}」をバックパックから消す`;
    del.addEventListener("click", () => {
      const [x] = packed.splice(i, 1);
      savePack();
      renderBackpack();
      discarded("pack", "バックパックのブロック", () => { packed.splice(Math.min(i, packed.length), 0, x); savePack(); renderBackpack(); });
    });
    card.append(pic, del);
    body.append(card);
  });
}
$("bpBar").addEventListener("click", () => { $("backpack").classList.toggle("open"); renderBackpack(); });

// ---- 保存・読み込み ----
interface Media { add: Record<string, string>; keep: string[] }
// media があれば、大きい画像や音の中身は、印に置きかえて media に入れる
const projectText = (mark?: (data: string) => string) => {
  syncActiveSpriteWs();
  paint?.flush();
  const light = <T,>(list: T[]): T[] => (mark && list.length ? JSON.parse(JSON.stringify(list, (_k, v) => (typeof v === "string" && v.length > 5000 && v.startsWith("data:") ? mark(v) : v))) : list);
  return JSON.stringify({
    version: 2,
    activeSpriteId,
    stage: stageSet,
    sprites: sprites.map((sp) => ({ id: sp.id, name: sp.name, ws: { nextId: sp.ws.nextId, scripts: sp.ws.scripts, notes: notesOf(sp.ws) }, costumes: light(sp.costumes), sounds: light(sp.sounds) })),
  }, null, 1);
};
// 変更のたびに呼ぶ。少し待ってから、自動保存とエラーの確認をまとめて行う
let dirty = false, changeTimer: ReturnType<typeof setTimeout> | undefined;
function setDirty(v: boolean) {
  dirty = v;
  $("projName").textContent = `project: ${projectName}${v ? " ●" : ""}`;
  document.title = `${v ? "● " : ""}${projectName} - CLatch`;
  $("projName").title = v ? "まだファイルに保存していない変更があります (Ctrl+S で保存)" : "保存済み";
}
function changed() {
  fresh = 0;
  setDirty(true);
  clearTimeout(changeTimer);
  changeTimer = setTimeout(settle, 500);
}
function settle() {
  if (drag) { changeTimer = setTimeout(settle, 500); return; } // つかんでいるブロックは置き場から抜けているので、置くまで待つ
  autosave();
  void checkProblems();
}
// 画像や音は大きいので、変わったものだけを main.cjs へ送る (毎回全部を文字にすると、その間、画面が固まる)
const MARK = `@@${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}:`;
let sentMedia = new Map<string, string>(), mediaNo = 0; // 中身 -> 印
async function autosave(retry = true) {
  const add: Record<string, string> = {}, now = new Map<string, string>();
  const mark = !window.api?.autosave ? undefined : (data: string) => {
    let m = sentMedia.get(data) ?? now.get(data);
    if (!m && /["\\\n]/.test(data)) return data; // そのまま文字列の中に入れられないもの
    if (!m) add[m = `${MARK}${mediaNo++}@@`] = data;
    now.set(data, m);
    return m;
  };
  // codes で手で直した C++ は、作品のファイルには入らないので、続きから始められるように、ここに入れておく
  const codes = codesEdited() ? { cpp: currentCpp(), made: codesGenerated, with: madeWith, ...(codeFiles.length > 1 ? { files: codeFiles } : {}) } : undefined;
  const text = JSON.stringify({ name: projectName, path: projectPath, dir: projectDir, project: projectText(mark), codes });
  if (window.api?.autosave) { sentMedia = now; await window.api.autosave(text, { add, keep: [...now.values()] }).catch(async () => { sentMedia = new Map(); if (retry) await autosave(false); }); } // 失敗したら、1 回だけ、全部を送り直す
  else try { localStorage.setItem("blocklab.autosave", text); } catch { /* 入りきらなければ、自動保存はしない */ }
}

// 窓を閉じる前に、打っている途中の欄も入れて、自動保存する
window.api?.onClosing?.(async () => {
  try { if (drag) cancelDrag(); closeEditor?.(); await autosave(); } finally { void window.api?.readyToClose?.(); }
});

// ---- エラーの確認 (コンパイルしなくても、右上に数が出る) ----
interface Problem { id?: string; msg: string; sev: "error" | "warning" }
let problems: Problem[] = [];
let checkToken = 0;
async function checkProblems() {
  const my = ++checkToken;
  const saved = mergedIdToOrig; // 最後のコンパイルの対応表は残しておく
  const conv = convertWorkspace(buildMergedWorkspace(), DEFS);
  const idMap = mergedIdToOrig;
  mergedIdToOrig = saved;
  const list: Problem[] = conv.diags.map((d) => ({ id: d.blockId, msg: d.msg, sev: d.sev }));
  if (!list.some((d) => d.sev === "error") && window.api && conv.text) {
    const r = await window.api.compileIr(withAssets(conv.text));
    for (const d of r.diags ?? []) list.push({ id: d.line !== null ? conv.lineMap[d.line - 1] : undefined, msg: d.msg, sev: d.sev });
    if (r.cpp && my === checkToken && !running) void window.api.warmBuild?.({ cpp: r.cpp, watch: runOpt() === "O0" && editorSettings.watch, opt: runOpt(), gpuGl: useGpu() });
  }
  if (my !== checkToken) return;
  problems = list;
  problemMap = idMap;
  const e = list.filter((d) => d.sev === "error").length, w = list.length - e;
  const btn = $("btnProblems");
  btn.textContent = e ? `エラー ${e}` : w ? `注意 ${w}` : "エラーなし";
  btn.className = e ? "bad" : w ? "warn" : "good";
}
let problemMap = new Map<string, { spriteId: string; blockId: string }>();
$("btnProblems").addEventListener("click", (e) => {
  const r = $("btnProblems").getBoundingClientRect();
  (e as Event).stopPropagation();
  openMenu(r.left, r.bottom + 4, !problems.length ? [{ title: "エラーは見つかっていません" }] : problems.slice(0, 30).map((p): MenuItem => [`${p.sev === "error" ? "✕" : "⚠"} ${p.msg}`, () => { if (p.id) { mergedIdToOrig = problemMap; focusBlock(p.id, p.msg); } }]));
});

async function saveProject(saveAs = false) {
  if (!window.api) { setStatus("保存はElectronのアプリでだけ使えます"); return; }
  closeEditor?.();
  const text = projectText();
  let r: { ok: boolean; path?: string };
  try { r = await window.api.saveProject(text, projectName, saveAs); } catch (e) {
    const why = String((e as Error)?.message ?? e);
    setStatus(`保存できませんでした: ${/EPERM|EACCES|EROFS/.test(why) ? "このファイルには書けません (読み取り専用か、ほかのアプリが使っています)" : /ENOSPC/.test(why) ? "空き容量がありません" : /ENOENT/.test(why) ? "保存先のフォルダが見つかりません" : why.replace(/^.*?Error: /, "")}。Ctrl+Shift+S で、別の場所に保存できます`, true);
    return;
  }
  if (!r.ok) return;
  setPath(r.path);
  projectName = nameOf(r.path);
  setDirty(projectText() !== text); // 書いている間に変えた分は、まだ保存していない
  autosave();
  setStatus(`保存しました: ${r.path}`);
}
const dirOf = (path?: string) => path?.replace(/[\\/][^\\/]*$/, "");
// dir: 実行中のプログラムが、ファイルを探すフォルダ。サンプルは、保存先がなくても、サンプルのフォルダから探す
const setPath = (path?: string, dir = dirOf(path)) => { projectPath = path; projectDir = dir; };
const nameOf = (path?: string) => (path ?? "").split(/[\\/]/).pop()?.replace(/\.(clatch|blocklab)\.json$|\.json$/, "") || "名称未設定";
async function newProject() {
  const lost = unsaved();
  if (lost && !window.confirm(`今のプロジェクトを閉じて、新しく作りますか?\n${lost}は消えます。`)) return;
  await window.api?.newProject?.();
  openProjectText(JSON.stringify({ version: 1, nextId: 1, scripts: [] }));
  projectName = "名称未設定";
  setPath();
  setDirty(false);
  autosave();
  setStatus("新しいプロジェクトです");
}
const hasWork = (w: Workspace) => w.scripts.length > 0 || !!w.notes?.length;
const hasAny = () => sprites.some((s) => hasWork(s.ws) || s.costumes.length > 0 || s.sounds.length > 0); // ブロックがなくても、絵や音があれば作品
// 閉じると消えるもの。codes で直した C++ は、作品のファイルに入らない
const unsaved = () => [...(dirty && hasAny() ? ["保存していない変更"] : []), ...(codesEdited() ? ["codes で直した C++ (作品のファイルには入りません)"] : [])].join("と、");
const mayLeave = () => { const lost = unsaved(); return !lost || window.confirm(`${lost}があります。別のプロジェクトを開きますか?`); };
async function loadProject() {
  if (!window.api) { setStatus("読み込みはElectronのアプリでだけ使えます"); return; }
  if (!mayLeave()) return;
  const r = await window.api.loadProject();
  if (!r.ok || r.text === undefined) return;
  const bad = unreadable(r.text);
  if (bad) { setStatus(`「${nameOf(r.path)}」を開けません: ${bad}`, true); return; }
  await window.api.openedProject?.();
  opened(r.text, r.path);
}
// 最近使ったファイルと、サンプル
async function openRecentMenu() {
  if (!window.api?.listProjects) { setStatus("読み込みはElectronのアプリでだけ使えます"); return; }
  const { recent, samples } = await window.api.listProjects();
  const item = (f: ProjectFile, sample: boolean): MenuItem => [sample ? f.name : `${f.name}  (${f.path.replace(/[\\/][^\\/]*$/, "")})`, async () => {
    if (!mayLeave()) return;
    const r = await window.api!.openProject!(f.path);
    if (!r.ok || r.text === undefined) { setStatus(`「${f.name}」を開けませんでした (動かしたか、消したファイルかもしれません)`, true); return; }
    const bad = unreadable(r.text);
    if (bad) { setStatus(`「${f.name}」を開けません: ${bad}`, true); return; }
    await window.api!.openedProject?.();
    opened(r.text, r.path, f.name, dirOf(f.path));
    if (sample) setStatus(`サンプル「${f.name}」を開きました。保存するときは、新しいファイルになります`);
  }];
  const b = $("btnRecent").getBoundingClientRect();
  openMenu(b.left, b.bottom + 4, [{ title: recent.length ? "最近使ったファイル" : "最近使ったファイルは、まだありません" }, ...recent.map((f) => item(f, false)), "-", { title: "サンプル" }, ...samples.map((f) => item(f, true)), "-", ["ほかの作品からスプライトを持ってくる…", () => void bringSprites()]]);
}
$("btnRecent").addEventListener("click", () => void openRecentMenu());
// ファイルを窓に落として開く。何もしないと、窓の中身がそのファイルに変わってしまう
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  const files = [...(e.dataTransfer?.files ?? [])], sounds = files.filter(isSoundFile), images = files.filter((f) => f.type?.startsWith("image/"));
  if (images.length) { openTab("costumes"); addImages(images); }
  if (sounds.length) { openTab("sounds"); void addSounds(sounds); }
  if (images.length || sounds.length) return;
  if (files[0]) void openDropped(files[0]);
});
// 作品として開けないなら、その理由。空の作品として開くと、次の保存で元のファイルを消してしまうので、開く前に確かめる
function unreadable(text: string): string {
  let v: any;
  try { v = JSON.parse(text); } catch { return text.trim() ? "ファイルが途中で切れているか、壊れています" : "ファイルが空です"; }
  if (typeof v?.version === "number" && v.version > 2) return "もっと新しい CLatch で作った作品です";
  return (Array.isArray(v?.sprites) && v.sprites.length > 0) || Array.isArray(v?.scripts) ? "" : "CLatch のプロジェクトではありません";
}
async function openDropped(f: File) {
  if (!/\.json$/i.test(f.name)) { setStatus(`「${f.name}」は開けません (作品の .clatch.json か、画像か、音のファイルを落としてください)`); return; }
  const text = await f.text();
  const bad = unreadable(text);
  if (bad) { setStatus(`「${f.name}」を開けません: ${bad}`, true); return; }
  if (!mayLeave()) return;
  await window.api?.newProject?.(); // 前のファイルに上書きしないように、保存先を忘れる
  opened(text, undefined, nameOf(f.name));
}
// 読んだプロジェクトを出す。path がないときは、保存するときに場所を聞く
function opened(text: string, path?: string, name = nameOf(path), dir = dirOf(path)) {
  const problems = openProjectText(text);
  showNear();
  setPath(path, dir);
  projectName = name;
  setDirty(false);
  autosave();
  setStatus(problems.length ? `読み込みました (注意: ${problems.join(" / ")})` : `読み込みました (${sprites.length}スプライト)`, problems.length > 0);
}
// プロジェクトの文字を開く。読めなかった部分の説明を返す
// 保存してある文字から、スプライトを読む。v2 でなければ null
function readSprites(raw: any, problems: string[]): SpriteItem[] | null {
  if (raw?.version !== 2 || !Array.isArray(raw.sprites) || !raw.sprites.length) return null;
  const out: SpriteItem[] = [];
  for (const sp of raw.sprites) {
    const res = projectFromJson(JSON.stringify({ version: 1, nextId: sp.ws?.nextId ?? 1, scripts: sp.ws?.scripts ?? [], notes: sp.ws?.notes }), DEFS);
    problems.push(...res.problems);
    out.push({
      id: String(sp.id || "stage"),
      name: String(sp.name || "Sprite"),
      ws: res.ws,
      costumes: (Array.isArray(sp.costumes) ? sp.costumes : []).map((c: CostumeItem): CostumeItem => ({ ...c, ...(c?.hits ? { hits: readHits(c.hits) } : {}), ...(c?.pic ? { pic: readPicture(c.pic) } : {}) })),
      sounds: (Array.isArray(sp.sounds) ? sp.sounds : []).filter((s: any) => typeof s?.name === "string" && typeof s?.dataUrl === "string" && s.dataUrl.startsWith("data:")).map((s: any): SoundItem => ({ id: String(s.id || newSoundId()), name: s.name, dataUrl: s.dataUrl, ...(readOps(s.edits).length ? { edits: readOps(s.edits) } : {}) })),
    });
  }
  return out;
}
function openProjectText(text: string): string[] {
  pending = null;
  if (drag) cancelDrag();
  closeEditor?.();
  const problems: string[] = [];
  let loadedV2 = false;
  try {
    const raw = JSON.parse(text), nextSprites = readSprites(raw, problems);
    if (nextSprites) {
      sprites = nextSprites;
      stageSet = readStage(raw.stage);
      activeSpriteId = sprites.some((x) => x.id === raw.activeSpriteId) ? raw.activeSpriteId : sprites[0].id;
      ws = currentSprite().ws;
      loadedV2 = true;
    }
  } catch { /* fall through to v1 */ }
  if (!loadedV2) {
    const res = projectFromJson(text, DEFS);
    problems.push(...res.problems);
    sprites = [{ id: "stage", name: "ステージ", ws: res.ws, costumes: [], sounds: [] }];
    activeSpriteId = "stage";
    ws = res.ws;
    stageSet = defaultStage();
  }
  renderStageButton();
  history = [snapshot()];
  future = [];
  histories.clear();
  projectNo++;
  errors = new Map();
  lastPickedBlockId = null;
  lastConv = null;
  compiledSnap = "";
  // 前の作品の C++ を残さない (残っていると「実行」で前の作品が動く)
  activeCodeTab = "main.cpp";
  putCodes("");
  codesGenerated = "";
  codeFiles = blankFiles();
  codePlaces = new Map();
  watchCpp = fastCpp = undefined;
  spriteFiles = new Map();
  codeErrors = new Map();
  codeTools.setErrors(new Map());
  setCodesState();
  renderSprites();
  renderCostumes();
  if (activeTab === "sounds") renderSounds(); // 前の作品の音を残さない
  gone = gone.filter((g) => g.kind === "pack"); // 前の作品のものは、戻せないようにする
  renderGone();
  renderCodesTabs();
  renderAll();
  changed();
  return problems;
}
// ---- ほかの作品から、スプライトを持ってくる ----
async function bringSprites() {
  if (!window.api?.peekProject) { setStatus("読み込みはElectronのアプリでだけ使えます"); return; }
  const f = await window.api.peekProject();
  if (!f.ok || f.text === undefined) return;
  const from = nameOf(f.path), problems: string[] = [];
  let list: SpriteItem[] | null = null;
  try {
    list = readSprites(JSON.parse(f.text), problems);
    if (!list) { const old = projectFromJson(f.text, DEFS); if (!old.problems.length || hasWork(old.ws)) list = [{ id: "stage", name: "ステージ", ws: old.ws, costumes: [], sounds: [] }]; }
  } catch { /* 下で知らせる */ }
  list = (list ?? []).filter((s) => hasWork(s.ws) || s.costumes.length || s.sounds.length);
  if (!list.length) { setStatus(`「${from}」には、持ってこられるスプライトがありません`, true); return; }
  syncActiveSpriteWs();
  const twins = list.map((s) => sprites.some((x) => sameSprite(x, s)));
  const pick = await askSprites(from, list, twins);
  if (!pick) return;
  const add = list.filter((_, i) => pick.on[i]);
  add.forEach((s, i) => {
    s.id = `sprite_${Date.now()}_${sprites.length + i}`;
    s.costumes.forEach((c) => { c.id = newCostumeId(); });
    s.sounds.forEach((x) => { x.id = newSoundId(); });
  });
  const note = mergeParts(sprites, add, pick.share);
  const real = add.filter((s) => hasWork(s.ws) || s.costumes.length || s.sounds.length);
  for (const s of real) { s.name = uniqueName(s.name === "ステージ" ? `${from} のステージ` : s.name, sprites.map((x) => x.name)); sprites.push(s); }
  if (!real.length) { setStatus(`「${from}」のものは、全部この作品にもう入っています`, true); return; }
  switchSprite(real[0].id);
  renderSprites();
  renderCostumes();
  if (activeTab === "sounds") renderSounds();
  renderCodesTabs();
  changed();
  log([`--- 「${from}」から、スプライトを ${real.length} 個持ってきました: ${real.map((s) => s.name).join("、")} ---`,
    note.main && `main() は 1 つだけなので、持ってきたほうは「${note.main}」という関数にしました。main() の中に、${note.main}() を呼び出すブロック (「関数」の所に並んでいます) を置くと動きます`,
    note.renamed.length && `名前がぶつかったので、持ってきたほうを変えました: ${note.renamed.map(([a, b]) => `${a} → ${b}`).join("、")}`,
    note.shared.length && `中身が同じだったので、1 つにまとめました: ${note.shared.join("、")}`,
    problems.length && `注意: ${problems.join(" / ")}`].filter(Boolean).join("\n"));
  setStatus(`スプライトを ${real.length} 個持ってきました${note.renamed.length || note.main ? "。変えた名前は、コンソールに書いてあります" : ""}`);
}
function askSprites(from: string, list: SpriteItem[], twins: boolean[]): Promise<{ on: boolean[]; share: boolean } | null> {
  return new Promise((resolve) => {
    const dlg = $("askDlg"), box = document.createElement("div"), h3 = document.createElement("h3"), btns = document.createElement("div");
    dlg.textContent = "";
    dlg.classList.remove("hidden");
    box.className = "dlg small";
    h3.textContent = `「${from}」から持ってくるスプライト`;
    box.append(h3);
    const check = (text: string, on: boolean, note = "") => {
      const l = document.createElement("label"), c = document.createElement("input"), s = document.createElement("span"), n = document.createElement("span");
      l.className = "bring";
      c.type = "checkbox";
      c.checked = on;
      s.textContent = text;
      n.className = "note";
      n.textContent = note;
      l.append(c, s, n);
      box.append(l);
      return c;
    };
    const count = (s: SpriteItem) => { let n = 0; for (const x of s.ws.scripts) eachBlock(x.blocks, () => { n++; }); return n; };
    const marks = list.map((s, i) => check(s.name, !twins[i], [`ブロック ${count(s)}`, s.costumes.length && `画像 ${s.costumes.length}`, s.sounds.length && `音 ${s.sounds.length}`, twins[i] && "今の作品と同じ"].filter(Boolean).join("・")));
    const hr = document.createElement("p");
    hr.className = "note";
    hr.textContent = "同じ名前のものがあれば、持ってくるほうの名前を変えます。中身も同じ関数・型・画像などは、1 つにまとめます。";
    box.append(hr);
    const share = check("同じグローバル変数もまとめる", twins.some(Boolean), "作品を分けて作っていたとき");
    btns.className = "btns";
    const end = (v: { on: boolean[]; share: boolean } | null) => { dlg.classList.add("hidden"); dlg.textContent = ""; resolve(v); };
    const mk = (label: string, run: () => void, primary = false) => { const b = document.createElement("button"); b.textContent = label; if (primary) b.className = "primary"; b.addEventListener("click", run); btns.append(b); return b; };
    mk("やめる", () => end(null));
    const go = mk("持ってくる", () => { const on = marks.map((m) => m.checked); if (on.some(Boolean)) end({ on, share: share.checked }); }, true);
    box.addEventListener("change", () => { go.disabled = !marks.some((m) => m.checked); });
    go.disabled = !marks.some((m) => m.checked);
    box.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") end(null); });
    box.append(btns);
    dlg.append(box);
    go.focus();
  });
}
$("btnNew").addEventListener("click", () => void newProject());
$("btnSave").addEventListener("click", () => void saveProject());
$("miSaveAs").addEventListener("click", () => { $("optionMenu").classList.add("hidden"); void saveProject(true); });
$("btnLoad").addEventListener("click", loadProject);

// ---- 色の設定 ----
function openThemeDialog() {
  $("optionMenu").classList.add("hidden");
  const dlg = $("themeDlg");
  dlg.textContent = "";
  dlg.classList.remove("hidden");
  const box = document.createElement("div");
  box.className = "dlg";
  const h3 = document.createElement("h3");
  h3.textContent = "色の設定";
  box.append(h3);
  const colorRow = (label: string, get: () => string, set: (v: string) => void) => {
    const row = document.createElement("div");
    row.className = "row";
    const l = document.createElement("span");
    l.textContent = label;
    const inp = document.createElement("input");
    inp.type = "color";
    inp.value = get();
    inp.addEventListener("input", () => { set(inp.value); saveTheme(); renderAll(); });
    row.append(l, inp);
    return row;
  };
  const group = (title: string, rows: HTMLElement[]) => {
    const h = document.createElement("h4");
    h.textContent = title;
    const g = document.createElement("div");
    g.className = "grid";
    g.append(...rows);
    box.append(h, g);
  };
  group("ブロックの種類", CATS.map((c) => colorRow(CAT_JP[c], () => theme.cats[c], (v) => { theme.cats[c] = v; })));
  group("型", TYPE_KEYS.map((t) => colorRow(t, () => theme.types[t], (v) => { theme.types[t] = v; })));
  group("置き場", [colorRow("背景", () => theme.background, (v) => { theme.background = v; })]);
  const h4 = document.createElement("h4");
  h4.textContent = "設定ファイル (コピーして人に渡せます / 貼り付けて読み込めます)";
  const ta = document.createElement("textarea");
  ta.value = serializeTheme(theme);
  const btns = document.createElement("div");
  btns.className = "btns";
  const mk = (label: string, fn: () => void, primary = false) => {
    const b = document.createElement("button");
    b.textContent = label;
    if (primary) b.className = "primary";
    b.addEventListener("click", fn);
    return b;
  };
  btns.append(
    mk("標準に戻す", () => { theme = JSON.parse(JSON.stringify(DEFAULT_THEME)) as Theme; saveTheme(); renderAll(); openThemeDialog(); }),
    mk("貼り付けた設定を読み込む", () => {
      const r = parseTheme(ta.value);
      theme = r.theme;
      saveTheme();
      renderAll();
      openThemeDialog();
      if (r.problems.length) setStatus(`テーマ: ${r.problems.join(" / ")}`, true);
    }),
    mk("閉じる", () => dlg.classList.add("hidden"), true),
  );
  box.append(h4, ta, btns);
  dlg.append(box);
}
$("miTheme").addEventListener("click", openThemeDialog);
function applyDark() {
  document.documentElement.classList.toggle("dark", dark);
  $("btnDark").textContent = dark ? "☀" : "☾";
  $("btnDark").title = dark ? "明るい画面にする" : "暗い画面にする";
}
applyDark();
$("btnDark").addEventListener("click", () => {
  dark = !dark;
  try { localStorage.setItem(DARK_KEY, dark ? "1" : "0"); } catch { /* 覚えられなくても動く */ }
  applyDark();
  renderAll();
  renderBackpack();
});
$("themeDlg").addEventListener("pointerdown", (e) => { if (e.target === $("themeDlg")) $("themeDlg").classList.add("hidden"); });

// ---- 検索・キー操作 ----
$("search").addEventListener("input", (e) => {
  searchTerm = (e.target as HTMLInputElement).value;
  renderCats();
  renderPalette();
});
const isModal = () => ["themeDlg", "settingsDlg", "wsFindDlg", "askDlg", "keysDlg", "hitDlg", "stageDlg", "sliceDlg", "toolsDlg"].find((id) => !$(id).classList.contains("hidden"));
window.addEventListener("keydown", (e) => {
  const tag = (e.target as HTMLElement).tagName;
  const typing = tag === "INPUT" || tag === "TEXTAREA";
  const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
  const on = (run: () => void) => { e.preventDefault(); run(); };
  // つかんでいるブロックは置き場から抜けているので、置くまでは Esc だけ (元に戻す・保存・実行などが、抜けたままの状態で動かないように)
  if (drag && e.key !== "Escape") { if (mod || /^F\d/.test(e.key)) e.preventDefault(); return; }
  // どこにいても効くもの
  if (mod && key === "k") return on(() => { openTab("blocks"); const s = $("search") as HTMLInputElement; s.focus(); s.select(); });
  if (mod && key === "f") return on(activeTab === "codes" ? codeTools.openFind : openWsFindDialog);
  if (mod && key === "s") return on(() => void saveProject(e.shiftKey));
  if (mod && key === "o") return on(() => void loadProject());
  if (mod && key === "b") return on(() => void doCompile());
  if (e.key === "F8") return on(() => command(paused ? "c" : "p"));
  if (e.key === "F10") return on(() => { if (running) command("s"); else if (!e.repeat) void doRun(true); });
  if (e.key === "F11") return on(() => { if (runMap.frames) command("f"); });
  if (e.key === "F5") return on(() => { if (e.shiftKey) $("btnStop").click(); else void doRun(); });
  if (e.key === "Escape") {
    if (drag) return cancelDrag();
    const dlg = isModal();
    if (dlg) { $(dlg).classList.add("hidden"); return; }
    closeBlockMenu();
    hideTip();
    if (typing && (e.target as HTMLElement).id === "search") { const s = e.target as HTMLInputElement; s.value = ""; searchTerm = ""; s.blur(); renderCats(); renderPalette(); }
    else if (group) endGroup(true);
    else if (lasso) { lasso = null; picked = new Set(); renderWorkspace(); }
    else if (picked.size) pickNone();
    else if (lastPickedBlockId) { lastPickedBlockId = null; renderWorkspace(); }
    return;
  }
  if (typing || activeTab === "codes") return; // codes を見ているときに、見えていないブロックを変えない
  if (mod && key === "z") return on(e.shiftKey ? redo : undo);
  if (mod && key === "y") return on(redo);
  if (isModal()) return;
  if (mod && key === "v" && clipboardBlocks.length) return on(() => pasteClip());
  if (mod && (key === "0" || key === "+" || key === "=" || key === ";" || key === "-")) return on(() => zoomButton(key === "0" ? 1 : key === "-" ? zoom / 1.2 : zoom * 1.2));
  if (e.key === "F1" || e.key === "?") return on(openKeysDialog);
  if (picked.size && !group && !lasso) { // 囲んだ塊に効くもの
    if (mod && key === "d") return on(duplicateGroup);
    if (e.key === "Delete" || e.key === "Backspace") return on(deleteGroup);
    return;
  }
  // 選んでいるブロックに効くもの
  const id = lastPickedBlockId;
  if (!id || !blockById(ws, id)) return;
  if (mod && key === "c") return on(() => copyBlocks(id));
  if (mod && key === "x") return on(() => { copyBlocks(id); deleteBlock(id, false); setStatus("切り取りました (Ctrl+V で貼り付け)"); });
  if (mod && key === "d") return on(() => duplicateBlocks(id));
  if (mod && key === "/") return on(() => toggleDisabled(id));
  if (e.key === "F9") return on(() => toggleMark(id));
  if (e.key === "F2") return on(() => void renameBlock(id));
  if (e.key === "Delete" || e.key === "Backspace") return on(() => deleteBlock(id, !e.shiftKey));
  if (e.key === "Enter") { // 最初の欄に入力する
    const h = wsHits.find((q) => q.id.startsWith(`${id}:`) && (q.kind === "slot" || q.kind === "field"));
    if (h) on(() => openEditor(h));
    return;
  }
  if (e.key === "ArrowUp" || e.key === "ArrowDown") { // 上下のブロックを選ぶ
    const script = findBlock(ws, id)?.script, mine = new Set<string>();
    if (script) eachBlock(script.blocks, (b) => { mine.add(b.id); });
    const same = wsHits.filter((q) => q.kind === "block" && mine.has(q.id) && findBlock(ws, q.id)?.kind === "stack").sort((a, b) => a.y - b.y);
    const at = same.findIndex((q) => q.id === id), next = same[at + (e.key === "ArrowUp" ? -1 : 1)];
    if (next) on(() => { lastPickedBlockId = next.id; renderWorkspace(); });
  }
});

// ---- キー操作の一覧 ----
const KEYS: [string, string][] = [
  ["▶ 実行 / ■ 停止", "F5 / Shift + F5"], ["⏸ 止めて値を見る / 続ける", "F8"], ["1 ブロック進める / 1 フレーム進める", "F10 / F11"], ["「ここで止まる」印を付ける / 外す", "F9"], ["コンパイル (C++ を作る)", "Ctrl + B"], ["保存 / 別の名前で保存", "Ctrl + S / Ctrl + Shift + S"], ["開く", "Ctrl + O"],
  ["元に戻す / やり直す", "Ctrl + Z / Ctrl + Y"], ["ブロックの種類を探す", "Ctrl + K"], ["置いたブロックを探す / codes の中を検索", "Ctrl + F"],
  ["コピー / 切り取り / 貼り付け / 複製", "Ctrl + C / X / V / D"], ["選んだブロックだけ削除", "Delete"], ["下のブロックもまとめて削除", "Shift + Delete"],
  ["無効にする / 有効に戻す", "Ctrl + /"], ["変数・関数・型の名前を変える", "F2"], ["選んだブロックの欄に入力", "Enter"], ["次の欄 / 前の欄へ", "Tab / Shift + Tab"], ["上下のブロックを選ぶ", "↑ / ↓"],
  ["sounds: 聞く / 選んだ所を消す", "Space / Delete"], ["codes: 字下げ / コメントにする", "Tab・Shift + Tab / Ctrl + /"], ["置き場を動かす", "何もない所をドラッグ / 中ボタンでドラッグ"], ["そのブロックだけを抜いて動かす", "Shift + ドラッグ"], ["塊をまとめて選ぶ (動かす・Ctrl + D・Delete)", "何もない所を Shift + ドラッグ"], ["複製して動かす", "Ctrl + ドラッグ"], ["ドラッグをやめる", "Esc"], ["拡大・縮小 / 元の大きさ", "Ctrl + ホイール / Ctrl + 0"], ["この一覧", "F1"],
];
function openKeysDialog() {
  $("optionMenu").classList.add("hidden");
  const dlg = $("keysDlg");
  dlg.textContent = "";
  dlg.classList.remove("hidden");
  const box = document.createElement("div");
  box.className = "dlg";
  const h3 = document.createElement("h3");
  h3.textContent = "キー操作の一覧";
  box.append(h3);
  for (const [what, k] of KEYS) {
    const row = document.createElement("div");
    row.className = "row keyRow";
    const a = document.createElement("span");
    a.textContent = what;
    const b = document.createElement("kbd");
    b.textContent = k;
    row.append(a, b);
    box.append(row);
  }
  const btns = document.createElement("div");
  btns.className = "btns";
  const c = document.createElement("button");
  c.className = "primary";
  c.textContent = "閉じる";
  c.addEventListener("click", () => dlg.classList.add("hidden"));
  btns.append(c);
  box.append(btns);
  dlg.append(box);
}
$("miKeys").addEventListener("click", openKeysDialog);

// ---- g++ と SDL3 の確認と案内 ----
// onlyMissing: 足りないときだけ出す (起動したとき)
async function openToolsDialog(onlyMissing = false) {
  $("optionMenu").classList.add("hidden");
  if (!window.api?.checkTools) { if (!onlyMissing) setStatus("確認はElectronのアプリでだけ使えます"); return; }
  const t = await window.api.checkTools();
  if (onlyMissing && t.ok) return;
  const dlg = $("toolsDlg");
  dlg.textContent = "";
  dlg.classList.remove("hidden");
  const make = (tag: string, text = "", cls = "") => { const e = document.createElement(tag); e.textContent = text; e.className = cls; return e; };
  const box = make("div", "", "dlg");
  const top = make("div", "", "toolStep");
  top.append(make("p", toolSummary(t)));
  const steps = toolSteps(t);
  if (steps.some((s) => s.cmd)) top.append(make("p", `下のコマンドを、上から順に${t.platform === "win32" ? " PowerShell " : "ターミナル"}に貼り付けて実行してください。`));
  box.append(make("h3", t.ok ? "g++ と SDL3 の確認" : "実行に必要なものを入れる"), top);
  steps.forEach((s, i) => {
    const step = make("div", "", "toolStep");
    step.append(make("h4", `${i + 1}. ${s.title}`));
    if (s.note) step.append(make("p", s.note));
    if (s.cmd) {
      const cmd = s.cmd, row = make("div", "", "cmd"), copy = make("button", "コピー");
      copy.addEventListener("click", () => {
        navigator.clipboard.writeText(cmd).then(() => { copy.textContent = "コピーしました"; }, () => { copy.textContent = "コピーできません"; });
      });
      row.append(make("code", cmd), copy);
      step.append(row);
    }
    box.append(step);
  });
  const btns = make("div", "", "btns"), again = make("button", "もう一度調べる"), close = make("button", "閉じる", "primary");
  again.addEventListener("click", () => void openToolsDialog());
  close.addEventListener("click", () => dlg.classList.add("hidden"));
  btns.append(again, close);
  box.append(btns);
  dlg.append(box);
}
$("miTools").addEventListener("click", () => void openToolsDialog());
void openToolsDialog(true);

for (const id of ["keysDlg", "settingsDlg", "toolsDlg"]) $(id).addEventListener("pointerdown", (e) => { if (e.target === $(id)) $(id).classList.add("hidden"); });

$("work").addEventListener("scroll", () => void viewAt()); // 見ている所を覚えておく
if (typeof ResizeObserver === "function") new ResizeObserver(() => placeView(viewAt())).observe($("work")); // 窓・境目・バックパックなどで大きさが変わったとき

// ---- 起動 ----
renderAll();
setStatus("左のブロックを、まん中へドラッグしてください (F1 でキー操作の一覧)", true);
setDirty(false);
renderBackpack();
void checkProblems();
// 前回の続きから始める
void (async () => {
  let text: string | null = null;
  try { text = window.api?.loadAutosave ? await window.api.loadAutosave() : localStorage.getItem("blocklab.autosave"); } catch { /* なければ新しく始める */ }
  if (!text || hasWork(ws)) return;
  try {
    const o = JSON.parse(text) as { name: string; path?: string; dir?: string; project: string; codes?: { cpp: string; made: string; with: typeof madeWith; files?: OpenFile[] } };
    openProjectText(o.project);
    if (o.codes?.cpp) {
      codesGenerated = o.codes.made;
      madeWith = o.codes.with;
      codeFiles = o.codes.files ?? blankFiles(o.codes.made, o.codes.cpp);
      codePlaces = placesOf(codeFiles);
      putCodes(openFile()!.now);
      renderCodesTabs();
      setCodesState();
    }
    setPath(o.path, o.path ? undefined : o.dir);
    projectName = o.name || "名称未設定";
    setDirty(true);
    if (sprites.some((s) => hasWork(s.ws))) { $("zoomFit").click(); setStatus(`前回の続きを開きました (${projectName})。新しく始めるには「new」を押してください`); }
    else setDirty(false);
  } catch { /* 壊れていたら新しく始める */ }
})();

// ---- エディタ設定 (localStorage 保存) ----
const SETTINGS_KEY = "blocklab_settings_v1";
interface EditorSettings { fontSize: number; turbo: boolean; gpuGl: boolean; opt: string; watch: boolean; }
let editorSettings: EditorSettings = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    return {
      fontSize: typeof raw.fontSize === "number" ? clamp(raw.fontSize, 11, 20) : 13,
      turbo: !!raw.turbo,
      gpuGl: !!raw.gpuGl,
      watch: raw.watch !== false,
      opt: ["O0", "O2", "O3"].includes(raw.opt) ? raw.opt : "O0",
    };
  } catch {
    return { fontSize: 13, turbo: false, gpuGl: false, opt: "O0", watch: true };
  }
})();
function applyEditorSettings() {
  const ta = $("codesText") as unknown as HTMLElement;
  const ln = $("codesLines") as unknown as HTMLElement;
  ta.style.fontSize = `${editorSettings.fontSize}px`;
  ln.style.fontSize = `${editorSettings.fontSize}px`;
  $("codesColor").style.fontSize = $("codesMark").style.fontSize = `${editorSettings.fontSize}px`;
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(editorSettings)); } catch { /* ignore */ }
}
applyEditorSettings();
($("optSel") as unknown as { value: string }).value = editorSettings.opt;
($("chkWatch") as HTMLInputElement).checked = editorSettings.watch;
$("chkWatch").addEventListener("change", () => { editorSettings.watch = ($("chkWatch") as HTMLInputElement).checked; applyEditorSettings(); });
$("optSel").addEventListener("change", () => { editorSettings.opt = currentOpt(); applyEditorSettings(); });

function openSettingsDialog() {
  $("optionMenu").classList.add("hidden");
  const dlg = $("settingsDlg");
  dlg.textContent = "";
  dlg.classList.remove("hidden");
  const box = document.createElement("div");
  box.className = "dlg";
  const h3 = document.createElement("h3");
  h3.textContent = "エディタ設定";
  box.append(h3);

  const fsRow = document.createElement("div");
  fsRow.className = "row";
  const fsLbl = document.createElement("label");
  fsLbl.textContent = `コードのフォントサイズ: ${editorSettings.fontSize}px`;
  const fsInp = document.createElement("input");
  fsInp.type = "range"; fsInp.min = "11"; fsInp.max = "20"; fsInp.value = String(editorSettings.fontSize);
  fsInp.addEventListener("input", () => {
    editorSettings.fontSize = Number(fsInp.value);
    fsLbl.textContent = `コードのフォントサイズ: ${editorSettings.fontSize}px`;
    applyEditorSettings();
  });
  fsRow.append(fsLbl, fsInp);
  box.append(fsRow);

  const addChk = (label: string, get: () => boolean, set: (v: boolean) => void) => {
    const r = document.createElement("div");
    r.className = "row";
    const lbl = document.createElement("label");
    lbl.textContent = label;
    const inp = document.createElement("input");
    inp.type = "checkbox"; inp.checked = get();
    inp.addEventListener("change", () => { set(inp.checked); applyEditorSettings(); });
    r.append(lbl, inp);
    box.append(r);
  };
  addChk("fps の上限をなくす (速さを測りたいとき。CLATCH_TURBO)", () => editorSettings.turbo, (v) => { editorSettings.turbo = v; });
  addChk("GPU for を本当に GPU で計算する (OpenGL 4.3 が必要。RT_GPU_GL)", () => editorSettings.gpuGl, (v) => { editorSettings.gpuGl = v; });

  const note = document.createElement("p");
  note.className = "note";
  note.textContent = "次の「▶ 実行」から使われます。GPU をオフにすると、GPU for は CPU で手分けして計算します。";
  box.append(note);

  const btns = document.createElement("div");
  btns.className = "btns";
  const close = document.createElement("button");
  close.className = "primary";
  close.textContent = "閉じる";
  close.addEventListener("click", () => dlg.classList.add("hidden"));
  btns.append(close);
  box.append(btns);
  dlg.append(box);
}
$("miSettings").addEventListener("click", openSettingsDialog);

// ---- C++ の書き出し。1 つなら .cpp、分かれているなら、部品 (runtime) も入れたフォルダ ----
$("btnExportCpp").addEventListener("click", async () => {
  if (codeFiles.length > 1 && window.api?.exportCode) {
    keepCodes();
    const files = codeFiles.map((f) => ({ name: f.name, text: f.now }));
    try {
      const r = await window.api.exportCode({ name: stageSet.title || projectName, files, assets: await runAssets(currentCpp()) });
      if (r.ok) setStatus(`${files.length} 個のファイルを書き出しました: ${r.dir}`);
    } catch (e) { setStatus(`書き出せませんでした: ${(e as Error).message}`); }
    return;
  }
  const code = currentCpp();
  if (!code.trim()) { setStatus("先にコンパイルして C++ を生成してください"); return; }
  const blob = new Blob([code], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${projectName || "main"}.cpp`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus(`${a.download} を書き出しました`);
});

// ---- ワークスペース内のブロック検索 & ジャンプ (Ctrl+F) ----
function openWsFindDialog() {
  const dlg = $("wsFindDlg");
  dlg.textContent = "";
  dlg.classList.remove("hidden");
  const box = document.createElement("div");
  box.className = "dlg";
  const h3 = document.createElement("h3");
  h3.textContent = "ブロックを検索してジャンプ (全スプライト)";
  const inp = document.createElement("input");
  inp.type = "text";
  inp.placeholder = "変数名・関数名・ブロック名など…";
  const list = document.createElement("div");
  list.className = "findList";
  const renderMatches = () => {
    syncActiveSpriteWs();
    list.textContent = "";
    const q = inp.value.trim().toLowerCase();
    const hits: { spId: string; spName: string; blkId: string; label: string }[] = [];
    const scan = (sp: SpriteItem, blocks: Blk[]) => {
      for (const b of blocks) {
        const argVals = Object.values(b.args).map((a) => (a && "lit" in a ? a.lit : "")).join(" ");
        const desc = `${blockTitle(DEFS[b.def])} ${b.def} ${argVals}`;
        if (!q || desc.toLowerCase().includes(q)) {
          hits.push({ spId: sp.id, spName: sp.name, blkId: b.id, label: `${blockTitle(DEFS[b.def])}  ${argVals}`.trim().slice(0, 70) });
        }
        for (const a of Object.values(b.args)) if (a && "blk" in a) scan(sp, [a.blk]);
        if (b.bodies) for (const arr of Object.values(b.bodies)) scan(sp, arr);
      }
    };
    for (const sp of sprites) for (const sc of sp.ws.scripts) scan(sp, sc.blocks);
    for (const h of hits.slice(0, 40)) {
      const btn = document.createElement("button");
      btn.className = "findRow";
      const lbl = document.createElement("span");
      lbl.textContent = h.label;
      const meta = document.createElement("span");
      meta.className = "findMeta";
      meta.textContent = h.spName;
      btn.append(lbl, meta);
      btn.addEventListener("click", () => {
        dlg.classList.add("hidden");
        jumpTo(h.spId, h.blkId, h.label);
      });
      list.append(btn);
    }
    if (hits.length === 0) {
      const empty = document.createElement("div");
      empty.className = "placeholder";
      empty.textContent = "一致するブロックが見つかりませんでした";
      list.append(empty);
    }
  };
  inp.addEventListener("input", renderMatches);
  inp.addEventListener("keydown", (e) => { if (e.key === "Escape") dlg.classList.add("hidden"); });
  const btns = document.createElement("div");
  btns.className = "btns";
  const close = document.createElement("button");
  close.className = "primary";
  close.textContent = "閉じる";
  close.addEventListener("click", () => dlg.classList.add("hidden"));
  btns.append(close);
  box.append(h3, inp, list, btns);
  dlg.append(box);
  renderMatches();
  inp.focus();
}
$("btnWsFind").addEventListener("click", openWsFindDialog);
$("wsFindDlg").addEventListener("pointerdown", (e) => { if (e.target === $("wsFindDlg")) $("wsFindDlg").classList.add("hidden"); });
