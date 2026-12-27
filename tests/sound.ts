// 音のテスト。後半は本物の SDL3 で鳴らし、スピーカーの代わりにファイルへ出した波を調べる (音は出ない)。
// 実行: node tests/sound.ts (g++ と SDL3 が必要)
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import "./tmp.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertWorkspace } from "../editor/core/convert.ts";
import { DEFS } from "../editor/core/defs.ts";
import { applyOp, applyOps, encodeWav, loudRange, loudest, peaks, readOps, timeText, toBase64 } from "../editor/core/sound.ts";
import { convertToSimilar } from "../editor/core/similar.ts";
import { compile, runExe, toCpp } from "../src/build.ts";

let failed = 0, total = 0;
const ok = (name: string, cond: boolean, detail: unknown = "") => { total++; if (!cond) { failed++; console.log(`NG  ${name} ${detail}`); } };
const near = (a: number, b: number, e: number) => Math.abs(a - b) <= e;
const sine = (hz: number, sec: number, vol = 0.4, rate = 44100) => Float32Array.from({ length: Math.round(rate * sec) }, (_, i) => vol * Math.sin((2 * Math.PI * hz * i) / rate));

// ---- 計算 ----
{
  const w = encodeWav([Float32Array.of(0, 1, -1, 2), Float32Array.of(0.5, 0, 0, NaN)], 22050), v = new DataView(w.buffer);
  ok("WAV: 見出し", Buffer.from(w.subarray(0, 4)).toString() === "RIFF" && v.getUint32(4, true) === w.length - 8 && v.getUint16(22, true) === 2 && v.getUint32(24, true) === 22050 && v.getUint32(40, true) === 16);
  ok("WAV: 中身は左右の順で、大きすぎる値はおさえる", [0, 1, 2, 3, 4, 5, 6, 7].map((i) => v.getInt16(44 + i * 2, true)).join() === "0,16384,32767,0,-32767,0,32767,0");
  ok("波の形", peaks([Float32Array.of(0, 0.5, -1, 0.25)], 2).join() === "0.5,1" && peaks([Float32Array.of(0.5)], 3).length === 3);
  ok("長さの文字", [0.5, 12.34, 59.9, 125].map(timeText).join() === "0.50 秒,12.3 秒,59.9 秒,2 分 05 秒");
  const big = Uint8Array.from({ length: 100000 }, (_, i) => i * 7);
  ok("base64", toBase64(big) === Buffer.from(big).toString("base64"));
}
// ---- 編集 ----
{
  const one = new Float32Array(10000).fill(0.5), two = [one, new Float32Array(10000).fill(-0.5)], op = (k: string, a: number, b: number, v?: number) => applyOp(two, { k, a, b, v } as any);
  const count = Float32Array.from({ length: 10 }, (_, i) => i / 10), show = (w: Float32Array) => [...w].map((x) => Math.round(x * 100) / 100).join();
  const c = op("cut", 2000, 5000), k = op("keep", 2000, 5000);
  ok("編集: 消すと短くなり、つなぎ目だけが小さくなる", c.length === 2 && c.every((w) => w.length === 7000) && Math.abs(c[0][1999]) < 0.01 && Math.abs(c[0][2000]) < 0.01 && c[0][1900] === 0.5 && c[0][2100] === 0.5 && c[0][0] === 0.5 && c[1][6999] === -0.5);
  ok("編集: 端を消すと、残った端だけがなめらか", (() => { const [h] = op("cut", 0, 5000), [t] = op("cut", 5000, 10000); return h[0] === 0 && h[200] === 0.5 && h[4999] === 0.5 && t[0] === 0.5 && t[4999] === 0; })());
  ok("編集: ここだけ残す", k[0].length === 3000 && k[0][0] === 0 && k[0][2999] === 0 && k[0][1500] === 0.5);
  ok("編集: 音量は、範囲の中だけ変わる", (() => { const [w] = op("gain", 2000, 5000, 2); return w[1999] === 0.5 && w[3500] === 1 && w[5000] === 0.5 && w.length === 10000; })() && op("gain", 0, 10000, 0.5)[0][0] === 0.25);
  ok("編集: だんだん大きく / 小さく", (() => { const [i] = op("fadeIn", 0, 10000), [o] = op("fadeOut", 0, 10000); return i[0] === 0 && near(i[5000], 0.25, 0.001) && o[0] > 0.499 && o[9999] === 0; })());
  ok("編集: 無音・逆向き", loudest(op("mute", 0, 10000)) === 0 && show(applyOp([count], { k: "reverse", a: 2, b: 5 })[0]) === "0,0.1,0.4,0.3,0.2,0.5,0.6,0.7,0.8,0.9");
  ok("編集: 元の波は変わらず、全部は消えない。範囲がはみ出しても平気", show(count).startsWith("0,0.1,0.2") && one[2000] === 0.5 && op("cut", 0, 10000) === two && op("cut", 9000, 99999)[0].length === 9000 && op("mute", 20000, 30000) === two);
  ok("編集: もう 1 回・速さ", show(applyOp([count], { k: "dup", a: 2, b: 5 })[0]) === "0,0.1,0.2,0.3,0.4,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9" && op("speed", 0, 10000, 2)[0].length === 5000 && op("speed", 2000, 4000, 0.5)[1].length === 12000 && Math.abs(applyOp([count], { k: "speed", a: 0, b: 10, v: 0.5 })[0][3] - 0.15) < 1e-6);
  { const w = new Float32Array(5000); w[1000] = 0.5; w[2000] = -0.5; ok("編集: 前後の無音をさがす", loudRange([w])!.join() === "912,2089" && loudRange([new Float32Array(100)]) === null && loudRange([one])!.join() === "0,10000", String(loudRange([w]))); }
  ok("編集: 速さとくり返しを、保存したものから読む", readOps([{ k: "speed", a: 0, b: 9, v: 1.1 }, { k: "dup", a: 0, b: 3 }, { k: "speed", a: 0, b: 9, v: 0 }]).length === 2);
  ok("編集: 順番にあてはめる", applyOps([one], [{ k: "cut", a: 0, b: 4000 }, { k: "keep", a: 0, b: 1000 }, { k: "gain", a: 0, b: 1000, v: 0.5 }])[0].length === 1000);
  ok("編集: 保存したものを読む。おかしいものから先は使わない", JSON.stringify(readOps([{ k: "cut", a: 1, b: 2, x: 9 }, { k: "gain", a: 0, b: 5, v: 0.8 }, { k: "gain", a: 0, b: 5 }, { k: "mute", a: 0, b: 5 }])) === '[{"k":"cut","a":1,"b":2},{"k":"gain","a":0,"b":5,"v":0.8}]' && !readOps("x").length && !readOps([null, { k: "mute", a: 5, b: 5 }]).length);
}
// ---- IR と間違いの説明 ----
const errOf = (src: string) => { const r = toCpp(src); return r.ok ? "" : r.errors.join(" / "); };
ok("間違い: 音が 1 つもない", errOf('main {\n sound_play("a")\n}').includes("sounds タブで音を追加"));
ok("間違い: ない名前", errOf('sound a#s1 "a.wav"\nmain {\n sound_play("b")\n}').includes("音「b」はありません") && errOf('sound a#s1 "a.wav"\nmain {\n sound_play("b")\n}').includes("「a」"));
ok("間違い: 名前の重複・WAV 以外・外のフォルダ", errOf('sound a#s1 "a.wav"\nsound a#s2 "b.wav"').includes("重複") && errOf('sound a#s1 "a.mp3"').includes("WAV") && errOf('sound a#s1 "../a.wav"').includes("相対パス"));
ok("sound という名前の変数は、今までどおり使える", errOf("main {\n var sound#v1: int = 1\n print(sound#v1)\n}") === "");
// ---- ブロック ----
{
  const b = (id: string, def: string, args: Record<string, string> = {}) => ({ id, def, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, { lit: v }])) });
  const blocks = [b("1", "main"), b("2", "sound_play", { name: '"ピッ"' }), b("3", "sound_wait", { name: '"ピッ"' }), b("4", "sound_play_ex", { name: '"ピッ"', volume: "0.5", speed: "2" }), b("5", "sound_loop", { name: '"曲"', volume: "0.25" }),
    b("6", "print", { value: 'sound_playing("曲")' }), b("7", "sound_stop", { name: '"曲"' }), b("8", "print", { value: 'sound_playing("曲")' }), b("9", "sound_volume", { volume: "0.5" }), b("10", "sound_stop_all")];
  const r = convertWorkspace({ nextId: 99, scripts: [{ x: 0, y: 0, blocks }] } as any, DEFS);
  const dir = mkdtempSync(join(tmpdir(), "clatch-sound-"));
  try {
    const wav = encodeWav([sine(441, 0.2)], 44100);
    writeFileSync(join(dir, "s0.wav"), wav); writeFileSync(join(dir, "s1.wav"), wav); writeFileSync(join(dir, "bad.wav"), "これは音ではない");
    const decl = 'sound _#s0 name "ピッ" "s0.wav"\nsound _#s1 name "曲" "s1.wav"\n';
    const c = toCpp(r.text + decl);
    ok("ブロック: C++ になる", !r.errors?.length && c.ok, c.ok ? JSON.stringify(r.errors) : c.errors.join());
    if (c.ok) {
      ok("音を使わないプログラムには、音の部品を入れない", c.cpp.includes("RT_SOUNDS") && !(toCpp("main {\n clear_all()\n}") as any).cpp.includes("RT_SOUNDS"));
      const e = compile(c.cpp, { outDir: dir, name: "text" }), x = e.ok ? runExe(e.exe, 5, dir) : null;
      ok("確認用: 命令が順番に出る", x?.stdout === `sound ピッ ${wav.length}\nsound 曲 ${wav.length}\nf0 sound_play ピッ 1 1\nf0 sound_play ピッ 1 1\nf0 sound_play ピッ 0.5 2\nf0 sound_loop 曲 0.25\n1\nf0 sound_stop 曲\n0\nf0 sound_volume 0.5\nf0 sound_stop_all\n`, e.log + JSON.stringify(x));
    }
    const s = { id: "1", def: "sound_play_ex", args: { name: { lit: '"a"' }, volume: { lit: "0.3" }, speed: { lit: "2" } } } as any;
    convertToSimilar(s, "sound_loop");
    ok("似たブロックに変えても、名前と音量は残る", s.def === "sound_loop" && s.args.name.lit === '"a"' && s.args.volume.lit === "0.3" && !s.args.speed);

    // ---- 本物の SDL3 ----
    // 1 回のビルドで全部を調べる。どれを動かすかは、環境変数で選ぶ
    const cases: Record<string, string> = {
      one: 'sound_play("ピッ")',
      ex: 'sound_play_ex("ピッ", 0.5, 2)',
      two: 'sound_play("ピッ")\nsound_play("ピッ")',
      wait: 'sound_play("ピッ")\nwhile sound_playing("ピッ") {\nwait_frame\n}\nsound_play("ピッ")',
      loop: 'repeat 60 {\nsound_loop("曲", 1)\nwait_frame\n}\nsound_stop("曲")',
      quiet: 'sound_volume(0)\nsound_play("ピッ")',
      many: 'repeat 100 {\nsound_play_ex("ピッ", 0.01, 1)\n}',
      bad: 'sound_play_ex("ピッ", 0 - 1, 1)',
    };
    // 曲は、441Hz がちょうど 88.2 回ではなく 88 回で終わる長さにして、つなぎ目がなめらかにつながるようにする
    writeFileSync(join(dir, "s1.wav"), encodeWav([sine(441, 0.2).subarray(0, 8800)], 44100));
    const real = toCpp(`main {\nvar c#v1: string = env_get("CASE")\n${Object.entries(cases).map(([k, v]) => `if c#v1 == "${k}" {\n${v}\n}`).join("\n")}\nrepeat 40 {\nwait_frame\n}\nprint("おわり")\n}\n${decl}`);
    if (!real.ok) ok("本物: 変換", false, real.errors.join());
    else {
      const e = compile(real.cpp, { outDir: dir, name: "real", sdl: true });
      ok("本物: ビルドできる", e.ok, e.log.slice(0, 800));
      if (e.ok) {
        const run = (name: string, extra: Record<string, string> = {}) => new Promise<{ code: number | null; err: string; pcm: Buffer }>((done) => {
          const out = join(dir, `${name}.raw`);
          const p = spawn(e.exe, ["160"], { cwd: dir, windowsHide: true, env: { ...process.env, CASE: name, SDL_AUDIO_DRIVER: "disk", SDL_AUDIO_DISK_OUTPUT_FILE: out, ...extra } });
          let err = "";
          p.stderr.setEncoding("utf8").on("data", (d) => (err += d));
          p.on("close", (code) => done({ code, err, pcm: existsSync(out) ? readFileSync(out) : Buffer.alloc(0) }));
        });
        const names = Object.keys(cases), res = Object.fromEntries((await Promise.all(names.map((n) => run(n)))).map((r, i) => [names[i], r]));
// SDL が出す形は、16 ビット・左右・44100Hz。左だけを見る
        const look = (n: string) => {
          const s = res[n].pcm, a = Array.from({ length: Math.floor(s.length / 4) }, (_, i) => s.readInt16LE(i * 4) / 32768);
          const loud = a.map((x, i) => (Math.abs(x) > 0.002 ? i : -1)).filter((i) => i >= 0), from = loud[0] ?? 0, to = loud.at(-1) ?? 0;
          let ups = 0, gap = 0, jump = 0;
          for (let i = from + 1; i <= to; i++) { if (a[i - 1] < 0 && a[i] >= 0) ups++; jump = Math.max(jump, Math.abs(a[i] - a[i - 1])); }
          for (let k = 1; k < loud.length; k++) gap = Math.max(gap, loud[k] - loud[k - 1]);
          const sec = (to - from) / 44100;
          return { sec, hz: ups / sec, max: a.reduce((m, x) => Math.max(m, Math.abs(x)), 0), gap, jump };
        };
        const S = Object.fromEntries(names.map((n) => [n, look(n)])), show = (n: string) => JSON.stringify([S[n], res[n].code, res[n].err.slice(-200)]);
        ok("本物: 最後まで動く", names.every((n) => n === "bad" || res[n].code === 0), names.map((n) => res[n].code).join());
        ok("本物: 長さ・高さ・大きさが、元の音と同じ", near(S.one.sec, 0.2, 0.01) && near(S.one.hz, 441, 10) && near(S.one.max, 0.4, 0.02), show("one"));
        ok("本物: 音量 0.5・速さ 2 で、半分の大きさ・半分の長さ・2 倍の高さ", near(S.ex.sec, 0.1, 0.01) && near(S.ex.hz, 882, 25) && near(S.ex.max, 0.2, 0.02), show("ex"));
        ok("本物: 同じ音を重ねると、2 つとも鳴る", near(S.two.max, 0.8, 0.12) && S.two.sec < 0.25, show("two"));
        ok("本物: 終わるまで待つと、続けて 2 回鳴る", S.wait.sec > 0.39 && S.wait.sec < 0.7 && near(S.wait.max, 0.4, 0.02), show("wait"));
        ok("本物: くり返しに切れ目がなく、止めると止まる", S.loop.sec > 0.7 && S.loop.sec < 1.5 && S.loop.gap < 10 && S.loop.jump < 0.04 && near(S.loop.hz, 441, 8), show("loop"));
        ok("本物: 毎フレーム「くり返し鳴らす」を呼んでも、重ならない", near(S.loop.max, 0.4, 0.02), show("loop"));
        ok("本物: 全体の音量 0 で聞こえない", S.quiet.max === 0, show("quiet"));
        ok("本物: 100 回重ねても 64 個まで", S.many.max > 0.1 && S.many.max < 0.3, show("many"));
        ok("本物: 音量がマイナスだと、理由を出して止まる", res.bad.code === 1 && res.bad.err.includes("音量は 0〜10"), show("bad"));
        const none = await run("one", { SDL_AUDIO_DRIVER: "nai" });
        ok("本物: 音を出す機器がなくても、音なしで最後まで動く", none.code === 0 && none.err.includes("音なしで続けます"), JSON.stringify([none.code, none.err]));
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
console.log(`${total - failed}/${total} 件が期待どおり`);
process.exit(failed ? 1 : 0);
