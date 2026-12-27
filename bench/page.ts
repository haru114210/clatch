// bench/table.ts と bench/scratch.ts で使うもの。測った数字を、色の付いた表 (HTML) にする
export const geo = (v: number[], w = v.map(() => 1)) => Math.exp(v.reduce((s, x, i) => s + Math.log(x) * w[i], 0) / w.reduce((a, b) => a + b, 0)); // 幾何平均
export const short = (v: number) => { for (const [n, u] of [[1e9, "G"], [1e6, "M"], [1e3, "k"]] as const) if (v >= n) return `${Number((v / n).toPrecision(3))}${u}`; return String(Number(v.toPrecision(3))); };
// all: 同じ列の数字。いちばん高いものを 100% として、その割合で色をなめらかに変える (0% 赤 → 50% 黄 → 100% 緑)。3 位までに印を付ける
export const cell = (v: number | undefined, all: (number | undefined)[]) => {
  if (v === undefined) return `<td class="none">—</td>`;
  const known = all.filter((x) => x !== undefined), rate = v / Math.max(...known), rank = 1 + known.filter((x) => x > v).length;
  return `<td class="rate${rank === 1 ? " top" : ""}" style="--h:${Math.round(rate * 135)}">${rank <= 3 ? `<i>${rank}位</i>` : ""}${short(v)}</td>`;
};
export const legend = `<span class="bar"></span>`; // 色の見本 (左が 0%、右が 100%)
export const page = (title: string, body: string) => `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>
:root{--bg:#fff;--fg:#1c1f24;--sub:#69707c;--line:#d9dde3;--rate:62% 82%;--top:#1c7a3f}
@media (prefers-color-scheme:dark){:root{--bg:#15171b;--fg:#e9ebef;--sub:#9aa2ae;--line:#343942;--rate:52% 23%;--top:#5fe08f}}
body{margin:0;padding:28px 24px;background:var(--bg);color:var(--fg);font:14px/1.5 "Yu Gothic UI","Meiryo","Noto Sans CJK JP",system-ui,sans-serif}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:28px 0 6px}p{margin:0 0 12px;color:var(--sub);max-width:1000px}a{color:inherit}
.wrap{overflow-x:auto}table{border-collapse:collapse;font-variant-numeric:tabular-nums;white-space:nowrap}
th,td{padding:8px 14px;text-align:right;border-bottom:1px solid var(--line)}thead th{border-bottom-width:2px;vertical-align:bottom}
.l{text-align:left}small{display:block;font-size:11px;font-weight:400;opacity:.72}
.rate{position:relative;background:hsl(var(--h) var(--rate))}.rate i{position:absolute;top:3px;left:6px;font:10px/1.2 inherit;font-size:10px;font-style:normal;font-weight:400;opacity:.75}.top{font-weight:700;box-shadow:inset 0 0 0 2px var(--top)}.top i{color:var(--top);font-weight:700;opacity:1}.none{color:var(--sub)}
.bar{display:inline-block;width:120px;height:10px;margin:0 6px;border-radius:5px;background:linear-gradient(90deg,hsl(0 var(--rate)),hsl(68 var(--rate)),hsl(135 var(--rate)))}
</style><h1>${title}</h1>${body}</html>`;
