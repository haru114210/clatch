// テスト用の PNG エンコーダ (全ての色の種類・ビット深度・フィルタ・圧縮形式を作れる)。
// デコーダとは独立に「期待される RGBA」を計算して、ハッシュで突き合わせる。
import { deflateSync, constants } from "node:zlib";

const crcTable = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t.push(c >>> 0);
  }
  return t;
})();
const crc32 = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

export interface PngSpec {
  w: number;
  h: number;
  colorType: 0 | 2 | 3 | 4 | 6;
  depth: 1 | 2 | 4 | 8 | 16;
  samples: number[][]; // 行ごとの「サンプル値」(チャンネル順に並べたもの。bit深度の範囲の整数)
  palette?: number[][]; // [r,g,b]
  trns?: number[]; // tRNS チャンクの中身
  compress?: "stored" | "fixed" | "default";
  interlace?: boolean; // 非対応の確認用 (IHDR のフラグだけ立てる)
}

const channelsOf = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as const;

function packRow(samples: number[], depth: number): Buffer {
  if (depth === 8) return Buffer.from(samples);
  if (depth === 16) return Buffer.from(samples.flatMap((s) => [s >> 8, s & 255]));
  const bytes: number[] = [];
  const per = 8 / depth;
  for (let i = 0; i < samples.length; i += per) {
    let b = 0;
    for (let k = 0; k < per; k++) b |= (samples[i + k] ?? 0) << (8 - depth * (k + 1));
    bytes.push(b);
  }
  return Buffer.from(bytes);
}

export function makePng(s: PngSpec): Buffer {
  const ch = channelsOf[s.colorType];
  const bpp = Math.max(1, (ch * s.depth) / 8);
  const rows = s.samples.map((r) => packRow(r, s.depth));
  const filtered: Buffer[] = [];
  rows.forEach((row, y) => {
    const prev = y === 0 ? Buffer.alloc(row.length) : rows[y - 1];
    const ft = y % 5; // 行ごとに フィルタ 0〜4 を順に使う
    const out = Buffer.alloc(row.length + 1);
    out[0] = ft;
    for (let i = 0; i < row.length; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const pred = ft === 0 ? 0 : ft === 1 ? a : ft === 2 ? b : ft === 3 ? (a + b) >> 1 : paeth(a, b, c);
      out[i + 1] = (row[i] - pred) & 255;
    }
    filtered.push(out);
  });
  const raw = Buffer.concat(filtered);
  const z =
    s.compress === "stored" ? deflateSync(raw, { level: 0 })
    : s.compress === "fixed" ? deflateSync(raw, { strategy: constants.Z_FIXED })
    : deflateSync(raw);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(s.w, 0);
  ihdr.writeUInt32BE(s.h, 4);
  ihdr[8] = s.depth;
  ihdr[9] = s.colorType;
  ihdr[12] = s.interlace ? 1 : 0;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr)];
  if (s.palette) parts.push(chunk("PLTE", Buffer.from(s.palette.flat())));
  if (s.trns) parts.push(chunk("tRNS", Buffer.from(s.trns)));
  // IDAT は2つに分けて入れる (結合の確認)
  const half = Math.max(1, z.length >> 1);
  parts.push(chunk("IDAT", z.subarray(0, half)), chunk("IDAT", z.subarray(half)), chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

// 期待される 8bit RGBA (デコーダとは別の書き方で計算する)
export function expectedRgba(s: PngSpec): number[] {
  const out: number[] = [];
  const max = (1 << s.depth) - 1;
  const to8 = (v: number) => (s.depth === 16 ? v >> 8 : s.depth === 8 ? v : Math.floor((v * 255) / max));
  const trns = s.trns ?? [];
  for (const row of s.samples) {
    const ch = channelsOf[s.colorType];
    for (let x = 0; x < s.w; x++) {
      const p = row.slice(x * ch, x * ch + ch);
      if (s.colorType === 0) out.push(to8(p[0]), to8(p[0]), to8(p[0]), trns.length >= 2 && p[0] === ((trns[0] << 8) | trns[1]) ? 0 : 255);
      else if (s.colorType === 2) {
        const key = trns.length >= 6 && p[0] === ((trns[0] << 8) | trns[1]) && p[1] === ((trns[2] << 8) | trns[3]) && p[2] === ((trns[4] << 8) | trns[5]);
        out.push(to8(p[0]), to8(p[1]), to8(p[2]), key ? 0 : 255);
      } else if (s.colorType === 3) out.push(...s.palette![p[0]], p[0] < trns.length ? trns[p[0]] : 255);
      else if (s.colorType === 4) out.push(to8(p[0]), to8(p[0]), to8(p[0]), to8(p[1]));
      else out.push(to8(p[0]), to8(p[1]), to8(p[2]), to8(p[3]));
    }
  }
  return out;
}

// ランタイムと同じハッシュ (画素 = R<<24|G<<16|B<<8|A を FNV-1a)
export function hashRgba(rgba: number[]): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const p = ((rgba[i] << 24) | (rgba[i + 1] << 16) | (rgba[i + 2] << 8) | rgba[i + 3]) >>> 0;
    h = (h ^ p) >>> 0;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).toUpperCase().padStart(8, "0");
}

// 決まった疑似乱数 (毎回同じ画像になる)
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s >>> 8);
}
export function randSamples(w: number, h: number, ch: number, depth: number, seed: number): number[][] {
  const r = rng(seed), max = (1 << depth) - 1;
  return Array.from({ length: h }, () => Array.from({ length: w * ch }, () => r() % (max + 1)));
}
