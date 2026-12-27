// sounds タブ: 音のファイルを入れる・試しに聞く・名前を変える・編集する・消す。
// プロジェクトには、入れたファイルをそのまま持つ (MP3 なら小さいまま)。実行するときだけ WAV に直す
import { applyOp, applyOps, loudRange, encodeWav, loudest, peaks, timeText, toBase64 } from "../core/sound.ts";
import type { SoundOp, SoundOpKind, Wave } from "../core/sound.ts";

export interface SoundItem { id: string; name: string; dataUrl: string; edits?: SoundOp[] } // dataUrl は入れたファイルのまま、edits はその直し方
const RATE = 44100, MAX_MB = 30;
const TYPES: Record<string, string> = { mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac", webm: "audio/webm" };
const extOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "";
export const isSoundFile = (f: { name: string; type?: string }) => extOf(f.name) in TYPES || !!f.type?.startsWith("audio/");
export const newSoundId = () => `s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

// ---- ファイルを波に直す。同じ音を何度も直さないように、結果を覚えておく ----
interface Info { sec: number; peaks: number[] }
interface Memo { of: string; edits: string; info?: Promise<Info | null>; wav?: Promise<string | null> }
const memos = new WeakMap<SoundItem, Memo>();
function memo(s: SoundItem): Memo {
  const edits = JSON.stringify(s.edits ?? []);
  let m = memos.get(s);
  if (!m || m.of !== s.dataUrl || m.edits !== edits) memos.set(s, m = { of: s.dataUrl, edits });
  return m;
}
// 編集する前の波。どのファイルも 44100Hz、左右までにそろえる
async function decode(dataUrl: string): Promise<Wave[] | null> {
  try {
    const raw = atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const b = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes.buffer);
    return b.length ? Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, i) => b.getChannelData(i)) : null;
  } catch { return null; }
}
const wavesOf = (s: SoundItem) => decode(s.dataUrl).then((w) => w && applyOps(w, s.edits));
const describe = (w: Wave[], n: number): Info => ({ sec: w[0].length / RATE, peaks: peaks(w, n) });
const infoOf = (s: SoundItem) => (memo(s).info ??= wavesOf(s).then((w) => w && describe(w, 300)));
// 実行と書き出しで使う WAV。読めない音は null
export const wavOf = (s: SoundItem): Promise<string | null> =>
  (memo(s).wav ??= wavesOf(s).then((w) => w && `data:audio/wav;base64,${toBase64(encodeWav(w, RATE))}`));

// ファイル -> 音。だめなときは、理由を返す
export async function readSound(f: File): Promise<{ dataUrl: string } | { bad: string }> {
  if (f.size > MAX_MB * 1024 * 1024) return { bad: `「${f.name}」は大きすぎます (${MAX_MB}MB まで)。MP3 にすると小さくなります` };
  const type = f.type?.startsWith("audio/") ? f.type : TYPES[extOf(f.name)] ?? "audio/mpeg";
  const dataUrl = `data:${type};base64,${toBase64(new Uint8Array(await f.arrayBuffer()))}`;
  return (await infoOf({ id: "", name: "", dataUrl })) ? { dataUrl } : { bad: `「${f.name}」は音として読めませんでした` };
}

// 波の形。小さい音も見えるように、大きさは平方根にしてかく
const waveSvg = (p: number[]) => {
  const x = (i: number) => ((i + 0.5) / p.length * 300).toFixed(2), h = (v: number) => Math.max(0.4, Math.sqrt(v) * 19);
  const d = `M${p.map((v, i) => `${x(i)} ${(20 - h(v)).toFixed(1)}`).join("L")}L${p.map((v, i) => `${x(i)} ${(20 + h(v)).toFixed(1)}`).reverse().join("L")}Z`;
  return `<svg viewBox="0 0 300 40" preserveAspectRatio="none"><path d="${d}"/></svg>`;
};

export interface SoundsDeps {
  list(): SoundItem[];
  rename(s: SoundItem, name: string): string; // 使える名前に直して返す
  remove(s: SoundItem): void; // 消して、画面も出し直す
  add(s: { name: string; dataUrl: string; edits?: SoundOp[] }, after: SoundItem): void; // after のすぐ後ろに足して、画面も出し直す
  usedNote(s: SoundItem): string; // 使っているブロックがあるときの注意
  changed(): void;
  status(text: string): void;
  active(): boolean; // sounds タブが見えていて、窓も開いていない
}
interface Editing { s: SoundItem; base: Wave[]; cur: Wave[]; sel: [number, number] | null; redo: SoundOp[]; refresh: () => void; play: () => void }
export function createSounds(box: HTMLElement, d: SoundsDeps) {
  let ctx: AudioContext | null = null, token = 0;
  let now: { key: string; stop: () => void } | null = null;
  let ed: Editing | null = null; // 編集している音 (1 つだけ)
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };

  // ---- 試しに聞く ----
  function stop() { token++; now?.stop(); now = null; }
  // from〜to (秒) を鳴らして、line をその場所に動かす。もう一度押したら止める
  async function play(key: string, name: string, get: () => Promise<Wave[] | null>, btn: HTMLElement, line: HTMLElement, range?: [number, number]) {
    const again = now?.key === key;
    stop();
    if (again) return;
    const my = ++token, w = await get();
    if (my !== token) return;
    if (!w) { d.status(`「${name}」を鳴らせませんでした`); return; }
    ctx ??= new AudioContext();
    void ctx.resume();
    const buf = ctx.createBuffer(w.length, w[0].length, RATE), src = ctx.createBufferSource(), t0 = ctx.currentTime;
    w.forEach((x, i) => buf.copyToChannel(x as Float32Array<ArrayBuffer>, i));
    const all = w[0].length / RATE, from = range ? range[0] / RATE : 0, to = range ? range[1] / RATE : all;
    src.buffer = buf;
    src.connect(ctx.destination);
    const mark = btn.textContent ?? "";
    btn.textContent = mark.replace("▶", "■");
    line.style.display = "block";
    const move = () => { line.style.left = `${Math.min(100, ((from + ctx!.currentTime - t0) / all) * 100)}%`; };
    move();
    const timer = setInterval(move, 30);
    const end = () => { clearInterval(timer); btn.textContent = mark; line.style.display = "none"; };
    now = { key, stop: () => { src.onended = null; src.stop(); end(); } };
    src.onended = () => { end(); if (my === token) now = null; };
    src.start(0, from, to - from);
  }

  // ---- 編集 ----
  const lenOf = () => ed!.cur[0].length;
  const range = (): [number, number] => ed!.sel ?? [0, lenOf()];
  function commit(k: SoundOpKind, v?: number) {
    if (!ed) return;
    const [a, b] = range();
    if (k === "cut" && b - a >= lenOf()) { d.status("全部は消せません。音ごと消すときは「削除」を使ってください"); return; }
    if (k === "gain" && v! > 1) {
      const m = loudest(ed.cur, a, b);
      if (m > 0.99) { d.status("もう、これより大きくできません (音が割れます)"); return; }
      if (m > 0) v = Math.min(v!, 1 / m);
    }
    if (k === "speed" && (b - a) / v! < 200) { d.status("短すぎて、これより速くできません"); return; }
    if ((k === "dup" ? lenOf() + b - a : k === "speed" ? lenOf() + (b - a) * (1 / v! - 1) : 0) > RATE * 600) { d.status("10 分より長くはできません"); return; }
    const op: SoundOp = { k, a, b, ...(v !== undefined ? { v: Math.round(v * 10000) / 10000 } : {}) };
    ed.cur = applyOp(ed.cur, op);
    ed.redo = [];
    if (k === "cut" || k === "keep" || k === "speed" || k === "dup") ed.sel = null; // 長さが変わるので、選んだ所がずれる
    setEdits([...(ed.s.edits ?? []), op]);
  }
  function setEdits(ops: SoundOp[]) {
    stop();
    if (ops.length) ed!.s.edits = ops; else delete ed!.s.edits;
    ed!.refresh();
    d.changed();
  }
  function trim() {
    const r = loudRange(ed!.cur);
    if (!r) { d.status("全部が無音です"); return; }
    if (r[0] === 0 && r[1] === lenOf()) { d.status("前と後ろに、無音の所はありません"); return; }
    ed!.sel = r;
    commit("keep");
  }
  function split() { // 元の音はそのままで、選んだ所だけの音を作る
    const [a, b] = range(), s = ed!.s;
    d.add({ name: s.name, dataUrl: s.dataUrl, edits: [...(s.edits ?? []), ...(b - a < lenOf() ? [{ k: "keep" as const, a, b }] : [])] }, s);
  }
  function undo() {
    const ops = ed?.s.edits ?? [];
    if (!ed || !ops.length) return;
    ed.redo.push(ops.at(-1)!);
    ed.cur = applyOps(ed.base, ops.slice(0, -1));
    ed.sel = null;
    setEdits(ops.slice(0, -1));
  }
  function redo() {
    const op = ed?.redo.pop();
    if (!ed || !op) return;
    ed.cur = applyOp(ed.cur, op);
    ed.sel = null;
    setEdits([...(ed.s.edits ?? []), op]);
  }
  function reset() { // 「やり直す」で、1 つずつ戻ってこられる
    if (!ed) return;
    ed.redo.push(...[...(ed.s.edits ?? [])].reverse());
    ed.cur = ed.base;
    ed.sel = null;
    setEdits([]);
  }

  function editor(row: { pic: HTMLElement; time: HTMLElement }): HTMLElement {
    const me = ed!, pane = el("div", "soundEdit"), wave = el("div", "soundBig"), pic = el("div", "soundPic"), shade = el("div", "soundSel"), line = el("div", "soundLine"), tools = el("div", "soundTools"), info = el("div", "soundInfo");
    const button = (text: string, title: string, run: () => void) => { const b = el("button", "btnLike", text); b.title = title; b.addEventListener("click", run); return b; };
    const listen = button("▶ 聞く", "選んだ所だけを聞く。選んでいなければ全部 (Space)", () => me.play());
    me.play = () => void play(`edit ${me.s.id}`, me.s.name, async () => me.cur, listen, line, range());
    const need: HTMLButtonElement[] = []; // 範囲を選んだときだけ使えるもの
    const cut = button("消す", "選んだ所を消して、前後をつなぐ (Delete)", () => commit("cut")), keep = button("ここだけ残す", "選んだ所だけを残して、ほかを消す", () => commit("keep"));
    need.push(cut, keep);
    const back = button("元に戻す", "Ctrl + Z", undo), again = button("やり直す", "Ctrl + Y", redo), first = button("最初の音に戻す", "入れたときの音に戻す", reset);
    tools.append(listen, el("span", "soundGap"), cut, keep, el("span", "soundGap"),
      button("大きく", "音量を 1.25 倍にする", () => commit("gain", 1.25)), button("小さく", "音量を 0.8 倍にする", () => commit("gain", 0.8)),
      button("だんだん大きく", "無音から、だんだん大きくする", () => commit("fadeIn")), button("だんだん小さく", "だんだん小さくして、無音にする", () => commit("fadeOut")),
      button("無音にする", "長さはそのままで、音だけを消す", () => commit("mute")), button("逆向き", "後ろから前へ鳴るようにする", () => commit("reverse")),
      button("速く・高く", "1.1 倍の速さにする。音も高くなる", () => commit("speed", 1.1)), button("遅く・低く", "速さを 1.1 分の 1 にする。音も低くなる", () => commit("speed", 1 / 1.1)),
      button("もう 1 回", "すぐ後ろに、同じものをもう 1 回つなげる", () => commit("dup")), button("前後の無音を消す", "鳴り始めと鳴り終わりの、聞こえない所を消す (押してから鳴るまでの遅れがなくなる)", trim),
      button("別の音にする", "選んだ所を、新しい音として足す。元の音はそのまま", split),
      el("span", "grow"), back, again, first);
    // 範囲は、波の上のドラッグか、秒の数字で決める
    const num = (i: 0 | 1) => {
      const inp = el("input", "soundNum");
      inp.type = "number"; inp.step = "0.01"; inp.min = "0";
      inp.addEventListener("change", () => {
        const v = Math.round(Math.max(0, Math.min(lenOf(), (Number(inp.value) || 0) * RATE))), r: [number, number] = [...range()];
        r[i] = v;
        me.sel = r[1] > r[0] && (r[0] > 0 || r[1] < lenOf()) ? r : null;
        me.refresh();
      });
      return inp;
    };
    const from = num(0), to = num(1), note = el("span", "note");
    info.append(el("span", "", "範囲"), from, el("span", "", "〜"), to, el("span", "", "秒"), note);
    let start: number | null = null;
    const at = (e: PointerEvent) => { const r = wave.getBoundingClientRect(); return Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * lenOf()); };
    wave.addEventListener("pointerdown", (e) => { if (e.button !== 0) return; wave.setPointerCapture(e.pointerId); start = at(e); me.sel = null; me.refresh(); });
    wave.addEventListener("pointermove", (e) => {
      if (start === null) return;
      const p = at(e), r: [number, number] = [Math.min(start, p), Math.max(start, p)];
      me.sel = (r[1] - r[0]) / lenOf() > 0.003 ? r : null;
      me.refresh();
    });
    for (const t of ["pointerup", "pointercancel"] as const) wave.addEventListener(t, () => { start = null; });
    wave.append(shade, pic, line);
    pane.append(tools, wave, info);
    let drawn: Wave[] | null = null;
    me.refresh = () => {
      const n = lenOf(), [a, b] = range(), ops = me.s.edits ?? [];
      if (drawn !== me.cur) { // 波が変わったときだけ、かき直す
        drawn = me.cur;
        pic.innerHTML = waveSvg(peaks(me.cur, 1200));
        const i = describe(me.cur, 300);
        row.pic.innerHTML = waveSvg(i.peaks);
        row.time.textContent = timeText(i.sec);
      }
      shade.style.display = me.sel ? "block" : "none";
      shade.style.left = `${(a / n) * 100}%`;
      shade.style.width = `${((b - a) / n) * 100}%`;
      from.value = (a / RATE).toFixed(2);
      to.value = (b / RATE).toFixed(2);
      note.textContent = me.sel ? `${timeText((b - a) / RATE)}を選んでいます。波を 1 回押すと、選ぶのをやめます` : "波の上をドラッグすると、範囲を選べます。選ばないときは、全体に効きます";
      for (const x of need) x.disabled = !me.sel;
      back.disabled = first.disabled = !ops.length;
      again.disabled = !me.redo.length;
    };
    me.refresh();
    return pane;
  }

  function render() {
    stop();
    box.textContent = "";
    const list = d.list();
    if (ed && !list.includes(ed.s)) ed = null;
    if (!list.length) {
      box.append(el("div", "placeholder", "まだ音がありません。「＋ 音を追加」で選ぶか、音のファイルをここに落としてください (MP3・WAV・OGG・M4A・FLAC)。"));
      return;
    }
    for (const s of list) {
      const row = el("div", "soundRow"), btn = el("button", "soundPlay", "▶"), mid = el("div", "soundMid"), wave = el("div", "soundWave"), line = el("div", "soundLine"), pic = el("div", "soundPic");
      const name = el("input", "soundName"), time = el("span", "soundTime", "…"), edit = el("button", "soundEditBtn btnLike", ed?.s === s ? "閉じる" : "編集"), del = el("button", "costumeDel", "削除");
      btn.title = "試しに聞く";
      btn.addEventListener("click", () => void play(s.id, s.name, () => (ed?.s === s ? Promise.resolve(ed.cur) : wavesOf(s)), btn, line));
      name.value = s.name;
      name.title = "ブロックで使う名前";
      name.addEventListener("change", () => { name.value = d.rename(s, name.value.trim()); });
      edit.addEventListener("click", async () => {
        if (ed?.s === s) { ed = null; render(); return; }
        const base = await decode(s.dataUrl);
        if (!base) { d.status(`「${s.name}」を読めませんでした`); return; }
        ed = { s, base, cur: applyOps(base, s.edits), sel: null, redo: [], refresh: () => {}, play: () => {} };
        render();
      });
      del.addEventListener("click", () => {
        const used = d.usedNote(s);
        if (used && !window.confirm(`音「${s.name}」を削除しますか?${used}`)) return;
        d.remove(s);
      });
      wave.append(pic, line);
      mid.append(name, time);
      row.append(btn, wave, mid, edit, del);
      box.append(row);
      if (ed?.s === s) box.append(editor({ pic, time }));
      else void infoOf(s).then((i) => {
        time.textContent = i ? timeText(i.sec) : "読めない音";
        if (i) pic.innerHTML = waveSvg(i.peaks);
      });
    }
  }

  // sounds を開いている間は、見えていないブロックのほうにキーを届かせない
  window.addEventListener("keydown", (e) => {
    if (!d.active()) return;
    const tag = (e.target as HTMLElement).tagName, mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    const on = (run: () => void) => { e.preventDefault(); e.stopPropagation(); run(); };
    if (mod && key === "z") return on(e.shiftKey ? redo : undo);
    if (mod && key === "y") return on(redo);
    if (e.key === "Delete" || e.key === "Backspace") return on(() => { if (ed?.sel) commit("cut"); });
    if (e.key === " " && ed) return on(() => ed!.play());
    if (e.key === "Escape" && ed?.sel) return on(() => { ed!.sel = null; ed!.refresh(); });
    if ((mod && "cxvd/0+=;-".includes(key)) || ["F2", "Enter", "ArrowUp", "ArrowDown"].includes(e.key)) e.stopPropagation();
  }, true);
  return { render, stop };
}
