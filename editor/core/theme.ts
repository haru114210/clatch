// 色の設定 (テーマ)。ブロックの種類ごと・型ごと・背景の色を、自由に変えて保存できる。
// 保存形式は JSON (version つき)。読み込みでは、不正な値は無視して標準の色に戻し、理由を返す。
import type { Cat } from "./model.ts";

export interface Theme {
  version: 1;
  name?: string;
  background: string; // ブロック置き場の背景
  cats: Record<Cat, string>; // ブロックの種類ごとの色
  types: Record<string, string>; // 型ごとの色 (int unsigned double bool char string list dict struct bytes)
}

export const CATS: Cat[] = ["event", "control", "var", "op", "string", "list", "stl", "func", "type", "class", "draw", "sound", "input"];
export const TYPE_KEYS = ["int", "unsigned", "double", "bool", "char", "string", "list", "dict", "struct", "bytes"];

export const DEFAULT_THEME: Theme = {
  version: 1,
  background: "#f6f7f9",
  cats: {
    event: "#3d4757", control: "#5458cf", var: "#c94a12", op: "#1f8047",
    list: "#8748c4", stl: "#a03fa8", func: "#cc2f6b", type: "#64707f", class: "#b3262e", string: "#0b7489", draw: "#0f6fc5", sound: "#8a6500", input: "#0c7a6c",
  },
  types: {
    int: "#1d4ed8", unsigned: "#0284c7", double: "#0f766e", bool: "#15803d", char: "#7c3aed", string: "#b45309",
    list: "#7e22ce", dict: "#be185d", struct: "#475569", bytes: "#64748b",
  },
};

// 前の版の標準の色。色を 1 つだけ変えて保存した人は、残りにこの色が入っている
const OLD: { background: string; cats: Record<Cat, string> } = {
  background: "#f1f5f9",
  cats: {
    event: "#7c4a10", control: "#b45309", var: "#c2410c", op: "#15803d",
    list: "#7e22ce", stl: "#4338ca", func: "#be185d", type: "#475569", class: "#9f1239", string: "#0e7490", draw: "#1d4ed8", sound: "", input: "#0f766e",
  },
};
// 自分で変えていない色だけを、今の標準の色にする
export function upgradeTheme(t: Theme): Theme {
  const cats = { ...t.cats };
  for (const c of CATS) if (cats[c].toLowerCase() === OLD.cats[c]) cats[c] = DEFAULT_THEME.cats[c];
  return { ...t, background: t.background.toLowerCase() === OLD.background ? DEFAULT_THEME.background : t.background, cats };
}

const HEX = /^#[0-9a-fA-F]{6}$/;
export const isColor = (s: unknown): s is string => typeof s === "string" && HEX.test(s);
export const typeColor = (theme: Theme, t: string): string => {
  const w = t.replace(/\b(const|std::)\s*/g, "").split(/[<*&]/)[0].trim();
  const same: Record<string, string> = { vector: "list", set: "list", unordered_set: "list", multiset: "list", deque: "list", queue: "list", stack: "list", priority_queue: "list", short: "int", uint8_t: "unsigned", array: "list", map: "dict", unordered_map: "dict", float: "double", "long long": "int", long: "int", size_t: "unsigned", "unsigned int": "unsigned" };
  return theme.types[same[w] ?? w] ?? theme.types.struct;
};

// 目で見た明るさ (0 = 黒、1 = 白)
function lightness(color: string): number {
  const n = parseInt(color.slice(1), 16);
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}
// 背景色の上に置く文字の色 (明るい色には黒系、暗い色には白)
export const textOn = (bg: string): string => (lightness(bg) > 0.4 ? "#111827" : "#ffffff");
// 黒の上に引く線や文字の色。暗い色は、見えるところまで白を混ぜる
export function onBlack(color: string, least = 0.25): string {
  const n = parseInt(color.slice(1), 16), rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  for (let k = 0; ; k += 0.05) {
    const c = "#" + rgb.map((v) => Math.round(v + (255 - v) * k).toString(16).padStart(2, "0")).join("");
    if (k >= 1 || lightness(c) >= least) return c;
  }
}

// JSON の文字列 -> テーマ。足りない項目は標準の色。不正な項目は無視して problems に理由を入れる。
export function parseTheme(text: string): { theme: Theme; problems: string[] } {
  const problems: string[] = [];
  const theme: Theme = JSON.parse(JSON.stringify(DEFAULT_THEME));
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { theme, problems: ["JSON として読めませんでした。標準の色を使います"] };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { theme, problems: ["テーマの形式ではありません。標準の色を使います"] };
  }
  const o = raw as Record<string, unknown>;
  if (o.version !== 1) problems.push(`version ${String(o.version)} は未対応です (1 だけ)。読める項目だけ使います`);
  if (typeof o.name === "string") theme.name = o.name;
  if ("background" in o) {
    if (isColor(o.background)) theme.background = o.background;
    else problems.push(`background の色が不正です: ${JSON.stringify(o.background)} (#rrggbb の形で書きます)`);
  }
  const apply = (group: string, src: unknown, dst: Record<string, string>, allowed: string[]) => {
    if (src === undefined) return;
    if (typeof src !== "object" || src === null || Array.isArray(src)) {
      problems.push(`${group} はオブジェクトで書きます`);
      return;
    }
    for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
      if (!allowed.includes(k)) problems.push(`${group}.${k} は未知の項目です (無視します)`);
      else if (!isColor(v)) problems.push(`${group}.${k} の色が不正です: ${JSON.stringify(v)} (#rrggbb の形で書きます)`);
      else dst[k] = v;
    }
  };
  apply("cats", o.cats, theme.cats, CATS);
  apply("types", o.types, theme.types, TYPE_KEYS);
  return { theme, problems };
}

export const serializeTheme = (t: Theme): string => JSON.stringify(t, null, 2) + "\n";
