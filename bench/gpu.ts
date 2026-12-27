// ふつうの for・CPU for・GPU for の速さを、ゲームの中で毎コマ計算する形で比べる (ミリ秒)。はじめ = 最初の 1 回 (GPU はシェーダーを作る時間が入る)、真ん中 = そのあとの真ん中の値
// 実行: node bench/gpu.ts (g++・SDL3・OpenGL 4.3 が必要。小さい窓が何回か開く。1 分ほど)。画面を使わないプログラムでは GPU を使わないので、画面つきで測る
import { rmSync } from "node:fs";
import { dir, makeRunner, program } from "./kit.ts";
process.env.SDL_WINDOW_ACTIVATE_WHEN_SHOWN = "0"; // 使っている人の窓からキー入力を取らない
const N = 640 * 480;
const CASES: [string, string, string, number, string][] = [
  ["重い計算 (double) 40万", "vector<double> a(400000, 1.0);", "double t = (i + f) * 0.001; for (int k = 0; k < 20; k++) { t = sin(t) * 1.5 + cos(t * 0.5); } a[i] = t;", 400000, "a[777]"],
  ["マンデルブロ (float) 640x480", `vector<unsigned int> a(${N}, 255u);`, "float cr = (i % 640) / 213.0f - 2.0f; float ci = (i / 640) / 240.0f - 1.0f; float x = 0.0f; float y = 0.0f; int n = 0; while (n < 100 && x * x + y * y < 4.0f) { float t = x * x - y * y + cr; y = 2.0f * x * y + ci; x = t; n++; } a[i] = (n * 2 + f) * 256 + 255;", N, "a[777]"],
  ["軽い計算 (点の色) 640x480", `vector<unsigned int> a(${N}, 255u);`, "a[i] = (i + f) * 256 + 255;", N, "a[777]"],
  ["足し算 (float) 100万", "vector<float> a(1000000, 1.0f); vector<float> b(1000000, 2.0f);", "a[i] = b[i] * 2.0f + f;", 1000000, "a[777]"],
];
const runner = makeRunner(false);
for (const [name, before, body, n, ans] of CASES) if (!process.env.CASE || name.includes(process.env.CASE)) for (const def of ["for", "cpu_for", "gpu_for"]) {
  const p: any = program((b, top) => top(b("main"), b("cpp_line", { line: before }), b("raw_cpp", { code: "std::vector<double> ts_;" }),
    b("for", { name: "f", cond: "f < 24", step: "f++" }, [b("clear_all"), b("raw_cpp", { code: "auto t0_ = std::chrono::steady_clock::now();" }), b(def, { cond: `i < ${n}` }, [b("cpp_line", { line: body })]), b("raw_cpp", { code: "ts_.push_back(std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0_).count());" }), b("wait_frame")]),
    b("raw_cpp", { code: `double f0_ = ts_[0]; std::sort(ts_.begin() + 1, ts_.end()); std::printf("はじめ %.2f 真ん中 %.2f 最小 %.2f 答え %.6f\\n", f0_, ts_[12], ts_[1], (double)${ans}); std::fflush(stdout); std::exit(0);` })));
  const req = { ...p, watch: undefined, opt: "O2", turbo: true, gpuGl: true };
  let text = "", code: any;
  await new Promise<void>((done) => { runner.build(req, (t: string, d: any) => { if (t === "stdout" || t === "stderr") text += d; else if (t === "exit") { code = d; done(); } }).then((x: any) => { if (!x.ok) { text = x.log.slice(0, 500); done(); } }); });
  console.log(name, def.padEnd(8), text.trim().replace(/\r?\n/g, " | "));
}
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
