// ホームページ (docs/) を作る: node home/page.mjs
import { readFileSync, writeFileSync } from "node:fs";
const demo = JSON.parse(readFileSync(new URL("demo.json", import.meta.url), "utf8")), esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const P = demo.pieces.dark, color = (s) => esc(s).replace(/(\/\/.*)$|\b(int|void|for|if|return)\b|\b(\d+)\b/g, (m, c, k, n) => c ? `<i class="c">${c}</i>` : k ? `<i class="k">${k}</i>` : `<i class="n">${n}</i>`);
// 右に出す C++ (codes タブに出るものと同じ形。上下の決まり文句と、行末の印は省いた)
const code = [[0, "int main() {"], [1, "  int sum = 0;"], [2, "  for (int i = 1; i <= 10; i++) {"], [2, "    if (i % 2 == 0) {"], [2, "      sum += i;"], [2, "    }"], [2, "  }"], [3, "  std::cout << sum << '\\n';"], [0, "}"]];
const H = P.at(-1).y + P.at(-1).h + 40;
const pieces = P.map((p, i) => `<div class="piece" style="--y:${p.y};--i:${i}">${p.svg.replace("<svg", '<svg aria-hidden="true"')}</div>`).join("");
const lines = code.map(([i, s]) => `<span class="ln" data-p="${i}" style="--i:${i}">${color(s)}</span>`).join("");
// 言葉ごとに 1 ページ。足すときは、en.mjs のような訳の表を作って、ここに 1 行足す
import en from "./en.mjs"; import { mkdirSync } from "node:fs";
const docs = new URL("../docs/", import.meta.url), page = readFileSync(new URL("page.html", import.meta.url), "utf8");
const LANGS = [{ lang: "ja", path: "", name: "日本語", words: [] }, { lang: "en", path: "en/", name: "English", words: en }];
for (const l of LANGS) {
  let t = page; const up = l.path ? "../" : "";
  for (const [a, b] of [...l.words].sort((x, y) => y[0].length - x[0].length)) { if (!t.includes(a)) throw new Error(`${l.lang}: ページにない文: ${a}`); t = t.replaceAll(a, () => b); }
  const left = l.words.length && t.match(/^.*[ぁ-んァ-ヶ一-龠].*$/gm)?.filter((x) => !/font|^\s*\/\*/.test(x) && !/^.*実行.*$/.test(x)); if (left?.length) throw new Error(`${l.lang}: 訳がない: ${left.join("\n")}`);
  const other = LANGS.filter((x) => x !== l).map((x) => `<a href="${up}${x.path || (up ? "" : "./")}" lang="${x.lang}" hreflang="${x.lang}">${x.name}</a>`).join("");
  t = t.replaceAll("{{LANG}}", l.lang).replaceAll("{{PATH}}", l.path).replaceAll("{{IMG}}", up).replace("{{OTHER}}", other).replace("{{PIECES}}", () => pieces).replace("{{CODE}}", () => lines).replaceAll("{{H}}", H);
  mkdirSync(new URL(l.path || "./", docs), { recursive: true }); writeFileSync(new URL(`${l.path}index.html`, docs), t);
}
