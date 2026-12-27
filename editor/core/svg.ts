// Scene -> SVG の文字列 (エディタ本体はこれを画面に出す)
import type { Scene } from "./scene.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function toSvg(sc: Scene, font = "'Noto Sans JP','Hiragino Sans','Yu Gothic UI',sans-serif", from?: { x: number; y: number }): string {
  // from: 左上の座標。置き場では、0 より左や上にもブロックがある
  const out: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${sc.w}" height="${sc.h}" viewBox="${from?.x ?? 0} ${from?.y ?? 0} ${sc.w} ${sc.h}"${from ? ` style="position:absolute;left:${from.x}px;top:${from.y}px"` : ""}>`];
  for (const it of sc.items) {
    if (it.t === "path") {
      out.push(`<path d="${it.d}" fill="${it.fill}"${it.stroke ? ` stroke="${it.stroke}" stroke-width="${it.sw ?? 1}"` : ""}/>`);
    } else {
      out.push(`<text x="${it.x}" y="${it.y}" font-family="${font}" font-size="${it.size}" fill="${it.fill}" xml:space="preserve"${it.bold ? ' font-weight="bold"' : ""}${it.anchor ? ` text-anchor="${it.anchor}"` : ""}>${esc(it.s)}</text>`);
    }
  }
  out.push("</svg>");
  return out.join("\n");
}
