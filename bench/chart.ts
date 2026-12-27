// bench/scratch.ts の表に付けるグラフ。横の目盛りは 1 つで 10 倍 (桁がちがっても、つぶれずに見える)。
// 数字は全部、ページの中に JSON で入れておき、ボタンで CLatch の設定と、見せる種目を切りかえる
export type ChartData = {
  modes: { name: string; note: string }[]; // CLatch の設定
  rivals: string[]; // 相手の名前
  main: string; // 色を付ける相手
  groups: { name: string; tests: { name: string; what: string; clatch: number[]; rival: number[] }[] }[]; // 1 ミリ秒の回数。並びは modes と rivals
  totals: { name: string; clatch: number[]; rival: number[] }[];
};
const STYLE = `<style>
:root{--me:#257de0;--vs:#f47230;--etc:#a3a9b3;--grid:#e6e9ed;--panel:#f5f6f8}
@media (prefers-color-scheme:dark){:root{--me:#338ced;--vs:#e76624;--etc:#727a87;--grid:#282c34;--panel:#1c1f25}}
.ask{display:flex;flex-wrap:wrap;gap:10px 24px;margin:18px 0 14px}.ask fieldset{border:0;padding:0;margin:0;display:flex;align-items:center;flex-wrap:wrap;gap:6px}.ask legend{float:left;margin-right:4px;color:var(--sub)}
.ask button{font:inherit;color:inherit;background:none;border:1px solid var(--line);padding:5px 12px;border-radius:6px;cursor:pointer}.ask button:hover{background:var(--panel)}.ask button[aria-pressed=true]{background:var(--fg);color:var(--bg);border-color:var(--fg)}
:is(.ask button,.row):focus-visible{outline:2px solid var(--me);outline-offset:1px}
.tiles{display:flex;flex-wrap:wrap;gap:10px;margin:0 0 8px}.tiles div{background:var(--panel);border-radius:8px;padding:10px 16px;min-width:170px}.tiles b{font-size:26px;font-weight:600;line-height:1.25}.tiles span{display:block;color:var(--sub)}
.key{display:flex;flex-wrap:wrap;gap:4px 18px;margin:12px 0 0;color:var(--sub);max-width:none}.key span{display:inline-flex;align-items:center;gap:6px}
.dot{display:inline-block;flex:none;width:10px;height:10px;border-radius:50%;background:var(--etc)}.dot.me{background:var(--me)}.dot.vs{background:var(--vs)}
.chart{max-width:1000px}.row{display:grid;grid-template-columns:170px minmax(0,1fr) 62px 250px;align-items:center;gap:0 14px;min-height:30px;border-radius:4px}.row:not(.axis):hover,.row:focus-visible{background:var(--panel)}
.row .n small{display:inline;margin-left:6px}.row .v{text-align:right;font-weight:600;font-variant-numeric:tabular-nums}.row .w{color:var(--sub);font-variant-numeric:tabular-nums}.row .w span{white-space:nowrap;margin-right:8px}.row .w b{color:var(--fg);font-weight:600}
.track{position:relative;height:30px;margin:0 8px;background-image:linear-gradient(90deg,var(--grid) 1px,transparent 1px);background-size:calc(100%/var(--n)) 100%;border-right:1px solid var(--grid)}
.track i{position:absolute;top:50%;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;background:var(--etc);box-shadow:0 0 0 2px var(--bg)}.track i.vs{background:var(--vs);width:12px;height:12px;margin:-6px 0 0 -6px}.track i.me{background:var(--me);width:14px;height:14px;margin:-7px 0 0 -7px}
.track u{position:absolute;top:50%;height:2px;margin-top:-1px;background:var(--etc);opacity:.55}
.axis{color:var(--sub);font-size:11px;min-height:18px}.axis .track{height:18px;background:none;border:0}.axis .track span{position:absolute;transform:translateX(-50%)}
#tip{position:fixed;z-index:2;pointer-events:none;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 12px;box-shadow:0 4px 16px #0004;font-variant-numeric:tabular-nums}#tip table{font-size:13px}#tip td{border:0;padding:1px 0 1px 10px}#tip td:first-child{text-align:left;padding-left:0}#tip .dot{margin-right:7px}
@media (max-width:760px){.row{grid-template-columns:minmax(0,1fr) auto;padding:5px 0}.row .n{order:1}.row .v{order:2}.row .track{order:3;grid-column:1/-1;height:22px}.row .w{order:4;grid-column:1/-1}.axis .n,.axis .v,.axis .w{display:none}.axis .track{grid-column:1/-1}}
</style>`;
// ページの中で動く所
const draw = () => {
  const D: ChartData = JSON.parse(document.getElementById("data")!.textContent!), $ = (id: string) => document.getElementById(id)!;
  let mode = 0, lost = false;
  const short = (v: number) => { for (const [n, u] of [[1e9, "G"], [1e6, "M"], [1e3, "k"]] as const) if (v >= n) return Number((v / n).toPrecision(3)) + u; return String(Number(v.toPrecision(3))); };
  const kind = (name: string) => name === "CLatch" ? "me" : name === D.main ? "vs" : "";
  type Row = { name: string; what?: string; clatch: number[]; rival: number[] };
  const list = (t: Row) => [["CLatch", t.clatch[mode]] as [string, number], ...D.rivals.map((r, i) => [r, t.rival[i]] as [string, number])].sort((a, b) => b[1] - a[1]);
  const over = (t: Row) => list(t).slice(0, list(t).findIndex(([n]) => n === "CLatch")).map(([n]) => n); // CLatch より速い相手
  const tips: Row[] = [];
  const chart = (rows: Row[], all: Row[]) => {
    const every = all.flatMap((t) => [...t.clatch, ...t.rival]), lo = Math.floor(Math.log10(Math.min(...every))), hi = Math.ceil(Math.log10(Math.max(...every))), n = hi - lo;
    const at = (v: number) => ((Math.log10(v) - lo) / n * 100).toFixed(2) + "%", step = n > 6 ? 2 : 1;
    return `<div class="chart" style="--n:${n}">${rows.map((t) => {
      const l = list(t), mine = t.clatch[mode], best = l.find(([x]) => x !== "CLatch")!, a = Math.min(mine, best[1]), b = Math.max(mine, best[1]);
      tips.push(t);
      return `<div class="row" tabindex="0" data-t="${tips.length - 1}"><div class="n">${t.name}</div><div class="track"><u style="left:${at(a)};width:calc(${at(b)} - ${at(a)})"></u>${[...l].sort((p, q) => kind(p[0]).length - kind(q[0]).length || (kind(p[0]) === "me" ? 1 : -1)).map(([x, v]) => `<i class="${kind(x)}" style="left:${at(v)}"></i>`).join("")}</div><div class="v">${short(mine)}</div><div class="w">${over(t).length ? l.slice(0, over(t).length).map(([x, v]) => `<span>${x} ${short(v)}</span>`).join(" ") : "<b>1位</b>"}</div></div>`;
    }).join("")}<div class="row axis"><div></div><div class="track">${Array.from({ length: n + 1 }, (_, i) => i % step ? "" : `<span style="left:${i / n * 100}%">${short(10 ** (lo + i))}</span>`).join("")}</div></div></div>`;
  };
  const show = () => {
    tips.length = 0;
    const tests = D.groups.flatMap((g) => g.tests), top = tests.filter((t) => !over(t).length).length, only = tests.filter((t) => over(t).length === 1 && over(t)[0] === D.main).length;
    $("tiles").innerHTML = [[top, "1位の種目"], [only, `${D.main} にだけ負けている種目`], [tests.length - top - only, "ほかの相手にも負けている種目"]].map(([n, t]) => `<div><span>${t}</span><b>${n}</b></div>`).join("");
    $("charts").innerHTML = `<h2>総合</h2>${chart(D.totals, D.totals)}` + D.groups.map((g) => { const r = g.tests.filter((t) => !lost || over(t).length); return r.length ? `<h2>${g.name}</h2>${chart(r, g.tests)}` : ""; }).join("");
    document.querySelectorAll<HTMLElement>(".ask button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.m ? Number(b.dataset.m) === mode : (b.dataset.l === "1") === lost)));
  };
  document.querySelector(".ask")!.addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest("button"); if (!b) return; if (b.dataset.m) mode = Number(b.dataset.m); else lost = b.dataset.l === "1"; hide(); show(); });
  const tip = $("tip"), hide = () => { tip.hidden = true; };
  const open = (row: HTMLElement, x: number, y: number) => {
    const t = tips[Number(row.dataset.t)];
    tip.innerHTML = `<b>${t.name}</b>${t.what ? ` <small style="display:inline">${t.what}</small>` : ""}<table>${list(t).map(([n, v]) => `<tr><td><span class="dot ${kind(n)}"></span>${n}</td><td>${short(v)}</td></tr>`).join("")}</table>`;
    tip.hidden = false;
    tip.style.left = Math.max(8, Math.min(x + 16, innerWidth - tip.offsetWidth - 8)) + "px"; tip.style.top = Math.max(8, y + 16 + tip.offsetHeight > innerHeight ? y - tip.offsetHeight - 12 : y + 16) + "px";
  };
  const rowOf = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>(".row[data-t]");
  $("charts").addEventListener("pointermove", (e) => { const r = rowOf(e); if (r) open(r, e.clientX, e.clientY); else hide(); });
  $("charts").addEventListener("pointerleave", hide);
  $("charts").addEventListener("focusin", (e) => { const r = rowOf(e); if (r?.matches(":focus-visible")) { const b = r.getBoundingClientRect(); open(r, b.left + 170, b.top + 14); } });
  $("charts").addEventListener("focusout", hide);
  addEventListener("scroll", hide, { passive: true });
  show();
};
export const chart = (d: ChartData) => `${STYLE}
<div class="ask"><fieldset><legend>CLatch の設定</legend>${d.modes.map((m, i) => `<button data-m="${i}" aria-pressed="${!i}">${m.name}</button>`).join("")}</fieldset><fieldset><legend>種目</legend><button data-l="0" aria-pressed="true">全部</button><button data-l="1" aria-pressed="false">負けている種目だけ</button></fieldset></div>
<div class="tiles" id="tiles"></div>
<p class="key"><span><i class="dot me"></i>CLatch</span><span><i class="dot vs"></i>${d.main}</span><span><i class="dot"></i>ほかの相手 (${d.rivals.filter((r) => r !== d.main).join("・")})</span><span>右にあるほど速い。目盛り 1 つで 10 倍。右の数字は CLatch と、CLatch より速い相手</span></p>
<div id="charts"></div><div id="tip" hidden></div>
<script type="application/json" id="data">${JSON.stringify(d).replace(/</g, "\\u003c")}</script>
<script>(${draw.toString()})()</script>`;
