// 音のデータの計算 (画面に依存しない)。音は、左右などの波 (-1〜1 の数の列) として扱う
export type Wave = Float32Array;

// 波 -> 16 ビットの WAV。実行するプログラムが読めるのは WAV だけなので、MP3 などもこの形に直して渡す
export function encodeWav(waves: Wave[], rate: number): Uint8Array {
  const ch = waves.length, n = waves[0]?.length ?? 0, size = n * ch * 2;
  const out = new Uint8Array(44 + size), v = new DataView(out.buffer);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  text(0, "RIFF"); v.setUint32(4, 36 + size, true); text(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
  text(36, "data"); v.setUint32(40, size, true);
  for (let i = 0, at = 44; i < n; i++) for (let c = 0; c < ch; c++, at += 2) {
    const x = Math.max(-1, Math.min(1, waves[c][i] || 0));
    v.setInt16(at, Math.round(x * 32767), true);
  }
  return out;
}

// 波の形をかくための、区切りごとのいちばん大きい値 (0〜1)
export function peaks(waves: Wave[], n: number): number[] {
  const len = waves[0]?.length ?? 0;
  return Array.from({ length: n }, (_, i) => {
    const from = Math.floor((i * len) / n), to = Math.max(from + 1, Math.floor(((i + 1) * len) / n));
    let m = 0;
    for (const w of waves) for (let k = from; k < to && k < len; k++) { const a = Math.abs(w[k]); if (a > m) m = a; }
    return Math.min(1, m);
  });
}

// 1.23 秒 / 2 分 05 秒
export function timeText(sec: number): string {
  if (sec < 60) return `${sec < 10 ? sec.toFixed(2) : sec.toFixed(1)} 秒`;
  const s = Math.round(sec);
  return `${Math.floor(s / 60)} 分 ${String(s % 60).padStart(2, "0")} 秒`;
}

export function toBase64(b: Uint8Array): string {
  const fast = (b as { toBase64?: () => string }).toBase64; // 新しいブラウザの機能。長い曲で 10 倍ほど速い
  if (fast) return fast.call(b);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

// ---- 編集 ----
// 元の音は書きかえずに、「どう直したか」を順番に覚えておく。だから、保存して開き直しても元に戻せる。
// a〜b は範囲 (何番目の点か。1 秒は 44100)。その前までの編集をした音での番号
export type SoundOpKind = "cut" | "keep" | "gain" | "fadeIn" | "fadeOut" | "mute" | "reverse" | "speed" | "dup";
export interface SoundOp { k: SoundOpKind; a: number; b: number; v?: number }
const SOFT = 88; // 切った所で「プツッ」と鳴らないように、前後 2 ミリ秒をなめらかにする

export function applyOp(waves: Wave[], op: SoundOp): Wave[] {
  const n = waves[0]?.length ?? 0, a = Math.max(0, Math.min(n, op.a)), b = Math.max(0, Math.min(n, op.b));
  if (b <= a || (op.k === "cut" && b - a >= n)) return waves;
  const dim = (w: Wave, at: number, dir: 1 | -1) => { // at から dir の向きへ、だんだん元の大きさにする
    const len = Math.min(SOFT, dir > 0 ? w.length - at : at + 1);
    for (let i = 0; i < len; i++) w[at + i * dir] *= i / len;
  };
  return waves.map((w) => {
    if (op.k === "dup") { // すぐ後ろに、同じものをもう 1 回
      const out = new Float32Array(n + (b - a));
      out.set(w.subarray(0, b));
      out.set(w.subarray(a), b);
      return out;
    }
    if (op.k === "speed") { // 速くすると、音も高くなる (レコードを速く回すのと同じ)
      const v = op.v ?? 1, len = Math.max(1, Math.round((b - a) / v)), out = new Float32Array(n - (b - a) + len);
      out.set(w.subarray(0, a));
      for (let i = 0; i < len; i++) {
        const p = Math.min(b - a - 1, i * v), k = Math.floor(p), x = w[a + k];
        out[a + i] = x + (w[Math.min(b - 1, a + k + 1)] - x) * (p - k);
      }
      out.set(w.subarray(b), a + len);
      return out;
    }
    if (op.k === "cut") {
      const out = new Float32Array(n - (b - a));
      out.set(w.subarray(0, a));
      out.set(w.subarray(b), a);
      if (a > 0) dim(out, a - 1, -1);
      if (b < n) dim(out, a, 1);
      return out;
    }
    if (op.k === "keep") {
      const out = w.slice(a, b);
      if (a > 0) dim(out, 0, 1);
      if (b < n) dim(out, out.length - 1, -1);
      return out;
    }
    const out = w.slice(), len = b - a, v = op.k === "mute" ? 0 : op.v ?? 1;
    if (op.k === "reverse") out.subarray(a, b).reverse();
    else for (let i = 0; i < len; i++) {
      if (op.k === "fadeIn") out[a + i] *= i / len;
      else if (op.k === "fadeOut") out[a + i] *= (len - 1 - i) / len;
      else { // 範囲の端では、少しずつ変える (音の端なら、すぐ変えてよい)
        const near = Math.min(a > 0 ? i / SOFT : 1, b < n ? (len - 1 - i) / SOFT : 1, 1);
        out[a + i] *= 1 + (v - 1) * near;
      }
    }
    return out;
  });
}
export const applyOps = (waves: Wave[], ops: SoundOp[] = []) => ops.reduce(applyOp, waves);

export function loudest(waves: Wave[], a = 0, b = waves[0]?.length ?? 0): number {
  let m = 0;
  for (const w of waves) for (let i = a; i < b; i++) { const x = Math.abs(w[i]); if (x > m) m = x; }
  return m;
}

// 前と後ろの、ほとんど聞こえない所をのぞいた範囲。全部が無音なら null
export function loudRange(waves: Wave[], level = 0.004): [number, number] | null {
  const n = waves[0]?.length ?? 0, quiet = (i: number) => waves.every((w) => Math.abs(w[i]) < level);
  let a = 0, b = n;
  while (a < n && quiet(a)) a++;
  if (a === n) return null;
  while (quiet(b - 1)) b--;
  return [Math.max(0, a - SOFT), Math.min(n, b + SOFT)]; // なめらかにする分だけ、残しておく
}

// 保存したファイルから読む。形のおかしいものがあれば、そこから先は使わない (番号がずれるため)
const KINDS: SoundOpKind[] = ["cut", "keep", "gain", "fadeIn", "fadeOut", "mute", "reverse", "speed", "dup"];
const HAS_V = (k: SoundOpKind) => k === "gain" || k === "speed";
export function readOps(raw: unknown): SoundOp[] {
  const out: SoundOp[] = [];
  for (const o of Array.isArray(raw) ? raw : []) {
    const good = o && KINDS.includes(o.k) && Number.isInteger(o.a) && Number.isInteger(o.b) && o.a >= 0 && o.b > o.a && (!HAS_V(o.k) || (typeof o.v === "number" && o.v >= (o.k === "speed" ? 0.05 : 0) && o.v <= 100));
    if (!good) break;
    out.push({ k: o.k, a: o.a, b: o.b, ...(HAS_V(o.k) ? { v: o.v } : {}) });
  }
  return out;
}
